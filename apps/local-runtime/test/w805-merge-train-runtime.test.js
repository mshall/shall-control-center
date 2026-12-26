// W805 — integration-queue merge train runtime wiring (lifecycle service).
//
// Real temp git repositories, the REAL pure integration queue, the REAL
// lifecycle runtime + integration service (temp SQLite), the REAL w781 gate and
// the REAL durable Local CI evidence/policy store. The CI runner and the
// composed-candidate evidence/review producer are an INJECTED TRUSTED provider
// (owner-configured server-side seam); no production producer exists yet.
//
// No network, push, fetch, PR, credentials, provider or same-checkout writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createV7LifecycleRuntime } from '../src/lifecycleRuntime.js';
import { createV7LifecycleIntegration, LifecycleIntegrationError } from '../src/lifecycleIntegration.js';
import {
  createLocalCIEvidence, createLocalCIPolicy, localCISha256,
} from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import { createLocalCIEvidenceStore } from '../src/localCIEvidenceStore.js';
import {
  getIntegrationCandidate, getIntegrationQueue, integrationTargetKey,
} from '../../../packages/shall-product/src/integrationQueue.js';

const OWNER_ID = 'u_w805_owner';
const ACTOR = { userId: OWNER_ID };
const WORKER_OWNER = 'worker-w805';
const CLOCK_START = Date.parse('2026-12-25T10:00:00.000Z');
const NOW_ISO = new Date(CLOCK_START).toISOString();
const STARTED_AT = new Date(CLOCK_START - 180_000).toISOString();
const ENDED_AT = new Date(CLOCK_START - 1_000).toISOString();
const COMMIT_DATE = '2026-12-25T09:50:00.000Z';
const WRITER_ID = 'writer-w805';
const POLICY_ID = 'w805-merge-train-policy';

const sha256 = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const sha = (value) => `sha256:${sha256(value)}`;

const HARNESS_SCHEMA = `
CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE users (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT);
CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT);
CREATE TABLE workspaces (id TEXT PRIMARY KEY, org_id TEXT, name TEXT);
CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT, name TEXT, kind TEXT, description TEXT);
`;

const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'W805 Merge Train Fixture',
  GIT_AUTHOR_EMAIL: 'w805@shall.invalid',
  GIT_COMMITTER_NAME: 'W805 Merge Train Fixture',
  GIT_COMMITTER_EMAIL: 'w805@shall.invalid',
  GIT_AUTHOR_DATE: COMMIT_DATE,
  GIT_COMMITTER_DATE: COMMIT_DATE,
});

function git(dir, args, { allowFailure = false } = {}) {
  try {
    return execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    if (allowFailure) return null;
    throw error;
  }
}

function initBaseRepo(label) {
  const dir = mkdtempSync(join(tmpdir(), `shall-w805-base-${label}-`));
  git(dir, ['init', '--quiet', '--initial-branch=main']);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `w805-${label}`, private: true, type: 'module' }));
  writeFileSync(join(dir, 'feature.mjs'), 'export function double(x) { return x; }\n');
  git(dir, ['add', '-A']);
  git(dir, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'fixture base']);
  return { dir, baseSha: git(dir, ['rev-parse', 'HEAD']) };
}

function cloneWorkspace(baseDir, label, files) {
  const dir = mkdtempSync(join(tmpdir(), `shall-w805-ws-${label}-`));
  rmSync(dir, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', baseDir, dir], { encoding: 'utf8' });
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  return dir;
}

function planBody({ title, correlationId, artifacts, testCommand }) {
  const criteria = Object.entries(artifacts).map(([name, content], index) => {
    return {
      id: `crit-artifact-${index}`,
      statement: `${name} matches the accepted SHA-256`,
      verification: { type: 'artifact_sha256', name, sha256: sha256(content) },
    };
  });
  criteria.push({
    id: 'crit-tests',
    statement: 'the fixture test command exits 0',
    verification: { type: 'test', name: 'fixture-tests', command: testCommand, expectExitCode: 0 },
  });
  return {
    projectId: 'project-w805',
    title,
    correlationId,
    goal: { id: 'goal-w805', revision: 'g1', statement: 'Fixture goal for the merge train runtime test.' },
    tasks: [{
      id: 'task-impl',
      title: 'Implement the fixture change',
      instructions: 'Write the fixture files and their test.',
      role: 'engineer',
      identity: 'engineer-1',
      acceptanceCriteria: criteria,
    }],
    review: { role: 'code-reviewer', identity: 'reviewer-1' },
    maxCorrections: 1,
  };
}

function goodEvidence({ artifacts, testCommand }) {
  return {
    tests: [{ name: 'fixture-tests', command: testCommand, exitCode: 0, outputSha256: sha256('fixture test pass') }],
    artifacts: Object.entries(artifacts).map(([name, content]) => ({
      name, sha256: sha256(content), bytes: Buffer.byteLength(content, 'utf8'),
    })),
  };
}

function createHarness({ evidenceGatePolicy = 'compat' } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(HARNESS_SCHEMA);
  db.prepare('INSERT INTO users (id, tenant_id, status) VALUES (?, ?, ?)').run(OWNER_ID, 'tenant-w805', 'active');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-w805', 'tenant-w805', 'W805 Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-w805', 'org-w805', 'W805 Workspace');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?, ?, ?, ?, ?)')
    .run('project-w805', 'ws-w805', 'W805 Project', 'greenfield', null);

  const clock = () => CLOCK_START;
  const runtime = createV7LifecycleRuntime({ db, ownerUserId: OWNER_ID, now: clock, evidenceGatePolicy });
  let promptCounter = 0;
  let latest = null;
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    const id = `pr_w805_${promptCounter}`;
    latest = { id, payload };
    return { status: 201, body: { id, status: 'queued' } };
  };
  const claimLatest = async (resultForPhase) => {
    assert.ok(latest, 'a prompt was dispatched');
    const { id, payload } = latest;
    const row = {
      id, metadata_json: JSON.stringify(payload.metadata), attempts: 1,
      lease_expires_at: new Date(CLOCK_START + 10 * 60 * 1000).toISOString(),
    };
    const claim = runtime.admitPromptClaim(row, { ownerId: WORKER_OWNER });
    assert.equal(claim.allowed, true, `lifecycle claim refused: ${JSON.stringify(claim)}`);
    const outcome = runtime.recordPromptOutcome(row, { ownerId: WORKER_OWNER }, {
      status: 'completed', output: 'deterministic local fixture output',
      provider: 'local-w805-provider', model: 'local-w805-model',
      lifecycleResult: resultForPhase(payload.metadata.lifecycle.phase),
    });
    assert.equal(outcome.accepted, true, JSON.stringify(outcome));
  };
  return { db, runtime, clock, dispatchPrompt, claimLatest };
}

async function buildReadyRun(harness, { title, correlationId, artifacts, testCommand }) {
  const created = harness.runtime.createRun(planBody({ title, correlationId, artifacts, testCommand }), { actor: ACTOR });
  const runId = created.runId;
  let view = created;
  await harness.runtime.authorizeRun(runId, { expectedRevision: view.revision, confirm: true, mode: 'execute' }, { actor: ACTOR, dispatchPrompt: harness.dispatchPrompt });
  view = harness.runtime.getRun(runId);
  await harness.claimLatest(() => ({ evidence: goodEvidence({ artifacts, testCommand }) }));
  view = harness.runtime.getRun(runId);
  await harness.runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt: harness.dispatchPrompt });
  view = harness.runtime.getRun(runId);
  await harness.claimLatest(() => ({
    verdict: 'pass', reviewedBy: 'reviewer-1', findings: [], evidence: goodEvidence({ artifacts, testCommand }),
  }));
  view = harness.runtime.getRun(runId);
  assert.equal(view.status, 'ready_for_integration', JSON.stringify(view.blockReason ?? null));
  return runId;
}

const POLICY_INPUT = Object.freeze({
  policyId: POLICY_ID,
  version: 1,
  requiredTests: ['unit'],
  requiredSecurityChecks: ['secret-scan'],
  requiredArchitectureChecks: ['arch-smoke'],
  requiredArchitectures: ['arm64'],
  freshness: { maxEvidenceAgeMs: 60 * 60 * 1000, maxFutureSkewMs: 60_000 },
  review: { minimumApprovals: 1 },
  ownership: { requiredOwnerId: OWNER_ID, requiredBranch: 'main' },
  mergeAuthorization: { authorizedActors: [OWNER_ID], authorizedRoles: ['owner'], prohibitSelfAuthorization: false },
  requiredRuntimeVersions: { node: process.version },
});

function policyChecks() {
  return [
    { id: 'unit', category: 'test', status: 'pass', mandatory: true },
    { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
    { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
  ];
}

function passingCiResult() {
  return {
    status: 'pass',
    architectures: { arm64: { checks: policyChecks() } },
    artifacts: { 'fixture-results.json': sha('results') },
    logDigest: sha('log'),
    detail: 'injected trusted runner observed the composed worktree',
  };
}

/**
 * Test-only trusted provider (the owner-configured server-side seam this task
 * explicitly allows in createApp tests / injected lifecycle fixtures).
 *
 *  - admission: every fact is explicit; reviewed/eligible are read from the
 *    real lifecycle run receipt, treeHash from real git.
 *  - ciRunner: deterministic pass; asserts the disposable worktree HEAD is the
 *    exact composed commit.
 *  - gateInputFor: seals w781 evidence bound to the EXACT composed
 *    ctx.commitSha/treeHash/baseSha/trainId and binds the lifecycle review
 *    receipts to that composed commit (the test's owner-configured producer).
 */
function makeTrustedProvider(fx) {
  const state = {
    admissionCalls: 0, ciCalls: 0, gateCalls: 0,
    ciContexts: [], gateContexts: [], gateHook: null, ciHook: null, admissionHook: null,
  };
  const provider = {
    admission: (args) => {
      state.admissionCalls += 1;
      if (typeof state.admissionHook === 'function') {
        const override = state.admissionHook(args);
        if (override !== undefined) return override;
      }
      const { candidate, run, binding } = args;
      if (!run || !binding) return null;
      const reviewed = run.reviewState?.lastResult?.verdict === 'pass' && run.reviewState?.needsRereview !== true;
      const eligible = run.status === 'ready_for_integration' && !run.stop;
      return {
        branch: `lifecycle/${candidate.id}`,
        treeHash: git(fx.target, ['rev-parse', `${candidate.candidateSha}^{tree}`]),
        priority: 10,
        risk: 0.2,
        estimatedCiDurationMs: 1000,
        dependencies: [],
        requiredEvidence: ['unit'],
        satisfiedEvidence: ['unit'],
        reviewed,
        eligible,
        gateDecision: { decision: 'pass' },
      };
    },
    ciRunner: (ctx) => {
      state.ciCalls += 1;
      state.ciContexts.push(ctx);
      if (typeof state.ciHook === 'function') {
        const override = state.ciHook(ctx);
        if (override !== undefined) return override;
      }
      // The composed commit and its tree must be the real disposable worktree
      // HEAD/tree; otherwise fail the CI deterministically.
      const head = git(ctx.workspacePath, ['rev-parse', 'HEAD']);
      const tree = git(ctx.workspacePath, ['rev-parse', 'HEAD^{tree}']);
      if (head !== ctx.commitSha || tree !== ctx.treeHash) {
        return { status: 'fail', detail: 'disposable worktree is not at the exact composed commit/tree' };
      }
      return passingCiResult();
    },
    gateInputFor: (ctx) => {
      state.gateCalls += 1;
      state.gateContexts.push(ctx);
      if (typeof state.gateHook === 'function') {
        const override = state.gateHook(ctx);
        if (override !== undefined) return override;
      }
      assert.ok(ctx.ciResult?.status === 'pass', 'gate input is only built after injected CI passed');
      const policy = fx.policy;
      // lifecycle review receipts (trusted run docs) bound to the COMPOSED commit
      const reviews = [];
      for (const entry of ctx.entries) {
        const runId = fx.runIdByCandidate.get(entry.candidateId);
        const run = fx.lifecycle.getRun(runId);
        assert.equal(run.reviewState?.lastResult?.verdict, 'pass');
        reviews.push({
          id: `w805-review-${ctx.trainId}-${entry.candidateId}`,
          reviewerId: run.review.identity,
          role: run.review.role,
          state: 'approved',
          commitSha: ctx.commitSha,
          at: run.reviewState.lastResult.at,
        });
      }
      const configHashes = { 'merge-train:policy': localCISha256(policy) };
      const lockfileHashes = { 'git:tree': ctx.treeHash };
      const runtimeVersions = { node: process.version };
      const evidenceSet = policy.requiredArchitectures.map((arch) => createLocalCIEvidence({
        evidenceId: `w805-ev-${arch}-${ctx.trainId.slice(-10)}-${ctx.attempt}-${ctx.ciAttempt}`,
        repoId: ctx.repoId,
        branch: ctx.branch,
        commitSha: ctx.commitSha,
        treeHash: ctx.treeHash,
        baseSha: ctx.baseSha,
        candidateId: ctx.trainId,
        mergeTrainId: ctx.trainId,
        deviceId: `w805-device-${arch}`,
        os: arch === 'arm64' ? 'darwin' : 'linux',
        architecture: arch,
        runtimeVersions,
        toolchainVersions: {},
        lockfileHashes,
        configHashes,
        suiteId: 'w805-merge-train-suite',
        startedAt: STARTED_AT,
        endedAt: ENDED_AT,
        checks: policyChecks(),
        artifactHashes: { 'fixture-results.json': sha('results') },
        logDigest: sha('log'),
        policyId: policy.policyId,
        policyVersion: policy.version,
      }));
      return {
        evidenceSet,
        candidate: {
          configHashes, lockfileHashes, runtimeVersions, toolchainVersions: {},
          taskId: ctx.trainId,
        },
        requirements: {
          reviews,
          ownership: { ownerId: OWNER_ID, taskId: ctx.trainId, branch: ctx.branch, status: 'active' },
          authorization: {
            authorizationId: `w805-owner-train:${ctx.trainId}:${ctx.attempt}`,
            actorId: OWNER_ID,
            role: 'owner',
            commitSha: ctx.commitSha,
            baseSha: ctx.baseSha,
            policyId: policy.policyId,
            policyVersion: policy.version,
            issuedAt: NOW_ISO,
            expiresAt: new Date(CLOCK_START + 60 * 60 * 1000).toISOString(),
          },
        },
      };
    },
    policy: () => fx.policy,
    config: { maxTrainSize: 4 },
    commitDate: COMMIT_DATE,
  };
  return { provider, state };
}

/**
 * Build a target repo + N candidate workspaces/runs, enqueue them all and
 * leave the last-enqueued writer lease active. Each `variant` is
 * { id, files, testCommand }. Files are written into a fresh clone of base.
 */
async function buildFixture({
  variants, configureProvider = null, evidenceGatePolicy = 'compat', withPolicy = true,
} = {}) {
  const base = initBaseRepo('main');
  let target = mkdtempSync(join(tmpdir(), 'shall-w805-target-'));
  rmSync(target, { recursive: true, force: true });
  execFileSync('git', ['clone', '-q', base.dir, target], { encoding: 'utf8' });
  target = realpathSync(target);
  git(target, ['config', 'user.email', 'w805@shall.invalid']);
  git(target, ['config', 'user.name', 'W805 Merge Train Fixture']);
  git(target, ['config', 'commit.gpgsign', 'false']);
  const harness = createHarness({ evidenceGatePolicy });
  const db = harness.db;
  const workspaceByRun = new Map();
  const store = createLocalCIEvidenceStore({ db, now: harness.clock, mode: 'governed' });
  if (withPolicy) store.putPolicy({ ...POLICY_INPUT }, { actorId: OWNER_ID });

  const created = [];
  for (const variant of variants) {
    const workspace = cloneWorkspace(base.dir, variant.id, variant.files);
    const runId = await buildReadyRun(harness, {
      title: `W805 fixture ${variant.id}`,
      correlationId: `corr-w805-${variant.id}`,
      artifacts: variant.files,
      testCommand: variant.testCommand,
    });
    workspaceByRun.set(runId, workspace);
    created.push({ ...variant, runId, workspace });
  }

  const fx = {
    base: base.dir, baseSha: base.baseSha, target, harness, db, store,
    workspaceByRun, created,
    cleanup: () => {
      try { db.close(); } catch { /* closed */ }
      rmSync(target, { recursive: true, force: true });
      rmSync(base.dir, { recursive: true, force: true });
      for (const item of created) {
        try { rmSync(item.workspace, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    },
  };

  let lifecycle = null;
  const runIdByCandidate = new Map();
  const trusted = makeTrustedProvider({
    get target() { return target; },
    get policy() { return store.getPolicy(); },
    get lifecycle() { return lifecycle; },
    runIdByCandidate,
  });
  if (configureProvider) configureProvider(trusted, fx);
  fx.providerState = trusted.state;

  const integration = createV7LifecycleIntegration({
    db, ownerUserId: OWNER_ID, lifecycle: harness.runtime, now: harness.clock,
    resolveWorkspace: (run) => ({ directory: workspaceByRun.get(run.runId) }),
    runCommand: (argv) => ({ exitCode: 0, denied: false, timedOut: false, durationMs: 1, output: `fixture ${argv.join(' ')}` }),
    localCIMergeGateMode: 'governed',
    localCIEvidenceStore: store,
    mergeTrainProvider: trusted.provider,
  });
  lifecycle = harness.runtime;
  fx.lifecycle = lifecycle;
  fx.integration = integration;
  fx.trusted = trusted;

  // Enqueue every run on the same target. Existing enqueue always acquires a
  // new writer lease, so release the lease between enqueues; the final lease
  // is the current writer lease the train runs under.
  let token = null;
  for (let i = 0; i < created.length; i += 1) {
    const item = created[i];
    const enq = integration.enqueue(item.runId, {
      repository: target, targetBranch: 'main', writerId: WRITER_ID,
    }, { actor: ACTOR });
    token = enq.ownershipToken;
    item.candidateId = enq.binding.candidateId;
    runIdByCandidate.set(item.candidateId, item.runId);
    if (i < created.length - 1) {
      integration.lease(item.runId, { action: 'release', writerId: WRITER_ID, token }, { actor: ACTOR });
    }
  }
  fx.token = token;
  fx.candidateIds = created.map((c) => c.candidateId);
  fx.targetRef = () => git(target, ['rev-parse', 'refs/heads/main']);
  fx.runTrain = (overrides = {}) => integration.runLocalMergeTrain({
    repository: target, targetBranch: 'main', writerId: WRITER_ID, token: fx.token, ...overrides,
  }, { actor: ACTOR });
  return fx;
}

function simpleVariants() {
  return [
    {
      id: 'A',
      files: {
        'a.txt': 'alpha from candidate A\n',
        'a.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('candidate A fixture', () => { assert.equal(1 + 1, 2); });\n",
      },
      testCommand: 'node --test a.test.mjs',
    },
    {
      id: 'B',
      files: {
        'b.txt': 'beta from candidate B\n',
        'b.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('candidate B fixture', () => { assert.equal(2 + 2, 4); });\n",
      },
      testCommand: 'node --test b.test.mjs',
    },
  ];
}

function worktreeCount(dir) {
  return git(dir, ['worktree', 'list', '--porcelain']).split('\n').filter((line) => line.startsWith('worktree ')).length;
}

// ---------------------------------------------------------------------------
// 1. Happy path: two real git candidates, one validated train, two delivered runs
// ---------------------------------------------------------------------------

test('W805 lifecycle: runLocalMergeTrain composes/merges two real candidates via the persisted queue, persists doc.queue and delivers both lifecycle runs exactly once', async () => {
  const fx = await buildFixture({ variants: simpleVariants() });
  try {
    const queueBefore = fx.integration.snapshot().queue;
    const q = getIntegrationQueue(queueBefore, { repository: fx.target, targetBranch: 'main' });
    assert.equal(q.candidateOrder.length, 2);

    const result = await fx.runTrain();
    assert.equal(result.ok, true);
    assert.equal(result.idempotent, false);
    assert.deepEqual(result.mergedCandidates.slice().sort(), fx.candidateIds.slice().sort());
    assert.deepEqual(result.isolatedCandidates, []);
    assert.equal(result.delivered.length, 2);
    assert.deepEqual(result.deliveryPending, []);
    assert.equal(result.train.status, 'completed');
    assert.equal(result.train.ciRuns, 1);
    assert.equal(result.train.rounds, 1);

    const tip = fx.targetRef();
    assert.equal(tip, result.train.tipShaAfter);
    assert.equal(result.queueDigestAfter, result.queueDigest);
    assert.equal(result.queueBaseSha, tip);

    // Real git: both candidate files are present in the merged tip; target
    // worktree is clean; no leftover disposable worktrees.
    assert.equal(readFileSync(join(fx.target, 'a.txt'), 'utf8'), 'alpha from candidate A\n');
    assert.equal(readFileSync(join(fx.target, 'b.txt'), 'utf8'), 'beta from candidate B\n');
    assert.equal(git(fx.target, ['status', '--porcelain']), '');
    assert.equal(worktreeCount(fx.target), 1);
    assert.equal(git(fx.target, ['merge-base', '--is-ancestor', fx.baseSha, tip]), '');

    // Lifecycle: both runs delivered at their own composed commit; queue says integrated.
    const snap = fx.integration.snapshot();
    for (const item of fx.created) {
      const run = fx.harness.runtime.getRun(item.runId);
      assert.equal(run.status, 'delivered');
      assert.equal(run.delivery.status, 'delivered');
      const sc = getIntegrationCandidate(snap.queue, {
        repository: fx.target, targetBranch: 'main', candidateId: item.candidateId,
      });
      assert.equal(sc.status, 'integrated');
      assert.equal(sc.integrated.integratedSha, run.delivery.integratedSha);
      const binding = snap.bindings[item.runId];
      assert.equal(binding.integratedSha, run.delivery.integratedSha);
      assert.equal(binding.verifiedRefSha, run.delivery.integratedSha);
      assert.equal(binding.mergeTrain.trainId, fx.providerState.gateContexts[0].trainId);
      assert.equal(binding.mergeTrain.appliedCommitSha, binding.integratedSha);
      assert.equal(sc.integrated.candidateSha, sc.candidateSha, 'queue integrated record agrees with the candidate record');
      assert.ok(binding.mergeTrain.gateBindingDigest.startsWith('sha256:'));
      // the delivered commit is a real ancestor of the target tip with the attested tree
      const candidateOutcome = result.candidates.find((candidate) => candidate.candidateId === item.candidateId);
      assert.equal(git(fx.target, ['rev-parse', `${binding.integratedSha}^{tree}`]), candidateOutcome.appliedTreeHash);
      assert.equal(git(fx.target, ['merge-base', '--is-ancestor', binding.integratedSha, tip], { allowFailure: true }), '');
      assert.deepEqual(
        run.delivery.checks.map((check) => check.name).sort(),
        sc.integrated.checks.map((check) => check.name).sort(),
      );
    }

    // Exactly one train CI call and one w781 gate evaluation for the composed head.
    assert.equal(fx.providerState.ciCalls, 1);
    assert.equal(fx.providerState.gateCalls, 1);
    const gateCtx = fx.providerState.gateContexts[0];
    assert.equal(gateCtx.entryCandidateIds.length, 2);
    assert.equal(gateCtx.commitSha, tip);
    assert.equal(gateCtx.treeHash, git(fx.target, ['rev-parse', `${tip}^{tree}`]));
    assert.equal(gateCtx.candidateId, gateCtx.trainId);
    assert.equal(gateCtx.baseSha, fx.baseSha);

    // Queue checks are the adapter's projection of the train evidence.
    for (const item of fx.created) {
      const sc = getIntegrationCandidate(snap.queue, {
        repository: fx.target, targetBranch: 'main', candidateId: item.candidateId,
      });
      assert.deepEqual(sc.integrated.checks.map((c) => c.name).sort(), ['merge-train:ci', 'merge-train:local-ci-gate']);
      assert.equal(sc.integrated.checks.every((c) => c.passed === true), true);
    }

    // Bounded sanitised audit entry exists; no evidence body/secret is persisted.
    const audit = fx.integration._loadDoc().audit.filter((e) => e.type === 'merge_train_run');
    assert.equal(audit.length, 1);
    assert.equal(audit[0].mergedCandidates.length, 2);
    assert.equal(audit[0].queueDigestAfter, result.queueDigestAfter);
    assert.equal(JSON.stringify(audit).includes('"evidenceSet"'), false);
    assert.equal(audit[0].auditSeq, undefined);

    // The persisted doc still has the exact v1 lifecycle integration doc shape.
    const doc = fx.integration._loadDoc();
    assert.equal(doc.schema, 'shall.v7Lifecycle.integration.state.v1');
    assert.equal(doc.version, 1);
    assert.equal(doc.queue.schema, 'shall.integrationQueue.state.v1');
    const targetChecks = doc.targetChecks[integrationTargetKey({ repository: fx.target, targetBranch: 'main' })];
    assert.ok(Array.isArray(targetChecks) && targetChecks.length >= 2, 'binding criterion checks were accumulated into targetChecks');
    for (const item of fx.created) {
      for (const check of snap.bindings[item.runId].checks) {
        assert.ok(targetChecks.some((entry) => entry.name === check.name), `targetChecks carries ${check.name}`);
      }
    }
    assert.deepEqual(fx.integration.mergeTrainStatus({ actor: ACTOR }).missingProducers, []);
    assert.equal(fx.integration.mergeTrainStatus({ actor: ACTOR }).lastRun.mergedCandidates.length, 2);
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// 2. Replay is a true no-op; the single-candidate integrate path cannot double-deliver
// ---------------------------------------------------------------------------

test('W805 lifecycle: replay is idempotent (no CI/gate/ref/event churn) and the delivered runs cannot be double-integrated through the single-candidate integrate path', async () => {
  const fx = await buildFixture({ variants: simpleVariants() });
  try {
    const first = await fx.runTrain();
    assert.equal(first.delivered.length, 2);
    const tip = fx.targetRef();
    const digest = first.queueDigestAfter;
    const eventsBefore = fx.created.map((item) => fx.harness.runtime.getRun(item.runId).events.length);
    const ciBefore = fx.providerState.ciCalls;
    const gateBefore = fx.providerState.gateCalls;

    const second = await fx.runTrain();
    assert.equal(second.idempotent, true);
    assert.deepEqual(second.mergedCandidates, []);
    assert.deepEqual(second.isolatedCandidates, []);
    assert.deepEqual(second.delivered, []);
    assert.equal(second.queueDigestBefore, digest);
    assert.equal(second.queueDigestAfter, digest);
    assert.equal(second.queueDigest, digest);
    assert.equal(fx.targetRef(), tip);
    assert.equal(fx.providerState.ciCalls, ciBefore, 'replay must not run CI');
    assert.equal(fx.providerState.gateCalls, gateBefore, 'replay must not re-evaluate the gate');
    for (const [index, item] of fx.created.entries()) {
      assert.equal(fx.harness.runtime.getRun(item.runId).events.length, eventsBefore[index], 'replay must not append lifecycle events');
    }
    assert.equal(second.candidates.every((c) => c.disposition === 'skipped'), true);

    // Direct single-candidate integrate: the run whose composed commit equals the
    // final target tip is an idempotent read-only replay; any other delivered run
    // is refused because its composed commit is an ancestor, not the live tip.
    const snap = fx.integration.snapshot();
    const atTip = fx.created.find((item) => snap.bindings[item.runId].integratedSha === tip);
    const notAtTip = fx.created.find((item) => snap.bindings[item.runId].integratedSha !== tip);
    assert.ok(atTip && notAtTip);
    const replayed = fx.integration.integrate(atTip.runId, { writerId: WRITER_ID, token: fx.token }, { actor: ACTOR });
    assert.equal(replayed.integrationStatus, 'integrated');
    assert.equal(replayed.idempotent, true);
    assert.throws(
      () => fx.integration.integrate(notAtTip.runId, { writerId: WRITER_ID, token: fx.token }, { actor: ACTOR }),
      (error) => error.code === 'integration/integrated-ref-mismatch' && error.status === 409,
    );
    assert.equal(fx.targetRef(), tip);
    assert.equal(fx.providerState.ciCalls, ciBefore, 'the single-candidate path must not run CI for an already integrated candidate');
    for (const [index, item] of fx.created.entries()) {
      assert.equal(fx.harness.runtime.getRun(item.runId).events.length, eventsBefore[index]);
      assert.equal(fx.harness.runtime.getRun(item.runId).delivery.integratedSha, snap.bindings[item.runId].integratedSha);
    }
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// 3. w781 gate rejection: target untouched, queue conflict, run stays ready
// ---------------------------------------------------------------------------

test('W805 lifecycle: w781 gate rejection (no composed-candidate evidence) leaves the target ref unchanged and isolates both queue candidates as conflict', async () => {
  const fx = await buildFixture({
    variants: simpleVariants(),
    configureProvider: (trusted) => { trusted.state.gateHook = () => ({ evidenceSet: [] }); },
  });
  try {
    const before = fx.targetRef();
    const digestBefore = fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest;
    const result = await fx.runTrain();
    assert.equal(result.mergedCandidates.length, 0);
    assert.deepEqual(result.isolatedCandidates.slice().sort(), fx.candidateIds.slice().sort());
    assert.equal(fx.targetRef(), before, 'target ref unchanged on gate rejection');
    assert.equal(result.train.tipShaAfter, before);
    assert.equal(result.delivered.length, 0);
    assert.equal(result.deliveryPending.length, 0);
    assert.equal(result.blockedRuns.length, 2);
    assert.equal(result.candidates.every((c) => c.disposition === 'isolated' && c.isolationReason === 'gate_rejected' && c.queueStatusAfter === 'conflict'), true);
    assert.ok(result.candidates.some((c) => c.findingCodes.includes('evidence/missing')));
    assert.ok(result.candidates.every((c) => c.queueTransition === 'conflict_gate'));

    const snap = fx.integration.snapshot();
    for (const item of fx.created) {
      const sc = getIntegrationCandidate(snap.queue, {
        repository: fx.target, targetBranch: 'main', candidateId: item.candidateId,
      });
      assert.equal(sc.status, 'conflict');
      assert.equal(sc.conflict.code, 'local_ci_merge_gate_rejected');
      assert.equal(sc.integrated, null);
      assert.ok(sc.conflict.mergeGate.findingCodes.includes('evidence/missing'));
      const run = fx.harness.runtime.getRun(item.runId);
      assert.equal(run.status, 'ready_for_integration');
      assert.equal(run.delivery, null);
      assert.equal(run.integration.phase, 'queued');
      assert.equal(run.events.some((event) => event.type === 'integration_delivered'), false);
      assert.equal(run.integration.lastOutcome.type, 'integration_blocked');
      assert.equal(run.integration.lastOutcome.code, 'gate_rejected');
      assert.ok(run.integration.lastOutcome.findingCodes.includes('evidence/missing'));
      assert.equal(fx.integration.status(item.runId).audit.some((a) => a.type === 'local_ci_merge_gate_rejected'), false);
    }
    // two-candidate attempt fails the gate, then the engine bisects to one
    // candidate per attempt: 3 CI + 3 gate evaluations for the two candidates.
    assert.equal(fx.providerState.ciCalls, 3);
    assert.equal(fx.providerState.gateCalls, 3);
    assert.notEqual(fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest, digestBefore);
    const audit = fx.integration._loadDoc().audit.filter((entry) => entry.type === 'merge_train_run');
    assert.equal(audit.length, 1);
    assert.equal(audit[0].mergedCandidates.length, 0);
    assert.equal(audit[0].isolatedCandidates.length, 2);
    assert.equal(JSON.stringify(audit).includes('evidenceSet'), false);
    assert.equal(git(fx.target, ['status', '--porcelain']), '');

    // The w781 gate is still governed: the direct single-candidate path on a
    // conflicted queue candidate fails closed, and no ref moves.
    assert.throws(
      () => fx.integration.integrate(fx.created[0].runId, { writerId: WRITER_ID, token: fx.token }, { actor: ACTOR }),
      (error) => error.code === 'integration/candidate-blocked' && error.status === 409,
    );
    assert.equal(fx.targetRef(), before);
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// 4. CI failure: target untouched, queue conflict with combined_check_failed
// ---------------------------------------------------------------------------

test('W805 lifecycle: a deterministic CI failure leaves the target ref unchanged, isolates the candidate as conflict and never records delivery', async () => {
  const fx = await buildFixture({
    variants: simpleVariants(),
    configureProvider: (trusted) => {
      trusted.state.ciHook = () => ({ status: 'fail', detail: 'deterministic fixture CI failure' });
    },
  });
  try {
    const before = fx.targetRef();
    const result = await fx.runTrain();
    assert.equal(result.mergedCandidates.length, 0);
    assert.deepEqual(result.isolatedCandidates.slice().sort(), fx.candidateIds.slice().sort());
    assert.equal(fx.targetRef(), before);
    assert.equal(result.train.tipShaAfter, before);
    assert.equal(result.train.status, 'completed');
    assert.equal(result.delivered.length, 0);
    assert.ok(result.candidates.every((c) => c.disposition === 'isolated' && c.isolationReason === 'ci_failed' && c.stage === 'ci' && c.queueStatusAfter === 'conflict'));
    assert.ok(result.candidates.every((c) => c.queueTransition === 'conflict_checks'));

    const snap = fx.integration.snapshot();
    for (const item of fx.created) {
      const sc = getIntegrationCandidate(snap.queue, {
        repository: fx.target, targetBranch: 'main', candidateId: item.candidateId,
      });
      assert.equal(sc.status, 'conflict');
      assert.equal(sc.conflict.code, 'combined_check_failed');
      assert.equal(sc.validation.stage, 'combined_checks');
      assert.equal(sc.validation.checks.find((c) => c.name === 'merge-train:ci').passed, false);
      assert.equal(sc.integrated, null);
      const run = fx.harness.runtime.getRun(item.runId);
      assert.equal(run.status, 'ready_for_integration');
      assert.equal(run.delivery, null);
      assert.equal(run.events.some((event) => event.type === 'integration_delivered'), false);
    }
    assert.ok(fx.providerState.ciCalls >= 2, 'CI was actually attempted');
    assert.equal(fx.providerState.gateCalls, 0, 'the w781 gate is never called after CI failure');
    assert.equal(JSON.stringify(result).includes('deterministic fixture CI failure'), false, 'raw CI detail is not echoed');
    assert.equal(git(fx.target, ['status', '--porcelain']), '');
    assert.equal(worktreeCount(fx.target), 1);
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// 5. Composition conflict: one candidate merges, the conflicting candidate is isolated
// ---------------------------------------------------------------------------

test('W805 lifecycle: a real cherry-pick conflict isolates only the conflicting candidate; the other is merged and delivered', async () => {
  const conflictVariants = [
    {
      id: 'A',
      files: {
        'shared.txt': 'alpha side\n',
        'a.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('A fixture', () => { assert.equal(1, 1); });\n",
      },
      testCommand: 'node --test a.test.mjs',
    },
    {
      id: 'B',
      files: {
        'shared.txt': 'beta side\n',
        'b.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('B fixture', () => { assert.equal(2, 2); });\n",
      },
      testCommand: 'node --test b.test.mjs',
    },
  ];
  const fx = await buildFixture({ variants: conflictVariants });
  try {
    const before = fx.targetRef();
    const result = await fx.runTrain();
    assert.equal(result.mergedCandidates.length, 1);
    assert.equal(result.isolatedCandidates.length, 1);
    assert.equal(result.delivered.length, 1);
    assert.notEqual(fx.targetRef(), before);
    const mergedId = result.mergedCandidates[0];
    const isolatedId = result.isolatedCandidates[0];
    const mergedItem = fx.created.find((item) => item.candidateId === mergedId);
    const isolatedItem = fx.created.find((item) => item.candidateId === isolatedId);

    const mergedRun = fx.harness.runtime.getRun(mergedItem.runId);
    assert.equal(mergedRun.status, 'delivered');
    const isolatedRun = fx.harness.runtime.getRun(isolatedItem.runId);
    assert.equal(isolatedRun.status, 'ready_for_integration');
    assert.equal(isolatedRun.delivery, null);
    assert.equal(isolatedRun.events.some((event) => event.type === 'integration_delivered'), false);
    assert.equal(isolatedRun.integration.lastOutcome.type, 'integration_blocked');

    const snap = fx.integration.snapshot();
    const isolatedCandidate = getIntegrationCandidate(snap.queue, {
      repository: fx.target, targetBranch: 'main', candidateId: isolatedId,
    });
    assert.equal(isolatedCandidate.status, 'conflict');
    assert.ok(['rebase_conflict', 'merge_conflict'].includes(isolatedCandidate.conflict.code), isolatedCandidate.conflict.code);
    assert.equal(isolatedCandidate.conflict.validation?.status ?? isolatedCandidate.validation?.status, 'failed');
    assert.equal(isolatedCandidate.integrated, null);
    const mergedCandidate = getIntegrationCandidate(snap.queue, {
      repository: fx.target, targetBranch: 'main', candidateId: mergedId,
    });
    assert.equal(mergedCandidate.status, 'integrated');
    assert.equal(fx.targetRef(), mergedCandidate.integrated.integratedSha);
    assert.equal(readFileSync(join(fx.target, 'shared.txt'), 'utf8'), conflictVariants.find((v) => v.id === mergedItem.id).files['shared.txt']);
    assert.equal(JSON.stringify(isolatedCandidate).includes('alpha side'), false);
    assert.equal(worktreeCount(fx.target), 1);

    // Replay after the partial failure: all candidates are settled -> no-op.
    const ciCalls = fx.providerState.ciCalls;
    const tipAfterPartial = fx.targetRef();
    const replay = await fx.runTrain();
    assert.equal(replay.idempotent, true);
    assert.equal(fx.providerState.ciCalls, ciCalls);
    assert.equal(fx.targetRef(), tipAfterPartial);
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// 6. Stale target during CI: stale round discarded, fresh round on raced tip merges
// ---------------------------------------------------------------------------

test('W805 lifecycle: a target race during CI produces a stale round (never merged), then a fresh round on the raced tip merges and stays the queue base', async () => {
  const race = { done: false, sha: null };
  const fx = await buildFixture({
    variants: simpleVariants(),
    configureProvider: (trusted, fixture) => {
      trusted.state.ciHook = () => {
        if (!race.done) {
          race.done = true;
          writeFileSync(join(fixture.target, 'race.txt'), 'owner race advance\n');
          git(fixture.target, ['add', '-A']);
          git(fixture.target, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', 'owner race advance']);
          race.sha = git(fixture.target, ['rev-parse', 'refs/heads/main']);
        }
        return undefined;
      };
    },
  });
  try {
    const result = await fx.runTrain();
    assert.equal(race.done, true);
    assert.notEqual(race.sha, fx.baseSha);
    assert.deepEqual(result.mergedCandidates.slice().sort(), fx.candidateIds.slice().sort());
    assert.equal(result.delivered.length, 2);
    const tip = fx.targetRef();
    assert.equal(result.train.tipShaAfter, tip);
    assert.equal(result.queueBaseSha, tip);
    assert.equal(git(fx.target, ['merge-base', '--is-ancestor', race.sha, tip], { allowFailure: true }), '', 'raced tip preserved as ancestor');
    assert.equal(readFileSync(join(fx.target, 'race.txt'), 'utf8'), 'owner race advance\n');
    assert.equal(readFileSync(join(fx.target, 'a.txt'), 'utf8'), 'alpha from candidate A\n');
    assert.equal(readFileSync(join(fx.target, 'b.txt'), 'utf8'), 'beta from candidate B\n');

    const gateBases = fx.providerState.gateContexts.map((ctx) => ctx.baseSha);
    assert.equal(gateBases[0], fx.baseSha, 'first gate context is bound to the pre-race base');
    assert.equal(gateBases[gateBases.length - 1], race.sha, 'fresh gate context is bound to the raced tip');
    assert.ok(fx.providerState.ciCalls >= 2);
    assert.equal(fx.providerState.gateCalls, gateBases.length);

    const snap = fx.integration.snapshot();
    const queue = getIntegrationQueue(snap.queue, { repository: fx.target, targetBranch: 'main' });
    assert.equal(queue.baseSha, tip);
    assert.ok(queue.baseHistory.includes(race.sha), 'queue baseHistory records the raced tip');
    for (const item of fx.created) {
      const run = fx.harness.runtime.getRun(item.runId);
      assert.equal(run.status, 'delivered');
      assert.equal(run.delivery.integratedSha, getIntegrationCandidate(snap.queue, {
        repository: fx.target, targetBranch: 'main', candidateId: item.candidateId,
      }).integrated.integratedSha);
    }
    assert.equal(git(fx.target, ['status', '--porcelain']), '');
    assert.equal(worktreeCount(fx.target), 1);
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// 7. Missing trusted producers / missing policy: fail closed, exact reasons, no side effects
// ---------------------------------------------------------------------------

test('W805 lifecycle: a missing trusted merge-train provider fails closed with the exact missing producer list and zero side effects', async () => {
  const fx = await buildFixture({ variants: simpleVariants() });
  try {
    const before = fx.targetRef();
    const digest = fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest;
    delete fx.trusted.provider.admission;
    delete fx.trusted.provider.ciRunner;
    delete fx.trusted.provider.gateInputFor;
    await assert.rejects(fx.runTrain(), (error) => {
      assert.ok(error instanceof LifecycleIntegrationError);
      assert.equal(error.code, 'merge_train/provider_unconfigured');
      assert.equal(error.status, 409);
      assert.deepEqual(error.details.missingProducers, ['admission', 'ciRunner', 'gateInputFor']);
      return true;
    });
    assert.equal(fx.providerState.ciCalls, 0);
    assert.equal(fx.providerState.gateCalls, 0);
    assert.equal(fx.targetRef(), before);
    assert.equal(fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest, digest);
    const status = fx.integration.mergeTrainStatus({ actor: ACTOR });
    assert.equal(status.configured, false);
    assert.deepEqual(status.missingProducers, ['admission', 'ciRunner', 'gateInputFor']);
    for (const item of fx.created) {
      assert.equal(fx.harness.runtime.getRun(item.runId).status, 'ready_for_integration');
    }
  } finally { fx.cleanup(); }
});

test('W805 lifecycle: no owner-configured Local CI merge policy fails closed (policy_missing) before any train work', async () => {
  const fx = await buildFixture({ variants: simpleVariants(), withPolicy: false });
  try {
    const before = fx.targetRef();
    const digest = fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest;
    await assert.rejects(fx.runTrain(), (error) => {
      assert.equal(error.code, 'merge_train/policy_missing');
      assert.equal(error.status, 409);
      assert.deepEqual(error.details.missingProducers, ['owner_policy']);
      return true;
    });
    assert.equal(fx.providerState.ciCalls, 0);
    assert.equal(fx.providerState.gateCalls, 0);
    assert.equal(fx.targetRef(), before);
    assert.equal(fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest, digest);
    assert.equal(fx.integration.mergeTrainStatus({ actor: ACTOR }).lastRun, null);
  } finally { fx.cleanup(); }
});

test('W805 lifecycle: governed lifecycle delivery requires the trusted delivery-evidence config/authorization; an injected provider without it fails closed before any CI/ref movement', async () => {
  const fx = await buildFixture({ variants: simpleVariants(), evidenceGatePolicy: 'governed' });
  try {
    const before = fx.targetRef();
    const digest = fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest;
    await assert.rejects(fx.runTrain(), (error) => {
      // W813: the old blanket "precheck unavailable" refusal is replaced by the
      // real governed delivery-evidence workflow. This W805 fixture injects a
      // trusted provider that has no trusted merge-train CI config to bind
      // actual criterion checks to, so it still fails closed before CI/ref.
      assert.equal(error.code, 'merge_train/delivery_evidence_unavailable');
      assert.equal(error.status, 409);
      assert.equal(error.details.evidenceGatePolicy, 'governed');
      assert.ok(error.details.missingProducers.includes('merge_train_delivery_evidence_config'));
      return true;
    });
    assert.equal(fx.providerState.ciCalls, 0);
    assert.equal(fx.providerState.gateCalls, 0);
    assert.equal(fx.targetRef(), before);
    assert.equal(fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest, digest);
    for (const item of fx.created) {
      assert.equal(fx.harness.runtime.getRun(item.runId).status, 'ready_for_integration');
      assert.equal(fx.harness.runtime.getRun(item.runId).delivery, null);
    }
  } finally { fx.cleanup(); }
});

// ---------------------------------------------------------------------------
// 8. Writer lease authority + strict body validation (service level)
// ---------------------------------------------------------------------------

test('W805 lifecycle: a wrong token/writer or a strict-body violation is rejected before any CI/gate/ref side effect and never echoes the token or request value', async () => {
  const fx = await buildFixture({ variants: simpleVariants() });
  try {
    const before = fx.targetRef();
    const digest = fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest;
    const eventsBefore = fx.created.map((item) => fx.harness.runtime.getRun(item.runId).events.length);

    await assert.rejects(fx.runTrain({ token: fx.token + 1 }), (error) => {
      assert.ok(error instanceof LifecycleIntegrationError);
      assert.equal(error.code, 'integration_queue_merge_train/writer_unauthorized');
      assert.equal(error.status, 409);
      assert.deepEqual(error.details, {});
      assert.equal(error.message.includes(String(fx.token)), false, 'the current lease token is not echoed');
      return true;
    });
    await assert.rejects(fx.runTrain({ writerId: 'other-writer' }), (error) => {
      assert.equal(error.code, 'integration_queue_merge_train/writer_unauthorized');
      assert.deepEqual(error.details, {});
      return true;
    });
    await assert.rejects(fx.runTrain({ token: '1' }), (error) => error.code === 'merge_train/invalid_token' && error.status === 400);
    await assert.rejects(fx.runTrain({ writerId: '' }), (error) => error.code === 'merge_train/invalid_writer_id' && error.status === 400);

    const injection = 'w805_sentinel_command_do_not_echo';
    await assert.rejects(fx.runTrain({ command: injection, policy: { policyId: injection }, evidence: [injection] }), (error) => {
      assert.equal(error.code, 'merge_train/invalid_body_field');
      assert.equal(error.status, 400);
      assert.equal(JSON.stringify({ message: error.message, details: error.details }).includes(injection), false);
      return true;
    });
    await assert.rejects(fx.runTrain({ repository: 'relative/path', targetBranch: 'main' }), (error) => error.code === 'merge_train/repository_missing' && error.status === 400);
    await assert.rejects(fx.runTrain({ targetBranch: 'refs/tags/v1' }), (error) => typeof error.code === 'string' && error.status === 409);
    await assert.rejects(fx.integration.runLocalMergeTrain('not-an-object', { actor: ACTOR }), (error) => error.code === 'merge_train/invalid_body' && error.status === 400);
    await assert.rejects(
      fx.integration.runLocalMergeTrain({ repository: fx.target, targetBranch: 'main', writerId: WRITER_ID, token: fx.token }, { actor: { userId: 'u_not_owner' } }),
      (error) => error.code === 'integration/owner-required' && error.status === 403,
    );
    assert.throws(
      () => fx.integration.mergeTrainStatus({ actor: { userId: 'u_not_owner' } }),
      (error) => error.code === 'integration/owner-required' && error.status === 403,
    );

    assert.equal(fx.providerState.ciCalls, 0);
    assert.equal(fx.providerState.gateCalls, 0);
    assert.equal(fx.targetRef(), before);
    assert.equal(fx.integration.mergeTrainStatus({ actor: ACTOR }).queueDigest, digest);
    for (const [index, item] of fx.created.entries()) {
      assert.equal(fx.harness.runtime.getRun(item.runId).events.length, eventsBefore[index]);
      assert.equal(fx.harness.runtime.getRun(item.runId).status, 'ready_for_integration');
    }
  } finally { fx.cleanup(); }
});

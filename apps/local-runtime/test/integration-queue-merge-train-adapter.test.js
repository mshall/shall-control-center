// Integration queue <-> Local Merge Train adapter — real temp-git tests with
// the real pure integration queue state machine. Every repository is a
// throwaway `git init` under os.tmpdir() with synthetic files only. No network,
// remote, GitHub API, credentials, provider or same-checkout writes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createLocalCIEvidence,
  createLocalCIPolicy,
} from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import {
  createIntegrationQueueState,
  openIntegrationQueue,
  enqueueCandidate,
  acquireWriterLease,
  getIntegrationQueue,
  getIntegrationCandidate,
  integrationQueueDigest,
  requeueCandidate,
  IntegrationQueueError,
} from '../../../packages/shall-product/src/integrationQueue.js';
import {
  INTEGRATION_QUEUE_MERGE_TRAIN_OUTCOME_SCHEMA,
  IntegrationQueueMergeTrainAdapterError,
  assertQueueWriterAuthority,
  integrationQueueStateFromSnapshot,
  prepareIntegrationQueueMergeTrainInput,
  planIntegrationQueueMergeTrain,
  mapLocalMergeTrainResultToQueueOutcome,
  applyIntegrationQueueMergeTrainOutcome,
  runIntegrationQueueMergeTrain,
} from '../src/integrationQueueMergeTrainAdapter.js';
import { runLocalMergeTrain } from '../src/localMergeTrainGit.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const sha256 = (text) => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
const NOW = '2026-12-25T12:10:00.000Z';
const STARTED_AT = '2026-12-25T12:09:00.000Z';
const ENDED_AT = '2026-12-25T12:09:30.000Z';
const REVIEW_AT = '2026-12-25T12:00:00.000Z';
const ISSUED_AT = '2026-12-25T12:00:00.000Z';
const EXPIRES_AT = '2026-12-25T13:00:00.000Z';
const COMMIT_DATE = '2026-12-25T12:00:00.000Z';
const LEASE_MS = 60 * 60 * 1000;
const POLICY_ID = 'integration-queue-merge-train-test-policy';
const SUITE_ID = 'suite:local-ci';
const RUNTIME = Object.freeze({ node: 'v24.15.0', npm: '11.6.0' });
const TOOLCHAIN = Object.freeze({ git: '2.54.0' });
const CONFIG = Object.freeze({ 'node:test': sha256('node --test config'), 'package.json': sha256('package.json') });
const LOCK = Object.freeze({ 'package-lock.json': sha256('lock-v1') });
const ARTIFACTS = Object.freeze({ 'test-results.json': sha256('results-v1') });
const LOG_DIGEST = sha256('log-v1');
const REPO = 'github.com/acme/widget';
const BRANCH = 'main';
const TARGET = Object.freeze({ repository: REPO, targetBranch: BRANCH });
const WRITER = 'merge-train-writer';

const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Merge Train Adapter Test',
  GIT_AUTHOR_EMAIL: 'merge-train-adapter@example.invalid',
  GIT_COMMITTER_NAME: 'Merge Train Adapter Test',
  GIT_COMMITTER_EMAIL: 'merge-train-adapter@example.invalid',
  GIT_AUTHOR_DATE: COMMIT_DATE,
  GIT_COMMITTER_DATE: COMMIT_DATE,
});

function gitRaw(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function git(dir, args) {
  return gitRaw(dir, args).trim();
}

function gitCommit(dir, message) {
  git(dir, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', message]);
}

function initRepo(label) {
  const dir = mkdtempSync(join(tmpdir(), `shall-iq-train-${label}-`));
  git(dir, ['init', '--quiet', '--initial-branch=main']);
  writeFileSync(join(dir, 'README.md'), '# integration queue merge train fixture\n');
  writeFileSync(join(dir, 'feature.mjs'), 'export const value = 1;\n');
  writeFileSync(join(dir, 'shared.txt'), 'alpha\nbeta\ngamma\n');
  git(dir, ['add', '-A']);
  gitCommit(dir, 'base');
  return { dir, baseSha: git(dir, ['rev-parse', 'HEAD']), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function candidateFile(id) {
  return `${id}.txt`;
}

function addCandidateCommit(repo, id, { files, message } = {}) {
  const branch = `feat/${id}`;
  git(repo.dir, ['checkout', '--quiet', '-b', branch, repo.baseSha]);
  for (const [name, content] of Object.entries(files ?? { [candidateFile(id)]: `candidate ${id}\n` })) {
    writeFileSync(join(repo.dir, name), content);
  }
  git(repo.dir, ['add', '-A']);
  gitCommit(repo.dir, message ?? `candidate ${id}`);
  const sha = git(repo.dir, ['rev-parse', 'HEAD']);
  git(repo.dir, ['checkout', '--quiet', 'main']);
  return sha;
}

function treeOf(repo, sha) {
  return git(repo.dir, ['rev-parse', `${sha}^{tree}`]);
}

function worktreeCount(dir) {
  return git(dir, ['worktree', 'list', '--porcelain']).split('\n').filter((line) => line.startsWith('worktree ')).length;
}

function assertWorktreesClean(repo) {
  assert.equal(worktreeCount(repo.dir), 1, 'no leftover disposable worktrees');
  assert.equal(git(repo.dir, ['status', '--porcelain']), '', 'owner worktree clean');
  assert.equal(
    git(repo.dir, ['rev-parse', 'HEAD']),
    git(repo.dir, ['rev-parse', 'main']),
    'checked-out worktree HEAD follows the target ref',
  );
}

// ---------------------------------------------------------------------------
// Real integration queue fixture (pure state machine, no simulated internals)
// ---------------------------------------------------------------------------

function buildQueue(repo, candidateIds, { withLease = true, leaseMs = LEASE_MS, now = NOW } = {}) {
  let state = createIntegrationQueueState();
  state = openIntegrationQueue(state, { ...TARGET, now }).state;
  for (const id of candidateIds) {
    const sha = repo.candidates[id];
    state = enqueueCandidate(state, {
      ...TARGET,
      now,
      candidateId: id,
      candidateSha: sha,
      baseSha: repo.baseSha,
      changedFiles: [candidateFile(id)],
      resourceKeys: [],
      author: { id: `owner-${id}`, name: `Owner ${id}` },
      title: `candidate ${id}`,
    }).state;
  }
  if (!withLease) return { state, writerId: WRITER, token: null };
  const lease = acquireWriterLease(state, {
    ...TARGET, writerId: WRITER, now, leaseMs,
  });
  return { state: lease.state, writerId: WRITER, token: lease.ownershipToken };
}

/**
 * Owner admission facts: every fact is explicit here. Nothing is derived or
 * invented by the adapter. `overrides[id]` can remove a field (undefined) or
 * replace any admission claim.
 */
function admissionFor(repo, overrides = {}) {
  return ({ candidate }) => {
    const override = overrides[candidate.id] ?? {};
    return {
      branch: `feat/${candidate.id}`,
      treeHash: treeOf(repo, candidate.candidateSha),
      priority: 10,
      risk: 0.2,
      estimatedCiDurationMs: 1000,
      dependencies: [],
      requiredEvidence: ['unit'],
      satisfiedEvidence: ['unit'],
      reviewed: true,
      eligible: true,
      gateDecision: { decision: 'pass' },
      ...override,
    };
  };
}

// ---------------------------------------------------------------------------
// Synthetic w781 gate / CI fixtures (same shape as the w788 real-git tests)
// ---------------------------------------------------------------------------

function makePolicy() {
  return createLocalCIPolicy({
    policyId: POLICY_ID,
    version: 1,
    requiredTests: ['unit'],
    requiredSecurityChecks: ['secret-scan'],
    requiredArchitectureChecks: ['arch-smoke'],
    requiredArchitectures: ['arm64', 'x86_64'],
    freshness: { maxEvidenceAgeMs: 60 * 60 * 1000, maxFutureSkewMs: 60_000 },
    review: { minimumApprovals: 1, requiredReviewers: ['reviewer-1'], requiredRoles: ['reviewer'] },
    ownership: { allowedStatuses: ['active'] },
    mergeAuthorization: { authorizedActors: ['merger-1'], authorizedRoles: ['maintainer'] },
    requiredRuntimeVersions: { node: RUNTIME.node },
  });
}

function passingChecks() {
  return [
    { id: 'unit', category: 'test', status: 'pass', mandatory: true },
    { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
    { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
  ];
}

function passingResult(detail = 'synthetic CI passed') {
  return {
    status: 'pass',
    architectures: { arm64: { checks: passingChecks() }, x86_64: { checks: passingChecks() } },
    artifacts: { ...ARTIFACTS },
    logDigest: LOG_DIGEST,
    detail,
  };
}

function failingResult(detail = 'synthetic unit failure') {
  const checks = passingChecks().map((check) => (check.id === 'unit' ? { ...check, status: 'fail' } : check));
  return {
    status: 'fail',
    architectures: { arm64: { checks }, x86_64: { checks } },
    detail,
  };
}

/**
 * Owner-supplied gateInputFor: w781 evidence + reviews/ownership/merge
 * authorization bound to the EXACT composed train commit/tree/base/trainId.
 */
function makeGateInputFor(policy, { evidenceOverride, transform } = {}) {
  const calls = [];
  const gateInputFor = (ctx) => {
    calls.push(ctx);
    const evidenceSet = policy.requiredArchitectures.map((arch) => {
      const checks = ctx.ciResult?.architectures?.[arch]?.checks ?? passingChecks();
      const base = {
        evidenceId: `ev-${arch}-${ctx.trainId.slice(-8)}-${ctx.ciAttempt}`,
        repoId: ctx.repoId,
        branch: ctx.branch,
        commitSha: ctx.commitSha,
        treeHash: ctx.treeHash,
        baseSha: ctx.baseSha,
        candidateId: ctx.trainId,
        mergeTrainId: ctx.trainId,
        deviceId: `device-${arch}`,
        os: arch === 'arm64' ? 'darwin' : 'linux',
        architecture: arch,
        runtimeVersions: { ...RUNTIME },
        toolchainVersions: { ...TOOLCHAIN },
        lockfileHashes: { ...LOCK },
        configHashes: { ...CONFIG },
        suiteId: SUITE_ID,
        startedAt: STARTED_AT,
        endedAt: ENDED_AT,
        checks,
        artifactHashes: { ...ARTIFACTS },
        logDigest: LOG_DIGEST,
        policyId: policy.policyId,
        policyVersion: policy.version,
      };
      const override = evidenceOverride ? evidenceOverride(ctx, arch) : {};
      return createLocalCIEvidence({ ...base, ...override, checks: override.checks ?? checks });
    });
    const input = {
      evidenceSet,
      candidate: {
        configHashes: { ...CONFIG },
        lockfileHashes: { ...LOCK },
        runtimeVersions: { ...RUNTIME },
        toolchainVersions: { ...TOOLCHAIN },
        taskId: 'task-train',
      },
      requirements: {
        reviews: [{
          id: `review-${ctx.trainId}`,
          reviewerId: 'reviewer-1',
          role: 'reviewer',
          state: 'approved',
          commitSha: ctx.commitSha,
          at: REVIEW_AT,
        }],
        ownership: { ownerId: 'owner-train', taskId: 'task-train', branch: ctx.branch, status: 'active' },
        authorization: {
          authorizationId: `auth-${ctx.trainId}`,
          actorId: 'merger-1',
          role: 'maintainer',
          commitSha: ctx.commitSha,
          baseSha: ctx.baseSha,
          policyId: policy.policyId,
          policyVersion: policy.version,
          issuedAt: ISSUED_AT,
          expiresAt: EXPIRES_AT,
        },
      },
    };
    return transform ? transform(input, ctx) : input;
  };
  return { gateInputFor, calls };
}

async function runAdapter({
  repo, queue, admission, policy = makePolicy(), ciRunner = () => passingResult(),
  gateInputFor, config = { maxTrainSize: 4 }, now = NOW, writerId = queue.writerId, token = queue.token,
  ...options
} = {}) {
  const gate = gateInputFor
    ? { gateInputFor, calls: [] }
    : makeGateInputFor(policy);
  const result = await runIntegrationQueueMergeTrain({
    queueState: queue.state,
    ...TARGET,
    admission,
    repoRoot: repo.dir,
    policy,
    ciRunner,
    gateInputFor: gate.gateInputFor,
    now,
    writerId,
    token,
    commitDate: COMMIT_DATE,
    config,
    ...options,
  });
  return { ...result, gateCalls: gate.calls, policy };
}

function assertAdapterError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(
      error instanceof IntegrationQueueMergeTrainAdapterError || error instanceof IntegrationQueueError,
      `expected an adapter/queue error, got ${error}`,
    );
    assert.equal(error.code, code);
    return true;
  });
}

async function assertAdapterRejects(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.ok(
      error instanceof IntegrationQueueMergeTrainAdapterError || error instanceof IntegrationQueueError,
      `expected an adapter/queue error, got ${error}`,
    );
    assert.equal(error.code, code);
    return true;
  });
}

function candidateOutcome(outcome, candidateId) {
  const entry = outcome.candidates.find((candidate) => candidate.candidateId === candidateId);
  assert.ok(entry, `outcome has candidate ${candidateId}`);
  return entry;
}

// ---------------------------------------------------------------------------
// 1. Eligible queue candidates -> one validated train -> queue integrated
// ---------------------------------------------------------------------------

test('adapter: eligible queue candidates compose and merge once through the real train, then the real queue records integrated', async (t) => {
  const repo = initRepo('happy');
  t.after(repo.cleanup);
  repo.candidates = {
    A: addCandidateCommit(repo, 'A', { files: { 'A.txt': 'alpha\n' }, message: 'candidate A' }),
    B: addCandidateCommit(repo, 'B', { files: { 'B.txt': 'beta\n' }, message: 'candidate B' }),
    C: addCandidateCommit(repo, 'C', { files: { 'C.txt': 'gamma\n' }, message: 'candidate C' }),
  };
  const queue = buildQueue(repo, ['A', 'B', 'C']);
  const digestBefore = integrationQueueDigest(queue.state);
  let ciCalls = 0;
  let ciTicket = null;
  const policy = makePolicy();
  const gate = makeGateInputFor(policy);
  const result = await runIntegrationQueueMergeTrain({
    queueState: queue.state,
    ...TARGET,
    repoRoot: repo.dir,
    admission: admissionFor(repo, { A: { priority: 30 }, B: { priority: 20 }, C: { priority: 10 } }),
    policy,
    ciRunner: (ctx) => {
      ciCalls += 1;
      ciTicket = ctx;
      return passingResult();
    },
    gateInputFor: gate.gateInputFor,
    now: NOW,
    writerId: queue.writerId,
    token: queue.token,
    commitDate: COMMIT_DATE,
    config: { maxTrainSize: 4 },
  });

  assert.equal(result.schema, 'shall.integrationQueueMergeTrain.adapter.v1');
  assert.deepEqual(result.result.mergedCandidates, ['A', 'B', 'C']);
  assert.deepEqual(result.result.isolatedCandidates, []);
  assert.equal(result.result.rounds, 1);
  assert.equal(result.result.ciRuns, 1);
  assert.equal(ciCalls, 1, 'one real CI run for the whole composed train');
  assert.equal(gate.calls.length, 1);
  assert.equal(ciTicket.entries.length, 3);

  const queued = getIntegrationQueue(result.state, TARGET);
  assert.equal(integrationQueueDigest(result.state), result.application.queueDigestAfter);
  assert.notEqual(result.application.queueDigestAfter, digestBefore);
  assert.equal(result.outcome.schema, INTEGRATION_QUEUE_MERGE_TRAIN_OUTCOME_SCHEMA);
  assert.equal(result.outcome.queueDigestBefore, digestBefore);

  // Real git moved exactly once as one validated fast-forward train.
  assert.equal(queued.baseSha, result.result.tipShaAfter);
  assert.equal(queued.baseSha, git(repo.dir, ['rev-parse', 'main']));
  assert.equal(git(repo.dir, ['rev-list', '--merges', `${repo.baseSha}..main`]), '');
  assert.equal(readFileSync(join(repo.dir, 'A.txt'), 'utf8'), 'alpha\n');
  assert.equal(readFileSync(join(repo.dir, 'B.txt'), 'utf8'), 'beta\n');
  assert.equal(readFileSync(join(repo.dir, 'C.txt'), 'utf8'), 'gamma\n');
  assert.equal(git(repo.dir, ['merge-base', '--is-ancestor', repo.baseSha, 'main']), '');
  assert.equal(git(repo.dir, ['rev-parse', 'feat/A']), repo.candidates.A, 'source branch untouched');
  assert.equal(git(repo.dir, ['rev-parse', 'feat/B']), repo.candidates.B);
  assert.equal(git(repo.dir, ['rev-parse', 'feat/C']), repo.candidates.C);
  assertWorktreesClean(repo);

  const attempt = result.result.attempts[0];
  const applied = attempt.appliedEntries;
  for (const candidateId of ['A', 'B', 'C']) {
    const mapped = candidateOutcome(result.outcome, candidateId);
    assert.equal(mapped.disposition, 'merged');
    assert.equal(mapped.queueStatusAfter, 'integrated');
    const record = queued.candidates[candidateId];
    assert.equal(record.status, 'integrated');
    assert.equal(record.validation.status, 'passed');
    assert.equal(record.integrated.integratedSha, applied.find((entry) => entry.candidateId === candidateId).appliedCommitSha);
    assert.equal(record.integrated.baseSha, mapped.expectedBaseSha);
    assert.deepEqual(
      record.integrated.checks.map((check) => check.name),
      ['merge-train:ci', 'merge-train:local-ci-gate'],
    );
    assert.ok(record.integrated.checks.every((check) => check.passed === true));
    assert.match(record.integrated.checks[1].message, new RegExp(attempt.gateBindingDigest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(record.integrated.attempt, 1);
  }
  assert.equal(queued.candidates.A.candidateSha, repo.candidates.A, 'first entry was already based on the queue base -> no queue rebase rewrite');
  assert.equal(queued.candidates.B.candidateSha, applied[1].appliedCommitSha, 'queue reused its existing rebase transition for entries after the first');
  assert.equal(queued.candidates.C.candidateSha, applied[2].appliedCommitSha);

  // Every queue change was an exported transition; no base drift needed here.
  assert.deepEqual(result.application.baseTransitions, []);
  assert.deepEqual(result.application.applied.map((entry) => [entry.candidateId, entry.action]), [
    ['A', 'integrated'], ['B', 'integrated'], ['C', 'integrated'],
  ]);
  assert.equal(queued.writerLease.token, queue.token);
  assert.equal(queued.writerLease.candidateId, null);

  // The gate callback only ever saw the composed train commit, never a source commit.
  assert.equal(gate.calls[0].commitSha, attempt.commitSha);
  assert.equal(gate.calls[0].commitSha, result.result.tipShaAfter);
  assert.equal(gate.calls[0].trainId, attempt.trainId);
  assert.equal(gate.calls[0].entryCandidateIds.length, 3);
  assert.equal(attempt.gateDecision.decision, 'pass');
  assert.equal(attempt.gateDecision.binding.commitSha, result.result.tipShaAfter);
});

// ---------------------------------------------------------------------------
// 2. CI failure isolated with evidence; unrelated candidates still merge
// ---------------------------------------------------------------------------

test('adapter: a CI-failing candidate is isolated to queue conflict with evidence while unaffected candidates merge', async (t) => {
  const repo = initRepo('ci-fail');
  t.after(repo.cleanup);
  repo.candidates = {
    A: addCandidateCommit(repo, 'A'),
    B: addCandidateCommit(repo, 'B'),
    C: addCandidateCommit(repo, 'C'),
  };
  const evidenceDir = mkdtempSync(join(tmpdir(), 'shall-iq-train-evidence-'));
  t.after(() => rmSync(evidenceDir, { recursive: true, force: true }));
  const queue = buildQueue(repo, ['A', 'B', 'C']);
  let ciCalls = 0;
  const run = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo, { A: { priority: 30 }, B: { priority: 20 }, C: { priority: 10 } }),
    ciRunner: (ctx) => {
      ciCalls += 1;
      return ctx.entryCandidateIds.includes('B') ? failingResult('unit suite fails only with B') : passingResult();
    },
    evidenceDir,
  });
  const { result, outcome, state } = run;

  assert.deepEqual(result.mergedCandidates, ['A', 'C']);
  assert.deepEqual(result.isolatedCandidates, ['B']);
  assert.equal(result.ciRuns, 6);
  assert.equal(ciCalls, 6);
  assert.equal(outcome.train.attempts.length, 6);

  const queued = getIntegrationQueue(state, TARGET);
  assert.equal(queued.baseSha, result.tipShaAfter);
  assert.equal(queued.baseSha, git(repo.dir, ['rev-parse', 'main']));
  assert.equal(queued.candidates.A.status, 'integrated');
  assert.equal(queued.candidates.C.status, 'integrated');
  assert.equal(queued.candidates.B.status, 'conflict');

  const b = queued.candidates.B;
  assert.equal(b.integrated, null);
  assert.equal(b.conflict.code, 'combined_check_failed');
  assert.equal(b.conflict.resolution.status, 'blocked_awaiting_owner');
  assert.equal(b.validation.status, 'failed');
  assert.equal(b.validation.stage, 'combined_checks');
  assert.equal(b.validation.checks[0].name, 'merge-train:ci');
  assert.equal(b.validation.checks[0].passed, false);
  assert.equal(b.conflict.diagnostics[0].trainId, result.isolated[0].trainId);
  assert.equal(b.conflict.diagnostics[0].reason, 'ci_failed');
  assert.equal(b.conflict.diagnostics[0].ciResult.status, 'fail');
  assert.equal(b.conflict.diagnostics[0].ciResult.detail, 'unit suite fails only with B');
  assert.ok(b.conflict.diagnostics[0].ciAttempts.length >= 1);

  const mapped = candidateOutcome(outcome, 'B');
  assert.equal(mapped.disposition, 'isolated');
  assert.equal(mapped.isolationReason, 'ci_failed');
  assert.equal(mapped.queueTransition, 'conflict_checks');
  assert.equal(mapped.queueStatusAfter, 'conflict');
  assert.equal(mapped.ciResult.status, 'fail');
  assert.equal(mapped.ciResult.detail, 'unit suite fails only with B');
  assert.equal(mapped.gateDecision, null, 'failed CI never reached the w781 gate');
  assert.equal(outcome.mergedCandidates.includes('B'), false);

  // Failing change never reached main; source branch commit is intact.
  assert.equal(existsSync(join(repo.dir, 'B.txt')), false);
  assert.equal(git(repo.dir, ['rev-parse', 'feat/B']), repo.candidates.B);
  assert.equal(readFileSync(join(repo.dir, 'A.txt'), 'utf8'), 'candidate A\n');
  assert.equal(readFileSync(join(repo.dir, 'C.txt'), 'utf8'), 'candidate C\n');
  assertWorktreesClean(repo);

  // The full failed-train evidence is in the outcome AND on disk via the engine.
  assert.ok(outcome.train.attempts.some((attempt) => attempt.outcome === 'failed' && attempt.entryCandidateIds.includes('B')));
  assert.ok(outcome.train.attempts.some((attempt) => attempt.outcome === 'failed'
    && attempt.entryCandidateIds.length === 3 && attempt.stage === 'ci'));
  const files = readdirSync(evidenceDir).filter((name) => /^round-\d{3}-.*\.json$/.test(name));
  assert.equal(files.length, 6);
  assert.ok(existsSync(join(evidenceDir, 'summary.json')));
  const summary = JSON.parse(readFileSync(join(evidenceDir, 'summary.json'), 'utf8'));
  assert.deepEqual(summary.isolatedCandidates, ['B']);
  assert.deepEqual(summary.mergedCandidates, ['A', 'C']);
});

// ---------------------------------------------------------------------------
// 3. Conflicting edits are isolated; compatible candidate merges
// ---------------------------------------------------------------------------

test('adapter: conflicting edits are isolated to a queue conflict diagnostic; compatible candidates still merge', async (t) => {
  const repo = initRepo('conflict');
  t.after(repo.cleanup);
  repo.candidates = {
    A: addCandidateCommit(repo, 'A', { files: { 'shared.txt': 'alpha-A\nbeta\ngamma\n' }, message: 'A edits line 1' }),
    B: addCandidateCommit(repo, 'B', { files: { 'shared.txt': 'alpha-B\nbeta\ngamma\n' }, message: 'B edits line 1' }),
    C: addCandidateCommit(repo, 'C', { files: { 'C.txt': 'compatible C\n' }, message: 'C adds its own file' }),
  };
  const queue = buildQueue(repo, ['A', 'B', 'C']);
  const run = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo, { A: { priority: 30 }, B: { priority: 20 }, C: { priority: 10 } }),
  });
  const { result, outcome, state } = run;

  assert.deepEqual(result.mergedCandidates, ['A', 'C']);
  assert.deepEqual(result.isolatedCandidates, ['B']);
  const isolated = result.isolated[0];
  assert.equal(isolated.reason, 'conflict');
  assert.equal(isolated.stage, 'compose');
  assert.deepEqual(isolated.conflict.files, ['shared.txt']);
  assert.equal(isolated.attempt.ciAttempts.length, 0, 'conflict attempts never reach CI or the gate');

  const queued = getIntegrationQueue(state, TARGET);
  assert.equal(queued.baseSha, result.tipShaAfter);
  assert.equal(queued.candidates.A.status, 'integrated');
  assert.equal(queued.candidates.C.status, 'integrated');
  assert.equal(queued.candidates.B.status, 'conflict');
  assert.equal(queued.candidates.B.conflict.code, 'rebase_conflict');
  assert.ok(queued.candidates.B.conflict.conflicts.some((item) => item.path === 'shared.txt'));
  assert.equal(queued.candidates.B.conflict.resolution.status, 'blocked_awaiting_owner');
  assert.equal(queued.candidates.B.conflict.resolution.choices.length, 3);
  assert.equal(queued.candidates.B.validation.stage, 'rebase');
  assert.equal(queued.candidates.B.validation.status, 'failed');
  assert.match(queued.candidates.B.conflict.conflicts[0].message, /merge train .* round .* confl/i);

  const mapped = candidateOutcome(outcome, 'B');
  assert.equal(mapped.disposition, 'isolated');
  assert.equal(mapped.queueTransition, 'conflict_compose');
  assert.equal(mapped.queueStatusAfter, 'conflict');
  assert.deepEqual(mapped.conflict.files, ['shared.txt']);
  assert.equal(outcome.train.attempts.filter((attempt) => attempt.outcome === 'failed'
    && attempt.entryCandidateIds.length === 3).length, 1);
  assert.ok(outcome.train.attempts.filter((attempt) => attempt.outcome === 'failed')
    .every((attempt) => attempt.ciAttempts.length === 0));

  // Compatible candidates merged; conflicting B change did not.
  assert.equal(readFileSync(join(repo.dir, 'shared.txt'), 'utf8'), 'alpha-A\nbeta\ngamma\n');
  assert.equal(readFileSync(join(repo.dir, 'C.txt'), 'utf8'), 'compatible C\n');
  assert.equal(existsSync(join(repo.dir, 'B.txt')), false);
  assert.equal(git(repo.dir, ['rev-parse', 'feat/B']), repo.candidates.B);
  assert.equal(git(repo.dir, ['rev-list', '--merges', `${repo.baseSha}..main`]), '');
  assertWorktreesClean(repo);
});

// ---------------------------------------------------------------------------
// 4. Target moves during validation -> engine replans -> queue base aligns
// ---------------------------------------------------------------------------

test('adapter: a target that moves during validation is replanned by the engine; the queue base is aligned to the real observed tip', async (t) => {
  const repo = initRepo('target-moved');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  let moved = false;
  let racedTip = null;
  let ciCalls = 0;
  const ciRunner = () => {
    ciCalls += 1;
    if (!moved) {
      moved = true;
      writeFileSync(join(repo.dir, 'owner-race-ci.txt'), 'owner race during CI\n');
      git(repo.dir, ['add', 'owner-race-ci.txt']);
      gitCommit(repo.dir, 'owner advances main during CI');
      racedTip = git(repo.dir, ['rev-parse', 'HEAD']);
    }
    return passingResult();
  };

  const run = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo),
    ciRunner,
  });
  const { result, outcome, application, state } = run;

  assert.equal(ciCalls, 2);
  assert.equal(result.rounds, 2);
  assert.deepEqual(result.mergedCandidates, ['A']);
  const [stale, fresh] = result.attempts;
  assert.equal(stale.outcome, 'stale_target');
  assert.ok(stale.gateDecision.findingCodes.includes('target/base_moved'));
  assert.equal(fresh.outcome, 'merged');
  assert.equal(fresh.baseSha, racedTip);
  assert.equal(result.tipShaAfter, fresh.mergedSha);
  assert.equal(result.tipShaAfter, git(repo.dir, ['rev-parse', 'main']));
  assert.equal(git(repo.dir, ['rev-parse', 'main~1']), racedTip);
  assert.equal(readFileSync(join(repo.dir, 'owner-race-ci.txt'), 'utf8'), 'owner race during CI\n');
  assert.equal(readFileSync(join(repo.dir, 'A.txt'), 'utf8'), 'candidate A\n');
  assertWorktreesClean(repo);

  const queued = getIntegrationQueue(state, TARGET);
  assert.equal(queued.baseSha, result.tipShaAfter);
  assert.ok(queued.baseHistory.includes(repo.baseSha));
  assert.ok(queued.baseHistory.includes(racedTip));
  assert.equal(queued.candidates.A.status, 'integrated');
  assert.equal(queued.candidates.A.integrated.integratedSha, fresh.mergedSha);
  assert.equal(queued.candidates.A.candidateSha, fresh.mergedSha, 'A was rebased onto the new base through the queue transition');
  assert.equal(outcome.train.attempts[0].outcome, 'stale_target');
  assert.ok(application.baseTransitions.some((transition) => transition.to === racedTip));
  assert.ok(application.baseTransitions.some((transition) => transition.from === repo.baseSha && transition.to === racedTip));
  assert.equal(application.applied[0].action, 'integrated');
  assert.equal(outcome.candidates.filter((candidate) => candidate.disposition === 'merged').length, 1);
});

// ---------------------------------------------------------------------------
// 5. Missing / stale gate evidence and unauthorised callback are rejected
// ---------------------------------------------------------------------------

test('adapter: missing gate evidence is rejected by the real w781 gate and mapped to a queue conflict with no ref movement', async (t) => {
  const repo = initRepo('missing-evidence');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  const run = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo),
    gateInputFor: () => ({ evidenceSet: [] }),
  });
  const { result, outcome, state } = run;

  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['A']);
  const isolated = result.isolated[0];
  assert.equal(isolated.reason, 'gate_rejected');
  assert.equal(isolated.stage, 'gate');
  assert.ok(isolated.gateDecision.findingCodes.includes('evidence/missing'));
  assert.equal(isolated.ciResult.status, 'pass');
  assert.equal(isolated.gateDecision.decision, 'reject');
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha);
  assert.equal(existsSync(join(repo.dir, 'A.txt')), false);
  assertWorktreesClean(repo);

  const queued = getIntegrationQueue(state, TARGET);
  assert.equal(queued.baseSha, repo.baseSha);
  assert.equal(queued.candidates.A.status, 'conflict');
  assert.equal(queued.candidates.A.conflict.code, 'local_ci_merge_gate_rejected');
  assert.ok(queued.candidates.A.conflict.mergeGate.findingCodes.includes('evidence/missing'));
  assert.equal(queued.candidates.A.conflict.mergeGate.allowed, false);
  assert.equal(queued.candidates.A.validation.stage, 'local_ci_merge_gate');
  assert.equal(queued.candidates.A.validation.status, 'failed');
  assert.equal(queued.candidates.A.integrated, null);
  const mapped = candidateOutcome(outcome, 'A');
  assert.equal(mapped.queueTransition, 'conflict_gate');
  assert.equal(mapped.queueStatusAfter, 'conflict');
  assert.deepEqual(mapped.evidenceSet, []);
  assert.ok(mapped.findingCodes.includes('evidence/missing'));
  assert.equal(outcome.mergedCandidates.length, 0);
});

test('adapter: evidence bound to the source commit (not the composed train commit) is rejected with the rejected evidence preserved', async (t) => {
  const repo = initRepo('stale-evidence');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  const policy = makePolicy();
  const gate = makeGateInputFor(policy, {
    evidenceOverride: (ctx) => ({
      commitSha: ctx.entries[0].sourceCommitSha,
      treeHash: ctx.entries[0].sourceTreeHash,
    }),
  });
  const run = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo),
    policy,
    gateInputFor: gate.gateInputFor,
  });
  const { result, outcome, state } = run;

  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['A']);
  const isolated = result.isolated[0];
  assert.equal(isolated.reason, 'gate_rejected');
  assert.ok(isolated.gateDecision.findingCodes.includes('evidence/commit_mismatch'));
  assert.equal(isolated.evidenceSet.length, 2, 'the rejected evidence records remain on the isolation evidence');
  assert.notEqual(gate.calls[0].commitSha, repo.candidates.A, 'gate saw the composed train commit, not the source commit');
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha);
  const queued = getIntegrationQueue(state, TARGET);
  assert.equal(queued.candidates.A.status, 'conflict');
  assert.equal(queued.candidates.A.conflict.code, 'local_ci_merge_gate_rejected');
  assert.ok(queued.candidates.A.conflict.mergeGate.findingCodes.includes('evidence/commit_mismatch'));
  assert.equal(candidateOutcome(outcome, 'A').evidenceSet.length, 2);
  assert.ok(outcome.train.attempts[0].evidenceSet.length === 2);
});

test('adapter: an owner callback that supplies an unauthorised merger actor is rejected by the w781 gate (no override, no merge)', async (t) => {
  const repo = initRepo('unauthorized-actor');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  const policy = makePolicy();
  const gate = makeGateInputFor(policy, {
    transform: (input) => ({
      ...input,
      requirements: {
        ...input.requirements,
        authorization: { ...input.requirements.authorization, actorId: 'not-authorized', role: 'viewer' },
      },
    }),
  });
  const run = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo),
    policy,
    gateInputFor: gate.gateInputFor,
  });
  const { result, state } = run;

  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['A']);
  assert.equal(result.isolated[0].reason, 'gate_rejected');
  assert.ok(result.isolated[0].gateDecision.findingCodes.includes('authorization/unauthorized'));
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha);
  const queued = getIntegrationQueue(state, TARGET);
  assert.equal(queued.candidates.A.status, 'conflict');
  assert.equal(queued.candidates.A.integrated, null);
  assert.ok(queued.candidates.A.conflict.mergeGate.findingCodes.includes('authorization/unauthorized'));
});

// ---------------------------------------------------------------------------
// 6. Deferred dependencies / ineligible candidates stay queued with reasons
// ---------------------------------------------------------------------------

test('adapter: a deferred dependency and a not-reviewed candidate stay queued with reasons while an unrelated candidate merges', async (t) => {
  const repo = initRepo('deferred');
  t.after(repo.cleanup);
  repo.candidates = {
    A: addCandidateCommit(repo, 'A'),
    D: addCandidateCommit(repo, 'D'),
    N: addCandidateCommit(repo, 'N'),
  };
  const queue = buildQueue(repo, ['A', 'D', 'N']);
  let ciCalls = 0;
  const run = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo, {
      A: { priority: 20 },
      D: { priority: 50, dependencies: ['missing-candidate'] },
      N: { priority: 60, reviewed: false },
    }),
    ciRunner: (ctx) => { ciCalls += 1; assert.ok(!ctx.entryCandidateIds.includes('D')); assert.ok(!ctx.entryCandidateIds.includes('N')); return passingResult(); },
  });
  const { result, outcome, state } = run;

  assert.deepEqual(result.mergedCandidates, ['A']);
  assert.equal(ciCalls, 1);
  const deferredD = result.deferred.find((entry) => entry.candidateId === 'D');
  assert.ok(deferredD, 'D remained deferred in the final plan');
  assert.ok(deferredD.reasons.some((reason) => reason.code === 'dependency_unmet'
    && reason.details.unmet.includes('missing-candidate')));
  const deferredN = result.deferred.find((entry) => entry.candidateId === 'N');
  assert.ok(deferredN.reasons.some((reason) => reason.code === 'not_reviewed'));

  const queued = getIntegrationQueue(state, TARGET);
  assert.equal(queued.baseSha, result.tipShaAfter);
  assert.equal(queued.candidates.A.status, 'integrated');
  assert.equal(queued.candidates.D.status, 'queued');
  assert.equal(queued.candidates.N.status, 'queued');
  assert.equal(queued.candidates.D.needsRebase, true, 'queue base drift after A merged marks D as needing rebase');
  assert.equal(queued.candidates.D.lastRequeueReason, 'base-drift');
  assert.equal(queued.candidates.N.needsRebase, true);
  assert.equal(existsSync(join(repo.dir, 'D.txt')), false);
  assert.equal(existsSync(join(repo.dir, 'N.txt')), false);

  const mappedD = candidateOutcome(outcome, 'D');
  assert.equal(mappedD.disposition, 'deferred');
  assert.equal(mappedD.queueStatusAfter, 'queued');
  assert.ok(mappedD.reasons.some((reason) => reason.code === 'dependency_unmet'));
  const mappedN = candidateOutcome(outcome, 'N');
  assert.equal(mappedN.disposition, 'deferred');
  assert.ok(mappedN.reasons.some((reason) => reason.code === 'not_reviewed'));
  assert.equal(outcome.mergedCandidates.includes('D'), false);
  assert.equal(outcome.mergedCandidates.includes('N'), false);
  assertWorktreesClean(repo);
});

test('adapter: admission facts are passed through, never invented — missing admission defers with no train and no state change', async (t) => {
  const repo = initRepo('no-admission');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  const digestBefore = integrationQueueDigest(queue.state);
  let ciCalls = 0;
  let gateCalls = 0;

  // Missing admission entirely: the adapter must not guess reviewed/eligible.
  const noAdmission = await runAdapter({
    repo,
    queue,
    admission: () => null,
    ciRunner: () => { ciCalls += 1; return passingResult(); },
    gateInputFor: () => { gateCalls += 1; return { evidenceSet: [] }; },
  });
  assert.equal(ciCalls, 0);
  assert.equal(gateCalls, 0);
  assert.deepEqual(noAdmission.result.mergedCandidates, []);
  assert.deepEqual(noAdmission.result.attempts, []);
  assert.equal(candidateOutcome(noAdmission.outcome, 'A').disposition, 'deferred');
  assert.equal(candidateOutcome(noAdmission.outcome, 'A').reasons[0].code, 'admission_missing');
  assert.equal(integrationQueueDigest(noAdmission.state), digestBefore, 'no train -> no queue state change');
  assert.equal(noAdmission.application.applied.length, 0);

  // Partial admission: only branch + treeHash. Planner must defer, not admit.
  const partialFacts = {
    branch: 'feat/A',
    treeHash: treeOf(repo, repo.candidates.A),
  };
  const prepared = await prepareIntegrationQueueMergeTrainInput({
    queueState: queue.state, ...TARGET, admission: { A: partialFacts },
  });
  assert.equal(prepared.candidates.length, 1);
  assert.equal(prepared.candidates[0].reviewed, undefined);
  assert.equal(prepared.candidates[0].eligible, undefined);
  assert.equal(prepared.candidates[0].gateDecision, undefined);
  const preview = await planIntegrationQueueMergeTrain({
    queueState: queue.state, ...TARGET, admission: { A: partialFacts },
  });
  assert.equal(preview.plan.train, null);
  const codes = preview.plan.deferred.find((entry) => entry.candidateId === 'A').reasons.map((reason) => reason.code).sort();
  assert.deepEqual(codes, ['gate_not_passed', 'not_eligible', 'not_reviewed']);
  assert.equal(integrationQueueDigest(queue.state), digestBefore, 'planning preview never mutates the input state');

  const partialRun = await runAdapter({
    repo,
    queue,
    admission: { A: partialFacts },
    ciRunner: () => { ciCalls += 1; return passingResult(); },
  });
  assert.equal(ciCalls, 0, 'no CI is run for an ineligible candidate');
  assert.equal(integrationQueueDigest(partialRun.state), digestBefore);
  assert.equal(candidateOutcome(partialRun.outcome, 'A').disposition, 'deferred');
  assert.equal(partialRun.outcome.train.status, 'completed');
  assert.deepEqual(partialRun.application.applied, []);
  assert.deepEqual(partialRun.application.baseTransitions, []);
});

// ---------------------------------------------------------------------------
// 7. Replay / idempotency
// ---------------------------------------------------------------------------

test('adapter: applying the same outcome again is a no-op, and re-running on the applied state merges nothing twice', async (t) => {
  const repo = initRepo('replay');
  t.after(repo.cleanup);
  repo.candidates = {
    A: addCandidateCommit(repo, 'A'),
    B: addCandidateCommit(repo, 'B'),
  };
  const queue = buildQueue(repo, ['A', 'B']);
  const first = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo, { A: { priority: 20 }, B: { priority: 10 } }),
  });
  assert.deepEqual(first.result.mergedCandidates, ['A', 'B']);
  const digestAfter = integrationQueueDigest(first.state);
  const eventsAfter = getIntegrationQueue(first.state, TARGET).events.length;
  const tipAfter = git(repo.dir, ['rev-parse', 'main']);

  const replay = applyIntegrationQueueMergeTrainOutcome({
    queueState: first.state,
    writerId: queue.writerId,
    token: queue.token,
    now: NOW,
    outcome: first.outcome,
  });
  assert.equal(replay.idempotent, true);
  assert.deepEqual(replay.applied, []);
  assert.equal(replay.queueDigestAfter, digestAfter);
  assert.equal(replay.state, first.state);
  assert.equal(integrationQueueDigest(replay.state), digestAfter);
  assert.equal(getIntegrationQueue(first.state, TARGET).events.length, eventsAfter);
  assert.equal(git(repo.dir, ['rev-parse', 'main']), tipAfter);
  for (const candidateId of ['A', 'B']) {
    const record = getIntegrationCandidate(first.state, { ...TARGET, candidateId });
    assert.equal(record.status, 'integrated');
    assert.equal(record.integrated.attempt, 1, 'replay did not claim/integrate the candidate again');
  }

  // Re-running the high-level adapter on the already-applied state is also safe:
  // all candidates are skipped (not queued), no CI runs, nothing changes.
  let rerunCi = 0;
  const rerun = await runAdapter({
    repo,
    queue: { ...queue, state: first.state },
    admission: admissionFor(repo, { A: { priority: 20 }, B: { priority: 10 } }),
    ciRunner: () => { rerunCi += 1; return passingResult(); },
  });
  assert.equal(rerunCi, 0);
  assert.deepEqual(rerun.result.mergedCandidates, []);
  assert.deepEqual(rerun.result.attempts, []);
  assert.equal(integrationQueueDigest(rerun.state), digestAfter);
  assert.equal(git(repo.dir, ['rev-parse', 'main']), tipAfter);
  assert.ok(rerun.outcome.candidates.every((candidate) => candidate.disposition === 'skipped'));
  assert.deepEqual(rerun.application.applied, []);

  // A state that is neither the source state nor the applied state is refused.
  let foreign = createIntegrationQueueState();
  foreign = openIntegrationQueue(foreign, { ...TARGET, now: NOW }).state;
  foreign = enqueueCandidate(foreign, {
    ...TARGET, now: NOW, candidateId: 'other', candidateSha: repo.candidates.A,
    baseSha: repo.baseSha, changedFiles: ['other.txt'], resourceKeys: [], author: 'other-author',
  }).state;
  assertAdapterError(
    () => applyIntegrationQueueMergeTrainOutcome({
      queueState: foreign, writerId: queue.writerId, token: queue.token, now: NOW, outcome: first.outcome,
    }),
    'integration_queue_merge_train/queue_state_mismatch',
  );
  assert.equal(integrationQueueDigest(foreign), integrationQueueDigest(
    enqueueCandidate(openIntegrationQueue(createIntegrationQueueState(), { ...TARGET, now: NOW }).state, {
      ...TARGET, now: NOW, candidateId: 'other', candidateSha: repo.candidates.A,
      baseSha: repo.baseSha, changedFiles: ['other.txt'], resourceKeys: [], author: 'other-author',
    }).state,
  ), 'mismatch attempt did not mutate the foreign state');
});

// ---------------------------------------------------------------------------
// 8. Writer lease protects the train BEFORE any ref can move
// ---------------------------------------------------------------------------

test('adapter: an absent/stale/unauthorised writer lease is rejected before the real train runs (no ref movement)', async (t) => {
  const repo = initRepo('lease');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const baseTip = repo.baseSha;
  let ciCalls = 0;
  const ciRunner = () => { ciCalls += 1; return passingResult(); };
  const admission = admissionFor(repo);

  async function expectNoRun(queueState, { now = NOW, token, writerId = WRITER }, code) {
    await assertAdapterRejects(runAdapter({
      repo,
      queue: { state: queueState, writerId, token },
      admission,
      ciRunner,
      now,
    }), code);
    assert.equal(ciCalls, 0, `${code}: CI must not run before authority is established`);
    assert.equal(git(repo.dir, ['rev-parse', 'main']), baseTip, `${code}: target ref must be untouched`);
  }

  // No lease at all.
  const noLease = buildQueue(repo, ['A'], { withLease: false });
  await expectNoRun(noLease.state, { token: 1 }, 'integration_queue_merge_train/writer_lease_missing');

  // Fresh queue with a real lease, then try wrong token / wrong writer.
  const leased = buildQueue(repo, ['A']);
  assert.equal(leased.token, 1);
  await expectNoRun(leased.state, { token: leased.token + 1 }, 'integration_queue_merge_train/writer_unauthorized');
  await expectNoRun(leased.state, { token: leased.token, writerId: 'intruder' }, 'integration_queue_merge_train/writer_unauthorized');

  // Expired lease at the explicit now.
  const expired = buildQueue(repo, ['A'], { leaseMs: 60_000 });
  await expectNoRun(expired.state, { token: expired.token, now: '2026-12-25T12:13:00.000Z' },
    'integration_queue_merge_train/lease_expired');

  // A clock earlier than the last lease heartbeat is a regression.
  await expectNoRun(leased.state, { token: leased.token, now: '2026-12-25T11:59:00.000Z' },
    'integration_queue_merge_train/clock_regression');

  // Direct authority helper agrees with the preflight.
  const q = getIntegrationQueue(leased.state, TARGET);
  assert.throws(
    () => assertQueueWriterAuthority(q, { writerId: WRITER, token: leased.token + 1, now: NOW }),
    (error) => error.code === 'integration_queue_merge_train/writer_unauthorized',
  );
  assert.equal(assertQueueWriterAuthority(q, { writerId: WRITER, token: leased.token, now: NOW }).token, leased.token);

  // Finally the valid lease still works and moves the target exactly once.
  const ok = await runAdapter({ repo, queue: leased, admission, ciRunner });
  assert.equal(ciCalls, 1);
  assert.deepEqual(ok.result.mergedCandidates, ['A']);
  assert.notEqual(git(repo.dir, ['rev-parse', 'main']), baseTip);
});

test('adapter: apply itself also refuses a wrong writer token and leaves the caller state untouched', async (t) => {
  const repo = initRepo('lease-apply');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  const digestBefore = integrationQueueDigest(queue.state);
  const policy = makePolicy();
  const gate = makeGateInputFor(policy);
  const prepared = await prepareIntegrationQueueMergeTrainInput({
    queueState: queue.state, ...TARGET, admission: admissionFor(repo),
  });
  const trainResult = await runLocalMergeTrain({
    repoRoot: repo.dir,
    targetBranch: BRANCH,
    candidates: prepared.candidates,
    config: { maxTrainSize: 4 },
    policy,
    ciRunner: () => passingResult(),
    gateInputFor: gate.gateInputFor,
    now: NOW,
    commitDate: COMMIT_DATE,
  });
  assert.deepEqual(trainResult.mergedCandidates, ['A']);
  const outcome = mapLocalMergeTrainResultToQueueOutcome({ prepared, result: trainResult });

  assert.throws(() => applyIntegrationQueueMergeTrainOutcome({
    queueState: queue.state,
    writerId: queue.writerId,
    token: queue.token + 1,
    now: NOW,
    outcome,
  }), (error) => error.code === 'integration_queue_merge_train/writer_unauthorized');
  assert.equal(integrationQueueDigest(queue.state), digestBefore, 'rejected apply did not mutate the input state');
  assert.equal(getIntegrationQueue(queue.state, TARGET).candidates.A.status, 'queued');

  // With the right token the same outcome maps into the queue cleanly.
  const application = applyIntegrationQueueMergeTrainOutcome({
    queueState: queue.state, writerId: queue.writerId, token: queue.token, now: NOW, outcome,
  });
  const after = getIntegrationQueue(application.state, TARGET);
  assert.equal(after.candidates.A.status, 'integrated');
  assert.equal(after.candidates.A.integrated.integratedSha, trainResult.tipShaAfter);
  assert.equal(after.baseSha, trainResult.tipShaAfter);
});

// ---------------------------------------------------------------------------
// 9. Candidate commit/tree mismatch -> rejected, nothing composed
// ---------------------------------------------------------------------------

test('adapter: a declared treeHash mismatch is isolated at precheck and mapped to queue rejected (owner can requeue)', async (t) => {
  const repo = initRepo('candidate-mismatch');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  let ciCalls = 0;
  let gateCalls = 0;
  const run = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo, { A: { treeHash: 'a'.repeat(40) } }),
    ciRunner: () => { ciCalls += 1; return passingResult(); },
    gateInputFor: () => { gateCalls += 1; return { evidenceSet: [] }; },
  });
  const { result, outcome, state } = run;

  assert.equal(ciCalls, 0, 'precheck mismatch never reaches CI');
  assert.equal(gateCalls, 0);
  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['A']);
  assert.equal(result.isolated[0].reason, 'candidate_mismatch');
  assert.equal(result.isolated[0].stage, 'precheck');
  assert.equal(result.isolated[0].commitSha, null);
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha);

  const queued = getIntegrationQueue(state, TARGET);
  assert.equal(queued.candidates.A.status, 'rejected');
  assert.match(queued.candidates.A.rejected.reason, /candidate_mismatch/);
  assert.match(queued.candidates.A.rejected.reason, new RegExp(result.isolated[0].trainId));
  assert.equal(queued.baseSha, repo.baseSha);
  const mapped = candidateOutcome(outcome, 'A');
  assert.equal(mapped.queueTransition, 'reject');
  assert.equal(mapped.queueStatusAfter, 'rejected');
  assert.equal(outcome.mergedCandidates.length, 0);

  // Owner can explicitly requeue the rejected candidate through the real API.
  const requeued = requeueCandidate(state, {
    ...TARGET, candidateId: 'A', now: NOW, reason: 'owner repaired admission facts',
  });
  assert.equal(requeued.state.queues[queued.key].candidates.A.status, 'queued');
  assert.equal(requeued.state.queues[queued.key].candidates.A.rejected, null);
});

// ---------------------------------------------------------------------------
// 10. Blocked target worktree leaves queue intact
// ---------------------------------------------------------------------------

test('adapter: a dirty target worktree blocks the train and leaves the queue state and owner edits untouched', async (t) => {
  const repo = initRepo('dirty');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  const digestBefore = integrationQueueDigest(queue.state);
  writeFileSync(join(repo.dir, 'README.md'), 'owner is editing this\n');

  const run = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo),
  });
  const { result, outcome, application } = run;

  assert.equal(result.status, 'blocked');
  assert.equal(result.stopReason, 'target_worktree_dirty');
  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, []);
  assert.equal(result.attempts[0].gateDecision.decision, 'pass');
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha, 'ref untouched by dirty worktree');
  assert.equal(readFileSync(join(repo.dir, 'README.md'), 'utf8'), 'owner is editing this\n');
  assert.equal(existsSync(join(repo.dir, 'A.txt')), false);
  assert.match(git(repo.dir, ['status', '--porcelain']), /README\.md/);

  const mapped = candidateOutcome(outcome, 'A');
  assert.equal(mapped.disposition, 'blocked');
  assert.equal(mapped.queueStatusAfter, 'queued');
  assert.ok(mapped.reasons.some((reason) => reason.code === 'train_blocked'));
  assert.equal(integrationQueueDigest(application.state), digestBefore);
  assert.deepEqual(application.applied, []);
  assert.equal(getIntegrationQueue(application.state, TARGET).candidates.A.status, 'queued');
  assert.equal(getIntegrationQueue(application.state, TARGET).candidates.A.conflict, null);
  assert.equal(outcome.train.status, 'blocked');
  assert.equal(worktreeCount(repo.dir), 1, 'disposable train workspace cleaned despite block');
});

// ---------------------------------------------------------------------------
// 11. No remote update / no push / no direct git invocation in the adapter
// ---------------------------------------------------------------------------

test('adapter: no remote refs are touched; the adapter imports no git runner and never forces the target', async (t) => {
  const repo = initRepo('no-remote');
  t.after(repo.cleanup);
  const bare = mkdtempSync(join(tmpdir(), 'shall-iq-train-remote-'));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  git(bare, ['init', '--bare', '--quiet']);
  git(repo.dir, ['remote', 'add', 'origin', bare]);
  repo.candidates = {
    A: addCandidateCommit(repo, 'A'),
    B: addCandidateCommit(repo, 'B'),
  };
  const queue = buildQueue(repo, ['A', 'B']);

  const remoteRefs = () => {
    try {
      return execFileSync('git', ['--git-dir', bare, 'show-ref'], {
        encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
    } catch {
      return '';
    }
  };
  assert.equal(remoteRefs(), '');
  const { result } = await runAdapter({
    repo,
    queue,
    admission: admissionFor(repo, { A: { priority: 20 }, B: { priority: 10 } }),
  });
  assert.deepEqual(result.mergedCandidates, ['A', 'B']);
  assert.equal(remoteRefs(), '', 'no ref was sent to the configured bare remote');
  assert.equal(git(repo.dir, ['for-each-ref', '--format=%(refname)', 'refs/remotes']), '');
  assert.equal(git(repo.dir, ['rev-list', '--merges', `${repo.baseSha}..main`]), '');
  assert.equal(git(repo.dir, ['merge-base', '--is-ancestor', repo.baseSha, 'main']), '');
  assert.equal(git(repo.dir, ['rev-list', '--count', `${repo.baseSha}..main`]), '2');

  const source = readFileSync(
    fileURLToPath(new URL('../src/integrationQueueMergeTrainAdapter.js', import.meta.url)),
    'utf8',
  );
  assert.equal(source.includes('child_process'), false, 'the adapter does not spawn git at all (the train engine does)');
  assert.equal(source.includes('spawnSync') || source.includes('execFileSync'), false);
  assert.equal(/['"](?:push|fetch|pull)['"]/.test(source), false, 'no push/fetch/pull subcommand in the adapter');
  assert.equal(/--force-with-lease|push\s+--force|--force\s+origin/.test(source), false);
  assert.equal(/['"]--force['"]/.test(source), false);
});

// ---------------------------------------------------------------------------
// 12. Service snapshot shape
// ---------------------------------------------------------------------------

test('adapter: reads the existing lifecycle-integration snapshot/service shape read-only without inventing a setter', async (t) => {
  const repo = initRepo('snapshot-shape');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  const snapshot = {
    schema: 'shall.v7Lifecycle.integration.state.v1',
    queue: queue.state,
    bindings: {},
    targetChecks: {},
  };
  assert.equal(integrationQueueStateFromSnapshot(snapshot), queue.state);
  let snapshotCalls = 0;
  const serviceLike = {
    snapshot() {
      snapshotCalls += 1;
      return snapshot;
    },
  };
  assert.equal(integrationQueueStateFromSnapshot(serviceLike), queue.state);
  assert.equal(snapshotCalls, 1);

  const prepared = await prepareIntegrationQueueMergeTrainInput({
    queueState: serviceLike,
    ...TARGET,
    admission: admissionFor(repo),
  });
  assert.equal(prepared.queueDigestBefore, integrationQueueDigest(queue.state));
  assert.equal(prepared.candidates.length, 1);
  assert.equal(snapshotCalls, 2);
  assert.equal(integrationQueueStateFromSnapshot({ schema: 'not-a-queue' }), null);
  assert.equal(integrationQueueStateFromSnapshot(null), null);
});

// ---------------------------------------------------------------------------
// 13. A forged / mismatched train result is never mapped into a queue outcome
// ---------------------------------------------------------------------------

test('adapter: the pure mapper refuses a train result whose w781 pass binding is altered or whose applied commit differs from the attempt evidence', async (t) => {
  const repo = initRepo('tamper');
  t.after(repo.cleanup);
  repo.candidates = { A: addCandidateCommit(repo, 'A') };
  const queue = buildQueue(repo, ['A']);
  const prepared = await prepareIntegrationQueueMergeTrainInput({
    queueState: queue.state, ...TARGET, admission: admissionFor(repo),
  });
  const policy = makePolicy();
  const gate = makeGateInputFor(policy);
  const trainResult = await runLocalMergeTrain({
    repoRoot: repo.dir,
    targetBranch: BRANCH,
    candidates: prepared.candidates,
    config: { maxTrainSize: 4 },
    policy,
    ciRunner: () => passingResult(),
    gateInputFor: gate.gateInputFor,
    now: NOW,
    commitDate: COMMIT_DATE,
  });
  const mapped = mapLocalMergeTrainResultToQueueOutcome({ prepared, result: trainResult });
  assert.deepEqual(mapped.mergedCandidates, ['A']);

  const tamperedBinding = structuredClone(trainResult);
  tamperedBinding.attempts[0].gateDecision.binding.commitSha = 'f'.repeat(40);
  assert.throws(
    () => mapLocalMergeTrainResultToQueueOutcome({ prepared, result: tamperedBinding }),
    (error) => error.code === 'integration_queue_merge_train/invalid_train_result',
  );

  const tamperedApplied = structuredClone(trainResult);
  tamperedApplied.merged[0].appliedCommitSha = 'e'.repeat(40);
  assert.throws(
    () => mapLocalMergeTrainResultToQueueOutcome({ prepared, result: tamperedApplied }),
    (error) => error.code === 'integration_queue_merge_train/invalid_train_result',
  );

  const tamperedOutcomeSchema = { ...mapped, schema: 'not.an.outcome' };
  assertAdapterError(
    () => applyIntegrationQueueMergeTrainOutcome({
      queueState: queue.state, writerId: queue.writerId, token: queue.token, now: NOW,
      outcome: tamperedOutcomeSchema,
    }),
    'integration_queue_merge_train/invalid_input',
  );
  assert.equal(getIntegrationQueue(queue.state, TARGET).candidates.A.status, 'queued');
});

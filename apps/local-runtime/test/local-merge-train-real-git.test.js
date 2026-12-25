// P0-LOCAL-MERGE-TRAINS — real local git tests for the Local Merge Train
// orchestrator. Every test uses throwaway temp git repositories, the real git
// binary and synthetic files only. No network, GitHub API, push, fetch,
// credentials, provider or external service is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createLocalCIEvidence,
  createLocalCIPolicy,
} from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import {
  normalizeLocalMergeTrainCiResult,
  runLocalMergeTrain,
} from '../src/localMergeTrainGit.js';

const sha256 = (text) => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
const NOW = '2026-12-25T12:10:00.000Z';
const STARTED_AT = '2026-12-25T12:09:00.000Z';
const ENDED_AT = '2026-12-25T12:09:30.000Z';
const REVIEW_AT = '2026-12-25T12:00:00.000Z';
const ISSUED_AT = '2026-12-25T12:00:00.000Z';
const EXPIRES_AT = '2026-12-25T13:00:00.000Z';
const COMMIT_DATE = '2026-12-25T12:00:00.000Z';
const POLICY_ID = 'local-merge-train-test-policy';
const SUITE_ID = 'suite:local-ci';
const RUNTIME = Object.freeze({ node: 'v24.15.0', npm: '11.6.0' });
const TOOLCHAIN = Object.freeze({ git: '2.54.0' });
const CONFIG = Object.freeze({ 'node:test': sha256('node --test config'), 'package.json': sha256('package.json') });
const LOCK = Object.freeze({ 'package-lock.json': sha256('lock-v1') });
const ARTIFACTS = Object.freeze({ 'test-results.json': sha256('results-v1') });
const LOG_DIGEST = sha256('log-v1');

// ---------------------------------------------------------------------------
// Temp repo helpers (real git, fixed synthetic identity/dates for determinism)
// ---------------------------------------------------------------------------

const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Merge Train Test',
  GIT_AUTHOR_EMAIL: 'merge-train-test@example.invalid',
  GIT_COMMITTER_NAME: 'Merge Train Test',
  GIT_COMMITTER_EMAIL: 'merge-train-test@example.invalid',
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
  const dir = mkdtempSync(join(tmpdir(), `shall-merge-train-${label}-`));
  git(dir, ['init', '--quiet', '--initial-branch=main']);
  writeFileSync(join(dir, 'README.md'), '# local merge train fixture\n');
  writeFileSync(join(dir, 'feature.mjs'), 'export const value = 1;\n');
  writeFileSync(join(dir, 'shared.txt'), 'alpha\nbeta\ngamma\n');
  git(dir, ['add', '-A']);
  gitCommit(dir, 'base');
  return { dir, baseSha: git(dir, ['rev-parse', 'HEAD']), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

// Default candidate file written by addCandidateCommit. The path is
// case-sensitive: on Linux CI `A.txt` and `a.txt` are different files, while
// macOS APFS would silently resolve the wrong case. Assertions must use this
// helper (or an explicit `files` map) instead of retyping the path.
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

function makeCandidate(repo, id, sha, overrides = {}) {
  return {
    candidateId: id,
    branch: `feat/${id}`,
    commitSha: sha,
    treeHash: treeOf(repo, sha),
    priority: 0,
    risk: 0.2,
    estimatedCiDurationMs: 1000,
    dependencies: [],
    requiredEvidence: ['unit'],
    satisfiedEvidence: ['unit'],
    reviewed: true,
    eligible: true,
    gateDecision: { decision: 'pass' },
    ownerId: `owner-${id}`,
    taskId: `task-${id}`,
    worktree: `/tmp/shall-merge-train-wt/${id}`,
    resourceKeys: [`resource:${id}`],
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Gate / policy / CI fixtures (synthetic)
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

function failingChecks() {
  return passingChecks().map((check) => (check.id === 'unit' ? { ...check, status: 'fail' } : check));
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
  return {
    status: 'fail',
    architectures: { arm64: { checks: failingChecks() }, x86_64: { checks: failingChecks() } },
    detail,
  };
}

/**
 * Build a gateInputFor implementation: Local CI evidence for the exact
 * composed commit/tree/base/train id, plus structured reviews/authorization
 * for that composed commit (synthetic test admission). `evidenceOverride` /
 * `transform` let a test inject stale or malformed gate input.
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

async function runTrain(repo, candidates, overrides = {}) {
  const policy = overrides.policy ?? makePolicy();
  const gate = overrides.gateInputFor
    ? { gateInputFor: overrides.gateInputFor, calls: [] }
    : makeGateInputFor(policy, overrides.gateHooks ?? {});
  const result = await runLocalMergeTrain({
    repoRoot: repo.dir,
    targetBranch: 'main',
    candidates,
    config: overrides.config ?? { maxTrainSize: 4 },
    policy,
    ciRunner: overrides.ciRunner ?? (() => passingResult()),
    gateInputFor: gate.gateInputFor,
    now: NOW,
    commitDate: COMMIT_DATE,
    ...(overrides.options ?? {}),
  });
  return { result, gateCalls: gate.calls, policy };
}

function assertWorktreesClean(repo) {
  assert.equal(worktreeCount(repo.dir), 1, 'no leftover disposable worktrees');
  assert.equal(git(repo.dir, ['status', '--porcelain']), '', 'workspace is clean');
  assert.equal(
    git(repo.dir, ['rev-parse', 'HEAD']),
    git(repo.dir, ['rev-parse', 'main']),
    'checked-out worktree HEAD still equals the target ref (no update-ref/worktree drift)',
  );
}

// ---------------------------------------------------------------------------
// Grouped, validated train
// ---------------------------------------------------------------------------

test('real git: 3 compatible candidates compose in priority order, validate once and merge as one validated train', async (t) => {
  const repo = initRepo('grouped');
  t.after(repo.cleanup);
  const aSha = addCandidateCommit(repo, 'A', { files: { 'a.txt': 'alpha\n' }, message: 'candidate A: add a.txt' });
  const bSha = addCandidateCommit(repo, 'B', { files: { 'b.txt': 'beta\n' }, message: 'candidate B: add b.txt' });
  const cSha = addCandidateCommit(repo, 'C', { files: { 'feature.mjs': 'export const value = 2;\n' }, message: 'candidate C: update feature' });
  const candidates = [
    makeCandidate(repo, 'A', aSha, { priority: 30 }),
    makeCandidate(repo, 'B', bSha, { priority: 20 }),
    makeCandidate(repo, 'C', cSha, { priority: 10 }),
  ];
  const policy = makePolicy();
  const gate = makeGateInputFor(policy);
  let ciCalls = 0;
  const result = await runLocalMergeTrain({
    repoRoot: repo.dir,
    targetBranch: 'main',
    candidates,
    config: { maxTrainSize: 4 },
    policy,
    ciRunner: (ctx) => {
      ciCalls += 1;
      assert.equal(ctx.baseSha, repo.baseSha);
      assert.equal(ctx.entries.length, 3);
      return passingResult();
    },
    gateInputFor: gate.gateInputFor,
    now: NOW,
    commitDate: COMMIT_DATE,
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.baseShaBefore, repo.baseSha);
  assert.equal(result.rounds, 1);
  assert.equal(result.attempts.length, 1);
  assert.equal(result.ciRuns, 1);
  assert.equal(ciCalls, 1, 'one CI run validates the whole composed train');
  assert.deepEqual(result.mergedCandidates, ['A', 'B', 'C']);
  assert.deepEqual(result.isolatedCandidates, []);
  assert.deepEqual(result.deferred, []);

  const attempt = result.attempts[0];
  assert.equal(attempt.outcome, 'merged');
  assert.deepEqual(attempt.entryCandidateIds, ['A', 'B', 'C']);
  assert.equal(attempt.baseSha, repo.baseSha);
  assert.equal(attempt.gateDecision.decision, 'pass');
  assert.equal(attempt.gateDecision.binding.commitSha, result.tipShaAfter);
  assert.equal(attempt.gateDecision.binding.treeHash, attempt.treeHash);
  assert.equal(attempt.gateBindingDigest, attempt.gateDecision.bindingDigest);
  assert.equal(result.tipShaAfter, attempt.mergedSha);
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main']), attempt.mergedSha);
  assert.equal(git(repo.dir, ['rev-parse', 'main^{tree}']), attempt.treeHash);
  assert.equal(attempt.treeHash, attempt.appliedEntries[2].appliedTreeHash);

  // Real composed commit chain: base -> A' -> B' -> C' (fast-forward, no merge commit).
  const applied = attempt.appliedEntries;
  assert.deepEqual(applied.map((entry) => entry.candidateId), ['A', 'B', 'C']);
  assert.equal(applied[0].parentSha, repo.baseSha);
  assert.equal(applied[1].parentSha, applied[0].appliedCommitSha);
  assert.equal(applied[2].parentSha, applied[1].appliedCommitSha);
  assert.equal(git(repo.dir, ['rev-parse', 'main~3']), repo.baseSha);
  assert.equal(git(repo.dir, ['rev-parse', 'main~2']), applied[0].appliedCommitSha);
  assert.equal(git(repo.dir, ['rev-parse', 'main~1']), applied[1].appliedCommitSha);
  assert.equal(git(repo.dir, ['rev-parse', 'main']), applied[2].appliedCommitSha);
  assert.equal(git(repo.dir, ['rev-list', '--merges', `${repo.baseSha}..main`]), '', 'no merge commits');
  assert.notEqual(applied[0].appliedCommitSha, aSha, 'cherry-pick creates a new composed commit id');
  assert.match(git(repo.dir, ['log', '-1', '--format=%B', 'main']), new RegExp(cSha), 'provenance trailer records the source commit');
  assert.equal(applied[0].sourceCommitSha, aSha);

  // Working tree is fast-forwarded to exactly the validated tree.
  assert.equal(readFileSync(join(repo.dir, 'a.txt'), 'utf8'), 'alpha\n');
  assert.equal(readFileSync(join(repo.dir, 'b.txt'), 'utf8'), 'beta\n');
  assert.equal(readFileSync(join(repo.dir, 'feature.mjs'), 'utf8'), 'export const value = 2;\n');
  assert.equal(git(repo.dir, ['rev-parse', 'feat/A']), aSha, 'source branch untouched');
  assert.equal(git(repo.dir, ['rev-parse', 'feat/B']), bSha);
  assert.equal(git(repo.dir, ['rev-parse', 'feat/C']), cSha);
  assertWorktreesClean(repo);
  assert.equal(existsSync(attempt.workspacePath), false, 'disposable workspace removed after merge');
  assert.equal(existsSync(dirname(attempt.workspacePath)), false, 'temp parent dir removed');

  // The gate saw the exact composed commit/tree/base/train id.
  assert.equal(gate.calls.length, 1);
  assert.equal(gate.calls[0].commitSha, result.tipShaAfter);
  assert.equal(gate.calls[0].treeHash, attempt.treeHash);
  assert.equal(gate.calls[0].baseSha, repo.baseSha);
  assert.equal(gate.calls[0].trainId, attempt.trainId);
  assert.equal(gate.calls[0].ciResult.status, 'pass');
});

// ---------------------------------------------------------------------------
// Dependencies / deferral / adaptive batching
// ---------------------------------------------------------------------------

test('real git: dependency order is honoured and an unmet dependency defers without blocking the train', async (t) => {
  const repo = initRepo('deps');
  t.after(repo.cleanup);
  const candidates = [
    makeCandidate(repo, 'A', addCandidateCommit(repo, 'A'), { priority: 100, dependencies: ['B'] }),
    makeCandidate(repo, 'B', addCandidateCommit(repo, 'B'), { priority: 1 }),
    makeCandidate(repo, 'C', addCandidateCommit(repo, 'C'), { priority: 2 }),
    makeCandidate(repo, 'D', addCandidateCommit(repo, 'D'), { priority: 50, dependencies: ['missing-candidate'] }),
  ];
  const { result } = await runTrain(repo, candidates, { config: { maxTrainSize: 5 } });

  assert.equal(result.status, 'completed');
  assert.equal(result.rounds, 1);
  assert.deepEqual(result.attempts[0].entryCandidateIds, ['C', 'B', 'A'], 'topological order, never A before its dependency B');
  assert.deepEqual(result.mergedCandidates, ['C', 'B', 'A']);
  assert.deepEqual(result.isolatedCandidates, []);
  assert.ok(result.deferred.some((entry) => entry.candidateId === 'D'
    && entry.reasons.some((reason) => reason.code === 'dependency_unmet')));
  assert.equal(existsSync(join(repo.dir, 'd.txt')), false, 'unmet dependency candidate was not merged');
  assert.equal(git(repo.dir, ['rev-parse', 'feat/D']), candidates[3].commitSha, 'deferred commit stays on its own branch');
  assert.equal(git(repo.dir, ['rev-parse', 'main']), result.tipShaAfter, 'target ref equals the merged train tip');
  assert.deepEqual(
    git(repo.dir, ['ls-tree', '--name-only', 'main']).split('\n').sort(),
    [candidateFile('A'), candidateFile('B'), candidateFile('C'), 'README.md', 'feature.mjs', 'shared.txt'],
    'merged tree stores the exact-case candidate paths the helper wrote (Linux is case-sensitive)',
  );
  assert.equal(readFileSync(join(repo.dir, candidateFile('A')), 'utf8'), 'candidate A\n');
  assert.equal(readFileSync(join(repo.dir, candidateFile('B')), 'utf8'), 'candidate B\n');
  assert.equal(readFileSync(join(repo.dir, candidateFile('C')), 'utf8'), 'candidate C\n');
  assertWorktreesClean(repo);
});

test('real git: maxTrainSize splits the queue into deterministic validated batches', async (t) => {
  const repo = initRepo('batches');
  t.after(repo.cleanup);
  const candidates = ['p4', 'p3', 'p2', 'p1'].map((id, index) => makeCandidate(
    repo, id, addCandidateCommit(repo, id), { priority: 40 - index * 10 },
  ));
  const { result } = await runTrain(repo, candidates, { config: { maxTrainSize: 2 } });

  assert.equal(result.status, 'completed');
  assert.equal(result.rounds, 2);
  assert.equal(result.attempts.length, 2);
  assert.equal(result.ciRuns, 2);
  assert.deepEqual(result.attempts[0].entryCandidateIds, ['p4', 'p3']);
  assert.deepEqual(result.attempts[1].entryCandidateIds, ['p2', 'p1']);
  assert.deepEqual(result.mergedCandidates, ['p4', 'p3', 'p2', 'p1']);
  assert.equal(result.attempts[1].baseSha, result.attempts[0].mergedSha, 'second train rebuilds on the new tip');
  assert.equal(result.attempts[0].baseSha, repo.baseSha);
  assert.equal(git(repo.dir, ['rev-list', '--count', `${repo.baseSha}..main`]), '4');
  for (const id of ['p4', 'p3', 'p2', 'p1']) {
    assert.equal(readFileSync(join(repo.dir, `${id}.txt`), 'utf8'), `candidate ${id}\n`);
  }
  assertWorktreesClean(repo);
});

test('real git: adaptive risk makes a high-risk candidate a one-candidate canary, then batches the calm rest', async (t) => {
  const repo = initRepo('risk');
  t.after(repo.cleanup);
  const candidates = [
    makeCandidate(repo, 'risky', addCandidateCommit(repo, 'risky'), { priority: 30, risk: 0.9 }),
    makeCandidate(repo, 'calm1', addCandidateCommit(repo, 'calm1'), { priority: 20, risk: 0.1 }),
    makeCandidate(repo, 'calm2', addCandidateCommit(repo, 'calm2'), { priority: 10, risk: 0.1 }),
  ];
  const { result } = await runTrain(repo, candidates, { config: { maxTrainSize: 3 } });

  assert.equal(result.rounds, 2);
  assert.deepEqual(result.attempts[0].entryCandidateIds, ['risky']);
  assert.deepEqual(result.attempts[1].entryCandidateIds, ['calm1', 'calm2']);
  assert.deepEqual(result.mergedCandidates, ['risky', 'calm1', 'calm2']);
  assert.equal(result.ciRuns, 2);
  assertWorktreesClean(repo);
});

test('real git: conflicting ownership claims are serialized into separate trains (never one train)', async (t) => {
  const repo = initRepo('ownership');
  t.after(repo.cleanup);
  const candidates = [
    makeCandidate(repo, 'A', addCandidateCommit(repo, 'A'), { priority: 20, ownerId: 'same-owner', taskId: 'same-task' }),
    makeCandidate(repo, 'B', addCandidateCommit(repo, 'B'), { priority: 10, ownerId: 'same-owner', taskId: 'same-task' }),
  ];
  const { result } = await runTrain(repo, candidates, { config: { maxTrainSize: 4 } });
  assert.equal(result.rounds, 2);
  assert.deepEqual(result.attempts[0].entryCandidateIds, ['A']);
  assert.deepEqual(result.attempts[1].entryCandidateIds, ['B']);
  assert.deepEqual(result.mergedCandidates, ['A', 'B']);
  assertWorktreesClean(repo);
});

test('real git: an ineligible candidate is deferred and never blocks unrelated eligible candidates', async (t) => {
  const repo = initRepo('deferred');
  t.after(repo.cleanup);
  const aSha = addCandidateCommit(repo, 'A');
  const nSha = addCandidateCommit(repo, 'N');
  const candidates = [
    makeCandidate(repo, 'A', aSha, { priority: 10 }),
    makeCandidate(repo, 'N', nSha, { priority: 100, reviewed: false }),
  ];
  const { result } = await runTrain(repo, candidates, { config: { maxTrainSize: 4 } });
  assert.deepEqual(result.mergedCandidates, ['A']);
  assert.deepEqual(result.attempts[0].entryCandidateIds, ['A']);
  assert.ok(result.deferred.some((entry) => entry.candidateId === 'N'
    && entry.reasons.some((reason) => reason.code === 'not_reviewed')));
  assert.equal(existsSync(join(repo.dir, 'N.txt')), false);
  assert.equal(readFileSync(join(repo.dir, candidateFile('A')), 'utf8'), 'candidate A\n');
  assertWorktreesClean(repo);
});

// ---------------------------------------------------------------------------
// Conflict isolation (bisect)
// ---------------------------------------------------------------------------

test('real git: conflicting edits are isolated — compatible candidates still compose, validate and merge', async (t) => {
  const repo = initRepo('conflict');
  t.after(repo.cleanup);
  const aSha = addCandidateCommit(repo, 'A', { files: { 'shared.txt': 'alpha-A\nbeta\ngamma\n' }, message: 'A edits line 1' });
  const bSha = addCandidateCommit(repo, 'B', { files: { 'shared.txt': 'alpha-B\nbeta\ngamma\n' }, message: 'B edits line 1' });
  const cSha = addCandidateCommit(repo, 'C', { files: { 'c.txt': 'compatible C\n' }, message: 'C adds its own file' });
  const candidates = [
    makeCandidate(repo, 'A', aSha, { priority: 30 }),
    makeCandidate(repo, 'B', bSha, { priority: 20 }),
    makeCandidate(repo, 'C', cSha, { priority: 10 }),
  ];
  const { result, gateCalls } = await runTrain(repo, candidates, { config: { maxTrainSize: 4 } });

  assert.equal(result.status, 'completed');
  assert.deepEqual(result.mergedCandidates, ['A', 'C']);
  assert.deepEqual(result.isolatedCandidates, ['B']);
  const isolated = result.isolated[0];
  assert.equal(isolated.candidateId, 'B');
  assert.equal(isolated.reason, 'conflict');
  assert.equal(isolated.stage, 'compose');
  assert.equal(isolated.conflict.candidateId, 'B');
  assert.deepEqual(isolated.conflict.files, ['shared.txt']);
  assert.equal(isolated.conflict.aborted, true);

  assert.equal(readFileSync(join(repo.dir, 'shared.txt'), 'utf8'), 'alpha-A\nbeta\ngamma\n', 'only A\'s edit reached main');
  assert.equal(readFileSync(join(repo.dir, 'c.txt'), 'utf8'), 'compatible C\n', 'compatible C still merged');
  assert.equal(existsSync(join(repo.dir, 'b.txt')), false);
  assert.equal(git(repo.dir, ['rev-parse', 'feat/B']), bSha, 'B\'s original commit remains on its branch for the owner');

  // Conflict attempts never reach CI/gate; only the two merged trains were validated.
  const conflictAttempts = result.attempts.filter((attempt) => attempt.outcome === 'failed');
  assert.ok(conflictAttempts.length >= 2);
  assert.ok(conflictAttempts.every((attempt) => attempt.stage === 'compose' && attempt.ciAttempts.length === 0));
  assert.equal(gateCalls.length, 2);
  assert.equal(result.ciRuns, 2);
  const mergedAttempts = result.attempts.filter((attempt) => attempt.outcome === 'merged');
  assert.equal(mergedAttempts.length, 2);
  assert.ok(mergedAttempts.every((attempt) => attempt.gateDecision.decision === 'pass'));
  assertWorktreesClean(repo);
  for (const attempt of result.attempts) {
    assert.equal(existsSync(attempt.workspacePath), false, 'every failed or merged disposable workspace is cleaned');
  }
  // No merge commit and the original base is preserved.
  assert.equal(git(repo.dir, ['rev-list', '--merges', `${repo.baseSha}..main`]), '');
});

// ---------------------------------------------------------------------------
// CI failure isolation + evidence preservation
// ---------------------------------------------------------------------------

test('real git: CI failure on one candidate isolates it, preserves failure evidence, and unaffected candidates still merge', async (t) => {
  const repo = initRepo('ci-fail');
  t.after(repo.cleanup);
  const evidenceDir = mkdtempSync(join(tmpdir(), 'shall-merge-train-evidence-'));
  t.after(() => rmSync(evidenceDir, { recursive: true, force: true }));
  const candidates = [
    makeCandidate(repo, 'A', addCandidateCommit(repo, 'A'), { priority: 30 }),
    makeCandidate(repo, 'B', addCandidateCommit(repo, 'B'), { priority: 20 }),
    makeCandidate(repo, 'C', addCandidateCommit(repo, 'C'), { priority: 10 }),
  ];
  let calls = 0;
  const ciRunner = (ctx) => {
    calls += 1;
    return ctx.entryCandidateIds.includes('B') ? failingResult('unit suite fails only with B') : passingResult();
  };
  const { result, gateCalls } = await runTrain(repo, candidates, {
    config: { maxTrainSize: 4 },
    ciRunner,
    options: { evidenceDir },
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.rounds, 6, 'failed train -> halve -> isolate, then rebuild the rest');
  assert.equal(result.ciRuns, 6);
  assert.equal(calls, 6);
  assert.deepEqual(result.mergedCandidates, ['A', 'C']);
  assert.deepEqual(result.isolatedCandidates, ['B']);
  const isolated = result.isolated[0];
  assert.equal(isolated.reason, 'ci_failed');
  assert.equal(isolated.stage, 'ci');
  assert.equal(isolated.ciResult.status, 'fail');
  assert.equal(isolated.ciAttempts.length, 1, 'a deterministic CI failure is not retried');
  assert.equal(isolated.ciResult.detail, 'unit suite fails only with B');
  assert.equal(isolated.gateDecision, null, 'failed CI never reaches the merge gate');

  // Only passing attempts got a gate pass and moved the target.
  assert.equal(gateCalls.length, 2);
  const mergedAttempts = result.attempts.filter((attempt) => attempt.outcome === 'merged');
  assert.deepEqual(mergedAttempts.map((attempt) => attempt.entryCandidateIds), [['A'], ['C']]);
  assert.ok(mergedAttempts.every((attempt) => attempt.gateDecision.decision === 'pass'));
  assert.equal(git(repo.dir, ['rev-parse', 'main']), mergedAttempts[1].mergedSha);
  assert.equal(git(repo.dir, ['rev-parse', 'main~2']), repo.baseSha);
  assert.equal(result.tipShaAfter, mergedAttempts[1].mergedSha);
  assert.deepEqual(
    git(repo.dir, ['ls-tree', '--name-only', 'main']).split('\n').sort(),
    [candidateFile('A'), candidateFile('C'), 'README.md', 'feature.mjs', 'shared.txt'],
    'merged tree contains only the passing candidates with their exact-case paths',
  );

  // Failing change is NOT on main and its branch commit survives untouched.
  assert.equal(existsSync(join(repo.dir, 'b.txt')), false);
  assert.equal(readFileSync(join(repo.dir, candidateFile('A')), 'utf8'), 'candidate A\n');
  assert.equal(readFileSync(join(repo.dir, candidateFile('C')), 'utf8'), 'candidate C\n');
  assert.equal(git(repo.dir, ['rev-parse', 'feat/B']), candidates[1].commitSha);
  assertWorktreesClean(repo);

  // Failure evidence persisted: attempt JSON + summary, including the failing CI result.
  const files = readdirSync(evidenceDir).filter((name) => /^round-\d{3}-.*\.json$/.test(name));
  assert.equal(files.length, 6);
  const records = files.map((name) => JSON.parse(readFileSync(join(evidenceDir, name), 'utf8')));
  const bFailure = records.filter((record) => record.outcome === 'failed'
    && record.entryCandidateIds.length === 1 && record.entryCandidateIds[0] === 'B');
  assert.equal(bFailure.length, 1);
  assert.equal(bFailure[0].ciResult.status, 'fail');
  assert.equal(bFailure[0].stage, 'ci');
  assert.ok(records.some((record) => record.outcome === 'failed' && record.entryCandidateIds.length === 3));
  const summary = JSON.parse(readFileSync(join(evidenceDir, 'summary.json'), 'utf8'));
  assert.equal(summary.status, 'completed');
  assert.deepEqual(summary.isolatedCandidates, ['B']);
});

// ---------------------------------------------------------------------------
// Transient retry bound
// ---------------------------------------------------------------------------

test('real git: transient CI failure is retried within the bound and then succeeds', async (t) => {
  const repo = initRepo('transient-ok');
  t.after(repo.cleanup);
  const candidate = makeCandidate(repo, 'A', addCandidateCommit(repo, 'A'));
  let calls = 0;
  const ciRunner = () => {
    calls += 1;
    return calls === 1 ? { status: 'transient', detail: 'runner connection dropped' } : passingResult();
  };
  const { result } = await runTrain(repo, [candidate], {
    config: { maxTrainSize: 4, maxTransientRetries: 1 },
    ciRunner,
  });
  assert.equal(result.status, 'completed');
  assert.deepEqual(result.mergedCandidates, ['A']);
  assert.equal(result.ciRuns, 2);
  assert.equal(calls, 2);
  assert.equal(result.attempts.length, 1);
  const attempt = result.attempts[0];
  assert.deepEqual(attempt.ciAttempts.map((entry) => entry.status), ['transient', 'pass']);
  assert.equal(attempt.ciAttempts[0].retry, true);
  assert.equal(attempt.ciAttempts[0].retryReason, 'transient_stage_bounded');
  assert.equal(attempt.gateDecision.decision, 'pass');
  assert.equal(git(repo.dir, ['rev-parse', 'main']), attempt.mergedSha);
  assertWorktreesClean(repo);
});

test('real git: transient CI failure exhausts bounded retries and isolates the candidate without merging', async (t) => {
  const repo = initRepo('transient-exhausted');
  t.after(repo.cleanup);
  const candidate = makeCandidate(repo, 'B', addCandidateCommit(repo, 'B'));
  let calls = 0;
  const ciRunner = () => {
    calls += 1;
    return { status: 'transient', detail: 'runner still down' };
  };
  const { result, gateCalls } = await runTrain(repo, [candidate], {
    config: { maxTrainSize: 4, maxTransientRetries: 2 },
    ciRunner,
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.ciRuns, 3, '1 initial attempt + 2 allowed transient retries');
  assert.equal(calls, 3);
  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['B']);
  const isolated = result.isolated[0];
  assert.equal(isolated.reason, 'transient_exhausted');
  assert.equal(isolated.ciAttempts.length, 3);
  assert.deepEqual(isolated.ciAttempts.map((entry) => entry.status), ['transient', 'transient', 'transient']);
  assert.equal(isolated.ciAttempts[0].retry, true);
  assert.equal(isolated.ciAttempts[1].retry, true);
  assert.equal(isolated.ciAttempts[2].retry, false);
  assert.equal(isolated.ciAttempts[2].retryReason, 'transient_retry_limit_reached');
  assert.equal(gateCalls.length, 0, 'no gate evaluation without a CI pass');
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha, 'target untouched');
  assert.equal(existsSync(join(repo.dir, candidateFile('B'))), false);
  assertWorktreesClean(repo);
});

test('real git: a thrown CI runner error fails closed and is never retried when not transient', async (t) => {
  const repo = initRepo('ci-throws');
  t.after(repo.cleanup);
  const candidate = makeCandidate(repo, 'A', addCandidateCommit(repo, 'A'));
  let calls = 0;
  const ciRunner = () => {
    calls += 1;
    throw new Error('synthetic runner crash');
  };
  const { result, gateCalls } = await runTrain(repo, [candidate], {
    config: { maxTrainSize: 4, maxTransientRetries: 2 },
    ciRunner,
  });
  assert.equal(calls, 1, 'a non-transient crash is not retried');
  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['A']);
  assert.equal(result.isolated[0].reason, 'ci_failed');
  assert.equal(result.isolated[0].ciResult.status, 'fail');
  assert.match(result.isolated[0].ciResult.detail, /synthetic runner crash/);
  assert.equal(gateCalls.length, 0);
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha);
  assertWorktreesClean(repo);
});

// ---------------------------------------------------------------------------
// TOCTOU: target moves before the ref update
// ---------------------------------------------------------------------------

test('real git: target moving before the ref update rejects the stale candidate and retries a fresh train on the new tip', async (t) => {
  const repo = initRepo('toctou');
  t.after(repo.cleanup);
  const aSha = addCandidateCommit(repo, 'A');
  const candidate = makeCandidate(repo, 'A', aSha, { priority: 10 });
  const policy = makePolicy();
  const gate = makeGateInputFor(policy);
  let moved = false;
  let racedTip = null;
  const beforeRefUpdate = () => {
    if (moved) return;
    moved = true;
    writeFileSync(join(repo.dir, 'owner-race.txt'), 'owner race change\n');
    git(repo.dir, ['add', 'owner-race.txt']);
    gitCommit(repo.dir, 'owner advances main');
    racedTip = git(repo.dir, ['rev-parse', 'HEAD']);
  };
  const result = await runLocalMergeTrain({
    repoRoot: repo.dir,
    targetBranch: 'main',
    candidates: [candidate],
    config: { maxTrainSize: 4 },
    policy,
    ciRunner: () => passingResult(),
    gateInputFor: gate.gateInputFor,
    now: NOW,
    commitDate: COMMIT_DATE,
    beforeRefUpdate,
  });

  assert.notEqual(racedTip, repo.baseSha);
  assert.equal(result.status, 'completed');
  assert.equal(result.rounds, 2);
  assert.equal(result.attempts.length, 2);
  const [stale, fresh] = result.attempts;
  assert.equal(stale.outcome, 'stale_target');
  assert.equal(stale.stage, 'gate-toctou');
  assert.equal(stale.gateDecision.decision, 'reject');
  assert.ok(stale.gateDecision.findingCodes.includes('target/base_moved'));
  assert.equal(stale.baseSha, repo.baseSha);
  assert.equal(fresh.outcome, 'merged');
  assert.equal(fresh.baseSha, racedTip, 'fresh train is composed on the new live tip');
  assert.equal(fresh.gateDecision.decision, 'pass');
  assert.notEqual(stale.commitSha, fresh.commitSha, 'fresh candidate SHA for the fresh base/tree');
  assert.notEqual(stale.trainId, fresh.trainId);
  assert.deepEqual(result.mergedCandidates, ['A']);
  assert.equal(result.tipShaAfter, fresh.mergedSha);
  assert.equal(git(repo.dir, ['rev-parse', 'main']), fresh.mergedSha);
  assert.equal(git(repo.dir, ['rev-parse', 'main~1']), racedTip, 'owner commit preserved as the parent');
  assert.equal(git(repo.dir, ['rev-parse', 'main~2']), repo.baseSha);
  assert.equal(readFileSync(join(repo.dir, 'owner-race.txt'), 'utf8'), 'owner race change\n');
  assert.equal(readFileSync(join(repo.dir, candidateFile('A')), 'utf8'), 'candidate A\n');
  assert.equal(git(repo.dir, ['rev-list', '--count', `${repo.baseSha}..main`]), '2', 'owner commit + one rebuilt candidate commit');
  assert.equal(gate.calls.length, 2);
  assert.equal(gate.calls[0].commitSha, stale.commitSha);
  assert.equal(gate.calls[0].baseSha, repo.baseSha);
  assert.equal(gate.calls[1].commitSha, fresh.commitSha);
  assert.equal(gate.calls[1].baseSha, racedTip);
  assertWorktreesClean(repo);
  assert.equal(existsSync(stale.workspacePath), false);
  assert.equal(existsSync(fresh.workspacePath), false);
});

test('real git: target moving during CI rejects the stale candidate at the gate and replans a fresh train on the new tip', async (t) => {
  const repo = initRepo('toctou-ci');
  t.after(repo.cleanup);
  const aSha = addCandidateCommit(repo, 'A');
  const candidate = makeCandidate(repo, 'A', aSha, { priority: 10 });
  const policy = makePolicy();
  const gate = makeGateInputFor(policy);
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
  const result = await runLocalMergeTrain({
    repoRoot: repo.dir,
    targetBranch: 'main',
    candidates: [candidate],
    config: { maxTrainSize: 4 },
    policy,
    ciRunner,
    gateInputFor: gate.gateInputFor,
    now: NOW,
    commitDate: COMMIT_DATE,
  });

  assert.equal(ciCalls, 2);
  assert.equal(result.rounds, 2);
  const [stale, fresh] = result.attempts;
  assert.equal(stale.outcome, 'stale_target');
  assert.equal(stale.stage, 'gate-toctou', 'the w781 gate rejects the stale base before any ref update');
  assert.equal(stale.gateDecision.decision, 'reject');
  assert.ok(stale.gateDecision.findingCodes.includes('target/base_moved'));
  assert.equal(fresh.outcome, 'merged');
  assert.equal(fresh.baseSha, racedTip);
  assert.equal(fresh.gateDecision.decision, 'pass');
  assert.notEqual(stale.commitSha, fresh.commitSha);
  assert.deepEqual(result.mergedCandidates, ['A']);
  assert.equal(result.tipShaAfter, fresh.mergedSha);
  assert.equal(result.tipShaAfter, fresh.gateDecision.binding.commitSha);
  assert.equal(git(repo.dir, ['rev-parse', 'main~1']), racedTip);
  assert.equal(readFileSync(join(repo.dir, 'owner-race-ci.txt'), 'utf8'), 'owner race during CI\n');
  assert.equal(readFileSync(join(repo.dir, candidateFile('A')), 'utf8'), 'candidate A\n');
  assert.equal(gate.calls.length, 2);
  assert.equal(gate.calls[0].baseSha, repo.baseSha);
  assert.equal(gate.calls[1].baseSha, racedTip);
  assertWorktreesClean(repo);
});

test('real git: identical repository state and fixed commitDate replay to identical plan ids, train ids and composed SHAs', async (t) => {
  const build = (label) => {
    const repo = initRepo(label);
    const aSha = addCandidateCommit(repo, 'A', { files: { 'a.txt': 'alpha\n' }, message: 'candidate A' });
    const bSha = addCandidateCommit(repo, 'B', { files: { 'b.txt': 'beta\n' }, message: 'candidate B' });
    return {
      repo,
      candidates: [
        makeCandidate(repo, 'A', aSha, { priority: 20 }),
        makeCandidate(repo, 'B', bSha, { priority: 10 }),
      ],
    };
  };
  const one = build('replay-one');
  const two = build('replay-two');
  t.after(() => { one.repo.cleanup(); two.repo.cleanup(); });
  assert.equal(one.repo.baseSha, two.repo.baseSha, 'fixed identity/date fixtures are byte-identical');
  assert.deepEqual(one.candidates.map((c) => c.commitSha), two.candidates.map((c) => c.commitSha));

  const first = await runTrain(one.repo, one.candidates);
  const second = await runTrain(two.repo, two.candidates);
  assert.deepEqual(first.result.planIds, second.result.planIds);
  assert.deepEqual(first.result.attempts.map((a) => a.trainId), second.result.attempts.map((a) => a.trainId));
  assert.deepEqual(
    first.result.attempts.map((a) => a.appliedEntries.map((e) => e.appliedCommitSha)),
    second.result.attempts.map((a) => a.appliedEntries.map((e) => e.appliedCommitSha)),
  );
  assert.equal(first.result.tipShaAfter, second.result.tipShaAfter);
  assert.equal(first.result.merged[0].mergedSha, second.result.merged[0].mergedSha);
  assert.deepEqual(first.result.mergedCandidates, second.result.mergedCandidates);
  assert.deepEqual(first.result.mergedCandidates, ['A', 'B']);
});

// ---------------------------------------------------------------------------
// Stale evidence / SHA mismatch / fail-closed gate
// ---------------------------------------------------------------------------

test('real git: evidence bound to the wrong candidate SHA is rejected — nothing is merged and the rejected evidence is preserved', async (t) => {
  const repo = initRepo('stale-evidence');
  t.after(repo.cleanup);
  const aSha = addCandidateCommit(repo, 'A');
  const candidate = makeCandidate(repo, 'A', aSha);
  const policy = makePolicy();
  const gate = makeGateInputFor(policy, {
    // Deliberately stale evidence: bound to the original source commit/tree,
    // not to the composed train candidate commit/tree.
    evidenceOverride: (ctx) => ({
      commitSha: ctx.entries[0].sourceCommitSha,
      treeHash: ctx.entries[0].sourceTreeHash,
    }),
  });
  let ciCalls = 0;
  const result = await runLocalMergeTrain({
    repoRoot: repo.dir,
    targetBranch: 'main',
    candidates: [candidate],
    config: { maxTrainSize: 4 },
    policy,
    ciRunner: () => { ciCalls += 1; return passingResult(); },
    gateInputFor: gate.gateInputFor,
    now: NOW,
    commitDate: COMMIT_DATE,
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.rounds, 1);
  assert.equal(result.ciRuns, 1);
  assert.equal(ciCalls, 1);
  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['A']);
  const isolated = result.isolated[0];
  assert.equal(isolated.reason, 'gate_rejected');
  assert.equal(isolated.stage, 'gate');
  assert.equal(isolated.gateDecision.decision, 'reject');
  assert.ok(isolated.gateDecision.findingCodes.includes('evidence/commit_mismatch'));
  assert.ok(isolated.evidenceSet.length === 2, 'rejected evidence records are preserved on the isolation record');
  assert.equal(isolated.ciResult.status, 'pass');
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha, 'no ref movement without a gate pass');
  assert.equal(existsSync(join(repo.dir, candidateFile('A'))), false);
  assert.equal(git(repo.dir, ['rev-parse', 'feat/A']), aSha);
  assert.equal(gate.calls.length, 1);
  assert.notEqual(gate.calls[0].commitSha, aSha, 'the composed commit differs from the source commit');
  assert.equal(gate.calls[0].repoId.length > 0, true);
  assertWorktreesClean(repo);
});

test('real git: a candidate whose declared tree hash does not match git is rejected at precheck and never reaches CI', async (t) => {
  const repo = initRepo('sha-mismatch');
  t.after(repo.cleanup);
  const aSha = addCandidateCommit(repo, 'A');
  const candidate = {
    ...makeCandidate(repo, 'A', aSha),
    treeHash: 'a'.repeat(40),
  };
  let ciCalls = 0;
  const { result, gateCalls } = await runTrain(repo, [candidate], {
    ciRunner: () => { ciCalls += 1; return passingResult(); },
  });
  assert.equal(result.rounds, 1);
  assert.equal(result.ciRuns, 0);
  assert.equal(ciCalls, 0);
  assert.equal(gateCalls.length, 0);
  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['A']);
  assert.equal(result.isolated[0].reason, 'candidate_mismatch');
  assert.equal(result.isolated[0].stage, 'precheck');
  assert.equal(result.isolated[0].commitSha, null, 'nothing was composed for a mismatched candidate');
  assert.equal(result.attempts[0].mismatch.candidateId, 'A');
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha);
  assert.equal(existsSync(join(repo.dir, candidateFile('A'))), false);
  assertWorktreesClean(repo);
});

test('real git: malformed gate input (no evidence) fails closed with evidence/missing — no merge', async (t) => {
  const repo = initRepo('no-evidence');
  t.after(repo.cleanup);
  const candidate = makeCandidate(repo, 'A', addCandidateCommit(repo, 'A'));
  const policy = makePolicy();
  const { result } = await runTrain(repo, [candidate], {
    gateInputFor: () => ({ evidenceSet: [] }),
  });
  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['A']);
  assert.equal(result.isolated[0].reason, 'gate_rejected');
  assert.ok(result.isolated[0].gateDecision.findingCodes.includes('evidence/missing'));
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha);
  assert.equal(policy.requiredArchitectures.length, 2);
  assertWorktreesClean(repo);
});

test('real git: gate input that returns nothing is a failed attempt, not a merge', async (t) => {
  const repo = initRepo('bad-gate-input');
  t.after(repo.cleanup);
  const candidate = makeCandidate(repo, 'A', addCandidateCommit(repo, 'A'));
  const { result } = await runTrain(repo, [candidate], { gateInputFor: () => null });
  assert.deepEqual(result.mergedCandidates, []);
  assert.deepEqual(result.isolatedCandidates, ['A']);
  assert.equal(result.isolated[0].reason, 'gate_input_invalid');
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha);
  assertWorktreesClean(repo);
});

// ---------------------------------------------------------------------------
// No force push, fast-forward only
// ---------------------------------------------------------------------------

test('real git: merges are fast-forward only — no force push, no merge commits, no remote update, original base preserved', async (t) => {
  const repo = initRepo('no-force');
  t.after(repo.cleanup);
  const bare = mkdtempSync(join(tmpdir(), 'shall-merge-train-remote-'));
  t.after(() => rmSync(bare, { recursive: true, force: true }));
  git(bare, ['init', '--bare', '--quiet']);
  git(repo.dir, ['remote', 'add', 'origin', bare]);

  const GIT_ENV_OPTIONS = () => ({ encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  const remoteRefs = () => {
    try {
      return execFileSync('git', ['--git-dir', bare, 'show-ref'], GIT_ENV_OPTIONS()).trim();
    } catch {
      return '';
    }
  };

  const candidates = [
    makeCandidate(repo, 'A', addCandidateCommit(repo, 'A'), { priority: 20 }),
    makeCandidate(repo, 'B', addCandidateCommit(repo, 'B'), { priority: 10 }),
  ];
  assert.equal(remoteRefs(), '');
  const { result } = await runTrain(repo, candidates, { config: { maxTrainSize: 4 } });
  assert.deepEqual(result.mergedCandidates, ['A', 'B']);

  assert.equal(remoteRefs(), '', 'no ref was pushed to the configured remote');
  assert.equal(git(repo.dir, ['for-each-ref', '--format=%(refname)', 'refs/remotes']), '', 'no remote-tracking refs created');
  assert.equal(git(repo.dir, ['rev-list', '--merges', `${repo.baseSha}..main`]), '', 'no merge commits');
  assert.equal(git(repo.dir, ['merge-base', '--is-ancestor', repo.baseSha, 'main']), '', 'original base is still an ancestor (no rewrite)');
  assert.equal(git(repo.dir, ['rev-list', '--count', `${repo.baseSha}..main`]), '2');

  // Static wiring check: the orchestrator never invokes push/fetch/pull git subcommands.
  const source = readFileSync(fileURLToPath(new URL('../src/localMergeTrainGit.js', import.meta.url)), 'utf8');
  assert.equal(/['"](?:push|fetch|pull)['"]/.test(source), false, 'no push/fetch/pull subcommand in the orchestrator');
  assert.equal(/--force-with-lease|push\s+--force|--force\s+origin/.test(source), false, 'no force-push flag in the orchestrator');
  // `--force` appears only on `git worktree remove` for the disposable temp workspace.
  assert.equal((source.match(/--force/g) ?? []).length, 1);
  assert.match(source, /'worktree', 'remove', '--force'/);
});

// ---------------------------------------------------------------------------
// Owner worktree preserved / workspace cleanup
// ---------------------------------------------------------------------------

test('real git: a dirty target worktree blocks the merge, preserves owner edits and cleans the disposable workspace', async (t) => {
  const repo = initRepo('dirty');
  t.after(repo.cleanup);
  const candidate = makeCandidate(repo, 'A', addCandidateCommit(repo, 'A'));
  writeFileSync(join(repo.dir, 'README.md'), 'owner is editing this\n');

  const { result, gateCalls } = await runTrain(repo, [candidate], { config: { maxTrainSize: 4 } });
  assert.equal(result.status, 'blocked');
  assert.equal(result.stopReason, 'target_worktree_dirty');
  assert.deepEqual(result.mergedCandidates, []);
  assert.equal(result.attempts.length, 1);
  assert.equal(result.attempts[0].outcome, 'blocked');
  assert.equal(result.attempts[0].stage, 'ref-update');
  assert.equal(result.attempts[0].gateDecision.decision, 'pass', 'the gate passed but the ref update refused a dirty worktree');
  assert.equal(gateCalls.length, 1);
  assert.equal(git(repo.dir, ['rev-parse', 'main']), repo.baseSha, 'target ref untouched');
  assert.equal(readFileSync(join(repo.dir, 'README.md'), 'utf8'), 'owner is editing this\n', 'owner uncommitted file preserved byte-for-byte');
  assert.equal(existsSync(join(repo.dir, candidateFile('A'))), false);
  assert.match(git(repo.dir, ['status', '--porcelain']), /README\.md/);
  assert.equal(worktreeCount(repo.dir), 1, 'disposable train worktree cleaned up');
  assert.equal(existsSync(result.attempts[0].workspacePath), false);
  assert.equal(existsSync(dirname(result.attempts[0].workspacePath)), false);
});

// ---------------------------------------------------------------------------
// CI result normalisation
// ---------------------------------------------------------------------------

test('CI result normalisation is fail-closed and preserves evidence fields', () => {
  assert.equal(normalizeLocalMergeTrainCiResult({ status: 'pass' }).status, 'pass');
  assert.equal(normalizeLocalMergeTrainCiResult({ status: 'ok' }).status, 'pass');
  assert.equal(normalizeLocalMergeTrainCiResult({ ok: true }).status, 'pass');
  assert.equal(normalizeLocalMergeTrainCiResult(true).status, 'pass');
  assert.equal(normalizeLocalMergeTrainCiResult({ status: 'fail' }).status, 'fail');
  assert.equal(normalizeLocalMergeTrainCiResult(false).status, 'fail');
  assert.equal(normalizeLocalMergeTrainCiResult(undefined).status, 'fail');
  assert.equal(normalizeLocalMergeTrainCiResult(null).status, 'fail');
  assert.equal(normalizeLocalMergeTrainCiResult('nonsense').status, 'fail');
  assert.equal(normalizeLocalMergeTrainCiResult({ status: 'weird' }).status, 'fail');
  assert.equal(normalizeLocalMergeTrainCiResult({ status: 'transient' }).status, 'transient');
  assert.equal(normalizeLocalMergeTrainCiResult({ ok: false, transient: true }).status, 'transient');
  const raw = passingResult();
  const normalized = normalizeLocalMergeTrainCiResult(raw);
  assert.equal(normalized.status, 'pass');
  assert.equal(normalized.architectures.arm64.checks.length, 3, 'evidence-bearing fields survive normalisation');
  assert.equal(normalized.logDigest, LOG_DIGEST);
});

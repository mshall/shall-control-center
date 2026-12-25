// P0-CI-MERGE-GATE — real local git tests for the controlled Local CI merge
// gate integrator. Every test uses a throwaway temp git repository, the real
// git binary and synthetic files only. No network, GitHub API, push, fetch,
// credentials, provider or external service is involved.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createLocalCIEvidence,
  createLocalCIPolicy,
  digestLocalCIEvidence,
} from '../../../packages/shall-product/src/localCIEvidenceGate.js';
import {
  integrateLocalCICandidate,
  collectLocalCICandidateContext,
  deriveLocalCIRepoId,
} from '../src/localCIMergeGateIntegrator.js';

const sha256 = (text) => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
const NOW = '2026-12-25T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const iso = (ms) => new Date(ms).toISOString();
const POLICY_ID = 'real-git-policy';
const CONFIG = Object.freeze({ 'node:test': sha256('node --test config'), 'package.json': sha256('package.json') });
const LOCK = Object.freeze({ 'package-lock.json': sha256('lock-v1') });
const RUNTIME = Object.freeze({ node: 'v24.15.0', npm: '11.6.0' });
const TOOLCHAIN = Object.freeze({ git: '2.54.0' });
const ARTIFACTS = Object.freeze({ 'test-results.json': sha256('results-v1') });
const LOG_DIGEST = sha256('log-v1');

// ---------------------------------------------------------------------------
// Temp repo helpers (real git)
// ---------------------------------------------------------------------------

const GIT_ENV = Object.freeze({
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_AUTHOR_NAME: 'Local CI Gate Test',
  GIT_AUTHOR_EMAIL: 'ci-gate-test@example.invalid',
  GIT_COMMITTER_NAME: 'Local CI Gate Test',
  GIT_COMMITTER_EMAIL: 'ci-gate-test@example.invalid',
});

function gitRaw(dir, args) {
  return execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
}

function git(dir, args) {
  return gitRaw(dir, args).trim();
}

function gitCommit(dir, message) {
  git(dir, ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '--quiet', '-m', message]);
}

function initRepo(label) {
  const dir = mkdtempSync(join(tmpdir(), `shall-ci-gate-${label}-`));
  git(dir, ['init', '--quiet', '--initial-branch=main']);
  writeFileSync(join(dir, 'README.md'), 'local ci gate fixture\n');
  writeFileSync(join(dir, 'feature.mjs'), 'export const value = 1;\n');
  git(dir, ['add', '-A']);
  gitCommit(dir, 'base');
  const baseSha = git(dir, ['rev-parse', 'HEAD']);
  return { dir, baseSha, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function makeCandidateCommit(repo, { branch = 'feature-a', file = 'feature.mjs', content = 'export const value = 2;\n' } = {}) {
  git(repo.dir, ['checkout', '--quiet', '-b', branch]);
  writeFileSync(join(repo.dir, file), content);
  git(repo.dir, ['add', '-A']);
  gitCommit(repo.dir, `candidate ${branch}`);
  const sha = git(repo.dir, ['rev-parse', 'HEAD']);
  git(repo.dir, ['checkout', '--quiet', 'main']);
  return sha;
}

function worktreeCount(dir) {
  return git(dir, ['worktree', 'list', '--porcelain']).split('\n').filter((line) => line.startsWith('worktree ')).length;
}

// ---------------------------------------------------------------------------
// Gate fixture builders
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
    ownership: { requiredOwnerId: 'dev-1', requiredTaskId: 'task-1', requiredBranch: 'main' },
    mergeAuthorization: { authorizedActors: ['merger-1'], authorizedRoles: ['maintainer'] },
    requiredRuntimeVersions: { node: RUNTIME.node },
  });
}

const GOOD_CHECKS = Object.freeze([
  { id: 'unit', category: 'test', status: 'pass', mandatory: true },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
  { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
]);

function makeEvidence(context, overrides = {}) {
  const checks = overrides.checks ?? GOOD_CHECKS.map((check) => ({ ...check }));
  const counted = { pass: 0, fail: 0, skip: 0 };
  for (const check of checks) counted[check.status] += 1;
  const base = {
    schema: 'shall.localCI.evidence.v1',
    version: 1,
    evidenceId: 'ev-arm64-1',
    repoId: context.repoId,
    branch: 'main',
    commitSha: context.commitSha,
    treeHash: context.treeHash,
    baseSha: context.baseSha,
    candidateId: 'cand-1',
    mergeTrainId: null,
    deviceId: 'device-arm64-1',
    os: 'darwin',
    architecture: 'arm64',
    runtimeVersions: { ...RUNTIME },
    toolchainVersions: { ...TOOLCHAIN },
    lockfileHashes: { ...LOCK },
    configHashes: { ...CONFIG },
    suiteId: 'suite:local-ci',
    startedAt: iso(NOW_MS - 180_000),
    endedAt: iso(NOW_MS - 60_000),
    outcomes: counted,
    checks,
    artifactHashes: { ...ARTIFACTS },
    logDigest: LOG_DIGEST,
    policyId: POLICY_ID,
    policyVersion: 1,
  };
  return createLocalCIEvidence({ ...base, ...overrides, checks });
}

function makeX86Evidence(context, overrides = {}) {
  return makeEvidence(context, {
    evidenceId: 'ev-x86_64-1',
    deviceId: 'device-x86_64-1',
    os: 'linux',
    architecture: 'x86_64',
    ...overrides,
  });
}

function makeCandidate(context, overrides = {}) {
  return {
    candidateId: 'cand-1',
    repoId: context.repoId,
    branch: 'main',
    commitSha: context.commitSha,
    treeHash: context.treeHash,
    baseSha: context.baseSha,
    targetTipSha: context.baseSha,
    mergeTrainId: null,
    taskId: 'task-1',
    configHashes: { ...CONFIG },
    lockfileHashes: { ...LOCK },
    runtimeVersions: { ...RUNTIME },
    toolchainVersions: { ...TOOLCHAIN },
    ownership: { ownerId: 'dev-1', taskId: 'task-1', branch: 'main', status: 'active' },
    reviews: [
      {
        id: 'review-1', reviewerId: 'reviewer-1', role: 'reviewer', state: 'approved',
        commitSha: context.commitSha, at: iso(NOW_MS - 300_000),
      },
    ],
    mergeAuthorization: {
      authorizationId: 'auth-1',
      actorId: 'merger-1',
      role: 'maintainer',
      commitSha: context.commitSha,
      baseSha: context.baseSha,
      policyId: POLICY_ID,
      policyVersion: 1,
      issuedAt: iso(NOW_MS - 200_000),
      expiresAt: iso(NOW_MS + 60 * 60 * 1000),
    },
    blockingFindings: [],
    ...overrides,
  };
}

function contextFor(repo, commitSha) {
  return collectLocalCICandidateContext({ repoRoot: repo.dir, branch: 'main', commitSha });
}

function integrate(repo, context, overrides = {}) {
  return integrateLocalCICandidate({
    repoRoot: repo.dir,
    branch: 'main',
    candidate: overrides.candidate ?? makeCandidate(context, overrides.candidateOverrides),
    evidenceSet: overrides.evidenceSet ?? [makeEvidence(context), makeX86Evidence(context)],
    policy: overrides.policy ?? makePolicy(),
    requirements: overrides.requirements ?? { now: overrides.now ?? NOW },
    ...(overrides.beforeRefUpdate ? { beforeRefUpdate: overrides.beforeRefUpdate } : {}),
    ...(overrides.repoId !== undefined ? { repoId: overrides.repoId } : {}),
  });
}

function hasFinding(decision, code) {
  return decision?.findings?.some((finding) => finding.code === code) ?? false;
}

// ---------------------------------------------------------------------------
// Real git integration proof
// ---------------------------------------------------------------------------

test('real git: a gated candidate is fast-forwarded to exactly its commit/tree only after a pass', (t) => {
  const repo = initRepo('pass');
  t.after(repo.cleanup);
  const candidateSha = makeCandidateCommit(repo);
  const context = contextFor(repo, candidateSha);
  const gateDecisionBefore = { ref: repo.baseSha, tree: git(repo.dir, ['rev-parse', 'main^{tree}']), worktrees: worktreeCount(repo.dir) };
  assert.equal(context.baseSha, repo.baseSha);
  assert.equal(context.repoId, deriveLocalCIRepoId({ repoRoot: repo.dir, commitSha: candidateSha }));

  // The caller-supplied targetTipSha is deliberately bogus: the adapter must
  // ignore it and bind the live git tip instead.
  const candidate = makeCandidate(context, { targetTipSha: 'f'.repeat(40) });
  const result = integrate(repo, context, { candidate });

  assert.equal(result.status, 'merged', JSON.stringify(result.decision?.findings ?? result));
  assert.equal(result.merged, true);
  assert.equal(result.gateDecision.decision, 'pass');
  assert.equal(result.candidateSha, candidateSha);
  assert.equal(result.mergedSha, candidateSha, 'fast-forward merged commit is the exact candidate SHA');
  assert.equal(result.mergedTreeHash, context.treeHash, 'merged tree equals candidate tree hash');
  assert.equal(result.treeMatchesCandidate, true);
  assert.equal(result.fastForward, true);
  assert.equal(result.updatedVia, 'ff-merge');
  assert.equal(result.targetShaBefore, repo.baseSha);
  assert.equal(result.targetShaAfter, candidateSha);
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main']), candidateSha);
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main^{tree}']), context.treeHash);
  assert.equal(readFileSync(join(repo.dir, 'feature.mjs'), 'utf8'), 'export const value = 2;\n');
  assert.equal(git(repo.dir, ['status', '--porcelain']), '', 'target worktree is clean after the fast-forward');
  assert.equal(git(repo.dir, ['merge-base', '--is-ancestor', repo.baseSha, candidateSha]) === '', true);
  assert.equal(worktreeCount(repo.dir), gateDecisionBefore.worktrees, 'no leftover worktrees');
  assert.equal(result.gateBindingDigest, result.gateDecision.bindingDigest);
});

test('real git: stale evidence rejects before any ref movement and leaves the failed change isolated', (t) => {
  const repo = initRepo('stale');
  t.after(repo.cleanup);
  const candidateSha = makeCandidateCommit(repo);
  const context = contextFor(repo, candidateSha);
  const mainTreeBefore = git(repo.dir, ['rev-parse', 'main^{tree}']);
  const lateNow = iso(NOW_MS + 2 * 60 * 60 * 1000); // 2h later: evidence older than 1h freshness

  const result = integrate(repo, context, {
    requirements: { now: lateNow },
  });
  assert.equal(result.status, 'rejected');
  assert.equal(result.merged, false);
  assert.equal(result.stage, 'gate');
  assert.equal(result.decision.decision, 'reject');
  assert.ok(hasFinding(result.decision, 'evidence/stale'), result.decision.findingCodes.join(','));
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main']), repo.baseSha, 'target branch did not move');
  assert.equal(git(repo.dir, ['rev-parse', 'main^{tree}']), mainTreeBefore, 'target tree unchanged');
  assert.equal(readFileSync(join(repo.dir, 'feature.mjs'), 'utf8'), 'export const value = 1;\n', 'failed change never reached main worktree');
  assert.equal(readFileSync(join(repo.dir, 'README.md'), 'utf8'), 'local ci gate fixture\n');
  assert.equal(git(repo.dir, ['status', '--porcelain']), '');
  assert.equal(worktreeCount(repo.dir), 1);
  // The candidate commit still exists on its own branch; it was simply not merged.
  assert.equal(git(repo.dir, ['rev-parse', 'feature-a']), candidateSha);
});

test('real git: target branch movement between candidate context and merge is rejected (base drift)', (t) => {
  const repo = initRepo('base-moved');
  t.after(repo.cleanup);
  const candidateSha = makeCandidateCommit(repo);
  const context = contextFor(repo, candidateSha); // baseSha = original main tip
  // Another owner advances main after the candidate/evidence were produced.
  writeFileSync(join(repo.dir, 'unrelated.txt'), 'owner change\n');
  git(repo.dir, ['add', '-A']);
  gitCommit(repo.dir, 'owner advances main');
  const newMain = git(repo.dir, ['rev-parse', 'HEAD']);
  assert.notEqual(newMain, context.baseSha);

  const result = integrate(repo, context);
  assert.equal(result.status, 'rejected');
  assert.equal(result.stage, 'gate');
  assert.ok(hasFinding(result.decision, 'target/base_moved'), result.decision.findingCodes.join(','));
  assert.equal(result.targetShaBefore, newMain);
  assert.equal(result.targetShaAfter, newMain);
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main']), newMain);
  assert.equal(readFileSync(join(repo.dir, 'feature.mjs'), 'utf8'), 'export const value = 1;\n');
  assert.equal(readFileSync(join(repo.dir, 'unrelated.txt'), 'utf8'), 'owner change\n');
});

test('real git: a candidate tree hash that does not match its commit object is rejected before the gate', (t) => {
  const repo = initRepo('tree');
  t.after(repo.cleanup);
  const candidateSha = makeCandidateCommit(repo);
  const context = contextFor(repo, candidateSha);
  const candidate = makeCandidate(context, { treeHash: 'a'.repeat(40) });
  const result = integrate(repo, context, { candidate });
  assert.equal(result.status, 'rejected');
  assert.equal(result.stage, 'precheck');
  assert.equal(result.reason, 'candidate_tree_hash_mismatch');
  assert.equal(result.decision, null);
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main']), repo.baseSha);
  assert.equal(readFileSync(join(repo.dir, 'feature.mjs'), 'utf8'), 'export const value = 1;\n');
});

test('real git: target movement during the gate-to-ref-update window is rejected (no TOCTOU)', (t) => {
  const repo = initRepo('toctou');
  t.after(repo.cleanup);
  const candidateSha = makeCandidateCommit(repo);
  const context = contextFor(repo, candidateSha);

  let hookTip = null;
  const result = integrate(repo, context, {
    beforeRefUpdate: () => {
      // Simulate another owner committing to main after the first gate pass.
      writeFileSync(join(repo.dir, 'race.txt'), 'raced owner commit\n');
      git(repo.dir, ['add', '-A']);
      gitCommit(repo.dir, 'owner races the merge');
      hookTip = git(repo.dir, ['rev-parse', 'HEAD']);
    },
  });
  assert.ok(hookTip && hookTip !== repo.baseSha, 'hook advanced main');
  assert.equal(result.status, 'rejected');
  assert.equal(result.merged, false);
  assert.equal(result.stage, 'toctou');
  assert.ok(hasFinding(result.decision, 'target/base_moved'), result.decision.findingCodes.join(','));
  assert.equal(result.targetShaBefore, repo.baseSha);
  assert.equal(result.targetShaAfter, hookTip);
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main']), hookTip, 'raced owner commit preserved; candidate not merged');
  assert.equal(readFileSync(join(repo.dir, 'feature.mjs'), 'utf8'), 'export const value = 1;\n');
  assert.equal(readFileSync(join(repo.dir, 'race.txt'), 'utf8'), 'raced owner commit\n');
});

test('real git: failed train member is isolated — an allowed candidate merges, its stale sibling does not', (t) => {
  const repo = initRepo('train');
  t.after(repo.cleanup);
  // Two sibling candidates from the same base. A adds a new file, B modifies
  // feature.mjs. Both are prepared before either is integrated.
  const aSha = makeCandidateCommit(repo, { branch: 'feature-a', file: 'a.txt', content: 'candidate A\n' });
  const aContext = contextFor(repo, aSha);
  const bSha = makeCandidateCommit(repo, { branch: 'feature-b', file: 'feature.mjs', content: 'export const value = 99;\n' });
  const bContext = contextFor(repo, bSha);

  const aResult = integrateLocalCICandidate({
    repoRoot: repo.dir, branch: 'main',
    candidate: makeCandidate(aContext),
    evidenceSet: [makeEvidence(aContext), makeX86Evidence(aContext)],
    policy: makePolicy(), requirements: { now: NOW },
  });
  assert.equal(aResult.status, 'merged', JSON.stringify(aResult.decision?.findings ?? aResult));
  assert.equal(git(repo.dir, ['rev-parse', 'main']), aSha);
  assert.equal(readFileSync(join(repo.dir, 'a.txt'), 'utf8'), 'candidate A\n');

  // B's evidence was bound to the old base; after A landed, main moved. B is
  // rejected and its change never reaches main.
  const bResult = integrateLocalCICandidate({
    repoRoot: repo.dir, branch: 'main',
    candidate: makeCandidate(bContext),
    evidenceSet: [makeEvidence(bContext), makeX86Evidence(bContext)],
    policy: makePolicy(), requirements: { now: NOW },
  });
  assert.equal(bResult.status, 'rejected');
  assert.equal(bResult.merged, false);
  assert.ok(hasFinding(bResult.decision, 'target/base_moved'), bResult.decision.findingCodes.join(','));
  assert.equal(git(repo.dir, ['rev-parse', 'main']), aSha, 'main stays on the accepted candidate');
  assert.equal(readFileSync(join(repo.dir, 'feature.mjs'), 'utf8'), 'export const value = 1;\n', 'rejected sibling change is isolated');
  assert.equal(existsSync(join(repo.dir, 'b-only.txt')), false);
  assert.equal(git(repo.dir, ['rev-parse', 'feature-b']), bSha, 'rejected commit remains only on its own branch');
  assert.equal(git(repo.dir, ['status', '--porcelain']), '');

  // Evidence tampering after the fact (independent observation mismatch) also rejects with no ref change.
  const cSha = makeCandidateCommit(repo, { branch: 'feature-c', file: 'c.txt', content: 'candidate C\n' });
  const cContext = contextFor(repo, cSha);
  const cEvidence = [makeEvidence(cContext, { evidenceId: 'ev-c-1', candidateId: 'cand-c' }), makeX86Evidence(cContext, { evidenceId: 'ev-c-2', candidateId: 'cand-c' })];
  const cResult = integrateLocalCICandidate({
    repoRoot: repo.dir, branch: 'main',
    candidate: makeCandidate(cContext, { candidateId: 'cand-c' }),
    evidenceSet: cEvidence,
    policy: makePolicy(),
    requirements: { now: NOW, observedLogDigest: sha256('a different observed log'), observedArtifactHashes: ARTIFACTS },
  });
  assert.equal(cResult.status, 'rejected');
  assert.ok(hasFinding(cResult.decision, 'evidence/log_digest_mismatch'), cResult.decision.findingCodes.join(','));
  assert.equal(git(repo.dir, ['rev-parse', 'main']), aSha);
  assert.equal(existsSync(join(repo.dir, 'c.txt')), false);
});

test('real git: a dirty target worktree is refused without touching the owner files or ref', (t) => {
  const repo = initRepo('dirty');
  t.after(repo.cleanup);
  const candidateSha = makeCandidateCommit(repo);
  const context = contextFor(repo, candidateSha);
  writeFileSync(join(repo.dir, 'README.md'), 'owner is editing this\n');
  const result = integrate(repo, context);
  assert.equal(result.status, 'rejected');
  assert.equal(result.stage, 'ref-update');
  assert.equal(result.reason, 'target_worktree_dirty');
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main']), repo.baseSha);
  assert.equal(readFileSync(join(repo.dir, 'README.md'), 'utf8'), 'owner is editing this\n', 'dirty owner file preserved byte-for-byte');
  assert.equal(readFileSync(join(repo.dir, 'feature.mjs'), 'utf8'), 'export const value = 1;\n');
  assert.match(git(repo.dir, ['status', '--porcelain']), /README\.md/);
});

test('real git: a target branch that is not checked out is advanced by exact compare-and-swap update-ref', (t) => {
  const repo = initRepo('cas');
  t.after(repo.cleanup);
  const candidateSha = makeCandidateCommit(repo);
  const context = contextFor(repo, candidateSha);
  git(repo.dir, ['checkout', '--quiet', '--detach', repo.baseSha]); // main is no longer checked out
  const headBefore = git(repo.dir, ['rev-parse', 'HEAD']);
  const result = integrate(repo, context);
  assert.equal(result.status, 'merged', JSON.stringify(result.decision?.findings ?? result));
  assert.equal(result.updatedVia, 'update-ref');
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main']), candidateSha);
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main^{tree}']), context.treeHash);
  assert.equal(git(repo.dir, ['rev-parse', 'HEAD']), headBefore, 'detached HEAD checkout was not touched');
  assert.equal(readFileSync(join(repo.dir, 'feature.mjs'), 'utf8'), 'export const value = 1;\n');
});

test('real git: evidence observed-hash verification and wrong-tree candidate reject through the adapter', (t) => {
  const repo = initRepo('integrity');
  t.after(repo.cleanup);
  const candidateSha = makeCandidateCommit(repo);
  const context = contextFor(repo, candidateSha);
  const evidenceSet = [makeEvidence(context), makeX86Evidence(context)];

  // Re-sealed artifact tampering detected by independent observation.
  const tampered = { ...evidenceSet[0], artifactHashes: { ...evidenceSet[0].artifactHashes, 'test-results.json': sha256('tampered') } };
  tampered.digest = digestLocalCIEvidence(tampered);
  const tamperedResult = integrate(repo, context, {
    evidenceSet: [tampered, evidenceSet[1]],
    requirements: { now: NOW, observedArtifactHashes: ARTIFACTS, observedLogDigest: LOG_DIGEST },
  });
  assert.equal(tamperedResult.status, 'rejected');
  assert.ok(hasFinding(tamperedResult.decision, 'evidence/artifact_digest_mismatch'), tamperedResult.decision.findingCodes.join(','));
  assert.equal(git(repo.dir, ['rev-parse', 'refs/heads/main']), repo.baseSha);

  // Observed hashes matching the evidence let the same candidate merge.
  const ok = integrate(repo, context, {
    requirements: { now: NOW, observedArtifactHashes: ARTIFACTS, observedLogDigest: LOG_DIGEST },
  });
  assert.equal(ok.status, 'merged');
  assert.equal(ok.mergedSha, candidateSha);
});

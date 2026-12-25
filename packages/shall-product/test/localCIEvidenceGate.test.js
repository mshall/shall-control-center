import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  LOCAL_CI_EVIDENCE_SCHEMA,
  LOCAL_CI_POLICY_SCHEMA,
  LOCAL_CI_DECISION_SCHEMA,
  LocalCIGateError,
  createLocalCIEvidence,
  createLocalCIPolicy,
  evaluateLocalCIMergeGate,
  verifyLocalCIMergeGateDecision,
  validateLocalCIEvidence,
  digestLocalCIEvidence,
  digestLocalCICandidate,
  localCICanonicalJson,
  localCISha256,
} from '../src/localCIEvidenceGate.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const sha256 = (text) => `sha256:${createHash('sha256').update(text, 'utf8').digest('hex')}`;
const gitSha = (text) => createHash('sha1').update(text, 'utf8').digest('hex');

const NOW = '2026-12-25T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const iso = (ms) => new Date(ms).toISOString();
const REPO = 'local-repo:fixture-1';
const BRANCH = 'main';
const COMMIT = gitSha('candidate-commit-1');
const TREE = gitSha('candidate-tree-1');
const BASE = gitSha('base-1');
const OTHER_COMMIT = gitSha('other-commit');
const OTHER_TREE = gitSha('other-tree');
const OTHER_BASE = gitSha('other-base');
const CONFIG = Object.freeze({ 'package.json': sha256('package-json-v1'), 'node:test': sha256('test-cfg-v1') });
const LOCK = Object.freeze({ 'package-lock.json': sha256('lock-v1') });
const RUNTIME = Object.freeze({ node: 'v24.15.0', npm: '11.6.0' });
const TOOLCHAIN = Object.freeze({ git: '2.54.0', compiler: 'clang-17' });
const ARTIFACTS = Object.freeze({ 'test-results.json': sha256('results-v1'), 'build-output.tar': sha256('build-v1') });
const LOG_DIGEST = sha256('log-v1');
const POLICY_ID = 'fixture-policy';

const REQUIRED_CHECKS = Object.freeze([
  { id: 'unit', category: 'test', status: 'pass', mandatory: true },
  { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
  { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
]);

function outcomeCounts(checks) {
  const counts = { pass: 0, fail: 0, skip: 0 };
  for (const check of checks) counts[check.status] += 1;
  return counts;
}

function makeEvidence(overrides = {}) {
  const checks = overrides.checks ?? REQUIRED_CHECKS.map((check) => ({ ...check }));
  const base = {
    schema: LOCAL_CI_EVIDENCE_SCHEMA,
    version: 1,
    evidenceId: 'ev-arm64-1',
    repoId: REPO,
    branch: BRANCH,
    commitSha: COMMIT,
    treeHash: TREE,
    baseSha: BASE,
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
    outcomes: outcomeCounts(checks),
    checks,
    artifactHashes: { ...ARTIFACTS },
    logDigest: LOG_DIGEST,
    policyId: POLICY_ID,
    policyVersion: 1,
  };
  return createLocalCIEvidence({ ...base, ...overrides, checks });
}

function makeX86Evidence(overrides = {}) {
  return makeEvidence({
    evidenceId: 'ev-x86_64-1',
    deviceId: 'device-x86_64-1',
    os: 'linux',
    architecture: 'x86_64',
    ...overrides,
  });
}

function makePolicy(overrides = {}) {
  return createLocalCIPolicy({
    schema: LOCAL_CI_POLICY_SCHEMA,
    policyId: POLICY_ID,
    version: 1,
    requiredTests: ['unit'],
    requiredSecurityChecks: ['secret-scan'],
    requiredArchitectureChecks: ['arch-smoke'],
    requiredArchitectures: ['arm64', 'x86_64'],
    freshness: { maxEvidenceAgeMs: 60 * 60 * 1000, maxFutureSkewMs: 60_000 },
    review: { minimumApprovals: 1, requiredReviewers: ['reviewer-1'], requiredRoles: ['reviewer'] },
    ownership: { requiredOwnerId: 'dev-1', requiredTaskId: 'task-1', requiredBranch: BRANCH },
    mergeAuthorization: { authorizedActors: ['merger-1'], authorizedRoles: ['maintainer'] },
    requiredRuntimeVersions: { node: RUNTIME.node },
    requiredToolchainVersions: {},
    ...overrides,
  });
}

function makeCandidate(overrides = {}) {
  const base = {
    candidateId: 'cand-1',
    repoId: REPO,
    branch: BRANCH,
    commitSha: COMMIT,
    treeHash: TREE,
    baseSha: BASE,
    targetTipSha: BASE,
    mergeTrainId: null,
    taskId: 'task-1',
    configHashes: { ...CONFIG },
    lockfileHashes: { ...LOCK },
    runtimeVersions: { ...RUNTIME },
    toolchainVersions: { ...TOOLCHAIN },
    ownership: { ownerId: 'dev-1', taskId: 'task-1', branch: BRANCH, status: 'active' },
    reviews: [
      { id: 'review-1', reviewerId: 'reviewer-1', role: 'reviewer', state: 'approved', commitSha: COMMIT, at: iso(NOW_MS - 300_000) },
    ],
    mergeAuthorization: {
      authorizationId: 'auth-1',
      actorId: 'merger-1',
      role: 'maintainer',
      commitSha: COMMIT,
      baseSha: BASE,
      policyId: POLICY_ID,
      policyVersion: 1,
      issuedAt: iso(NOW_MS - 200_000),
      expiresAt: iso(NOW_MS + 60 * 60 * 1000),
    },
    blockingFindings: [],
  };
  return { ...base, ...overrides };
}

function gate(overrides = {}) {
  const input = {
    candidate: overrides.candidate ?? makeCandidate(),
    evidenceSet: overrides.evidenceSet ?? [makeEvidence(), makeX86Evidence()],
    policy: overrides.policy ?? makePolicy(),
    requirements: { now: NOW, ...(overrides.requirements ?? {}) },
  };
  return evaluateLocalCIMergeGate(input);
}

function hasFinding(decision, code) {
  return decision.findings.some((finding) => finding.code === code);
}

function assertRejected(decision, code) {
  assert.equal(decision.decision, 'reject', `expected reject for ${code}`);
  assert.equal(decision.allowed, false);
  if (code) assert.ok(hasFinding(decision, code), `expected finding ${code}; got ${decision.findingCodes.join(', ')}`);
}

// ---------------------------------------------------------------------------
// Positive + determinism
// ---------------------------------------------------------------------------

test('positive: gate passes only with exact arm64+x86_64 evidence and complete reviews, ownership and authorization', () => {
  const decision = gate();
  assert.equal(decision.schema, LOCAL_CI_DECISION_SCHEMA);
  assert.equal(decision.decision, 'pass');
  assert.equal(decision.allowed, true);
  assert.equal(decision.code, 'local_ci_merge_gate/passed');
  assert.deepEqual(decision.findings, []);
  assert.deepEqual(decision.acceptedEvidenceIds, ['ev-arm64-1', 'ev-x86_64-1']);
  assert.equal(decision.binding.commitSha, COMMIT);
  assert.equal(decision.binding.treeHash, TREE);
  assert.equal(decision.binding.baseSha, BASE);
  assert.equal(decision.binding.targetTipSha, BASE);
  assert.equal(decision.binding.policyDigest, localCISha256(makePolicy()));
  assert.match(decision.bindingDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(decision.evaluatedAt, NOW);
  assert.ok(decision.coverage.arm64.tests.unit);
  assert.ok(decision.coverage.x86_64.architecture['arch-smoke']);
  assert.ok(Object.isFrozen(decision));
  assert.ok(Object.isFrozen(decision.binding));

  // Same inputs -> byte-identical decision; positional call shape works too.
  const again = gate();
  assert.equal(localCICanonicalJson(again), localCICanonicalJson(decision));
  const positional = evaluateLocalCIMergeGate(makeCandidate(), [makeEvidence(), makeX86Evidence()], makePolicy(), { now: NOW });
  assert.equal(positional.decision, 'pass');
  assert.equal(positional.bindingDigest, decision.bindingDigest);
  assert.equal(digestLocalCICandidate(makeCandidate()), decision.candidateDigest);
});

test('gate does not mutate inputs and requires an explicit clock', () => {
  const candidate = makeCandidate();
  const evidenceSet = [makeEvidence(), makeX86Evidence()];
  const policy = makePolicy();
  const before = localCICanonicalJson({ candidate, evidenceSet, policy });
  const decision = evaluateLocalCIMergeGate({ candidate, evidenceSet, policy, requirements: { now: NOW } });
  assert.equal(decision.decision, 'pass');
  assert.equal(localCICanonicalJson({ candidate, evidenceSet, policy }), before);
  const undated = evaluateLocalCIMergeGate({ candidate, evidenceSet, policy });
  assertRejected(undated, 'gate/now_required');
});

// ---------------------------------------------------------------------------
// Freshness / binding / target movement
// ---------------------------------------------------------------------------

test('stale or future-dated evidence is rejected; boundary and freshness window are deterministic', () => {
  const policy = makePolicy();
  const justAtBoundary = Date.parse(iso(NOW_MS - 60_000)) + policy.freshness.maxEvidenceAgeMs;
  const edge = evaluateLocalCIMergeGate({
    candidate: makeCandidate(),
    evidenceSet: [makeEvidence(), makeX86Evidence()],
    policy,
    requirements: { now: justAtBoundary },
  });
  assert.equal(edge.decision, 'pass', 'evidence exactly at max age boundary is still allowed');
  const stale = gate({ requirements: { now: iso(justAtBoundary + 1) } });
  assertRejected(stale, 'evidence/stale');

  const endedAt = iso(NOW_MS + 10 * 60 * 1000);
  const futureSet = [makeEvidence({ endedAt }), makeX86Evidence({ endedAt })];
  const future = gate({ evidenceSet: futureSet });
  assertRejected(future, 'evidence/future_dated');
});

test('wrong commit, tree, base, candidate id, train, repo or branch never passes', () => {
  const cases = [
    ['commitSha', OTHER_COMMIT, 'evidence/commit_mismatch'],
    ['treeHash', OTHER_TREE, 'evidence/tree_mismatch'],
    ['baseSha', OTHER_BASE, 'evidence/base_mismatch'],
    ['candidateId', 'cand-other', 'evidence/candidate_mismatch'],
    ['mergeTrainId', 'train-other', 'evidence/train_mismatch'],
    ['repoId', 'local-repo:other', 'evidence/repo_mismatch'],
    ['branch', 'release', 'evidence/branch_mismatch'],
  ];
  for (const [field, value, code] of cases) {
    const evidenceSet = [makeEvidence({ [field]: value }), makeX86Evidence()];
    const decision = gate({ evidenceSet });
    assertRejected(decision, code);
  }
});

test('target branch movement (TOCTOU) is rejected before evidence can pass', () => {
  const moved = gate({ candidate: makeCandidate({ targetTipSha: OTHER_BASE }) });
  assertRejected(moved, 'target/base_moved');
  const missing = gate({ candidate: { ...makeCandidate(), targetTipSha: undefined } });
  assertRejected(missing, 'candidate/target_tip_unobserved');
  // A candidate cannot hide movement by omitting baseSha either.
  const malformed = gate({ candidate: makeCandidate({ baseSha: undefined }) });
  assertRejected(malformed, 'candidate/invalid');
});

test('config, lockfile, runtime, toolchain and policy-version drift invalidate evidence', () => {
  const driftEvidence = [
    ['configHashes', { ...CONFIG, 'package.json': sha256('changed-package-json') }, 'evidence/config_mismatch'],
    ['lockfileHashes', { 'package-lock.json': sha256('lock-v2') }, 'evidence/lockfile_mismatch'],
    ['runtimeVersions', { ...RUNTIME, node: 'v24.14.0' }, 'evidence/runtime_mismatch'],
    ['toolchainVersions', { ...TOOLCHAIN, compiler: 'clang-18' }, 'evidence/toolchain_mismatch'],
    ['policyVersion', 2, 'evidence/policy_mismatch'],
    ['policyId', 'other-policy', 'evidence/policy_mismatch'],
  ];
  for (const [field, value, code] of driftEvidence) {
    const evidenceSet = [makeEvidence({ [field]: value }), makeX86Evidence()];
    assertRejected(gate({ evidenceSet }), code);
  }

  // Candidate-side drift with evidence that still names the old inputs fails too.
  const candidateDrift = gate({ candidate: makeCandidate({ configHashes: { ...CONFIG, 'package.json': sha256('new-package-json') } }) });
  assertRejected(candidateDrift, 'evidence/config_mismatch');

  // Policy pins are enforced even when evidence and candidate agree with each other.
  const unpinned = makePolicy({ requiredRuntimeVersions: { node: 'v24.0.0' } });
  assertRejected(gate({ policy: unpinned }), 'candidate/runtime_policy_mismatch');
  const pinnedConfig = makePolicy({ expectedConfigHashes: { 'package.json': sha256('expected') } });
  assertRejected(gate({ policy: pinnedConfig }), 'candidate/config_policy_mismatch');
  const pinnedLock = makePolicy({ expectedLockfileHashes: { 'package-lock.json': sha256('expected-lock') } });
  assertRejected(gate({ policy: pinnedLock }), 'candidate/lockfile_policy_mismatch');
});

// ---------------------------------------------------------------------------
// Required checks / architecture separation / skip and fail
// ---------------------------------------------------------------------------

test('required tests, security and architecture checks fail closed when missing or only on the wrong architecture', () => {
  const [arm64] = [makeEvidence()];
  // arm64-only evidence cannot satisfy the policy's x86_64 requirement.
  const armOnly = gate({ evidenceSet: [arm64] });
  assertRejected(armOnly, 'evidence/architecture_missing');
  assert.ok(armOnly.findings.some((f) => f.details?.architecture === 'x86_64'));

  // The architecture check on arm64 never counts for x86_64.
  const x86NoArch = makeX86Evidence({ checks: REQUIRED_CHECKS.filter((c) => c.id !== 'arch-smoke').map((c) => ({ ...c })) });
  const missingArchCheck = gate({ evidenceSet: [makeEvidence(), x86NoArch] });
  assertRejected(missingArchCheck, 'evidence/required_architecture_check_missing');
  assert.ok(missingArchCheck.findings.some((f) => f.code === 'evidence/required_architecture_check_missing' && f.details?.architecture === 'x86_64'));

  const x86NoSecurity = makeX86Evidence({ checks: REQUIRED_CHECKS.filter((c) => c.id !== 'secret-scan').map((c) => ({ ...c })) });
  assertRejected(gate({ evidenceSet: [makeEvidence(), x86NoSecurity] }), 'evidence/required_security_missing');

  const x86NoTest = makeX86Evidence({ checks: REQUIRED_CHECKS.filter((c) => c.id !== 'unit').map((c) => ({ ...c })) });
  assertRejected(gate({ evidenceSet: [makeEvidence(), x86NoTest] }), 'evidence/required_test_missing');

  // Multiple evidence records may cover one architecture together (union by arch).
  const x86Split = makeX86Evidence({
    evidenceId: 'ev-x86_64-2', checks: [{ id: 'unit', category: 'test', status: 'pass', mandatory: true }],
  });
  const x86Rest = makeX86Evidence({
    evidenceId: 'ev-x86_64-3',
    checks: [
      { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
      { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
    ],
  });
  const split = gate({ evidenceSet: [makeEvidence(), x86Split, x86Rest] });
  assert.equal(split.decision, 'pass');
});

test('skipped, failed or unexecuted mandatory checks never pass', () => {
  const skipUnit = makeX86Evidence({
    checks: [
      { id: 'unit', category: 'test', status: 'skip', mandatory: true },
      { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
      { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
    ],
  });
  assertRejected(gate({ evidenceSet: [makeEvidence(), skipUnit] }), 'evidence/mandatory_skipped');

  const failUnit = makeX86Evidence({
    checks: [
      { id: 'unit', category: 'test', status: 'fail', mandatory: true },
      { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
      { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
    ],
  });
  const failed = gate({ evidenceSet: [makeEvidence(), failUnit] });
  assertRejected(failed, 'evidence/check_failed');
  assert.ok(hasFinding(failed, 'evidence/outcomes_failed'));

  // A skipped NON-mandatory check is allowed and remains visible in outcomes.
  const advisorySkip = makeX86Evidence({
    checks: [
      ...REQUIRED_CHECKS.map((c) => ({ ...c })),
      { id: 'optional-lint', category: 'build', status: 'skip', mandatory: false },
    ],
  });
  assert.equal(advisorySkip.outcomes.skip, 1);
  assert.equal(gate({ evidenceSet: [makeEvidence(), advisorySkip] }).decision, 'pass');

  // Mandatory omitted (not even declared) is still missing coverage.
  const omitted = makeX86Evidence({ checks: [
    { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
    { id: 'arch-smoke', category: 'architecture', status: 'pass', mandatory: true },
  ] });
  assertRejected(gate({ evidenceSet: [makeEvidence(), omitted] }), 'evidence/required_test_missing');
});

test('multiple evidence sets: duplicates and an extra stale record reject; independent devices combine deterministically', () => {
  const arm = makeEvidence();
  const x86 = makeX86Evidence();
  assert.equal(gate({ evidenceSet: [arm, x86] }).decision, 'pass');
  assert.equal(gate({ evidenceSet: [x86, arm] }).decision, 'pass', 'evidence order is not significant');
  assert.equal(gate({ evidenceSet: { records: [arm, x86] } }).decision, 'pass');

  const duplicate = makeX86Evidence({ evidenceId: 'ev-arm64-1' });
  assertRejected(gate({ evidenceSet: [arm, x86, duplicate] }), 'evidence/duplicate_id');

  const staleEnded = NOW_MS - 5 * 60 * 60 * 1000;
  const stale = makeX86Evidence({
    evidenceId: 'ev-x86-old',
    startedAt: iso(staleEnded - 60_000),
    endedAt: iso(staleEnded),
  });
  const withStale = gate({ evidenceSet: [arm, x86, stale] });
  assertRejected(withStale, 'evidence/stale');

  const otherDevice = makeEvidence({ evidenceId: 'ev-arm64-2', deviceId: 'device-arm64-2' });
  const three = gate({ evidenceSet: [arm, x86, otherDevice] });
  assert.equal(three.decision, 'pass');
  assert.equal(three.acceptedEvidenceIds.length, 3);
});

// ---------------------------------------------------------------------------
// Ownership / reviews / authorization
// ---------------------------------------------------------------------------

test('ownership: missing, inactive, conflicting, duplicate, wrong branch/task/owner are rejected', () => {
  const cases = [
    [makeCandidate({ ownership: undefined }), 'ownership/missing'],
    [makeCandidate({ ownership: { ownerId: 'dev-1', taskId: 'task-1', branch: BRANCH, status: 'released' } }), 'ownership/inactive'],
    [makeCandidate({ ownership: { ownerId: 'dev-1', taskId: 'task-1', branch: BRANCH } }), 'ownership/branch_mismatch'],
    [makeCandidate({ ownership: { ownerId: 'dev-1', taskId: 'task-1', branch: 'other' } }), 'ownership/branch_mismatch'],
    [makeCandidate({ taskId: 'task-2' }), 'ownership/task_mismatch'],
    [makeCandidate({ ownership: { ownerId: 'dev-other', taskId: 'task-1', branch: BRANCH, status: 'active' } }), 'ownership/owner_mismatch'],
  ];
  // Fix the first branch-mismatch case: status omitted defaults to active.
  cases[2] = [makeCandidate({ ownership: { ownerId: 'dev-1', taskId: 'task-1', branch: 'other', status: 'active' } }), 'ownership/branch_mismatch'];
  for (const [candidate, code] of cases) {
    assertRejected(gate({ candidate }), code);
  }
  const claims = [
    { ownerId: 'dev-1', taskId: 'task-1', branch: BRANCH, status: 'active' },
    { ownerId: 'dev-2', taskId: 'task-1', branch: BRANCH, status: 'active' },
  ];
  assertRejected(gate({ requirements: { ownership: claims } }), 'ownership/conflict');
  const sameTwice = [claims[0], { ...claims[0] }];
  assertRejected(gate({ requirements: { ownership: sameTwice } }), 'ownership/duplicate');

  // One released + one active claim is fine (historical claim is ignored).
  const historical = [
    { ownerId: 'dev-9', taskId: 'task-1', branch: BRANCH, status: 'released' },
    claims[0],
  ];
  assert.equal(gate({ requirements: { ownership: historical } }).decision, 'pass');
});

test('reviews: insufficient, self-approval, changes_requested, stale commit, required reviewer and role block', () => {
  const review = (overrides = {}) => ({
    id: 'review-x', reviewerId: 'reviewer-1', role: 'reviewer', state: 'approved', commitSha: COMMIT,
    at: iso(NOW_MS - 120_000), ...overrides,
  });
  assertRejected(gate({ candidate: makeCandidate({ reviews: [] }) }), 'reviews/insufficient');
  assertRejected(gate({ candidate: makeCandidate({ reviews: [review({ reviewerId: 'dev-1' })] }) }), 'reviews/self_approval');
  assertRejected(gate({ candidate: makeCandidate({ reviews: [review({ state: 'changes_requested' })] }) }), 'reviews/changes_requested');
  // Stale approval for a different commit does not count.
  assertRejected(gate({ candidate: makeCandidate({ reviews: [review({ commitSha: OTHER_COMMIT })] }) }), 'reviews/insufficient');
  // Pending / dismissed never count.
  assertRejected(gate({ candidate: makeCandidate({ reviews: [review({ state: 'pending' })] }) }), 'reviews/insufficient');
  assertRejected(gate({ candidate: makeCandidate({ reviews: [review({ state: 'dismissed' })] }) }), 'reviews/insufficient');
  // Named reviewer missing (another reviewer is valid but not the required one).
  assertRejected(gate({ candidate: makeCandidate({ reviews: [review({ reviewerId: 'reviewer-2' })] }) }), 'reviews/required_reviewer_missing');
  // Required role missing.
  assertRejected(gate({ candidate: makeCandidate({ reviews: [review({ role: 'peer' })] }) }), 'reviews/required_role_missing');

  // Two approvals where one is self still reject when self-approval is prohibited.
  const selfAndOther = [review({ reviewerId: 'dev-1' }), review({ id: 'review-2', reviewerId: 'reviewer-2' })];
  assertRejected(gate({ candidate: makeCandidate({ reviews: selfAndOther }) }), 'reviews/self_approval');
  // The former changes_requested review is superseded by a later approval from the same reviewer.
  const superseded = [review({ state: 'changes_requested', at: iso(NOW_MS - 200_000) }), review({ at: iso(NOW_MS - 100_000) })];
  assert.equal(gate({ candidate: makeCandidate({ reviews: superseded }) }).decision, 'pass');
});

test('merge authorization: missing, unbound, expired, policy-mismatched or self-authorised mergers are rejected', () => {
  const auth = makeCandidate().mergeAuthorization;
  const withAuth = (patch) => makeCandidate({ mergeAuthorization: { ...auth, ...patch } });
  assertRejected(gate({ candidate: makeCandidate({ mergeAuthorization: undefined }) }), 'authorization/missing');
  assertRejected(gate({ candidate: withAuth({ actorId: 'not-authorized', role: 'viewer' }) }), 'authorization/unauthorized');
  assertRejected(gate({ candidate: withAuth({ actorId: 'dev-1' }) }), 'authorization/self_authorization');
  assertRejected(gate({ candidate: withAuth({ commitSha: OTHER_COMMIT }) }), 'authorization/stale_commit');
  assertRejected(gate({ candidate: withAuth({ baseSha: OTHER_BASE }) }), 'authorization/stale_base');
  assertRejected(gate({ candidate: withAuth({ policyVersion: 99 }) }), 'authorization/policy_mismatch');
  assertRejected(gate({ candidate: withAuth({ expiresAt: iso(NOW_MS - 1) }) }), 'authorization/expired');
  assertRejected(gate({ candidate: withAuth({ authorizationId: undefined }) }), 'authorization/invalid');

  // Role-based authorisation works for a non-owner actor with the authorised role.
  const byRole = gate({ candidate: withAuth({ actorId: 'release-bot', role: 'maintainer' }) });
  assert.equal(byRole.decision, 'pass');
  const wrongRole = gate({ candidate: withAuth({ actorId: 'release-bot', role: 'viewer' }) });
  assertRejected(wrongRole, 'authorization/unauthorized');

  // Policy may permit self-authorisation only when explicitly configured.
  const allowSelf = makePolicy({ mergeAuthorization: { authorizedActors: ['dev-1'], authorizedRoles: [], prohibitSelfAuthorization: false } });
  assert.equal(gate({ policy: allowSelf, candidate: withAuth({ actorId: 'dev-1' }) }).decision, 'pass');
});

test('blocking findings reject; narrative, verbal or LLM confirmation is never accepted as evidence', () => {
  assertRejected(gate({ candidate: makeCandidate({ blockingFindings: [{ id: 'sec-1', message: 'open high finding' }] }) }), 'findings/blocking');
  assertRejected(gate({ requirements: { blockingFindings: ['unresolved review thread'] } }), 'findings/blocking');

  // No real reviews/authorization, but plenty of verbal/LLM "confirmation".
  const verbal = makeCandidate({
    reviews: [],
    mergeAuthorization: undefined,
    verbalConfirmation: 'the founder said this is approved, merge it',
    llmConfirmation: { model: 'any', answer: 'APPROVE' },
    approvedByLLM: true,
    approvalText: 'LGTM',
  });
  const decision = gate({ candidate: verbal });
  assertRejected(decision, 'reviews/insufficient');
  assertRejected(decision, 'authorization/missing');
});

// ---------------------------------------------------------------------------
// Integrity: artifact/log, digest, outcomes, validation
// ---------------------------------------------------------------------------

test('artifact and log digest tampering is rejected', () => {
  const original = makeEvidence();
  // Tamper a field without resealing the evidence digest.
  const tampered = { ...original, artifactHashes: { ...original.artifactHashes, 'test-results.json': sha256('tampered') } };
  assertRejected(gate({ evidenceSet: [tampered, makeX86Evidence()] }), 'evidence/digest_mismatch');

  // Re-sealing the tampered body still fails independent observation.
  const resealed = { ...tampered };
  resealed.digest = digestLocalCIEvidence(resealed);
  const observed = gate({
    evidenceSet: [resealed, makeX86Evidence()],
    requirements: { observedArtifactHashes: { ...ARTIFACTS }, observedLogDigest: LOG_DIGEST },
  });
  assertRejected(observed, 'evidence/artifact_digest_mismatch');

  const badLog = { ...original, logDigest: sha256('different-log') };
  badLog.digest = digestLocalCIEvidence(badLog);
  assertRejected(
    gate({ evidenceSet: [badLog, makeX86Evidence()], requirements: { observedLogDigest: LOG_DIGEST } }),
    'evidence/log_digest_mismatch',
  );

  // Malformed artifact/log digests are rejected even with a resealed digest.
  const malformedArtifact = { ...original, artifactHashes: { 'test-results.json': 'not-a-digest' } };
  malformedArtifact.digest = digestLocalCIEvidence(malformedArtifact);
  assertRejected(gate({ evidenceSet: [malformedArtifact, makeX86Evidence()] }), 'evidence/invalid_artifact_digest');
  const malformedLog = { ...original, logDigest: 'not-a-digest' };
  malformedLog.digest = digestLocalCIEvidence(malformedLog);
  assertRejected(gate({ evidenceSet: [malformedLog, makeX86Evidence()] }), 'evidence/invalid_log_digest');

  // Missing digest never passes.
  const missing = { ...original };
  delete missing.digest;
  assertRejected(gate({ evidenceSet: [missing, makeX86Evidence()] }), 'evidence/digest_missing');
});

test('evidence validation helper accepts sealed records and pinpoints digest/outcome/digest-shape failures', () => {
  const evidence = makeEvidence();
  assert.equal(validateLocalCIEvidence(evidence).valid, true);
  assert.equal(validateLocalCIEvidence({ ...evidence, logDigest: sha256('x') }).code, 'evidence/digest_mismatch');

  // createLocalCIEvidence ignores an incoming/stale digest and reseals the body.
  const resealed = createLocalCIEvidence({ ...evidence, digest: `sha256:${'0'.repeat(64)}` });
  assert.equal(validateLocalCIEvidence(resealed).valid, true);
  assert.equal(resealed.digest, evidence.digest);
  // outcome count mismatch is rejected at build time
  assert.throws(
    () => createLocalCIEvidence({ ...evidence, outcomes: { pass: 1, fail: 0, skip: 0 } }),
    (error) => error instanceof LocalCIGateError && error.code === 'evidence/outcomes_inconsistent',
  );
  // Sealed record with outcome mismatch is rejected at gate time too.
  const inconsistent = { ...evidence, outcomes: { pass: 1, fail: 0, skip: 0 } };
  inconsistent.digest = digestLocalCIEvidence(inconsistent);
  assertRejected(gate({ evidenceSet: [inconsistent, makeX86Evidence()] }), 'evidence/outcomes_inconsistent');
});

test('policy construction fails closed on empty required tests/security/authorization, and normalises defaults', () => {
  assert.throws(() => createLocalCIPolicy({ policyId: 'p', requiredTests: [], requiredSecurityChecks: ['s'] }),
    (error) => error instanceof LocalCIGateError && error.code === 'policy/invalid');
  assert.throws(() => createLocalCIPolicy({ policyId: 'p', requiredTests: ['t'], requiredSecurityChecks: [] }),
    (error) => error instanceof LocalCIGateError && error.code === 'policy/invalid');
  assert.throws(() => createLocalCIPolicy({ policyId: 'p', requiredTests: ['t'], requiredSecurityChecks: ['s'], mergeAuthorization: { authorizedActors: [], authorizedRoles: [] } }),
    (error) => error instanceof LocalCIGateError && error.code === 'policy/invalid');
  assert.throws(() => createLocalCIPolicy({ policyId: 'p', requiredTests: ['t'], requiredSecurityChecks: ['s'], schema: 'wrong' }),
    (error) => error instanceof LocalCIGateError && error.code === 'policy/invalid');
  assert.throws(() => createLocalCIPolicy({ policyId: 'p', requiredTests: ['t'], requiredSecurityChecks: ['s'], review: { minimumApprovals: 0 }, mergeAuthorization: { authorizedActors: ['m'] } }),
    (error) => error instanceof LocalCIGateError && error.code === 'policy/invalid', 'a review-free policy is not allowed');
  const minimal = createLocalCIPolicy({
    policyId: 'p', requiredTests: ['t'], requiredSecurityChecks: ['s'], mergeAuthorization: { authorizedActors: ['m'] },
  });
  assert.deepEqual(minimal.requiredArchitectures, ['arm64', 'x86_64'], 'default requires both platforms');
  assert.equal(minimal.freshness.maxEvidenceAgeMs, 6 * 60 * 60 * 1000);
  assert.equal(minimal.review.minimumApprovals, 1);
  assert.ok(Object.isFrozen(minimal));
});

test('decision ticket revalidation holds only while inputs and freshness are unchanged', () => {
  const input = {
    candidate: makeCandidate(),
    evidenceSet: [makeEvidence(), makeX86Evidence()],
    policy: makePolicy(),
    requirements: { now: NOW },
  };
  const decision = evaluateLocalCIMergeGate(input);
  assert.equal(verifyLocalCIMergeGateDecision(decision, input).holds, true);
  // Time moves past freshness -> revalidation cannot hold.
  const later = { ...input, requirements: { now: iso(NOW_MS + 2 * 60 * 60 * 1000) } };
  const expired = verifyLocalCIMergeGateDecision(decision, later);
  assert.equal(expired.holds, false);
  assertRejected(expired.decision, 'evidence/stale');
  // Target moves -> revalidation cannot hold.
  const moved = { ...input, candidate: makeCandidate({ targetTipSha: OTHER_BASE }) };
  assert.equal(verifyLocalCIMergeGateDecision(decision, moved).holds, false);
  // A rejected decision is never a ticket.
  assert.equal(verifyLocalCIMergeGateDecision({ ...decision, decision: 'reject', allowed: false }, input).holds, false);
});

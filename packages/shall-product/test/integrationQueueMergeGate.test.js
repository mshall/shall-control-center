import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  IntegrationQueueError,
  createIntegrationQueueState,
  openIntegrationQueue,
  enqueueCandidate,
  acquireWriterLease,
  claimCandidate,
  integrateCandidate,
  getIntegrationQueue,
} from '../src/integrationQueue.js';
import {
  createLocalCIPolicy,
  createLocalCIEvidence,
  evaluateLocalCIMergeGate,
} from '../src/localCIEvidenceGate.js';

// ---------------------------------------------------------------------------
// Fixtures (injected operations; no filesystem/git here — the real-git proof
// lives in apps/local-runtime/test/local-ci-merge-gate-real-git.test.js)
// ---------------------------------------------------------------------------

const T0 = '2026-12-22T10:00:00.000Z';
const T0_MS = Date.parse(T0);
const at = (ms = 0) => new Date(T0_MS + ms).toISOString();
const REPO = 'local-repo:queue-gate-fixture';
const BRANCH = 'main';
const TARGET = { repository: REPO, targetBranch: BRANCH };
const sha = (label) => createHash('sha256').update(label).digest('hex').slice(0, 40);
const sha256 = (label) => `sha256:${createHash('sha256').update(label).digest('hex')}`;
const B0 = sha('base-0');
const CA = sha('candidate-a');
const TREE = sha('tree-a');
const WRITER = 'writer-1';
const TOKEN = 1;

function makeOps({ checksPass = true } = {}) {
  const calls = [];
  let workspaceCounter = 0;
  const operations = {
    createWorkspace(input) {
      calls.push({ op: 'createWorkspace', ...input });
      workspaceCounter += 1;
      return { workspaceId: `ws-${workspaceCounter}`, disposable: true, baseSha: input.baseSha, candidateSha: input.candidateSha };
    },
    rebaseCandidate(input) {
      calls.push({ op: 'rebaseCandidate', ...input });
      return { ok: true, baseSha: input.ontoBaseSha, candidateSha: sha(`rebased:${input.candidateSha}:${input.ontoBaseSha}`) };
    },
    mergeCandidate(input) {
      calls.push({ op: 'mergeCandidate', ...input });
      return { ok: true, baseSha: input.baseSha, integratedSha: sha(`integrated:${input.baseSha}:${input.candidateSha}`) };
    },
    runCombinedChecks(input) {
      calls.push({ op: 'runCombinedChecks', ...input });
      const names = [...(input.requiredChecks ?? ['unit'])];
      return {
        candidateSha: input.candidateSha,
        baseSha: input.baseSha,
        integratedSha: input.integratedSha,
        passed: checksPass,
        checks: names.map((name) => ({ name, passed: checksPass })),
      };
    },
    disposeWorkspace(input) {
      calls.push({ op: 'disposeWorkspace', ...input });
      return { disposed: true };
    },
  };
  return { calls, operations };
}

function preparedState({ candidateId = 'A', candidateSha = CA, baseSha = B0, changedFiles = ['src/a.js'] } = {}) {
  let state = openIntegrationQueue(createIntegrationQueueState(), { ...TARGET, now: T0 }).state;
  state = enqueueCandidate(state, {
    ...TARGET, now: T0, candidateId, candidateSha, baseSha, changedFiles,
    resourceKeys: [], author: { id: 'dev-1', name: 'Dev One' }, title: 'Local CI candidate',
  }).state;
  const lease = acquireWriterLease(state, {
    ...TARGET, writerId: WRITER, now: T0, leaseMs: 3 * 60 * 60 * 1000,
  });
  state = lease.state;
  assert.equal(lease.ownershipToken, TOKEN);
  state = claimCandidate(state, {
    ...TARGET, writerId: WRITER, token: TOKEN, candidateId, now: at(100),
  }).state;
  return state;
}

function queueOf(state) {
  return getIntegrationQueue(state, TARGET);
}

// ---------------------------------------------------------------------------
// Pure gate hook on integrateCandidate
// ---------------------------------------------------------------------------

test('mergeGate allows integration only after combined checks pass, and receives the exact candidate/base/integrated commit', () => {
  const state = preparedState();
  const { calls, operations } = makeOps();
  const gateCalls = [];
  const mergeGate = (input) => {
    gateCalls.push(input);
    return { allowed: true, code: 'local_ci_merge_gate/passed', bindingDigest: `sha256:${'a'.repeat(64)}`, findings: [] };
  };
  const result = integrateCandidate({
    state, ...TARGET, writerId: WRITER, token: TOKEN, candidateId: 'A', now: at(1_000),
    operations, requiredChecks: ['unit'], mergeGate,
  });

  assert.equal(result.outcome.status, 'integrated');
  assert.equal(result.candidate.status, 'integrated');
  assert.equal(gateCalls.length, 1, 'gate is evaluated exactly once on the allowed path');
  const gateInput = gateCalls[0];
  assert.ok(Object.isFrozen(gateInput), 'gate input is frozen');
  assert.equal(gateInput.candidate.candidateId, 'A');
  assert.equal(gateInput.candidate.candidateSha, CA);
  assert.equal(gateInput.baseSha, B0);
  assert.equal(gateInput.integratedSha, result.outcome.integratedSha);
  assert.equal(gateInput.candidate.integratedSha, result.outcome.integratedSha);
  assert.equal(gateInput.now, at(1_000));
  assert.deepEqual(gateInput.candidate.requiredChecks, ['unit']);
  assert.deepEqual(gateInput.candidate.checks, [{ name: 'unit', passed: true }]);
  // Gate runs after the combined checks operation and before the base advances.
  assert.ok(calls.some((call) => call.op === 'runCombinedChecks'));
  assert.equal(queueOf(result.state).baseSha, result.outcome.integratedSha);
  assert.deepEqual(queueOf(result.state).baseHistory, [B0, result.outcome.integratedSha]);
  assert.equal(result.candidate.validation.status, 'passed');

  // Without a mergeGate the historical behaviour is unchanged.
  const legacyState = preparedState();
  const legacyOps = makeOps();
  const legacy = integrateCandidate({
    state: legacyState, ...TARGET, writerId: WRITER, token: TOKEN, candidateId: 'A', now: at(1_000),
    operations: legacyOps.operations, requiredChecks: ['unit'],
  });
  assert.equal(legacy.outcome.status, 'integrated');
});

test('a rejecting mergeGate blocks the candidate, never advances the base and records the gate findings', () => {
  const state = preparedState();
  const { calls, operations } = makeOps();
  const gateCalls = [];
  const result = integrateCandidate({
    state, ...TARGET, writerId: WRITER, token: TOKEN, candidateId: 'A', now: at(1_000),
    operations, requiredChecks: ['unit'],
    mergeGate: (input) => {
      gateCalls.push(input);
      return {
        allowed: false,
        code: 'local_ci_merge_gate/rejected',
        findings: [{ code: 'evidence/stale', message: 'stale evidence' }, { code: 'reviews/insufficient', message: 'no review' }],
        bindingDigest: null,
      };
    },
  });
  assert.equal(gateCalls.length, 1);
  assert.equal(result.outcome.status, 'blocked');
  assert.equal(result.outcome.kind, 'local_ci_merge_gate_rejected');
  assert.equal(result.outcome.diagnostic.code, 'local_ci_merge_gate_rejected');
  assert.deepEqual(result.outcome.diagnostic.mergeGate.findingCodes, ['evidence/stale', 'reviews/insufficient']);
  assert.equal(result.candidate.status, 'conflict');
  assert.equal(result.candidate.conflict.code, 'local_ci_merge_gate_rejected');
  assert.equal(result.candidate.integrated, null);
  assert.equal(result.candidate.validation.stage, 'local_ci_merge_gate');
  assert.equal(result.candidate.activeAttempt, null);

  const after = queueOf(result.state);
  assert.equal(after.baseSha, B0, 'target base is unchanged');
  assert.deepEqual(after.baseHistory, [B0]);
  assert.equal(after.candidates.A.status, 'conflict');
  assert.equal(after.candidates.A.integrated, null);
  assert.equal(after.writerLease.candidateId, null, 'the lease can pick another candidate');
  // The disposable workspace was disposed and no integration event was emitted.
  assert.ok(calls.some((call) => call.op === 'disposeWorkspace'));
  assert.equal(after.events.some((event) => event.type === 'candidate_integrated'), false);
  assert.ok(after.events.some((event) => event.type === 'candidate_conflict' && event.code === 'local_ci_merge_gate_rejected'));
});

test('a throwing or malformed mergeGate result fails closed without merging', () => {
  const badGates = [
    () => { throw new Error('gate subsystem unavailable'); },
    () => undefined,
    () => null,
    () => true,
    () => ({ allowed: 'yes' }),
    () => ({ decision: 'pass' }), // no explicit allowed:true
  ];
  for (const mergeGate of badGates) {
    const state = preparedState();
    const { operations } = makeOps();
    const result = integrateCandidate({
      state, ...TARGET, writerId: WRITER, token: TOKEN, candidateId: 'A', now: at(1_000),
      operations, requiredChecks: ['unit'], mergeGate,
    });
    assert.equal(result.outcome.status, 'blocked');
    assert.equal(result.outcome.kind, 'local_ci_merge_gate_rejected');
    assert.equal(result.candidate.status, 'conflict');
    assert.equal(result.candidate.integrated, null);
    assert.equal(queueOf(result.state).baseSha, B0);
    assert.deepEqual(queueOf(result.state).baseHistory, [B0]);
  }
  // The thrown error is surfaced as a finding code, not accepted.
  const state = preparedState();
  const thrown = integrateCandidate({
    state, ...TARGET, writerId: WRITER, token: TOKEN, candidateId: 'A', now: at(1_000),
    operations: makeOps().operations, requiredChecks: ['unit'],
    mergeGate: () => { throw new Error('boom'); },
  });
  assert.ok(thrown.candidate.conflict.mergeGate.findingCodes.includes('local_ci_merge_gate/error'));
});

test('mergeGate is not called when combined checks fail, and a non-function gate is rejected by input validation', () => {
  const state = preparedState();
  const { operations } = makeOps({ checksPass: false });
  let called = 0;
  const result = integrateCandidate({
    state, ...TARGET, writerId: WRITER, token: TOKEN, candidateId: 'A', now: at(1_000),
    operations, requiredChecks: ['unit'], mergeGate: () => { called += 1; return { allowed: true }; },
  });
  assert.equal(result.outcome.status, 'blocked');
  assert.equal(result.outcome.kind, 'combined_check_failed');
  assert.equal(called, 0, 'the gate is never consulted after a combined-check failure');
  assert.equal(queueOf(result.state).baseSha, B0);

  assert.throws(
    () => integrateCandidate({
      state, ...TARGET, writerId: WRITER, token: TOKEN, candidateId: 'A', now: at(1_000),
      operations: makeOps().operations, requiredChecks: ['unit'], mergeGate: 'not-a-function',
    }),
    (error) => error instanceof IntegrationQueueError && error.code === 'integration_queue/invalid_merge_gate',
  );
});

// ---------------------------------------------------------------------------
// The real pure gate as the queue hook callback (data-bound evidence)
// ---------------------------------------------------------------------------

function makeGateFixture() {
  const runtimeVersions = { node: process.version };
  const configHashes = { 'node:test': sha256('node --test config') };
  const lockfileHashes = { 'package-lock.json': sha256('lock-v1') };
  const policy = createLocalCIPolicy({
    policyId: 'queue-policy',
    version: 1,
    requiredTests: ['unit'],
    requiredSecurityChecks: ['secret-scan'],
    requiredArchitectures: ['arm64'],
    freshness: { maxEvidenceAgeMs: 60 * 60 * 1000, maxFutureSkewMs: 60_000 },
    review: { minimumApprovals: 1, requiredReviewers: ['reviewer-1'], requiredRoles: ['reviewer'] },
    ownership: { requiredOwnerId: 'dev-1', requiredTaskId: 'task-1', requiredBranch: BRANCH },
    mergeAuthorization: { authorizedActors: ['merger-1'], authorizedRoles: [] },
    requiredRuntimeVersions: { node: runtimeVersions.node },
  });
  const evidence = createLocalCIEvidence({
    schema: 'shall.localCI.evidence.v1', version: 1,
    evidenceId: 'ev-queue-arm64-1',
    repoId: REPO, branch: BRANCH, commitSha: CA, treeHash: TREE, baseSha: B0,
    candidateId: 'A', mergeTrainId: null,
    deviceId: 'device-arm64-1', os: 'darwin', architecture: 'arm64',
    runtimeVersions, toolchainVersions: {},
    lockfileHashes, configHashes,
    suiteId: 'suite:queue', startedAt: at(-180_000), endedAt: at(-60_000),
    outcomes: { pass: 2, fail: 0, skip: 0 },
    checks: [
      { id: 'unit', category: 'test', status: 'pass', mandatory: true },
      { id: 'secret-scan', category: 'security', status: 'pass', mandatory: true },
    ],
    artifactHashes: { 'test-results.json': sha256('results') },
    logDigest: sha256('log'),
    policyId: 'queue-policy', policyVersion: 1,
  });
  const candidateBase = {
    candidateId: 'A', repoId: REPO, branch: BRANCH, treeHash: TREE,
    taskId: 'task-1', configHashes, lockfileHashes, runtimeVersions, toolchainVersions: {},
    ownership: { ownerId: 'dev-1', taskId: 'task-1', branch: BRANCH, status: 'active' },
    reviews: [{ id: 'rev-1', reviewerId: 'reviewer-1', role: 'reviewer', state: 'approved', commitSha: CA, at: at(-120_000) }],
    mergeAuthorization: null,
    blockingFindings: [],
  };
  return { policy, evidence, candidateBase };
}

function evaluationCallback(fixture) {
  return (input) => evaluateLocalCIMergeGate({
    candidate: {
      ...fixture.candidateBase,
      commitSha: input.candidate.candidateSha,
      baseSha: input.baseSha,
      targetTipSha: input.baseSha,
      mergeAuthorization: {
        authorizationId: 'auth-1', actorId: 'merger-1', commitSha: input.candidate.candidateSha,
        baseSha: input.baseSha, policyId: 'queue-policy', policyVersion: 1,
        issuedAt: at(-100_000), expiresAt: at(60 * 60 * 1000),
      },
    },
    evidenceSet: [fixture.evidence],
    policy: fixture.policy,
    requirements: { now: input.now },
  });
}

test('the real pure Local CI gate can be attached as the integration queue mergeGate hook', () => {
  const fixture = makeGateFixture();
  const allowed = integrateCandidate({
    state: preparedState(), ...TARGET, writerId: WRITER, token: TOKEN, candidateId: 'A', now: at(1_000),
    operations: makeOps().operations, requiredChecks: ['unit'],
    mergeGate: evaluationCallback(fixture),
  });
  assert.equal(allowed.outcome.status, 'integrated', JSON.stringify(allowed.candidate.conflict ?? allowed));
  assert.equal(queueOf(allowed.state).baseSha, allowed.outcome.integratedSha);

  // Two hours later the same evidence is stale: the real gate rejects the queue.
  const staleAt = at(2 * 60 * 60 * 1000);
  const blocked = integrateCandidate({
    state: preparedState(), ...TARGET, writerId: WRITER, token: TOKEN, candidateId: 'A', now: staleAt,
    operations: makeOps().operations, requiredChecks: ['unit'],
    mergeGate: evaluationCallback(fixture),
  });
  assert.equal(blocked.outcome.status, 'blocked');
  assert.equal(blocked.outcome.kind, 'local_ci_merge_gate_rejected');
  assert.ok(blocked.candidate.conflict.mergeGate.findingCodes.includes('evidence/stale'));
  assert.equal(queueOf(blocked.state).baseSha, B0);
  assert.equal(blocked.candidate.integrated, null);
});

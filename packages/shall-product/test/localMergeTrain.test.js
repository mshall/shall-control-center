// P0-LOCAL-MERGE-TRAINS — pure deterministic planner tests (no git, no fs,
// no network, no clock). Every input is synthetic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  LOCAL_MERGE_TRAIN_CONFIG_SCHEMA,
  LOCAL_MERGE_TRAIN_SCHEMA,
  LocalMergeTrainError,
  normalizeLocalMergeTrainConfig,
  planLocalMergeTrain,
  planTrainIsolation,
  planTransientRetry,
} from '../src/localMergeTrain.js';

const hex = (label) => createHash('sha256').update(label).digest('hex');
const sha = (label) => hex(label).slice(0, 40);
const BASE = sha('merge-train-base');

function makeCandidate(candidateId, overrides = {}) {
  return {
    candidateId,
    branch: `feat/${candidateId}`,
    commitSha: sha(`commit/${candidateId}`),
    treeHash: sha(`tree/${candidateId}`),
    priority: 0,
    dependencies: [],
    risk: 0.2,
    estimatedCiDurationMs: 1000,
    requiredEvidence: ['unit'],
    satisfiedEvidence: ['unit'],
    reviewed: true,
    eligible: true,
    gateDecision: { decision: 'pass' },
    conflictProbability: 0,
    historicalFailureRate: 0,
    ownerId: `owner-${candidateId}`,
    taskId: `task-${candidateId}`,
    worktree: `/tmp/worktrees/${candidateId}`,
    resourceKeys: [`resource:${candidateId}`],
    changedFiles: [`${candidateId}.txt`],
    ...overrides,
  };
}

function planOf(candidates, config = {}, extras = {}) {
  return planLocalMergeTrain({
    targetBranch: 'main',
    targetTipSha: BASE,
    candidates,
    config,
    ...extras,
  });
}

function reasonCodes(deferredEntry) {
  return deferredEntry.reasons.map((reason) => reason.code);
}

function deferredFor(plan, candidateId) {
  return plan.deferred.find((entry) => entry.candidateId === candidateId);
}

function factor(plan, name) {
  return plan.batching.factors.find((entry) => entry.factor === name);
}

// ---------------------------------------------------------------------------
// Determinism, immutability, identity
// ---------------------------------------------------------------------------

test('deterministic: identical input gives byte-identical plan, planId and trainId; output is frozen', () => {
  const candidates = [
    makeCandidate('alpha', { priority: 2 }),
    makeCandidate('beta', { priority: 5 }),
    makeCandidate('gamma', { priority: 1 }),
  ];
  const snapshot = JSON.stringify(candidates);
  const planA = planOf(candidates, { maxTrainSize: 3 });
  const planB = planOf(candidates, { maxTrainSize: 3 });

  assert.equal(JSON.stringify(planA), JSON.stringify(planB));
  assert.deepEqual(planA, planB);
  assert.equal(planA.schema, LOCAL_MERGE_TRAIN_SCHEMA);
  assert.match(planA.planId, /^plan_[0-9a-f]{20}$/);
  assert.match(planA.train.trainId, /^mtt_[0-9a-f]{20}$/);
  assert.equal(planA.planId, planB.planId);
  assert.equal(planA.train.trainId, planB.train.trainId);
  assert.equal(planA.config.schema, LOCAL_MERGE_TRAIN_CONFIG_SCHEMA);
  assert.equal(JSON.stringify(candidates), snapshot, 'input candidates are not mutated');
  assert.ok(Object.isFrozen(planA));
  assert.ok(Object.isFrozen(planA.train));
  assert.ok(Object.isFrozen(planA.train.entries[0]));
  assert.ok(Object.isFrozen(planA.config));
  assert.ok(Object.isFrozen(planA.batching.factors[0]));

  // Content changes change the identity.
  const changed = planOf([...candidates, makeCandidate('delta', { priority: 9 })], { maxTrainSize: 3 });
  assert.notEqual(changed.planId, planA.planId);
  assert.notEqual(changed.train.trainId, planA.train.trainId);
  const otherBase = planLocalMergeTrain({
    targetBranch: 'main', targetTipSha: sha('other-base'), candidates, config: { maxTrainSize: 3 },
  });
  assert.notEqual(otherBase.train.trainId, planA.train.trainId);
});

test('target shape: target block = target branch + base tip, train builds on that base', () => {
  const plan = planOf([makeCandidate('alpha'), makeCandidate('beta')], { maxTrainSize: 4 });
  assert.deepEqual(plan.target, { branch: 'main', baseSha: BASE });
  assert.equal(plan.baseSha, BASE);
  assert.equal(plan.train.baseSha, BASE);
  assert.equal(plan.train.targetTipSha, BASE);
  assert.equal(plan.train.entries[0].abstractParentSha, BASE);
  assert.equal(plan.train.entries.length, 2);
  assert.equal(plan.summary.selectedCount, 2);
  assert.equal(plan.summary.deferredCount, 0);
  assert.equal(plan.summary.invalidCount, 0);
});

// ---------------------------------------------------------------------------
// Ordering, dependencies, eligibility
// ---------------------------------------------------------------------------

test('priority ordering: higher priority first, deterministic tie-break by queue position then id', () => {
  const plan = planOf([
    makeCandidate('low', { priority: 1 }),
    makeCandidate('high', { priority: 10 }),
    makeCandidate('mid', { priority: 5 }),
  ]);
  assert.deepEqual(plan.train.candidateIds, ['high', 'mid', 'low']);
  assert.deepEqual(plan.train.entries.map((entry) => entry.order), [1, 2, 3]);
  assert.deepEqual(plan.train.entries.map((entry) => entry.candidateId), ['high', 'mid', 'low']);

  // Equal priority keeps the queue order (candidate 'first' is earlier).
  const tied = planOf([
    makeCandidate('first', { priority: 3 }),
    makeCandidate('second', { priority: 3 }),
  ]);
  assert.deepEqual(tied.train.candidateIds, ['first', 'second']);
});

test('dependency ordering: a dependency is ordered before its dependent and unmet dependencies defer', () => {
  const candidates = [
    makeCandidate('A', { priority: 100, dependencies: ['B'] }),
    makeCandidate('B', { priority: 1 }),
    makeCandidate('C', { priority: 2 }),
    makeCandidate('D', { priority: 50, dependencies: ['Z'] }),
  ];
  const plan = planOf(candidates, { maxTrainSize: 5 });
  // Ready initially: B(1), C(2). C first; then B; then A becomes ready (100).
  assert.deepEqual(plan.train.candidateIds, ['C', 'B', 'A']);
  const d = deferredFor(plan, 'D');
  assert.ok(reasonCodes(d).includes('dependency_unmet'));
  assert.deepEqual(d.reasons.find((reason) => reason.code === 'dependency_unmet').details.unmet, ['Z']);

  // A dependency that already landed satisfies the dependency without being in the train.
  const withLanded = planOf(
    [makeCandidate('E', { priority: 4, dependencies: ['LANDED'] })],
    {},
    { landedCandidateIds: ['LANDED'] },
  );
  assert.deepEqual(withLanded.train.candidateIds, ['E']);
  assert.deepEqual(withLanded.landedCandidateIds, ['LANDED']);

  // A dependency that is itself deferred leaves its dependent deferred too.
  const chained = planOf([
    makeCandidate('D', { priority: 5, dependencies: ['Z'] }),
    makeCandidate('E', { priority: 10, dependencies: ['D'] }),
    makeCandidate('F', { priority: 1 }),
  ]);
  assert.deepEqual(chained.train.candidateIds, ['F']);
  assert.ok(reasonCodes(deferredFor(chained, 'E')).includes('dependency_unmet'));
});

test('dependency cycles defer every member without blocking independent candidates', () => {
  const plan = planOf([
    makeCandidate('C1', { priority: 9, dependencies: ['C2'] }),
    makeCandidate('C2', { priority: 8, dependencies: ['C1'] }),
    makeCandidate('solo', { priority: 1 }),
  ]);
  assert.deepEqual(plan.train.candidateIds, ['solo']);
  for (const id of ['C1', 'C2']) {
    assert.ok(reasonCodes(deferredFor(plan, id)).includes('dependency_cycle'), id);
  }
});

test('only explicitly eligible, reviewed, gate-passed candidates with satisfied evidence are selected', () => {
  const candidates = [
    makeCandidate('good', { priority: 20 }),
    makeCandidate('unreviewed', { reviewed: false }),
    makeCandidate('gate-reject', { gateDecision: { decision: 'reject', findingCodes: ['evidence/commit_mismatch'] } }),
    makeCandidate('no-gate', { gateDecision: undefined }),
    makeCandidate('missing-evidence', { requiredEvidence: ['unit', 'security'], satisfiedEvidence: ['unit'] }),
    makeCandidate('not-eligible', { eligible: false }),
    makeCandidate('blocked', { blockingFindings: [{ code: 'finding/p0' }] }),
    makeCandidate('gate-allowed', { gateDecision: { allowed: true } }),
    makeCandidate('gate-boolean', { gateDecision: true }),
  ];
  const plan = planOf(candidates, { maxTrainSize: 10 });
  assert.deepEqual(plan.train.candidateIds, ['good', 'gate-allowed', 'gate-boolean']);
  assert.ok(reasonCodes(deferredFor(plan, 'unreviewed')).includes('not_reviewed'));
  assert.ok(reasonCodes(deferredFor(plan, 'gate-reject')).includes('gate_not_passed'));
  assert.ok(reasonCodes(deferredFor(plan, 'no-gate')).includes('gate_not_passed'));
  const missing = deferredFor(plan, 'missing-evidence');
  assert.ok(reasonCodes(missing).includes('required_evidence_missing'));
  assert.deepEqual(missing.reasons.find((reason) => reason.code === 'required_evidence_missing').details.missing, ['security']);
  assert.ok(reasonCodes(deferredFor(plan, 'not-eligible')).includes('not_eligible'));
  assert.ok(reasonCodes(deferredFor(plan, 'blocked')).includes('blocking_findings'));

  // No eligible candidate => no train (never "best effort").
  const none = planOf([makeCandidate('unreviewed', { reviewed: false })], { maxTrainSize: 4 });
  assert.equal(none.train, null);
  assert.equal(none.batching.effectiveTrainSize, 0);
  assert.equal(none.batching.limitingFactor, 'no_eligible_candidates');
  assert.deepEqual(none.summary, {
    inputCount: 1, validCount: 1, eligibleCount: 0, selectedCount: 0, deferredCount: 1, invalidCount: 0,
  });
});

test('malformed and duplicate candidate ids are reported as invalid and never selected', () => {
  const plan = planOf([
    makeCandidate('dup', { priority: 10 }),
    makeCandidate('dup', { priority: 9, commitSha: sha('other-commit') }),
    makeCandidate('badsha', { commitSha: 'not-a-sha' }),
    makeCandidate('good', { priority: 1 }),
    null,
  ]);
  assert.deepEqual(plan.train.candidateIds, ['good']);
  assert.equal(plan.invalid.length, 4);
  const codes = plan.invalid.map((entry) => entry.code);
  assert.equal(codes.filter((code) => code === 'duplicate_candidate_id').length, 2);
  assert.ok(plan.invalid.some((entry) => entry.index === 2 && entry.candidateId === 'badsha'));
  assert.ok(plan.invalid.some((entry) => entry.index === 4 && entry.candidateId === null));
  assert.ok(plan.deferred.every((entry) => entry.candidateId !== 'dup'));
});

// ---------------------------------------------------------------------------
// Compatibility: branch / worktree / ownership / shared resources
// ---------------------------------------------------------------------------

test('conflicting branch, worktree, ownership or shared resource claims never share a train', () => {
  const cases = [
    ['branch_conflict', { branch: 'same-branch' }],
    ['worktree_conflict', { worktree: '/tmp/worktrees/shared' }],
    ['ownership_conflict', { ownerId: 'same-owner', taskId: 'same-task' }],
    ['resource_conflict', { resourceKeys: ['migration:0001'] }],
  ];
  for (const [code, override] of cases) {
    const a = makeCandidate('A', { priority: 10, ...override });
    const b = makeCandidate('B', { priority: 9, ...override });
    const c = makeCandidate('C', { priority: 1 });
    const plan = planOf([a, b, c], { maxTrainSize: 4 });
    assert.deepEqual(plan.train.candidateIds, ['A', 'C'], code);
    const deferred = deferredFor(plan, 'B');
    assert.ok(reasonCodes(deferred).includes(code), `${code}: ${reasonCodes(deferred).join(',')}`);
    const conflict = deferred.reasons.find((reason) => reason.code === code);
    assert.equal(conflict.details.with, 'A');
    assert.ok(!reasonCodes(deferred).includes('batch_capacity'));
  }

  // After A landed, the formerly conflicting candidate is compatible again.
  const b = makeCandidate('B', { priority: 9, branch: 'same-branch' });
  const after = planOf([b], { maxTrainSize: 4 }, { landedCandidateIds: ['A'] });
  assert.deepEqual(after.train.candidateIds, ['B']);
});

test('ownershipKey conflicts explicitly, and different owners/tasks do not conflict', () => {
  const explicit = planOf([
    makeCandidate('A', { priority: 2, ownershipKey: 'claim-1' }),
    makeCandidate('B', { priority: 1, ownershipKey: 'claim-1' }),
  ]);
  assert.deepEqual(explicit.train.candidateIds, ['A']);
  assert.ok(reasonCodes(deferredFor(explicit, 'B')).includes('ownership_conflict'));

  const distinct = planOf([
    makeCandidate('A', { priority: 2, ownerId: 'owner-1', taskId: 'task-1' }),
    makeCandidate('B', { priority: 1, ownerId: 'owner-1', taskId: 'task-2' }),
  ]);
  assert.deepEqual(distinct.train.candidateIds, ['A', 'B']);
});

// ---------------------------------------------------------------------------
// maxTrainSize + adaptive batch caps
// ---------------------------------------------------------------------------

test('maxTrainSize caps the batch; remaining compatible candidates are deferred batch_capacity', () => {
  const candidates = ['p5', 'p4', 'p3', 'p2', 'p1'].map((id, index) => makeCandidate(id, { priority: 5 - index }));
  const plan = planOf(candidates, { maxTrainSize: 2 });
  assert.equal(plan.batching.effectiveTrainSize, 2);
  assert.equal(plan.batching.limitingFactor, 'max_train_size');
  assert.deepEqual(plan.train.candidateIds, ['p5', 'p4']);
  assert.equal(plan.deferred.length, 3);
  for (const id of ['p3', 'p2', 'p1']) {
    const deferred = deferredFor(plan, id);
    assert.ok(reasonCodes(deferred).includes('batch_capacity'), id);
    assert.equal(deferred.reasons.find((reason) => reason.code === 'batch_capacity').details.limitingFactor, 'max_train_size');
  }

  // Replan the rest after the first batch landed.
  const rest = planOf(candidates.slice(2), { maxTrainSize: 2 }, { landedCandidateIds: ['p5', 'p4'] });
  assert.deepEqual(rest.train.candidateIds, ['p3', 'p2']);
});

test('adaptive risk: a high-risk candidate becomes a one-candidate canary', () => {
  const candidates = [
    makeCandidate('risky', { priority: 4, risk: 0.9 }),
    makeCandidate('calm1', { priority: 3, risk: 0.1 }),
    makeCandidate('calm2', { priority: 2, risk: 0.1 }),
    makeCandidate('calm3', { priority: 1, risk: 0.1 }),
  ];
  const plan = planOf(candidates, { maxTrainSize: 4 });
  assert.equal(plan.batching.effectiveTrainSize, 1);
  assert.equal(plan.batching.limitingFactor, 'risk');
  assert.deepEqual(plan.train.candidateIds, ['risky']);
  assert.equal(factor(plan, 'risk').limiting, true);
  assert.equal(factor(plan, 'risk').observed, 0.9);
  assert.equal(factor(plan, 'risk').threshold, 0.7);

  // String risk levels normalize to numbers and 'high' trips the canary.
  const stringRisk = planOf(
    [{ ...candidates[0], risk: 'high' }, candidates[1], candidates[2], candidates[3]],
    { maxTrainSize: 4 },
  );
  assert.equal(stringRisk.batching.effectiveTrainSize, 1);
  assert.equal(stringRisk.train.entries[0].risk, 0.85);

  // With adaptive batching disabled the plain maxTrainSize applies.
  const plain = planOf(candidates, { maxTrainSize: 4, adaptiveBatching: false });
  assert.equal(plain.batching.effectiveTrainSize, 4);
  assert.equal(plain.batching.limitingFactor, 'max_train_size');
  assert.deepEqual(plain.train.candidateIds, ['risky', 'calm1', 'calm2', 'calm3']);
  assert.deepEqual(plain.batching.factors, []);
});

test('adaptive CI duration: the batch stops before the estimate exceeds the CI budget', () => {
  const candidates = [
    makeCandidate('a', { priority: 3, estimatedCiDurationMs: 1000 }),
    makeCandidate('b', { priority: 2, estimatedCiDurationMs: 1000 }),
    makeCandidate('c', { priority: 1, estimatedCiDurationMs: 5000 }),
  ];
  const plan = planOf(candidates, { maxTrainSize: 4, targetCiDurationMs: 2500 });
  assert.equal(plan.batching.effectiveTrainSize, 2);
  assert.equal(plan.batching.limitingFactor, 'ci_duration');
  assert.deepEqual(plan.train.candidateIds, ['a', 'b']);
  assert.equal(factor(plan, 'ci_duration').observed, 2);
  assert.equal(factor(plan, 'ci_duration').threshold, 2500);
  assert.equal(plan.train.estimatedCiDurationMs, 2000);
  assert.ok(reasonCodes(deferredFor(plan, 'c')).includes('batch_capacity'));

  // One oversized candidate still gets a one-candidate train (never zero).
  const oversized = planOf(
    [makeCandidate('huge', { estimatedCiDurationMs: 9_000_000 }), makeCandidate('small')],
    { maxTrainSize: 4, targetCiDurationMs: 2500 },
  );
  assert.equal(oversized.batching.effectiveTrainSize, 1);
  assert.deepEqual(oversized.train.candidateIds, ['huge']);

  // null disables the CI duration cap.
  const disabled = planOf(candidates, { maxTrainSize: 4, targetCiDurationMs: null });
  assert.equal(disabled.batching.effectiveTrainSize, 3);
});

test('adaptive conflict probability halves the batch for a risky batch', () => {
  const candidates = [
    makeCandidate('risky', { priority: 3, conflictProbability: 0.5 }),
    makeCandidate('b', { priority: 2 }),
    makeCandidate('c', { priority: 1 }),
    makeCandidate('d', { priority: 0 }),
  ];
  const plan = planOf(candidates, { maxTrainSize: 4 });
  assert.equal(plan.batching.effectiveTrainSize, 2);
  assert.equal(plan.batching.limitingFactor, 'conflict_probability');
  assert.equal(factor(plan, 'conflict_probability').observed, 0.5);
  assert.equal(factor(plan, 'conflict_probability').threshold, 0.35);

  // A queue-level conflict probability estimate is honoured too.
  const queueLevel = planOf([makeCandidate('a'), makeCandidate('b'), makeCandidate('c'), makeCandidate('d')], { maxTrainSize: 4 }, { conflictProbability: 0.6 });
  assert.equal(queueLevel.batching.effectiveTrainSize, 2);
  assert.equal(queueLevel.batching.limitingFactor, 'conflict_probability');

  const calm = planOf([makeCandidate('a'), makeCandidate('b')], { maxTrainSize: 4 });
  assert.equal(calm.batching.limitingFactor, 'queue_depth');
  assert.equal(factor(calm, 'conflict_probability').limiting, false);
});

test('adaptive historical failure rate halves the batch (input rates and per-candidate rates)', () => {
  const base = [makeCandidate('a', { priority: 4 }), makeCandidate('b', { priority: 3 }), makeCandidate('c', { priority: 2 }), makeCandidate('d', { priority: 1 })];
  const fromInput = planOf(base, { maxTrainSize: 4 }, { historicalFailureRates: { unit: 0.4, lint: 0.1 } });
  assert.equal(fromInput.batching.effectiveTrainSize, 2);
  assert.equal(fromInput.batching.limitingFactor, 'historical_failure_rate');
  assert.equal(factor(fromInput, 'historical_failure_rate').observed, 0.4);

  const perCandidate = planOf([
    makeCandidate('a', { priority: 4, historicalFailureRate: 0.5 }),
    ...base.slice(1),
  ], { maxTrainSize: 4 });
  assert.equal(perCandidate.batching.effectiveTrainSize, 2);
  assert.equal(perCandidate.batching.limitingFactor, 'historical_failure_rate');

  const low = planOf(base, { maxTrainSize: 4 }, { historicalFailureRates: { unit: 0.1 } });
  assert.notEqual(low.batching.limitingFactor, 'historical_failure_rate');
});

test('adaptive resource availability and queue depth cap the batch', () => {
  const candidates = [makeCandidate('a', { priority: 4 }), makeCandidate('b', { priority: 3 }), makeCandidate('c', { priority: 2 }), makeCandidate('d', { priority: 1 })];
  const oneRunner = planOf(candidates, { maxTrainSize: 4 }, { resourceAvailability: 1 });
  assert.equal(oneRunner.batching.effectiveTrainSize, 1);
  assert.equal(oneRunner.batching.limitingFactor, 'resource_availability');
  assert.deepEqual(oneRunner.train.candidateIds, ['a']);
  assert.equal(factor(oneRunner, 'resource_availability').observed, 1);

  const noRunner = planOf(candidates, { maxTrainSize: 4 }, { resourceAvailability: 0 });
  assert.equal(noRunner.train, null);
  assert.equal(noRunner.batching.effectiveTrainSize, 0);
  assert.equal(noRunner.batching.limitingFactor, 'resource_availability');
  assert.ok(reasonCodes(deferredFor(noRunner, 'a')).includes('batch_capacity'));

  const shallow = planOf(candidates, { maxTrainSize: 4 }, { queueDepth: 2 });
  assert.equal(shallow.batching.effectiveTrainSize, 2);
  assert.equal(shallow.batching.limitingFactor, 'queue_depth');
  assert.deepEqual(shallow.train.candidateIds, ['a', 'b']);
});

test('batching exposes all six adaptive factors with observed values and thresholds', () => {
  const plan = planOf([makeCandidate('a'), makeCandidate('b')], { maxTrainSize: 4 });
  const names = plan.batching.factors.map((entry) => entry.factor);
  assert.deepEqual(names, [
    'queue_depth', 'resource_availability', 'risk', 'conflict_probability',
    'historical_failure_rate', 'ci_duration',
  ]);
  assert.equal(plan.batching.configuredMaxTrainSize, 4);
  assert.equal(plan.batching.queueDepth, 2);
  assert.equal(typeof plan.batching.maxRisk, 'number');
  assert.equal(typeof plan.batching.maxConflictProbability, 'number');
  assert.equal(typeof plan.batching.maxHistoricalFailureRate, 'number');
});

// ---------------------------------------------------------------------------
// Abstract SHA chaining
// ---------------------------------------------------------------------------

test('abstract commit/tree hashes chain from the target base and are not real git SHAs', () => {
  const plan = planOf([
    makeCandidate('a', { priority: 2 }),
    makeCandidate('b', { priority: 1 }),
  ]);
  const [first, second] = plan.train.entries;
  assert.equal(first.abstractParentSha, BASE);
  assert.equal(second.abstractParentSha, first.abstractCommitSha);
  assert.match(first.abstractCommitSha, /^sha256:[0-9a-f]{64}$/);
  assert.match(first.abstractTreeHash, /^sha256:[0-9a-f]{64}$/);
  assert.match(second.abstractCommitSha, /^sha256:[0-9a-f]{64}$/);
  assert.equal(plan.train.finalAbstractCommitSha, second.abstractCommitSha);
  assert.equal(plan.train.finalAbstractTreeHash, second.abstractTreeHash);
  assert.equal(plan.train.abstract, true);
  assert.notEqual(first.abstractCommitSha, first.commitSha);
  assert.notEqual(first.abstractTreeHash, first.treeHash);
  // Same plan input => same abstract chain; swapping order changes it.
  const again = planOf([
    makeCandidate('a', { priority: 2 }),
    makeCandidate('b', { priority: 1 }),
  ]);
  assert.equal(again.train.finalAbstractCommitSha, plan.train.finalAbstractCommitSha);
  const swapped = planOf([
    makeCandidate('a', { priority: 1 }),
    makeCandidate('b', { priority: 2 }),
  ]);
  assert.notEqual(swapped.train.entries[0].abstractCommitSha, first.abstractCommitSha);
});

// ---------------------------------------------------------------------------
// Isolation + retry decisions
// ---------------------------------------------------------------------------

test('planTrainIsolation bisects a failed train (ceil half) and switches to isolate at size 1', () => {
  const train = planOf(
    ['a', 'b', 'c', 'd', 'e'].map((id, index) => makeCandidate(id, { priority: 5 - index })),
    { maxTrainSize: 5 },
  ).train;
  const isolation = planTrainIsolation({ train });
  assert.equal(isolation.strategy, 'bisect');
  assert.equal(isolation.mode, 'bisect');
  assert.equal(isolation.failedTrainSize, 5);
  assert.equal(isolation.nextTrainSize, 3);
  assert.deepEqual(isolation.probeCandidateIds, ['a', 'b', 'c']);
  assert.deepEqual(isolation.remainderCandidateIds, ['d', 'e']);
  assert.equal(isolation.requireFreshValidation, true);
  assert.ok(Object.isFrozen(isolation));

  const two = planTrainIsolation({ train: planOf([makeCandidate('a', { priority: 2 }), makeCandidate('b', { priority: 1 })]).train });
  assert.equal(two.nextTrainSize, 1);
  assert.deepEqual(two.probeCandidateIds, ['a']);
  assert.deepEqual(two.remainderCandidateIds, ['b']);

  const single = planTrainIsolation({ train: planOf([makeCandidate('solo')]).train });
  assert.equal(single.mode, 'isolate');
  assert.equal(single.isolateCandidateId, 'solo');
  assert.equal(single.nextTrainSize, 1);

  assert.throws(() => planTrainIsolation({ train: null }), LocalMergeTrainError);
  assert.throws(() => planTrainIsolation({ train: { entries: [] } }), LocalMergeTrainError);
});

test('planTransientRetry retries only the ci stage, only transient failures, bounded by maxTransientRetries', () => {
  const config = { maxTransientRetries: 1 };
  const allowed = planTransientRetry({ stage: 'ci', transient: true, attemptsSoFar: 1, config });
  assert.equal(allowed.retry, true);
  assert.equal(allowed.reason, 'transient_stage_bounded');
  assert.equal(allowed.nextAttempt, 2);
  assert.equal(allowed.totalAttemptsAllowed, 2);

  const exhausted = planTransientRetry({ stage: 'ci', transient: true, attemptsSoFar: 2, config });
  assert.equal(exhausted.retry, false);
  assert.equal(exhausted.reason, 'transient_retry_limit_reached');

  const deterministic = planTransientRetry({ stage: 'ci', transient: false, attemptsSoFar: 1, config });
  assert.equal(deterministic.retry, false);
  assert.equal(deterministic.reason, 'non_transient');

  const gate = planTransientRetry({ stage: 'gate', transient: true, attemptsSoFar: 1, config });
  assert.equal(gate.retry, false);
  assert.equal(gate.reason, 'stage_not_retryable');

  const compose = planTransientRetry({ stage: 'compose', transient: true, attemptsSoFar: 1, config });
  assert.equal(compose.retry, false);
  assert.equal(compose.reason, 'stage_not_retryable');

  const none = planTransientRetry({ stage: 'ci', transient: true, attemptsSoFar: 1, config: { maxTransientRetries: 0 } });
  assert.equal(none.retry, false);
  assert.equal(none.totalAttemptsAllowed, 1);

  const defaults = planTransientRetry({ stage: 'ci', transient: true, attemptsSoFar: 1 });
  assert.equal(defaults.maxTransientRetries, 1);
  assert.equal(defaults.retry, true);
  assert.throws(() => planTransientRetry({ stage: 'ci', transient: true, attemptsSoFar: -1 }), LocalMergeTrainError);
});

// ---------------------------------------------------------------------------
// Config / input validation
// ---------------------------------------------------------------------------

test('config defaults and validation fail closed with typed errors', () => {
  const defaults = normalizeLocalMergeTrainConfig();
  assert.equal(defaults.maxTrainSize, 4);
  assert.equal(defaults.adaptiveBatching, true);
  assert.equal(defaults.targetCiDurationMs, 15 * 60 * 1000);
  assert.equal(defaults.riskThreshold, 0.7);
  assert.equal(defaults.conflictProbabilityThreshold, 0.35);
  assert.equal(defaults.historicalFailureRateThreshold, 0.25);
  assert.equal(defaults.maxTransientRetries, 1);
  assert.ok(Object.isFrozen(defaults));

  for (const bad of [
    { maxTrainSize: 0 }, { maxTrainSize: 1.5 }, { adaptiveBatching: 'yes' },
    { targetCiDurationMs: 0 }, { targetCiDurationMs: -5 }, { riskThreshold: 2 },
    { conflictProbabilityThreshold: -0.1 }, { historicalFailureRateThreshold: 'x' },
    { maxTransientRetries: -1 }, { maxTransientRetries: 1.5 },
  ]) {
    assert.throws(() => normalizeLocalMergeTrainConfig(bad), LocalMergeTrainError, JSON.stringify(bad));
  }

  assert.throws(() => planLocalMergeTrain({ targetBranch: 'main', targetTipSha: 'nope', candidates: [] }), LocalMergeTrainError);
  assert.throws(() => planLocalMergeTrain({ targetTipSha: BASE, candidates: [] }), LocalMergeTrainError);
  assert.throws(() => planLocalMergeTrain({ targetBranch: 'main', targetTipSha: BASE, candidates: 'nope' }), LocalMergeTrainError);
  assert.throws(() => planOf([], {}, { queueDepth: -1 }), LocalMergeTrainError);
  assert.throws(() => planOf([], {}, { resourceAvailability: -1 }), LocalMergeTrainError);
  assert.throws(() => planOf([], {}, { conflictProbability: 2 }), LocalMergeTrainError);
  assert.throws(() => planOf([], {}, { historicalFailureRates: { ci: 2 } }), LocalMergeTrainError);
  assert.throws(() => planOf([], {}, { landedCandidateIds: 'nope' }), LocalMergeTrainError);
  // Malformed candidate fields are reported per candidate (invalid), never thrown as a whole-plan failure.
  const malformed = planOf([
    makeCandidate('bad-risk', { risk: 5 }),
    makeCandidate('bad-deps', { dependencies: 'b' }),
  ]);
  assert.equal(malformed.train, null);
  assert.equal(malformed.invalid.length, 2);
  assert.ok(malformed.invalid.every((entry) => entry.code === 'local_merge_train/invalid_candidate'));
});

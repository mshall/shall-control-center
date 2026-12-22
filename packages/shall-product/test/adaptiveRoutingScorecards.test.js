import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  SCORECARD_LEDGER_SCHEMA,
  SCORECARD_REPORT_SCHEMA,
  EXPERIMENT_SCHEMA,
  EXPERIMENT_EVALUATION_SCHEMA,
  ADAPTIVE_ROUTING_VERSION,
  COST_BASES,
  EXPERIMENT_STATUSES,
  RECOMMENDATIONS,
  DEFAULT_SCORECARD_POLICY,
  AdaptiveRoutingScorecardError,
  createScorecardLedger,
  defineAcceptance,
  recordAttempt,
  completeAttempt,
  wilsonInterval,
  summarizeAttempts,
  rankScorecardSeries,
  buildScorecard,
  experimentTaskDigest,
  splitSyntheticWorkload,
  createRoutingExperiment,
  evaluateRoutingExperiment,
  promoteExperiment,
  rollbackExperiment,
  manualOverrideExperiment,
} from '../src/adaptiveRoutingScorecards.js';

const MIN = 60_000;
const HOUR_MS = 60 * MIN;
const T0 = Date.parse('2026-12-22T10:00:00.000Z');
const NOW = T0 + 5 * MIN;
const iso = (ms) => new Date(ms).toISOString();
const NOW_ISO = iso(NOW);

const ACCEPTANCE_SCOPE = [
  ['coding', 'easy'],
  ['coding', 'hard'],
  ['writing', 'easy'],
];

function seededLedger() {
  let ledger = createScorecardLedger();
  for (const [taskType, difficultyBucket] of ACCEPTANCE_SCOPE) {
    ledger = defineAcceptance(ledger, {
      acceptanceId: `acc:${taskType}:${difficultyBucket}`,
      taskType,
      difficultyBucket,
      sensitivity: 'synthetic',
      criteria: [
        { id: 'tests', description: 'Independent acceptance tests pass', required: true },
        { id: 'no-regressions', description: 'No new regressions in the required suite', required: true },
      ],
      definedAt: iso(T0 - 60_000),
    });
  }
  return ledger;
}

function acceptanceInput(overrides = {}) {
  return {
    acceptanceId: 'acc:coding:easy',
    taskType: 'coding',
    difficultyBucket: 'easy',
    sensitivity: 'synthetic',
    criteria: ['Independent acceptance suite passes'],
    definedAt: iso(T0 - 1000),
    ...overrides,
  };
}

function attemptInput(overrides = {}) {
  return {
    attemptId: 'attempt-1',
    acceptanceId: 'acc:coding:easy',
    taskId: 'task-1',
    taskType: 'coding',
    difficultyBucket: 'easy',
    modelVersion: 'm1',
    policyArm: 'baseline',
    provider: 'provider-a',
    workerId: 'worker-a',
    costBasis: 'measured',
    costMinor: 10,
    dispatchedAt: iso(T0),
    sensitivity: 'synthetic',
    retries: 0,
    ...overrides,
  };
}

function completionInput(overrides = {}) {
  return {
    attemptId: 'attempt-1',
    completedAt: iso(T0 + 500),
    independentAcceptance: 'accept',
    independent: true,
    reviewer: 'reviewer-a',
    userAcceptance: 'accepted',
    regressions: 0,
    latencyMs: 1000,
    retries: 0,
    ...overrides,
  };
}

function addAttempt(ledger, spec) {
  const taskType = spec.taskType ?? 'coding';
  const difficultyBucket = spec.difficultyBucket ?? 'easy';
  const dispatched = spec.dispatchedAt ?? T0 + (spec.offset ?? 0);
  const dispatchedAt = typeof dispatched === 'number' ? iso(dispatched) : dispatched;
  const costBasis = spec.costBasis ?? 'measured';
  let costMinor;
  if (Object.prototype.hasOwnProperty.call(spec, 'costMinor')) costMinor = spec.costMinor;
  else if (costBasis === 'unpriced') costMinor = null;
  else if (costBasis === 'included') costMinor = 0;
  else costMinor = 10;
  let next = recordAttempt(ledger, {
    attemptId: spec.attemptId,
    acceptanceId: spec.acceptanceId ?? `acc:${taskType}:${difficultyBucket}`,
    taskId: spec.taskId ?? `task-${spec.attemptId}`,
    taskType,
    difficultyBucket,
    modelVersion: spec.modelVersion ?? 'm1',
    policyArm: spec.policyArm ?? 'baseline',
    provider: spec.provider ?? 'provider-a',
    workerId: spec.workerId ?? 'worker-a',
    costBasis,
    costMinor,
    dispatchedAt,
    sensitivity: spec.sensitivity ?? 'synthetic',
    retryOf: spec.retryOf,
    retries: spec.retries ?? 0,
  });
  if (spec.pending) return next;
  let completedAt;
  if (spec.completedAt !== undefined) {
    completedAt = typeof spec.completedAt === 'number' ? iso(spec.completedAt) : spec.completedAt;
  } else if (typeof dispatched === 'number') {
    completedAt = iso(dispatched + 500);
  } else {
    completedAt = iso(T0 + (spec.offset ?? 0) + 500);
  }
  next = completeAttempt(next, {
    attemptId: spec.attemptId,
    completedAt,
    independentAcceptance: spec.independentAcceptance ?? (spec.accepted === false ? 'reject' : 'accept'),
    independent: spec.independent ?? true,
    reviewer: spec.reviewer ?? 'reviewer-a',
    userAcceptance: spec.userAcceptance === undefined ? 'accepted' : spec.userAcceptance,
    regressions: spec.regressions === undefined ? 0 : spec.regressions,
    latencyMs: spec.latencyMs === undefined ? 1000 : spec.latencyMs,
    retries: spec.retries ?? 0,
  });
  return next;
}

function groupFor(report, taskType, difficultyBucket) {
  return report.groups.find((group) =>
    group.taskType === taskType && group.difficultyBucket === difficultyBucket);
}

function seriesFor(group, { policyArm, modelVersion = 'm1', provider = 'provider-a' }) {
  return group.series.find((series) =>
    series.policyArm === policyArm &&
    series.modelVersion === modelVersion &&
    series.provider === provider);
}

function syntheticWorkload(count, taskType, difficultyBucket, prefix) {
  return Array.from({ length: count }, (_, index) => ({
    taskId: `${prefix}-${index}`,
    taskType,
    difficultyBucket,
    sensitivity: 'synthetic',
  }));
}

function holdoutTasksFor(experiment, workload) {
  const holdout = new Set(experiment.split.holdoutDigests);
  return workload.filter((task) => holdout.has(experimentTaskDigest(experiment.experimentId, task.taskId)));
}

function readyExperimentFixture({
  experimentId = 'exp-ready',
  candidateExtras = () => ({}),
  baselineExtras = () => ({}),
  policy = {},
  workloadCount = 40,
} = {}) {
  const workload = syntheticWorkload(workloadCount, 'coding', 'easy', `${experimentId}-task`);
  const experiment = createRoutingExperiment({
    experimentId,
    name: 'Candidate routing policy vs existing policy',
    baseline: { arm: 'existing', label: 'existing routing policy' },
    candidate: { arm: 'candidate', label: 'candidate routing policy' },
    workload,
    holdoutFraction: 0.5,
    createdAt: iso(T0 - 120_000),
    policy: { minSamples: 20, minHoldoutSamples: 20, ...policy },
  });
  const holdout = holdoutTasksFor(experiment, workload);
  let ledger = seededLedger();
  let seq = 0;
  for (let index = 0; index < holdout.length; index += 1) {
    const task = holdout[index];
    ledger = addAttempt(ledger, {
      attemptId: `${experimentId}-candidate-${index}`,
      taskId: task.taskId,
      policyArm: 'candidate',
      accepted: true,
      offset: seq * 200,
      ...candidateExtras(index),
    });
    seq += 1;
    ledger = addAttempt(ledger, {
      attemptId: `${experimentId}-baseline-${index}`,
      taskId: task.taskId,
      policyArm: 'existing',
      accepted: index % 2 === 0,
      userAcceptance: index % 2 === 0 ? 'accepted' : 'rejected',
      offset: seq * 200,
      ...baselineExtras(index),
    });
    seq += 1;
  }
  return { experiment, ledger, workload, holdout };
}

test('acceptance must be predeclared, scoped to a homogeneous task, and immutable', () => {
  const empty = createScorecardLedger();
  assert.equal(empty.schema, SCORECARD_LEDGER_SCHEMA);
  assert.equal(empty.version, ADAPTIVE_ROUTING_VERSION);
  assert.equal(Object.isFrozen(empty), true);

  assert.throws(
    () => recordAttempt(empty, attemptInput()),
    (error) => error instanceof AdaptiveRoutingScorecardError &&
      error.code === 'adaptiveRouting/acceptance-not-found',
  );

  const late = defineAcceptance(empty, acceptanceInput({ definedAt: iso(T0 + 10_000) }));
  assert.throws(
    () => recordAttempt(late, attemptInput()),
    (error) => error.code === 'adaptiveRouting/acceptance-after-dispatch',
  );

  const early = defineAcceptance(empty, acceptanceInput());
  assert.equal(early.acceptances['acc:coding:easy'].definedAt, iso(T0 - 1000));
  assert.equal(early.acceptances['acc:coding:easy'].criteria.length, 1);
  assert.equal(early.acceptances['acc:coding:easy'].criteria[0].required, true);
  assert.match(early.acceptances['acc:coding:easy'].digest, /^[0-9a-f]{64}$/);

  assert.throws(
    () => defineAcceptance(early, acceptanceInput()),
    (error) => error.code === 'adaptiveRouting/acceptance-exists',
  );
  assert.throws(
    () => recordAttempt(early, attemptInput({ difficultyBucket: 'hard' })),
    (error) => error.code === 'adaptiveRouting/acceptance-scope-mismatch',
  );
  assert.throws(
    () => defineAcceptance(createScorecardLedger(), acceptanceInput({
      acceptanceId: 'acc:private',
      sensitivity: 'confidential',
    })),
    (error) => error.code === 'adaptiveRouting/privacy-sensitive-task',
  );
  assert.throws(
    () => defineAcceptance(createScorecardLedger(), acceptanceInput({
      acceptanceId: 'acc:unknown',
      sensitivity: undefined,
    })),
    (error) => error.code === 'adaptiveRouting/privacy-sensitive-task',
  );
  assert.throws(
    () => defineAcceptance(createScorecardLedger(), acceptanceInput({ acceptanceId: 'acc:no-criteria', criteria: [] })),
    (error) => error.code === 'adaptiveRouting/invalid-acceptance',
  );

  let ledger = recordAttempt(early, attemptInput());
  assert.equal(ledger.attempts['attempt-1'].acceptanceDigest, early.acceptances['acc:coding:easy'].digest);
  ledger = completeAttempt(ledger, completionInput());
  assert.equal(ledger.attempts['attempt-1'].outcome.independentAcceptance, 'accept');
  assert.equal(Object.isFrozen(ledger), true);
  assert.equal(Object.isFrozen(ledger.attempts['attempt-1']), true);
  assert.equal(Object.isFrozen(ledger.attempts['attempt-1'].outcome), true);
});

test('completion requires a named independent reviewer and records outcome fields', () => {
  let ledger = recordAttempt(seededLedger(), attemptInput({ attemptId: 'a1' }));
  assert.throws(
    () => completeAttempt(ledger, completionInput({ attemptId: 'a1', independent: false })),
    (error) => error.code === 'adaptiveRouting/independent-review-required',
  );
  assert.throws(
    () => completeAttempt(ledger, completionInput({ attemptId: 'a1', reviewer: 'worker-a' })),
    (error) => error.code === 'adaptiveRouting/self-review-forbidden',
  );
  assert.throws(
    () => completeAttempt(ledger, completionInput({ attemptId: 'missing' })),
    (error) => error.code === 'adaptiveRouting/attempt-not-found',
  );
  assert.throws(
    () => completeAttempt(ledger, completionInput({ attemptId: 'a1', completedAt: iso(T0 - 1) })),
    (error) => error.code === 'adaptiveRouting/completion-before-dispatch',
  );

  ledger = completeAttempt(ledger, completionInput({
    attemptId: 'a1',
    regressions: ['reg-1'],
    latencyMs: null,
    userAcceptance: 'unknown',
  }));
  const outcome = ledger.attempts.a1.outcome;
  assert.equal(outcome.reviewer, 'reviewer-a');
  assert.equal(outcome.independent, true);
  assert.equal(outcome.userAcceptance, 'unknown');
  assert.deepEqual(outcome.regressions, { count: 1, ids: ['reg-1'] });
  assert.equal(outcome.latencyMs, null);
  assert.throws(
    () => completeAttempt(ledger, completionInput({ attemptId: 'a1' })),
    (error) => error.code === 'adaptiveRouting/attempt-already-completed',
  );
  assert.throws(
    () => completeAttempt(ledger, completionInput({
      attemptId: 'a1',
      completedAt: iso(T0 + 1500),
      regressions: 'not-a-count',
    })),
    (error) => error.code === 'adaptiveRouting/attempt-already-completed',
  );
});

test('confidence ranking picks the clearly better candidate inside one homogeneous group', () => {
  let ledger = seededLedger();
  let offset = 0;
  for (let index = 0; index < 20; index += 1) {
    ledger = addAttempt(ledger, {
      attemptId: `c${index}`,
      taskId: `task-${index}`,
      policyArm: 'candidate',
      accepted: true,
      offset: offset++,
    });
  }
  for (let index = 0; index < 20; index += 1) {
    ledger = addAttempt(ledger, {
      attemptId: `b${index}`,
      taskId: `task-${index}`,
      policyArm: 'baseline',
      accepted: index < 10,
      offset: offset++,
    });
  }
  const report = buildScorecard({ ledger, now: NOW_ISO });
  assert.equal(report.schema, SCORECARD_REPORT_SCHEMA);
  const group = groupFor(report, 'coding', 'easy');
  assert.equal(group.seriesCount, 2);
  const candidate = seriesFor(group, { policyArm: 'candidate' });
  const baseline = seriesFor(group, { policyArm: 'baseline' });
  assert.equal(candidate.verifiedOutcomes, 20);
  assert.equal(candidate.acceptanceRate, 1);
  assert.equal(baseline.acceptanceRate, 0.5);
  assert.equal(candidate.confidence.lower > baseline.confidence.upper, true);
  assert.equal(group.ranking.confidentLeader, candidate.seriesKey);
  assert.equal(group.ranking.confidentSeparation, true);
  assert.equal(group.ranking.tiedAtTop, false);
  assert.equal(candidate.sampleSufficient, true);
  assert.equal(candidate.qualityMet, true);
  assert.equal(candidate.routingQualified, true);
  assert.equal(baseline.qualityMet, false);
  assert.match(candidate.explanation, /20\/20/);
});

test('equal or overlapping series are tied or unseparated, never a confident leader', () => {
  let ledger = seededLedger();
  let offset = 0;
  for (let index = 0; index < 20; index += 1) {
    ledger = addAttempt(ledger, {
      attemptId: `tied-c${index}`,
      taskId: `tied-task-${index}`,
      policyArm: 'candidate',
      accepted: index < 15,
      offset: offset++,
    });
    ledger = addAttempt(ledger, {
      attemptId: `tied-b${index}`,
      taskId: `tied-task-${index}`,
      policyArm: 'baseline',
      accepted: index < 15,
      offset: offset++,
    });
  }
  const report = buildScorecard({ ledger, now: NOW_ISO });
  const group = groupFor(report, 'coding', 'easy');
  assert.equal(group.ranking.tiedAtTop, true);
  assert.equal(group.ranking.confidentLeader, null);
  assert.equal(group.ranking.confidentSeparation, false);
  assert.match(group.ranking.reason, /tied/i);

  let closeLedger = seededLedger();
  for (let index = 0; index < 20; index += 1) {
    closeLedger = addAttempt(closeLedger, {
      attemptId: `close-c${index}`,
      taskId: `close-task-${index}`,
      policyArm: 'candidate',
      accepted: index < 15,
      offset: index * 2,
    });
    closeLedger = addAttempt(closeLedger, {
      attemptId: `close-b${index}`,
      taskId: `close-task-${index}`,
      policyArm: 'baseline',
      accepted: index < 14,
      offset: index * 2 + 1,
    });
  }
  const closeGroup = groupFor(buildScorecard({ ledger: closeLedger, now: NOW_ISO }), 'coding', 'easy');
  assert.equal(closeGroup.ranking.confidentLeader, null);
  assert.equal(closeGroup.ranking.tiedAtTop, false);
  assert.match(closeGroup.ranking.reason, /overlap/i);
});

test('insufficient samples block a confident leader and carry explicit flags', () => {
  let ledger = seededLedger();
  for (let index = 0; index < 5; index += 1) {
    ledger = addAttempt(ledger, {
      attemptId: `few-c${index}`,
      taskId: `few-task-${index}`,
      policyArm: 'candidate',
      accepted: true,
      offset: index * 2,
    });
    ledger = addAttempt(ledger, {
      attemptId: `few-b${index}`,
      taskId: `few-task-${index}`,
      policyArm: 'baseline',
      accepted: false,
      offset: index * 2 + 1,
    });
  }
  const report = buildScorecard({ ledger, now: NOW_ISO, policy: { minSamples: 10 } });
  const group = groupFor(report, 'coding', 'easy');
  const candidate = seriesFor(group, { policyArm: 'candidate' });
  assert.equal(candidate.sampleSufficient, false);
  assert.equal(candidate.qualityMet, false);
  assert.equal(candidate.flags.includes('insufficient_samples'), true);
  assert.equal(group.ranking.confidentLeader, null);
  assert.match(group.ranking.reason, /insufficient/i);
});

test('scorecards group only homogeneous taskType + difficulty buckets', () => {
  let ledger = seededLedger();
  let offset = 0;
  for (const entry of [
    { taskType: 'coding', difficultyBucket: 'easy', policyArm: 'candidate', accepted: true },
    { taskType: 'coding', difficultyBucket: 'easy', policyArm: 'baseline', accepted: false },
    { taskType: 'coding', difficultyBucket: 'hard', policyArm: 'candidate', accepted: false },
    { taskType: 'coding', difficultyBucket: 'hard', policyArm: 'baseline', accepted: true },
  ]) {
    for (let index = 0; index < 20; index += 1) {
      ledger = addAttempt(ledger, {
        attemptId: `g-${entry.taskType}-${entry.difficultyBucket}-${entry.policyArm}-${index}`,
        taskId: `g-${entry.taskType}-${entry.difficultyBucket}-${entry.policyArm}-${index}`,
        taskType: entry.taskType,
        difficultyBucket: entry.difficultyBucket,
        policyArm: entry.policyArm,
        accepted: entry.accepted,
        offset: offset++,
      });
    }
  }
  const report = buildScorecard({ ledger, now: NOW_ISO });
  assert.equal(report.totals.groups, 2);
  assert.equal(report.groups.length, 2);
  const easy = groupFor(report, 'coding', 'easy');
  const hard = groupFor(report, 'coding', 'hard');
  assert.equal(easy.seriesCount, 2);
  assert.equal(hard.seriesCount, 2);
  assert.equal(easy.ranking.confidentLeader, seriesFor(easy, { policyArm: 'candidate' }).seriesKey);
  assert.equal(hard.ranking.confidentLeader, seriesFor(hard, { policyArm: 'baseline' }).seriesKey);
  assert.equal(easy.taskType, 'coding');
  assert.equal(easy.difficultyBucket, 'easy');
  assert.equal(report.groups.some((group) => group.difficultyBucket === 'mixed'), false);
});

test('failed attempts stay in total cost per verified outcome and retries are counted', () => {
  let ledger = seededLedger();
  ledger = addAttempt(ledger, { attemptId: 'cost-1', accepted: true, costMinor: 100, offset: 0 });
  ledger = addAttempt(ledger, { attemptId: 'cost-2', accepted: false, costMinor: 300, retries: 2, offset: 1000 });
  ledger = addAttempt(ledger, { attemptId: 'cost-3', accepted: true, costMinor: 50, offset: 2000 });
  const report = buildScorecard({ ledger, now: NOW_ISO, policy: { minSamples: 2 } });
  const series = report.groups[0].series[0];
  assert.equal(series.attempts, 3);
  assert.equal(series.verifiedOutcomes, 2);
  assert.equal(series.acceptanceRate, 0.666667);
  assert.equal(series.cost.totalCostMinor, 450);
  assert.equal(series.cost.costPerVerifiedOutcomeMinor, 225);
  assert.equal(series.cost.failedAttemptCostMinor, 300);
  assert.equal(series.retries.total, 2);
  assert.equal(series.cost.costComplete, true);
  assert.equal(series.cost.costBasisStatus, 'measured');
});

test('unpriced local compute is excluded from cost and marked not free', () => {
  let ledger = seededLedger();
  ledger = addAttempt(ledger, {
    attemptId: 'unpriced-1',
    accepted: true,
    provider: 'local-llama',
    costBasis: 'unpriced',
    costMinor: null,
    offset: 0,
  });
  ledger = addAttempt(ledger, {
    attemptId: 'unpriced-2',
    accepted: true,
    provider: 'local-llama',
    costBasis: 'measured',
    costMinor: 100,
    offset: 1000,
  });
  const report = buildScorecard({ ledger, now: NOW_ISO, policy: { minSamples: 2 } });
  const series = report.groups[0].series[0];
  assert.equal(series.cost.basisCounts.unpriced, 1);
  assert.equal(series.cost.unpricedAttempts, 1);
  assert.equal(series.cost.knownCostMinor, 100);
  assert.equal(series.cost.totalCostMinor, null);
  assert.equal(series.cost.costPerVerifiedOutcomeMinor, null);
  assert.equal(series.cost.costComplete, false);
  assert.equal(series.cost.costBasisStatus, 'incomplete');
  assert.equal(series.flags.includes('unpriced_not_free'), true);
  assert.notEqual(series.cost.totalCostMinor, 0);

  assert.throws(
    () => recordAttempt(seededLedger(), attemptInput({
      attemptId: 'bad-unpriced',
      costBasis: 'unpriced',
      costMinor: 5,
    })),
    (error) => error.code === 'adaptiveRouting/unpriced-amount-forbidden',
  );
  assert.throws(
    () => recordAttempt(seededLedger(), attemptInput({
      attemptId: 'bad-measured',
      costBasis: 'measured',
      costMinor: null,
    })),
    (error) => error.code === 'adaptiveRouting/cost-amount-required',
  );
  assert.throws(
    () => recordAttempt(seededLedger(), attemptInput({
      attemptId: 'bad-included',
      costBasis: 'included',
      costMinor: 5,
    })),
    (error) => error.code === 'adaptiveRouting/included-amount-forbidden',
  );
  assert.throws(
    () => recordAttempt(seededLedger(), attemptInput({
      attemptId: 'bad-basis',
      costBasis: 'magic',
      costMinor: 5,
    })),
    (error) => error.code === 'adaptiveRouting/invalid-cost-basis',
  );
});

test('included and estimated cost bases stay explicit and classed', () => {
  let includedLedger = seededLedger();
  includedLedger = addAttempt(includedLedger, {
    attemptId: 'included-1',
    accepted: true,
    costBasis: 'included',
    costMinor: 0,
    offset: 0,
  });
  const includedSeries = buildScorecard({
    ledger: includedLedger,
    now: NOW_ISO,
    policy: { minSamples: 1 },
  }).groups[0].series[0];
  assert.equal(includedSeries.cost.includedAttempts, 1);
  assert.equal(includedSeries.cost.totalCostMinor, 0);
  assert.equal(includedSeries.cost.costPerVerifiedOutcomeMinor, 0);
  assert.equal(includedSeries.cost.costBasisStatus, 'included');
  assert.equal(includedSeries.flags.includes('included_cost_unallocated'), true);

  let mixedLedger = seededLedger();
  mixedLedger = addAttempt(mixedLedger, {
    attemptId: 'mixed-measured',
    accepted: true,
    costBasis: 'measured',
    costMinor: 100,
    offset: 0,
  });
  mixedLedger = addAttempt(mixedLedger, {
    attemptId: 'mixed-estimated',
    accepted: true,
    costBasis: 'estimated',
    costMinor: 200,
    offset: 1000,
  });
  const mixedSeries = buildScorecard({
    ledger: mixedLedger,
    now: NOW_ISO,
    policy: { minSamples: 2 },
  }).groups[0].series[0];
  assert.equal(mixedSeries.cost.measuredMinor, 100);
  assert.equal(mixedSeries.cost.estimatedMinor, 200);
  assert.equal(mixedSeries.cost.totalCostMinor, 300);
  assert.equal(mixedSeries.cost.costPerVerifiedOutcomeMinor, 150);
  assert.equal(mixedSeries.cost.costBasisStatus, 'mixed');
  assert.equal(mixedSeries.flags.includes('estimated_cost_present'), true);
});

test('latency, retries, user acceptance and regressions are summarised', () => {
  let ledger = seededLedger();
  ledger = addAttempt(ledger, {
    attemptId: 'metric-1',
    accepted: true,
    latencyMs: 1000,
    retries: 0,
    userAcceptance: 'accepted',
    offset: 0,
  });
  ledger = addAttempt(ledger, {
    attemptId: 'metric-2',
    accepted: true,
    latencyMs: 3000,
    retries: 2,
    userAcceptance: 'rejected',
    regressions: ['R-1'],
    offset: 1000,
  });
  ledger = addAttempt(ledger, {
    attemptId: 'metric-3',
    accepted: false,
    latencyMs: 2000,
    retries: 1,
    userAcceptance: 'accepted',
    regressions: 1,
    offset: 2000,
  });
  const report = buildScorecard({ ledger, now: NOW_ISO, policy: { minSamples: 3 } });
  const series = report.groups[0].series[0];
  assert.equal(series.acceptanceRate, 0.666667);
  assert.equal(series.latency.samples, 3);
  assert.equal(series.latency.missing, 0);
  assert.equal(series.latency.meanMs, 2000);
  assert.equal(series.latency.p95Ms, 3000);
  assert.equal(series.userAcceptance.accepted, 2);
  assert.equal(series.userAcceptance.rejected, 1);
  assert.equal(series.userAcceptance.unknown, 0);
  assert.equal(series.userAcceptance.rate, 0.666667);
  assert.equal(series.regressions.total, 2);
  assert.equal(series.regressions.attemptsWithRegressions, 2);
  assert.deepEqual(series.regressions.ids, ['R-1']);
  assert.equal(series.retries.total, 3);
  assert.equal(series.retries.mean, 1);
  assert.equal(series.flags.includes('regressions_present'), true);
  assert.equal(series.flags.includes('above_max_regressions'), true);
  assert.equal(series.routingQualified, false);
});

test('Wilson bounds are deterministic, ordered and narrow with more samples', () => {
  const first = wilsonInterval(15, 20, 0.95);
  const second = wilsonInterval(15, 20, 0.95);
  assert.deepEqual(first, second);
  assert.equal(first.lower <= 0.75, true);
  assert.equal(first.upper >= 0.75, true);
  assert.equal(first.lower >= 0, true);
  assert.equal(first.upper <= 1, true);
  const larger = wilsonInterval(75, 100, 0.95);
  assert.equal(larger.upper - larger.lower < first.upper - first.lower, true);
  assert.equal(first.lower, 0.531299);
  assert.equal(first.upper, 0.888139);

  const zeroSuccess = wilsonInterval(0, 20, 0.95);
  assert.equal(zeroSuccess.lower, 0);
  assert.equal(zeroSuccess.upper > 0 && zeroSuccess.upper < 1, true);
  assert.deepEqual(wilsonInterval(0, 0, 0.95), { level: 0.95, z: 1.959963984540054, lower: 0, upper: 1 });
  assert.throws(() => wilsonInterval(5, 4, 0.95), (error) => error.code === 'adaptiveRouting/invalid-interval');
  assert.throws(() => wilsonInterval(1, 2, 0.5), (error) => error.code === 'adaptiveRouting/invalid-interval');

  let ledger = seededLedger();
  for (let index = 0; index < 4; index += 1) {
    ledger = addAttempt(ledger, {
      attemptId: `det-${index}`,
      taskId: `det-task-${index}`,
      accepted: index < 3,
      offset: index,
    });
  }
  const reportA = buildScorecard({ ledger, now: NOW_ISO });
  const reportB = buildScorecard({ ledger, now: NOW_ISO });
  assert.deepEqual(reportA, reportB);
  assert.equal(JSON.stringify(reportA), JSON.stringify(reportB));
  assert.equal(Object.isFrozen(reportA), true);
  assert.equal(Object.isFrozen(reportA.groups[0].series[0].cost.basisCounts), true);
});

test('stale, missing and pending evidence are flagged with explicit reasons', () => {
  let ledger = seededLedger();
  ledger = addAttempt(ledger, {
    attemptId: 'old-1',
    accepted: true,
    latencyMs: null,
    userAcceptance: 'unknown',
    costMinor: 10,
    offset: 0,
  });
  ledger = addAttempt(ledger, {
    attemptId: 'pending-1',
    pending: true,
    costMinor: 7,
    offset: 1000,
  });
  const later = NOW + 8 * 24 * HOUR_MS;
  const report = buildScorecard({
    ledger,
    now: iso(later),
    policy: { minSamples: 10, freshnessMs: HOUR_MS },
  });
  const series = report.groups[0].series[0];
  assert.equal(series.attempts, 2);
  assert.equal(series.completedAttempts, 1);
  assert.equal(series.pendingAttempts, 1);
  assert.equal(series.verifiedOutcomes, 1);
  assert.equal(series.freshness.stale, true);
  assert.equal(series.freshness.ageMs > HOUR_MS, true);
  for (const flag of [
    'stale_evidence',
    'missing_latency',
    'missing_user_acceptance',
    'missing_outcome',
    'insufficient_samples',
  ]) {
    assert.equal(series.flags.includes(flag), true, `missing flag ${flag}`);
  }
  assert.equal(series.latency.meanMs, null);
  assert.equal(series.userAcceptance.unknown, 1);
  assert.equal(series.cost.totalCostMinor, 17);
  assert.equal(series.cost.costPerVerifiedOutcomeMinor, 17);
  assert.equal(series.cost.costProvisional, true);
  assert.equal(series.routingQualified, false);

  assert.throws(
    () => buildScorecard({ ledger, now: iso(T0 - 2000) }),
    (error) => error.code === 'adaptiveRouting/future-timestamp',
  );
  assert.throws(
    () => buildScorecard({ ledger }),
    (error) => error.code === 'adaptiveRouting/missing-clock',
  );
  assert.throws(
    () => buildScorecard({ ledger, now: NOW_ISO, policy: { unknownKnob: true } }),
    (error) => error.code === 'adaptiveRouting/invalid-policy',
  );
});

test('privacy fails closed for sensitive scorecards and experiment workloads', () => {
  assert.throws(
    () => addAttempt(seededLedger(), { attemptId: 'secret-1', sensitivity: 'confidential', offset: 0 }),
    (error) => error.code === 'adaptiveRouting/privacy-sensitive-task',
  );
  assert.throws(
    () => addAttempt(seededLedger(), { attemptId: 'secret-2', sensitivity: 'internal', offset: 0 }),
    (error) => error.code === 'adaptiveRouting/privacy-sensitive-task',
  );
  const confidentialWorkload = [{
    taskId: 'secret-task',
    taskType: 'coding',
    difficultyBucket: 'easy',
    sensitivity: 'confidential',
  }];
  assert.throws(
    () => createRoutingExperiment({
      experimentId: 'exp-privacy',
      baseline: 'existing',
      candidate: 'candidate',
      workload: confidentialWorkload,
      createdAt: iso(T0),
    }),
    (error) => error.code === 'adaptiveRouting/privacy-sensitive-task',
  );
  assert.throws(
    () => createRoutingExperiment({
      experimentId: 'exp-privacy-missing',
      baseline: 'existing',
      candidate: 'candidate',
      workload: [{ taskId: 'unknown-task', taskType: 'coding', difficultyBucket: 'easy' }],
      createdAt: iso(T0),
    }),
    (error) => error.code === 'adaptiveRouting/privacy-sensitive-task',
  );
  const publicWorkload = [{
    taskId: 'public-task',
    taskType: 'coding',
    difficultyBucket: 'easy',
    sensitivity: 'public',
  }];
  assert.throws(
    () => createRoutingExperiment({
      experimentId: 'exp-public',
      baseline: 'existing',
      candidate: 'candidate',
      workload: publicWorkload,
      createdAt: iso(T0),
    }),
    (error) => error.code === 'experiment/synthetic-workload-required',
  );
});

test('workload split is deterministic, stratified, digest-only and sealed', () => {
  const workload = [
    ...syntheticWorkload(12, 'coding', 'easy', 'split-easy'),
    ...syntheticWorkload(8, 'coding', 'hard', 'split-hard'),
  ];
  const splitA = splitSyntheticWorkload({ experimentId: 'exp-split-a', tasks: workload, holdoutFraction: 0.5 });
  const splitB = splitSyntheticWorkload({ experimentId: 'exp-split-a', tasks: workload, holdoutFraction: 0.5 });
  assert.deepEqual(splitA, splitB);
  assert.equal(splitA.algorithm, 'sha256-stratified-sort-v1');
  assert.equal(splitA.taskCount, 20);
  assert.equal(splitA.trainCount + splitA.holdoutCount, 20);
  assert.equal(splitA.holdoutCount, 10);
  assert.equal(splitA.strata.length, 2);
  const easyStratum = splitA.strata.find((stratum) => stratum.difficultyBucket === 'easy');
  const hardStratum = splitA.strata.find((stratum) => stratum.difficultyBucket === 'hard');
  assert.equal(easyStratum.taskCount, 12);
  assert.equal(easyStratum.holdoutCount, 6);
  assert.equal(easyStratum.trainCount, 6);
  assert.equal(hardStratum.taskCount, 8);
  assert.equal(hardStratum.holdoutCount, 4);
  assert.equal(hardStratum.trainCount, 4);
  const holdoutSet = new Set(splitA.holdoutDigests);
  assert.equal(splitA.trainDigests.some((digest) => holdoutSet.has(digest)), false);
  assert.equal(splitA.holdoutDigests.some((digest) => digest.length !== 64), false);
  assert.equal(JSON.stringify(splitA).includes('split-easy-0'), false);
  assert.match(splitA.digest, /^[0-9a-f]{64}$/);
  assert.equal(experimentTaskDigest('exp-split-a', 'split-easy-0').length, 64);

  const different = splitSyntheticWorkload({ experimentId: 'exp-split-b', tasks: workload, holdoutFraction: 0.5 });
  assert.notEqual(different.digest, splitA.digest);
  assert.notDeepEqual(different.holdoutDigests, splitA.holdoutDigests);

  const experimentA = createRoutingExperiment({
    experimentId: 'exp-split-a',
    name: 'split test',
    baseline: 'existing',
    candidate: 'candidate',
    workload,
    createdAt: iso(T0 - 60_000),
  });
  const experimentB = createRoutingExperiment({
    experimentId: 'exp-split-a',
    name: 'split test',
    baseline: 'existing',
    candidate: 'candidate',
    workload,
    createdAt: iso(T0 - 60_000),
  });
  assert.deepEqual(experimentA, experimentB);
  assert.equal(experimentA.schema, EXPERIMENT_SCHEMA);
  assert.equal(experimentA.mode, 'observation');
  assert.equal(experimentA.status, 'observation');
  assert.equal(experimentA.activeArm, 'existing');
  assert.equal(experimentA.override, null);
  assert.equal(experimentA.split.digest, splitA.digest);
  assert.equal(experimentA.history[0].type, 'created');
  assert.equal(Object.isFrozen(experimentA), true);
  assert.equal(JSON.stringify(experimentA).includes('split-easy-0'), false);
  assert.equal(JSON.stringify(experimentA).includes('split-hard-0'), false);
});

test('held-out evaluation ignores contaminated train attempts and never mutates state', () => {
  const { experiment, ledger: holdoutLedger, workload, holdout } =
    readyExperimentFixture({ experimentId: 'exp-heldout' });
  assert.equal(holdout.length, 20);
  const holdoutIds = new Set(holdout.map((task) => task.taskId));
  const train = workload.filter((task) => !holdoutIds.has(task.taskId));
  assert.equal(train.length, 20);
  let ledger = holdoutLedger;
  for (let index = 0; index < train.length; index += 1) {
    ledger = addAttempt(ledger, {
      attemptId: `train-candidate-${index}`,
      taskId: train[index].taskId,
      policyArm: 'candidate',
      accepted: false,
      userAcceptance: 'rejected',
      offset: 20_000 + index * 400,
    });
    ledger = addAttempt(ledger, {
      attemptId: `train-baseline-${index}`,
      taskId: train[index].taskId,
      policyArm: 'existing',
      accepted: true,
      offset: 20_000 + index * 400 + 150,
    });
  }
  const experimentBefore = JSON.stringify(experiment);
  const ledgerBefore = JSON.stringify(ledger);
  const evaluation = evaluateRoutingExperiment({ experiment, ledger, now: NOW_ISO });
  assert.equal(evaluation.schema, EXPERIMENT_EVALUATION_SCHEMA);
  assert.equal(evaluation.recommendation, 'promote_candidate');
  assert.equal(evaluation.applied, false);
  assert.equal(evaluation.autoSwitch, false);
  assert.equal(evaluation.mode, 'observation');
  assert.equal(evaluation.activeArm, 'existing');
  assert.equal(evaluation.recommendedArm, 'candidate');
  assert.equal(evaluation.regressionDetected, false);
  assert.equal(evaluation.evidenceReadyForPromotion, true);
  assert.deepEqual(evaluation.blockers, []);
  assert.equal(evaluation.coverage.holdoutAttempts, 40);
  assert.equal(evaluation.coverage.candidateAttempts, 20);
  assert.equal(evaluation.coverage.baselineAttempts, 20);
  assert.equal(evaluation.coverage.ignoredTrainAttempts, 40);
  assert.equal(evaluation.coverage.ignoredOtherAttempts, 0);
  const stratum = evaluation.strata[0];
  assert.equal(stratum.taskType, 'coding');
  assert.equal(stratum.difficultyBucket, 'easy');
  assert.equal(stratum.candidate.verifiedOutcomes, 20);
  assert.equal(stratum.baseline.verifiedOutcomes, 10);
  assert.equal(stratum.comparison, 'candidate_confidently_better');
  assert.equal(stratum.candidate.confidence.lower > stratum.baseline.confidence.upper, true);
  assert.equal(stratum.readyForPromotion, true);
  assert.equal(JSON.stringify(experiment), experimentBefore);
  assert.equal(JSON.stringify(ledger), ledgerBefore);
  const secondRun = evaluateRoutingExperiment({ experiment, ledger, now: NOW_ISO });
  assert.deepEqual(secondRun, evaluation);
  assert.equal(Object.isFrozen(evaluation), true);
  assert.equal(Object.isFrozen(evaluation.strata[0].candidate), true);
});

test('manual override is explicit, audited and keeps status in observation mode', () => {
  const workload = syntheticWorkload(40, 'coding', 'easy', 'override-task');
  const experiment = createRoutingExperiment({
    experimentId: 'exp-override',
    baseline: 'existing',
    candidate: 'candidate',
    workload,
    createdAt: iso(T0 - 120_000),
    policy: { minSamples: 20, minHoldoutSamples: 20 },
  });
  const emptyLedger = seededLedger();
  const before = evaluateRoutingExperiment({ experiment, ledger: emptyLedger, now: NOW_ISO });
  assert.equal(before.recommendation, 'collect_more_data');
  assert.equal(before.applied, false);
  assert.equal(before.autoSwitch, false);

  assert.throws(
    () => manualOverrideExperiment({
      experiment,
      arm: 'candidate',
      actor: 'owner',
      reason: 'manual trial',
      at: iso(NOW),
    }),
    (error) => error.code === 'experiment/explicit-override-required',
  );
  assert.throws(
    () => manualOverrideExperiment({
      experiment,
      arm: 'candidate',
      explicit: true,
      actor: 'owner',
      at: iso(NOW),
    }),
    (error) => error.code === 'experiment/reason-required',
  );
  const overridden = manualOverrideExperiment({
    experiment,
    arm: 'candidate',
    explicit: true,
    actor: 'owner',
    reason: 'owner explicitly wants to observe the candidate arm',
    at: iso(NOW),
  });
  assert.equal(overridden.activeArm, 'candidate');
  assert.equal(overridden.status, 'observation');
  assert.equal(overridden.override.arm, 'candidate');
  assert.equal(overridden.override.actor, 'owner');
  assert.equal(overridden.history.at(-1).type, 'manual_override');
  assert.equal(overridden.history.at(-1).explicit, true);
  assert.equal(overridden.history.at(-1).seq, overridden.history.length);
  assert.equal(overridden.history.at(-1).detail.previousArm, 'existing');
  assert.equal(experiment.activeArm, 'existing');
  assert.equal(overridden.override === null, false);

  const after = evaluateRoutingExperiment({ experiment: overridden, ledger: emptyLedger, now: iso(NOW + 1000) });
  assert.equal(after.applied, false);
  assert.equal(after.autoSwitch, false);
  assert.equal(after.activeArm, 'candidate');
  assert.equal(after.overrideActive, true);
  assert.equal(after.status, 'observation');
  assert.equal(after.recommendation, 'collect_more_data');

  const cleared = manualOverrideExperiment({
    experiment: overridden,
    arm: 'existing',
    explicit: true,
    actor: 'owner',
    reason: 'return to the existing policy',
    at: iso(NOW + 2000),
  });
  assert.equal(cleared.activeArm, 'existing');
  assert.equal(cleared.override, null);
  assert.equal(cleared.history.at(-1).type, 'override_cleared');
  assert.throws(
    () => manualOverrideExperiment({
      experiment: cleared,
      arm: 'existing',
      explicit: true,
      actor: 'owner',
      reason: 'no change',
      at: iso(NOW + 3000),
    }),
    (error) => error.code === 'experiment/override-no-change',
  );
  assert.throws(
    () => manualOverrideExperiment({
      experiment: cleared,
      arm: 'some-other-arm',
      explicit: true,
      actor: 'owner',
      reason: 'invalid arm',
      at: iso(NOW + 3000),
    }),
    (error) => error.code === 'experiment/invalid-arm',
  );
});

test('promotion is explicit, evidence-gated, audited and keeps observation-only semantics', () => {
  const { experiment, ledger, workload } = readyExperimentFixture({ experimentId: 'exp-promote' });
  const evaluation = evaluateRoutingExperiment({ experiment, ledger, now: NOW_ISO });
  assert.equal(evaluation.recommendation, 'promote_candidate');

  assert.throws(
    () => promoteExperiment({ experiment, ledger, now: NOW_ISO, actor: 'owner', reason: 'promote' }),
    (error) => error.code === 'experiment/explicit-promotion-required',
  );
  assert.throws(
    () => promoteExperiment({ experiment, ledger, now: NOW_ISO, explicit: true, reason: 'promote' }),
    (error) => error.code === 'experiment/actor-required',
  );
  const promoted = promoteExperiment({
    experiment,
    ledger,
    now: NOW_ISO,
    explicit: true,
    actor: 'owner',
    reason: 'held-out evaluation shows a confident improvement',
  });
  assert.equal(promoted.status, 'promoted');
  assert.equal(promoted.activeArm, 'candidate');
  assert.equal(promoted.override, null);
  assert.equal(promoted.history.at(-1).type, 'promoted');
  assert.equal(promoted.history.at(-1).explicit, true);
  assert.equal(promoted.history.at(-1).actor, 'owner');
  assert.equal(promoted.history.at(-1).detail.recommendation, 'promote_candidate');
  assert.equal(experiment.status, 'observation');
  assert.equal(experiment.activeArm, 'existing');
  assert.equal(promoted.promotedAt, NOW_ISO);

  const after = evaluateRoutingExperiment({ experiment: promoted, ledger, now: iso(NOW + 1000) });
  assert.equal(after.recommendation, 'keep_promoted');
  assert.equal(after.applied, false);
  assert.equal(after.autoSwitch, false);
  assert.equal(after.activeArm, 'candidate');
  assert.equal(after.status, 'promoted');
  assert.throws(
    () => promoteExperiment({
      experiment: promoted, ledger, now: iso(NOW + 1000), explicit: true, actor: 'owner', reason: 'again',
    }),
    (error) => error.code === 'experiment/already-promoted',
  );

  const emptyLedger = seededLedger();
  const emptyExperiment = createRoutingExperiment({
    experimentId: 'exp-promote-empty',
    baseline: 'existing',
    candidate: 'candidate',
    workload,
    createdAt: iso(T0 - 120_000),
    policy: { minSamples: 20, minHoldoutSamples: 20 },
  });
  const emptyEvaluation = evaluateRoutingExperiment({ experiment: emptyExperiment, ledger: emptyLedger, now: NOW_ISO });
  assert.equal(emptyEvaluation.recommendation, 'collect_more_data');
  assert.equal(emptyEvaluation.blockers.includes('insufficient_holdout_samples'), true);
  assert.equal(emptyEvaluation.blockers.includes('missing_holdout_outcomes'), true);
  assert.throws(
    () => promoteExperiment({
      experiment: emptyExperiment,
      ledger: emptyLedger,
      now: NOW_ISO,
      explicit: true,
      actor: 'owner',
      reason: 'not enough evidence yet',
    }),
    (error) => error.code === 'experiment/promotion-blocked' &&
      error.details.recommendation === 'collect_more_data' &&
      error.details.applied === false,
  );
});

test('post-promotion regression recommends rollback and explicit rollback restores baseline', () => {
  const { experiment, ledger, holdout } = readyExperimentFixture({ experimentId: 'exp-rollback' });
  const promoted = promoteExperiment({
    experiment,
    ledger,
    now: NOW_ISO,
    explicit: true,
    actor: 'owner',
    reason: 'promote after confident holdout improvement',
  });
  assert.equal(promoted.status, 'promoted');
  assert.equal(promoted.activeArm, 'candidate');

  const regressedLedger = addAttempt(ledger, {
    attemptId: 'post-promotion-regression',
    taskId: holdout[0].taskId,
    policyArm: 'candidate',
    accepted: true,
    regressions: ['regression-1'],
    offset: (NOW + 1000) - T0,
  });
  const laterNow = NOW + 10_000;
  const afterRegression = evaluateRoutingExperiment({
    experiment: promoted,
    ledger: regressedLedger,
    now: iso(laterNow),
  });
  assert.equal(afterRegression.recommendation, 'rollback');
  assert.equal(afterRegression.regressionDetected, true);
  assert.equal(afterRegression.applied, false);
  assert.equal(afterRegression.autoSwitch, false);
  assert.equal(afterRegression.activeArm, 'candidate');
  assert.equal(afterRegression.status, 'promoted');
  assert.equal(afterRegression.strata[0].regressionSignals.includes('regressions_exceed_limit'), true);
  assert.equal(afterRegression.blockers.includes('candidate_regression'), true);

  assert.throws(
    () => rollbackExperiment({
      experiment: promoted,
      ledger: regressedLedger,
      now: iso(laterNow),
      actor: 'owner',
      reason: 'regression found',
    }),
    (error) => error.code === 'experiment/explicit-rollback-required',
  );
  const rolledBack = rollbackExperiment({
    experiment: promoted,
    ledger: regressedLedger,
    now: iso(laterNow),
    explicit: true,
    actor: 'owner',
    reason: 'held-out regression detected after promotion',
  });
  assert.equal(rolledBack.status, 'rolled_back');
  assert.equal(rolledBack.activeArm, 'existing');
  assert.equal(rolledBack.override, null);
  assert.equal(rolledBack.rollbackTrigger, 'regression');
  assert.equal(rolledBack.history.at(-1).type, 'rolled_back');
  assert.equal(rolledBack.history.at(-1).detail.trigger, 'regression');
  assert.equal(rolledBack.history.at(-1).explicit, true);

  const finalEvaluation = evaluateRoutingExperiment({
    experiment: rolledBack,
    ledger: regressedLedger,
    now: iso(laterNow + 1000),
  });
  assert.equal(finalEvaluation.recommendation, 'none');
  assert.equal(finalEvaluation.applied, false);
  assert.equal(finalEvaluation.autoSwitch, false);
  assert.equal(finalEvaluation.activeArm, 'existing');
  assert.equal(finalEvaluation.status, 'rolled_back');
  assert.throws(
    () => promoteExperiment({
      experiment: rolledBack,
      ledger: regressedLedger,
      now: iso(laterNow + 1000),
      explicit: true,
      actor: 'owner',
      reason: 're-promote',
    }),
    (error) => error.code === 'experiment/already-rolled-back',
  );
  assert.throws(
    () => rollbackExperiment({
      experiment,
      ledger,
      now: NOW_ISO,
      explicit: true,
      actor: 'owner',
      reason: 'never promoted',
    }),
    (error) => error.code === 'experiment/not-active-candidate',
  );
});

test('stale, missing, pending or insufficient holdout evidence blocks promotion', () => {
  const base = readyExperimentFixture({ experimentId: 'exp-evidence' });
  const staleNow = NOW + 8 * 24 * HOUR_MS;
  const stale = evaluateRoutingExperiment({ experiment: base.experiment, ledger: base.ledger, now: iso(staleNow) });
  assert.equal(stale.blockers.includes('stale_evidence'), true);
  assert.equal(stale.recommendation, 'collect_more_data');
  assert.equal(stale.applied, false);

  const missing = readyExperimentFixture({
    experimentId: 'exp-missing-evidence',
    candidateExtras: (index) => (index === 0 ? { latencyMs: null, userAcceptance: 'unknown' } : {}),
  });
  const missingEvaluation = evaluateRoutingExperiment({
    experiment: missing.experiment,
    ledger: missing.ledger,
    now: NOW_ISO,
  });
  assert.equal(missingEvaluation.blockers.includes('missing_latency'), true);
  assert.equal(missingEvaluation.blockers.includes('missing_user_acceptance'), true);
  assert.equal(missingEvaluation.recommendation, 'collect_more_data');
  assert.equal(missingEvaluation.strata[0].candidate.latency.missing, 1);
  assert.equal(missingEvaluation.strata[0].candidate.userAcceptance.unknown, 1);

  const pending = readyExperimentFixture({
    experimentId: 'exp-pending-evidence',
    candidateExtras: (index) => (index === 0 ? { pending: true } : {}),
  });
  const pendingEvaluation = evaluateRoutingExperiment({
    experiment: pending.experiment,
    ledger: pending.ledger,
    now: NOW_ISO,
  });
  assert.equal(pendingEvaluation.blockers.includes('pending_outcomes'), true);
  assert.equal(pendingEvaluation.recommendation, 'collect_more_data');

  const empty = createRoutingExperiment({
    experimentId: 'exp-insufficient',
    baseline: 'existing',
    candidate: 'candidate',
    workload: syntheticWorkload(40, 'coding', 'easy', 'insufficient-task'),
    createdAt: iso(T0 - 120_000),
    policy: { minSamples: 20, minHoldoutSamples: 20 },
  });
  const emptyEvaluation = evaluateRoutingExperiment({ experiment: empty, ledger: seededLedger(), now: NOW_ISO });
  assert.equal(emptyEvaluation.blockers.includes('insufficient_holdout_samples'), true);
  assert.equal(emptyEvaluation.recommendation, 'collect_more_data');
  assert.equal(emptyEvaluation.summary.readyStrata, 0);
  assert.equal(emptyEvaluation.summary.strata, 1);
});

test('unpriced candidate cost is unknown in experiments and blocks promotion', () => {
  const { experiment, ledger } = readyExperimentFixture({
    experimentId: 'exp-unpriced',
    candidateExtras: () => ({ costBasis: 'unpriced' }),
  });
  const evaluation = evaluateRoutingExperiment({ experiment, ledger, now: NOW_ISO });
  const stratum = evaluation.strata[0];
  assert.equal(stratum.candidate.cost.totalCostMinor, null);
  assert.equal(stratum.candidate.cost.costPerVerifiedOutcomeMinor, null);
  assert.equal(stratum.candidate.cost.basisCounts.unpriced, 20);
  assert.equal(stratum.candidate.flags.includes('unpriced_not_free'), true);
  assert.equal(stratum.promotionBlockers.includes('candidate_cost_unknown'), true);
  assert.equal(evaluation.blockers.includes('candidate_cost_unknown'), true);
  assert.equal(evaluation.recommendation, 'collect_more_data');
  assert.equal(evaluation.evidenceReadyForPromotion, false);
  assert.equal(evaluation.applied, false);
});

test('the pure module reads no wall clock, randomness, filesystem or network', () => {
  const sourceUrl = new URL('../src/adaptiveRoutingScorecards.js', import.meta.url);
  const source = readFileSync(fileURLToPath(sourceUrl), 'utf8');
  assert.equal(/Date\.now/.test(source), false);
  assert.equal(/Math\.random/.test(source), false);
  assert.equal(/new Date\(\s*\)/.test(source), false);
  assert.equal(/node:fs|node:net|node:http|node:https|node:dgram|node:tls/.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/require\s*\(/.test(source), false);
  assert.equal(/node:crypto/.test(source), true);
  assert.equal(DEFAULT_SCORECARD_POLICY.confidenceLevel, 0.95);
  assert.equal(Array.isArray(EXPERIMENT_STATUSES), true);
  assert.equal(RECOMMENDATIONS.includes('rollback'), true);
  assert.equal(COST_BASES.includes('unpriced'), true);
});

test('inputs and prior ledger snapshots are never mutated across operations', () => {
  const base = seededLedger();
  const baseSnapshot = JSON.stringify(base);
  const firstInput = attemptInput({ attemptId: 'immutable-1' });
  const firstCopy = structuredClone(firstInput);
  let ledger = recordAttempt(base, firstInput);
  assert.deepEqual(firstInput, firstCopy);
  assert.equal(JSON.stringify(base), baseSnapshot);
  const afterRecord = JSON.stringify(ledger);
  const completeInput = completionInput({ attemptId: 'immutable-1', regressions: 0 });
  const completeCopy = structuredClone(completeInput);
  ledger = completeAttempt(ledger, completeInput);
  assert.deepEqual(completeInput, completeCopy);
  assert.equal(JSON.stringify(base), baseSnapshot);
  assert.notEqual(JSON.stringify(ledger), afterRecord);

  const firstBefore = structuredClone(ledger);
  const second = addAttempt(ledger, { attemptId: 'immutable-2', offset: 1000 });
  assert.deepEqual(ledger, firstBefore);
  assert.equal(second.attempts['immutable-2'].acceptanceDigest, ledger.attempts['immutable-1'].acceptanceDigest);
  assert.equal(JSON.stringify(base), baseSnapshot);

  assert.equal(Array.isArray(rankScorecardSeries([]).orderedKeys), true);
  assert.equal(rankScorecardSeries([]).confidentLeader, null);
  const summary = summarizeAttempts([ledger.attempts['immutable-1']], undefined, NOW_ISO);
  assert.equal(summary.completedAttempts, 1);
  assert.equal(summary.verifiedOutcomes, 1);
  assert.equal(Object.isFrozen(summary), true);
});

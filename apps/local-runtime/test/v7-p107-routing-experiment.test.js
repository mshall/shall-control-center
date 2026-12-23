// V7.1 P1-07 (SW-345) — independent synthetic held-out routing experiment evidence.
//
// TEST/EVIDENCE ONLY. No product source, runtime, scheduler, HTTP route or UI file
// is imported or edited by this slice. Every outcome, cost, regression, latency
// and user-acceptance value below is caller-supplied SYNTHETIC fixture data
// recorded through the public adaptiveRoutingScorecards.js API. The numbers are
// deterministic methodology evidence: they are NOT real provider performance,
// NOT a production routing result and NOT E3 qualification evidence.
//
// Workload: 200 synthetic tasks = 100 coding/easy + 100 coding/hard.
// Holdout: core's deterministic sha256-stratified sort, holdoutFraction 0.5
// (50 holdout tasks per stratum, 100 total).
// Main ledger: baseline + candidate arms (candidate includes failed attempts
// followed by accepted retries) plus an explicitly unpriced local arm.
// Negative controls: insufficient holdout samples, an unpriced local candidate
// that "looks better" on acceptance, and a confirmed regression that is hidden
// by pooled/aggregate acceptance but blocks promotion.
//
// Regenerate the evidence JSON (only when fixtures/tests intentionally change):
//   SW345_WRITE_EVIDENCE=1 node --test test/v7-p107-routing-experiment.test.js
// Normal test runs never write files and assert the committed evidence equals
// the values recomputed from the core API.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import {
  ADAPTIVE_ROUTING_VERSION,
  AdaptiveRoutingScorecardError,
  DEFAULT_SCORECARD_POLICY,
  EXPERIMENT_EVALUATION_SCHEMA,
  EXPERIMENT_SCHEMA,
  SCORECARD_LEDGER_SCHEMA,
  SCORECARD_REPORT_SCHEMA,
  WORKLOAD_SPLIT_ALGORITHM,
  buildScorecard,
  completeAttempt,
  createRoutingExperiment,
  createScorecardLedger,
  defineAcceptance,
  evaluateRoutingExperiment,
  experimentTaskDigest,
  manualOverrideExperiment,
  promoteExperiment,
  recordAttempt,
  rollbackExperiment,
  splitSyntheticWorkload,
  wilsonInterval,
} from '../../../packages/shall-product/src/adaptiveRoutingScorecards.js';

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.parse('2026-12-23T04:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

const STRATA = Object.freeze([
  { taskType: 'coding', difficultyBucket: 'easy' },
  { taskType: 'coding', difficultyBucket: 'hard' },
]);

const EXPERIMENT_ID = 'exp:sw345:routing-experiment:v1';
const BASELINE = 'baseline';
const CANDIDATE = 'candidate';
const LOCAL = 'local_unpriced';
const ACTOR = 'owner:synthetic-fixture';
const REVIEWER = 'synthetic-independent-reviewer-oracle';

const PROMOTE_REASON = 'Synthetic held-out evidence meets every declared gate; explicit fixture-owner promotion.';
const ROLLBACK_REASON = 'Synthetic post-promotion regression; explicit fixture-owner rollback to baseline.';
const OVERRIDE_REASON = 'Explicit fixture-owner observation-mode trial of the candidate arm.';
const CLEAR_OVERRIDE_REASON = 'Explicit fixture-owner end of observation-mode trial; return to baseline.';
const MANUAL_ROLLBACK_REASON = 'Explicit fixture-owner ends the observation-mode override (no automatic switch).';

const NOW_MAIN = iso(T0 + 6 * HOUR);
const NOW_OVERRIDE = iso(T0 + 6 * HOUR);
const NOW_OVERRIDE_EVAL = iso(T0 + 6 * HOUR + 30 * MIN);
const NOW_CLEAR = iso(T0 + 7 * HOUR);
const NOW_CLEARED_EVAL = iso(T0 + 7 * HOUR + 30 * MIN);
const NOW_PROMOTE = iso(T0 + 7 * HOUR);
const NOW_KEEP_PROMOTED = iso(T0 + 7 * HOUR + 30 * MIN);
const REGRESSION_DISPATCH_MS = T0 + 8 * HOUR;
const NOW_REGRESSION = iso(T0 + 9 * HOUR);
const NOW_ROLLBACK = iso(T0 + 10 * HOUR);
const NOW_AFTER_ROLLBACK = iso(T0 + 11 * HOUR);

const BASELINE_MODEL = 'synthetic-baseline-model-v1';
const CANDIDATE_MODEL = 'synthetic-candidate-model-v2';
const LOCAL_MODEL = 'synthetic-local-model-v3';
const BASELINE_PROVIDER = 'synthetic-provider-baseline';
const CANDIDATE_PROVIDER = 'synthetic-provider-candidate';
const LOCAL_PROVIDER = 'local-unpriced-fixture';

const ACCEPTANCE_CRITERIA = Object.freeze([
  {
    id: 'independent-acceptance',
    description: 'Independent synthetic acceptance oracle accepts the artifact',
    required: true,
  },
  {
    id: 'no-regression',
    description: 'Independent synthetic oracle confirms no previously passing behavior regressed',
    required: true,
  },
]);

const EVIDENCE_URL = new URL(
  '../../../reports/evidence/v71-p107-routing-experiment-2026-12-23.json',
  import.meta.url,
);
const CORE_SOURCE_URL = new URL(
  '../../../packages/shall-product/src/adaptiveRoutingScorecards.js',
  import.meta.url,
);

// ---------------------------------------------------------------------------
// Deterministic synthetic workload / ledger helpers (all through the core API)
// ---------------------------------------------------------------------------

function syntheticWorkload(perStratum, prefix) {
  const tasks = [];
  for (const stratum of STRATA) {
    for (let index = 0; index < perStratum; index += 1) {
      tasks.push({
        taskId: `${prefix}:${stratum.taskType}:${stratum.difficultyBucket}:${String(index + 1).padStart(3, '0')}`,
        taskType: stratum.taskType,
        difficultyBucket: stratum.difficultyBucket,
        sensitivity: 'synthetic',
      });
    }
  }
  return tasks;
}

function acceptanceIdFor(task) {
  return `acc:sw345:${task.taskType}:${task.difficultyBucket}`;
}

function defineFixtureAcceptances(ledger) {
  let next = ledger;
  for (const stratum of STRATA) {
    next = defineAcceptance(next, {
      acceptanceId: `acc:sw345:${stratum.taskType}:${stratum.difficultyBucket}`,
      taskType: stratum.taskType,
      difficultyBucket: stratum.difficultyBucket,
      sensitivity: 'synthetic',
      criteria: ACCEPTANCE_CRITERIA,
      definedAt: iso(T0 - HOUR),
    });
  }
  return next;
}

function holdoutTasksFor(experiment, workload) {
  const holdout = new Set(experiment.split.holdoutDigests);
  return workload.filter((task) =>
    holdout.has(experimentTaskDigest(experiment.experimentId, task.taskId)));
}

function tasksForStratum(tasks, difficultyBucket) {
  return tasks.filter((task) => task.difficultyBucket === difficultyBucket);
}

function recordSyntheticAttempt(ledger, spec) {
  const dispatchMs = spec.dispatchMs;
  const completedMs = spec.completedMs ?? dispatchMs + 30_000;
  let next = recordAttempt(ledger, {
    attemptId: spec.attemptId,
    acceptanceId: acceptanceIdFor(spec.task),
    taskId: spec.task.taskId,
    taskType: spec.task.taskType,
    difficultyBucket: spec.task.difficultyBucket,
    modelVersion: spec.modelVersion,
    policyArm: spec.arm,
    provider: spec.provider,
    workerId: spec.workerId,
    costBasis: spec.costBasis,
    costMinor: spec.costMinor,
    dispatchedAt: iso(dispatchMs),
    sensitivity: 'synthetic',
    retryOf: spec.retryOf,
    retries: spec.retries ?? 0,
  });
  next = completeAttempt(next, {
    attemptId: spec.attemptId,
    completedAt: iso(completedMs),
    independentAcceptance: spec.accepted ? 'accept' : 'reject',
    independent: true,
    reviewer: REVIEWER,
    userAcceptance: spec.accepted ? 'accepted' : 'rejected',
    regressions: spec.regressions ?? [],
    latencyMs: spec.latencyMs ?? 1000,
    retries: spec.retries ?? 0,
  });
  return next;
}

function captureError(fn) {
  try {
    fn();
  } catch (error) {
    if (error instanceof AdaptiveRoutingScorecardError) return error;
    throw error;
  }
  return null;
}

function stratumOf(evaluation, difficultyBucket) {
  return evaluation.strata.find((stratum) => stratum.difficultyBucket === difficultyBucket);
}

// ---------------------------------------------------------------------------
// Main synthetic experiment: 200 tasks, 2 strata, baseline / candidate / local
// ---------------------------------------------------------------------------

const MAIN_OUTCOME_PATTERN = Object.freeze({
  easy: {
    baselineAccepted: 35,
    candidateAcceptedInitially: 47,
    candidateRetryStart: 47,
    candidateRetries: 2,
    baselineCostMinor: 70,
    candidateCostMinor: 60,
    localCount: 20,
    localAccepted: 14,
  },
  hard: {
    baselineAccepted: 25,
    candidateAcceptedInitially: 40,
    candidateRetryStart: 40,
    candidateRetries: 4,
    baselineCostMinor: 90,
    candidateCostMinor: 70,
    localCount: 20,
    localAccepted: 10,
  },
});

function buildMainFixture() {
  const workload = syntheticWorkload(100, 'sw345');
  const experiment = createRoutingExperiment({
    experimentId: EXPERIMENT_ID,
    name: 'SW-345 deterministic synthetic held-out routing experiment (observation only)',
    baseline: { arm: BASELINE, label: 'synthetic baseline policy' },
    candidate: { arm: CANDIDATE, label: 'synthetic candidate policy' },
    workload,
    holdoutFraction: 0.5,
    createdAt: iso(T0),
  });
  const holdout = holdoutTasksFor(experiment, workload);

  let ledger = defineFixtureAcceptances(createScorecardLedger());
  let seq = 0;
  const dispatch = () => T0 + MIN * (++seq);

  for (const stratum of STRATA) {
    const bucket = stratum.difficultyBucket;
    const pattern = MAIN_OUTCOME_PATTERN[bucket];
    const tasks = tasksForStratum(holdout, bucket);
    const prefix = `${EXPERIMENT_ID}:${bucket}`;

    tasks.forEach((task, index) => {
      ledger = recordSyntheticAttempt(ledger, {
        attemptId: `${prefix}:baseline:${index + 1}`,
        task,
        arm: BASELINE,
        modelVersion: BASELINE_MODEL,
        provider: BASELINE_PROVIDER,
        workerId: 'synthetic-worker-baseline',
        accepted: index < pattern.baselineAccepted,
        costBasis: 'measured',
        costMinor: pattern.baselineCostMinor,
        dispatchMs: dispatch(),
        latencyMs: 1200 + (index % 5) * 100,
      });
    });

    tasks.forEach((task, index) => {
      ledger = recordSyntheticAttempt(ledger, {
        attemptId: `${prefix}:candidate:${index + 1}`,
        task,
        arm: CANDIDATE,
        modelVersion: CANDIDATE_MODEL,
        provider: CANDIDATE_PROVIDER,
        workerId: 'synthetic-worker-candidate',
        accepted: index < pattern.candidateAcceptedInitially,
        costBasis: 'measured',
        costMinor: pattern.candidateCostMinor,
        dispatchMs: dispatch(),
        latencyMs: 900 + (index % 5) * 75,
      });
    });

    for (let offset = 0; offset < pattern.candidateRetries; offset += 1) {
      const index = pattern.candidateRetryStart + offset;
      ledger = recordSyntheticAttempt(ledger, {
        attemptId: `${prefix}:candidate:${index + 1}:retry-1`,
        task: tasks[index],
        arm: CANDIDATE,
        modelVersion: CANDIDATE_MODEL,
        provider: CANDIDATE_PROVIDER,
        workerId: 'synthetic-worker-candidate',
        accepted: true,
        costBasis: 'measured',
        costMinor: pattern.candidateCostMinor,
        dispatchMs: dispatch(),
        latencyMs: 1500,
        retryOf: `${prefix}:candidate:${index + 1}`,
        retries: 1,
      });
    }

    tasks.slice(0, pattern.localCount).forEach((task, index) => {
      ledger = recordSyntheticAttempt(ledger, {
        attemptId: `${prefix}:local_unpriced:${index + 1}`,
        task,
        arm: LOCAL,
        modelVersion: LOCAL_MODEL,
        provider: LOCAL_PROVIDER,
        workerId: 'synthetic-worker-local',
        accepted: index < pattern.localAccepted,
        costBasis: 'unpriced',
        dispatchMs: dispatch(),
        latencyMs: 400,
      });
    });
  }

  const evaluation = evaluateRoutingExperiment({ experiment, ledger, now: NOW_MAIN });
  const scorecard = buildScorecard({ ledger, now: NOW_MAIN });

  // Explicit owner manual override, observed but never automatic.
  const experimentOverridden = manualOverrideExperiment({
    experiment,
    arm: CANDIDATE,
    explicit: true,
    actor: ACTOR,
    reason: OVERRIDE_REASON,
    at: NOW_OVERRIDE,
  });
  const evaluationOverridden = evaluateRoutingExperiment({
    experiment: experimentOverridden,
    ledger,
    now: NOW_OVERRIDE_EVAL,
  });
  const experimentOverrideCleared = manualOverrideExperiment({
    experiment: experimentOverridden,
    arm: BASELINE,
    explicit: true,
    actor: ACTOR,
    reason: CLEAR_OVERRIDE_REASON,
    at: NOW_CLEAR,
  });
  const evaluationOverrideCleared = evaluateRoutingExperiment({
    experiment: experimentOverrideCleared,
    ledger,
    now: NOW_CLEARED_EVAL,
  });
  const experimentRolledBackManual = rollbackExperiment({
    experiment: experimentOverridden,
    ledger,
    now: NOW_CLEAR,
    explicit: true,
    actor: ACTOR,
    reason: MANUAL_ROLLBACK_REASON,
  });

  // Explicit promotion after positive observation-mode evidence.
  const experimentPromoted = promoteExperiment({
    experiment,
    ledger,
    now: NOW_PROMOTE,
    explicit: true,
    actor: ACTOR,
    reason: PROMOTE_REASON,
  });
  const evaluationKeepPromoted = evaluateRoutingExperiment({
    experiment: experimentPromoted,
    ledger,
    now: NOW_KEEP_PROMOTED,
  });

  // Post-promotion held-out regression: one retried candidate attempt is rejected
  // by the independent synthetic oracle and registers a confirmed regression.
  const easyTasks = tasksForStratum(holdout, 'easy');
  const regressionTask = easyTasks[0];
  const regressionAttemptId = `${EXPERIMENT_ID}:easy:candidate:1:post-promotion-1`;
  const regressionId = 'reg:sw345:easy:critical-1';
  let ledgerWithRegression = recordAttempt(ledger, {
    attemptId: regressionAttemptId,
    acceptanceId: acceptanceIdFor(regressionTask),
    taskId: regressionTask.taskId,
    taskType: regressionTask.taskType,
    difficultyBucket: regressionTask.difficultyBucket,
    modelVersion: CANDIDATE_MODEL,
    policyArm: CANDIDATE,
    provider: CANDIDATE_PROVIDER,
    workerId: 'synthetic-worker-candidate',
    costBasis: 'measured',
    costMinor: MAIN_OUTCOME_PATTERN.easy.candidateCostMinor,
    dispatchedAt: iso(REGRESSION_DISPATCH_MS),
    sensitivity: 'synthetic',
    retryOf: `${EXPERIMENT_ID}:easy:candidate:1`,
    retries: 1,
  });
  ledgerWithRegression = completeAttempt(ledgerWithRegression, {
    attemptId: regressionAttemptId,
    completedAt: iso(REGRESSION_DISPATCH_MS + MIN),
    independentAcceptance: 'reject',
    independent: true,
    reviewer: REVIEWER,
    userAcceptance: 'rejected',
    regressions: [regressionId],
    latencyMs: 3000,
    retries: 1,
  });

  const evaluationObservationAfterRegression = evaluateRoutingExperiment({
    experiment,
    ledger: ledgerWithRegression,
    now: NOW_REGRESSION,
  });
  const scorecardAfterRegression = buildScorecard({ ledger: ledgerWithRegression, now: NOW_REGRESSION });
  const evaluationPromotedRegression = evaluateRoutingExperiment({
    experiment: experimentPromoted,
    ledger: ledgerWithRegression,
    now: NOW_REGRESSION,
  });
  const experimentRolledBack = rollbackExperiment({
    experiment: experimentPromoted,
    ledger: ledgerWithRegression,
    now: NOW_ROLLBACK,
    explicit: true,
    actor: ACTOR,
    reason: ROLLBACK_REASON,
  });
  const evaluationAfterRollback = evaluateRoutingExperiment({
    experiment: experimentRolledBack,
    ledger: ledgerWithRegression,
    now: NOW_AFTER_ROLLBACK,
  });

  const errors = {
    manualOverrideNotExplicit: captureError(() => manualOverrideExperiment({
      experiment,
      arm: CANDIDATE,
      actor: ACTOR,
      reason: OVERRIDE_REASON,
      at: NOW_OVERRIDE,
    })),
    manualOverrideNoActor: captureError(() => manualOverrideExperiment({
      experiment,
      arm: CANDIDATE,
      explicit: true,
      actor: '   ',
      reason: OVERRIDE_REASON,
      at: NOW_OVERRIDE,
    })),
    manualOverrideInvalidArm: captureError(() => manualOverrideExperiment({
      experiment,
      arm: 'unknown-arm',
      explicit: true,
      actor: ACTOR,
      reason: OVERRIDE_REASON,
      at: NOW_OVERRIDE,
    })),
    manualOverrideNoChange: captureError(() => manualOverrideExperiment({
      experiment,
      arm: BASELINE,
      explicit: true,
      actor: ACTOR,
      reason: OVERRIDE_REASON,
      at: NOW_OVERRIDE,
    })),
    overridePromoted: captureError(() => manualOverrideExperiment({
      experiment: experimentPromoted,
      arm: BASELINE,
      explicit: true,
      actor: ACTOR,
      reason: OVERRIDE_REASON,
      at: iso(T0 + 8 * HOUR),
    })),
    promotionNotExplicit: captureError(() => promoteExperiment({
      experiment,
      ledger,
      now: NOW_PROMOTE,
      actor: ACTOR,
      reason: PROMOTE_REASON,
    })),
    promotionBlockedByRegression: captureError(() => promoteExperiment({
      experiment,
      ledger: ledgerWithRegression,
      now: NOW_REGRESSION,
      explicit: true,
      actor: ACTOR,
      reason: PROMOTE_REASON,
    })),
    alreadyPromoted: captureError(() => promoteExperiment({
      experiment: experimentPromoted,
      ledger,
      now: NOW_KEEP_PROMOTED,
      explicit: true,
      actor: ACTOR,
      reason: PROMOTE_REASON,
    })),
    rollbackNotExplicit: captureError(() => rollbackExperiment({
      experiment: experimentOverridden,
      ledger,
      now: NOW_CLEAR,
      actor: ACTOR,
      reason: MANUAL_ROLLBACK_REASON,
    })),
    rollbackNotActive: captureError(() => rollbackExperiment({
      experiment,
      ledger,
      now: NOW_CLEAR,
      explicit: true,
      actor: ACTOR,
      reason: MANUAL_ROLLBACK_REASON,
    })),
    promoteRolledBack: captureError(() => promoteExperiment({
      experiment: experimentRolledBack,
      ledger: ledgerWithRegression,
      now: NOW_AFTER_ROLLBACK,
      explicit: true,
      actor: ACTOR,
      reason: PROMOTE_REASON,
    })),
    rollbackRolledBack: captureError(() => rollbackExperiment({
      experiment: experimentRolledBack,
      ledger: ledgerWithRegression,
      now: NOW_AFTER_ROLLBACK,
      explicit: true,
      actor: ACTOR,
      reason: ROLLBACK_REASON,
    })),
  };

  return {
    workload,
    holdout,
    experiment,
    ledger,
    evaluation,
    scorecard,
    experimentOverridden,
    evaluationOverridden,
    experimentOverrideCleared,
    evaluationOverrideCleared,
    experimentRolledBackManual,
    experimentPromoted,
    evaluationKeepPromoted,
    ledgerWithRegression,
    regressionAttemptId,
    regressionId,
    evaluationObservationAfterRegression,
    scorecardAfterRegression,
    evaluationPromotedRegression,
    experimentRolledBack,
    evaluationAfterRollback,
    errors,
  };
}

// ---------------------------------------------------------------------------
// Negative control: insufficient holdout samples (12 per arm per stratum < 20)
// ---------------------------------------------------------------------------

function buildInsufficientSamplesFixture() {
  const experimentId = 'exp:sw345:insufficient-samples';
  const workload = syntheticWorkload(24, 'sw345:insufficient');
  const experiment = createRoutingExperiment({
    experimentId,
    name: 'SW-345 negative control — insufficient holdout samples',
    baseline: { arm: BASELINE, label: 'synthetic baseline policy' },
    candidate: { arm: CANDIDATE, label: 'synthetic candidate policy' },
    workload,
    holdoutFraction: 0.5,
    createdAt: iso(T0),
  });
  const holdout = holdoutTasksFor(experiment, workload);
  let ledger = defineFixtureAcceptances(createScorecardLedger());
  let seq = 0;
  const dispatch = () => T0 + MIN * (++seq);

  for (const stratum of STRATA) {
    const tasks = tasksForStratum(holdout, stratum.difficultyBucket);
    const prefix = `${experimentId}:${stratum.difficultyBucket}`;
    tasks.forEach((task, index) => {
      ledger = recordSyntheticAttempt(ledger, {
        attemptId: `${prefix}:baseline:${index + 1}`,
        task,
        arm: BASELINE,
        modelVersion: BASELINE_MODEL,
        provider: BASELINE_PROVIDER,
        workerId: 'synthetic-worker-baseline',
        accepted: index < 6,
        costBasis: 'measured',
        costMinor: 50,
        dispatchMs: dispatch(),
        latencyMs: 1200,
      });
    });
    tasks.forEach((task, index) => {
      ledger = recordSyntheticAttempt(ledger, {
        attemptId: `${prefix}:candidate:${index + 1}`,
        task,
        arm: CANDIDATE,
        modelVersion: CANDIDATE_MODEL,
        provider: CANDIDATE_PROVIDER,
        workerId: 'synthetic-worker-candidate',
        accepted: true,
        costBasis: 'measured',
        costMinor: 40,
        dispatchMs: dispatch(),
        latencyMs: 900,
      });
    });
  }

  const evaluation = evaluateRoutingExperiment({ experiment, ledger, now: NOW_MAIN });
  const scorecard = buildScorecard({ ledger, now: NOW_MAIN });
  const promotionError = captureError(() => promoteExperiment({
    experiment,
    ledger,
    now: NOW_PROMOTE,
    explicit: true,
    actor: ACTOR,
    reason: 'Insufficient synthetic sample gate must reject this promotion.',
  }));
  return { experiment, ledger, workload, holdout, evaluation, scorecard, promotionError };
}

// ---------------------------------------------------------------------------
// Negative control: unpriced local candidate looks better on acceptance but
// has unknown cost (null — never zero) and therefore cannot be promoted.
// ---------------------------------------------------------------------------

function buildUnpricedLocalFixture() {
  const experimentId = 'exp:sw345:unpriced-local';
  const workload = syntheticWorkload(40, 'sw345:unpriced');
  const experiment = createRoutingExperiment({
    experimentId,
    name: 'SW-345 negative control — unpriced local candidate',
    baseline: { arm: BASELINE, label: 'synthetic baseline policy' },
    candidate: { arm: LOCAL, label: 'synthetic unpriced local policy' },
    workload,
    holdoutFraction: 0.5,
    createdAt: iso(T0),
  });
  const holdout = holdoutTasksFor(experiment, workload);
  let ledger = defineFixtureAcceptances(createScorecardLedger());
  let seq = 0;
  const dispatch = () => T0 + MIN * (++seq);

  for (const stratum of STRATA) {
    const tasks = tasksForStratum(holdout, stratum.difficultyBucket);
    const prefix = `${experimentId}:${stratum.difficultyBucket}`;
    tasks.forEach((task, index) => {
      ledger = recordSyntheticAttempt(ledger, {
        attemptId: `${prefix}:baseline:${index + 1}`,
        task,
        arm: BASELINE,
        modelVersion: BASELINE_MODEL,
        provider: BASELINE_PROVIDER,
        workerId: 'synthetic-worker-baseline',
        accepted: index < 8,
        costBasis: 'measured',
        costMinor: 100,
        dispatchMs: dispatch(),
        latencyMs: 1200,
      });
    });
    tasks.forEach((task, index) => {
      ledger = recordSyntheticAttempt(ledger, {
        attemptId: `${prefix}:local_unpriced:${index + 1}`,
        task,
        arm: LOCAL,
        modelVersion: LOCAL_MODEL,
        provider: LOCAL_PROVIDER,
        workerId: 'synthetic-worker-local',
        accepted: index < 19,
        costBasis: 'unpriced',
        dispatchMs: dispatch(),
        latencyMs: 400,
      });
    });
  }

  const evaluation = evaluateRoutingExperiment({ experiment, ledger, now: NOW_MAIN });
  const scorecard = buildScorecard({ ledger, now: NOW_MAIN });
  const promotionError = captureError(() => promoteExperiment({
    experiment,
    ledger,
    now: NOW_PROMOTE,
    explicit: true,
    actor: ACTOR,
    reason: 'Unpriced synthetic local candidate must not be promoted while cost is unknown.',
  }));
  return { experiment, ledger, workload, holdout, evaluation, scorecard, promotionError };
}

const MAIN = buildMainFixture();
const INSUFFICIENT = buildInsufficientSamplesFixture();
const UNPRICED = buildUnpricedLocalFixture();

// ---------------------------------------------------------------------------
// Evidence object — assembled only from actual core API outputs
// ---------------------------------------------------------------------------

function evidenceArm(summary) {
  return {
    attempts: summary.attempts,
    completedAttempts: summary.completedAttempts,
    pendingAttempts: summary.pendingAttempts,
    verifiedOutcomes: summary.verifiedOutcomes,
    rejectedOutcomes: summary.rejectedOutcomes,
    acceptanceRate: summary.acceptanceRate,
    confidence: {
      level: summary.confidence.level,
      lower: summary.confidence.lower,
      upper: summary.confidence.upper,
    },
    retries: { total: summary.retries.total, mean: summary.retries.mean },
    regressions: { total: summary.regressions.total, ids: summary.regressions.ids },
    cost: {
      basisCounts: summary.cost.basisCounts,
      totalCostMinor: summary.cost.totalCostMinor,
      costPerVerifiedOutcomeMinor: summary.cost.costPerVerifiedOutcomeMinor,
      failedAttemptCostMinor: summary.cost.failedAttemptCostMinor,
      unpricedAttempts: summary.cost.unpricedAttempts,
      unpricedFailedAttempts: summary.cost.unpricedFailedAttempts,
      costComplete: summary.cost.costComplete,
      costBasisStatus: summary.cost.costBasisStatus,
    },
    flags: summary.flags,
    sampleSufficient: summary.sampleSufficient,
    qualityMet: summary.qualityMet,
    routingQualified: summary.routingQualified,
  };
}

function evidenceEvaluation(evaluation) {
  return {
    schema: evaluation.schema,
    version: evaluation.version,
    experimentId: evaluation.experimentId,
    evaluatedAt: evaluation.evaluatedAt,
    mode: evaluation.mode,
    applied: evaluation.applied,
    autoSwitch: evaluation.autoSwitch,
    status: evaluation.status,
    activeArm: evaluation.activeArm,
    overrideActive: evaluation.overrideActive,
    recommendation: evaluation.recommendation,
    recommendedArm: evaluation.recommendedArm,
    recommendationReason: evaluation.recommendationReason,
    regressionDetected: evaluation.regressionDetected,
    evidenceReadyForPromotion: evaluation.evidenceReadyForPromotion,
    blockers: evaluation.blockers,
    coverage: evaluation.coverage,
    summary: evaluation.summary,
    explanation: evaluation.explanation,
    strata: evaluation.strata.map((stratum) => ({
      taskType: stratum.taskType,
      difficultyBucket: stratum.difficultyBucket,
      comparison: stratum.comparison,
      regressionSignals: stratum.regressionSignals,
      readyForPromotion: stratum.readyForPromotion,
      promotionBlockers: stratum.promotionBlockers,
      otherArms: stratum.otherArms,
      baseline: evidenceArm(stratum.baseline),
      candidate: evidenceArm(stratum.candidate),
    })),
  };
}

function evidenceRanking(scorecard) {
  return scorecard.groups.map((group) => ({
    groupKey: group.groupKey,
    taskType: group.taskType,
    difficultyBucket: group.difficultyBucket,
    topKey: group.ranking.topKey,
    confidentLeader: group.ranking.confidentLeader,
    confidentSeparation: group.ranking.confidentSeparation,
    tiedAtTop: group.ranking.tiedAtTop,
    reason: group.ranking.reason,
  }));
}

function evidenceScorecard(scorecard) {
  return {
    schema: scorecard.schema,
    version: scorecard.version,
    generatedAt: scorecard.generatedAt,
    policy: scorecard.policy,
    totals: scorecard.totals,
    groups: scorecard.groups.map((group) => ({
      groupKey: group.groupKey,
      taskType: group.taskType,
      difficultyBucket: group.difficultyBucket,
      attempts: group.attempts,
      seriesCount: group.seriesCount,
      ranking: group.ranking,
      series: group.series.map((series) => ({
        seriesKey: series.seriesKey,
        taskType: series.taskType,
        difficultyBucket: series.difficultyBucket,
        modelVersion: series.modelVersion,
        policyArm: series.policyArm,
        provider: series.provider,
        ...evidenceArm(series),
      })),
    })),
  };
}

function evidenceError(error) {
  if (error === null) return null;
  return { code: error.code, details: error.details ?? null };
}

function historyDigest(experiment) {
  return experiment.history.map((entry) => ({
    seq: entry.seq,
    type: entry.type,
    at: entry.at,
    explicit: entry.explicit,
    actor: entry.actor ?? null,
    reason: entry.reason ?? null,
    detail: entry.detail ?? null,
  }));
}

function pooledAcceptance(evaluation) {
  const baseline = evaluation.strata.reduce((total, stratum) => ({
    verified: total.verified + stratum.baseline.verifiedOutcomes,
    completed: total.completed + stratum.baseline.completedAttempts,
  }), { verified: 0, completed: 0 });
  const candidate = evaluation.strata.reduce((total, stratum) => ({
    verified: total.verified + stratum.candidate.verifiedOutcomes,
    completed: total.completed + stratum.candidate.completedAttempts,
  }), { verified: 0, completed: 0 });
  const round6 = (value) => Math.round((value + Number.EPSILON) * 1e6) / 1e6;
  return {
    note: 'Illustrative pooled arithmetic only; the core never pools strata into a scorecard group and this value is not used for ranking or promotion.',
    baseline: { ...baseline, acceptanceRate: round6(baseline.verified / baseline.completed) },
    candidate: { ...candidate, acceptanceRate: round6(candidate.verified / candidate.completed) },
  };
}

export function buildRoutingExperimentEvidence() {
  const sourceText = readFileSync(CORE_SOURCE_URL, 'utf8');
  const mainExperiment = MAIN.experiment;
  const mainEvaluation = MAIN.evaluation;
  const easyBefore = stratumOf(mainEvaluation, 'easy');
  const hardBefore = stratumOf(mainEvaluation, 'hard');

  return {
    schema: 'shall.v71.routingExperiment.evidence.v1',
    task: 'SW-345/P1-07',
    title: 'V7.1 P1-07 routing experiment — deterministic synthetic held-out observation-only evidence',
    kind: 'independent_test_only_synthetic_experiment',
    date: '2026-12-23',
    timeZone: 'Asia/Dubai',
    branch: 'swarm/v71-p107-routing-experiment-evidence',
    worktree: '.worktrees/worker-345-routing-experiment',
    baseCommit: 'f0bfb39b18d59f8f5be07b531202bec3b4e34aef',
    timelineTree: 'tree-5b69afa374319480',
    labels: [
      'FIXTURE_TESTED',
      'SYNTHETIC_ONLY',
      'METHODOLOGY_ONLY',
      'INDEPENDENT_EVIDENCE',
      'NOT_MERGED',
      'NOT_E3_QUALIFICATION',
    ],
    synthetic: true,
    realProviderPerformance: false,
    e3Qualification: false,
    methodologyOnly: true,
    notClaimed: [
      'not real provider or model performance',
      'not a production routing evaluation or causal claim',
      'not E3 qualification evidence',
      'not wired into runtime dispatch, scheduler, HTTP or UI',
      'not merged, not independently reviewed outside this test evidence',
      'not proof that a caller-supplied synthetic oracle was truly independent',
      'not severity-weighted: the synthetic critical regression id is counted like any other regression',
    ],
    source: {
      path: 'packages/shall-product/src/adaptiveRoutingScorecards.js',
      bytes: Buffer.byteLength(sourceText, 'utf8'),
      sha256: createHash('sha256').update(sourceText).digest('hex'),
    },
    workload: {
      description: 'Deterministic synthetic workload sealed through createRoutingExperiment/splitSyntheticWorkload; no real task or provider call exists.',
      taskCount: MAIN.workload.length,
      perStratum: { 'coding/easy': 100, 'coding/hard': 100 },
      sensitivity: 'synthetic',
      taskIdPattern: 'sw345:coding:<difficultyBucket>:NNN (NNN = 001..100)',
      holdoutFraction: 0.5,
      splitAlgorithm: mainExperiment.split.algorithm,
      splitDigest: mainExperiment.split.digest,
      split: {
        taskCount: mainExperiment.split.taskCount,
        trainCount: mainExperiment.split.trainCount,
        holdoutCount: mainExperiment.split.holdoutCount,
        strata: mainExperiment.split.strata,
        trainDigestCount: mainExperiment.split.trainDigests.length,
        holdoutDigestCount: mainExperiment.split.holdoutDigests.length,
      },
      rawHoldoutTaskIdsExposedBySplit: MAIN.workload.some((task) =>
        JSON.stringify(mainExperiment.split).includes(task.taskId)),
      workloadSha256: createHash('sha256').update(JSON.stringify(MAIN.workload)).digest('hex'),
    },
    experiment: {
      experimentId: mainExperiment.experimentId,
      name: mainExperiment.name,
      mode: mainExperiment.mode,
      createdAt: mainExperiment.createdAt,
      baseline: mainExperiment.baseline,
      candidate: mainExperiment.candidate,
      policy: mainExperiment.policy,
      initialStatus: mainExperiment.status,
      initialActiveArm: mainExperiment.activeArm,
      initialOverride: mainExperiment.override,
      initialHistory: historyDigest(mainExperiment),
      arms: {
        baseline: { policyArm: BASELINE, modelVersion: BASELINE_MODEL, provider: BASELINE_PROVIDER },
        candidate: { policyArm: CANDIDATE, modelVersion: CANDIDATE_MODEL, provider: CANDIDATE_PROVIDER },
        localUnpriced: { policyArm: LOCAL, modelVersion: LOCAL_MODEL, provider: LOCAL_PROVIDER },
      },
      syntheticOutcomePattern: MAIN_OUTCOME_PATTERN,
    },
    mainEvaluation: evidenceEvaluation(mainEvaluation),
    mainScorecard: evidenceScorecard(MAIN.scorecard),
    mainHighlights: {
      easy: {
        baseline: evidenceArm(easyBefore.baseline),
        candidate: evidenceArm(easyBefore.candidate),
      },
      hard: {
        baseline: evidenceArm(hardBefore.baseline),
        candidate: evidenceArm(hardBefore.candidate),
      },
      observationOnly: {
        applied: mainEvaluation.applied,
        autoSwitch: mainEvaluation.autoSwitch,
        recommendation: mainEvaluation.recommendation,
        recommendedArm: mainEvaluation.recommendedArm,
        evidenceReadyForPromotion: mainEvaluation.evidenceReadyForPromotion,
        blockers: mainEvaluation.blockers,
      },
    },
    lifecycle: {
      manualOverride: {
        errors: {
          explicitRequired: evidenceError(MAIN.errors.manualOverrideNotExplicit),
          actorRequired: evidenceError(MAIN.errors.manualOverrideNoActor),
          invalidArm: evidenceError(MAIN.errors.manualOverrideInvalidArm),
          noChange: evidenceError(MAIN.errors.manualOverrideNoChange),
          cannotOverridePromoted: evidenceError(MAIN.errors.overridePromoted),
        },
        applied: {
          status: MAIN.experimentOverridden.status,
          activeArm: MAIN.experimentOverridden.activeArm,
          override: MAIN.experimentOverridden.override,
          history: historyDigest(MAIN.experimentOverridden),
          evaluation: {
            recommendation: MAIN.evaluationOverridden.recommendation,
            applied: MAIN.evaluationOverridden.applied,
            autoSwitch: MAIN.evaluationOverridden.autoSwitch,
            activeArm: MAIN.evaluationOverridden.activeArm,
            overrideActive: MAIN.evaluationOverridden.overrideActive,
          },
        },
        cleared: {
          status: MAIN.experimentOverrideCleared.status,
          activeArm: MAIN.experimentOverrideCleared.activeArm,
          override: MAIN.experimentOverrideCleared.override,
          history: historyDigest(MAIN.experimentOverrideCleared),
          evaluation: {
            recommendation: MAIN.evaluationOverrideCleared.recommendation,
            applied: MAIN.evaluationOverrideCleared.applied,
            autoSwitch: MAIN.evaluationOverrideCleared.autoSwitch,
            activeArm: MAIN.evaluationOverrideCleared.activeArm,
            overrideActive: MAIN.evaluationOverrideCleared.overrideActive,
          },
        },
        rollbackFromOverride: {
          status: MAIN.experimentRolledBackManual.status,
          activeArm: MAIN.experimentRolledBackManual.activeArm,
          rollbackTrigger: MAIN.experimentRolledBackManual.rollbackTrigger,
          history: historyDigest(MAIN.experimentRolledBackManual),
        },
      },
      promotion: {
        errors: {
          explicitRequired: evidenceError(MAIN.errors.promotionNotExplicit),
          alreadyPromoted: evidenceError(MAIN.errors.alreadyPromoted),
        },
        promoted: {
          status: MAIN.experimentPromoted.status,
          activeArm: MAIN.experimentPromoted.activeArm,
          promotedAt: MAIN.experimentPromoted.promotedAt,
          override: MAIN.experimentPromoted.override,
          history: historyDigest(MAIN.experimentPromoted),
        },
        evaluationAfterPromotion: {
          recommendation: MAIN.evaluationKeepPromoted.recommendation,
          recommendedArm: MAIN.evaluationKeepPromoted.recommendedArm,
          applied: MAIN.evaluationKeepPromoted.applied,
          autoSwitch: MAIN.evaluationKeepPromoted.autoSwitch,
          status: MAIN.evaluationKeepPromoted.status,
          activeArm: MAIN.evaluationKeepPromoted.activeArm,
          regressionDetected: MAIN.evaluationKeepPromoted.regressionDetected,
          blockers: MAIN.evaluationKeepPromoted.blockers,
        },
      },
      postPromotionRegression: {
        regressionId: MAIN.regressionId,
        regressionAttemptId: MAIN.regressionAttemptId,
        regressionOutcome: {
          independentAcceptance: MAIN.ledgerWithRegression.attempts[MAIN.regressionAttemptId].outcome.independentAcceptance,
          regressions: MAIN.ledgerWithRegression.attempts[MAIN.regressionAttemptId].outcome.regressions,
          retries: MAIN.ledgerWithRegression.attempts[MAIN.regressionAttemptId].outcome.retries,
          retryOf: MAIN.ledgerWithRegression.attempts[MAIN.regressionAttemptId].retryOf,
        },
        observationEvaluation: evidenceEvaluation(MAIN.evaluationObservationAfterRegression),
        observationRanking: evidenceRanking(MAIN.scorecardAfterRegression),
        pooledAcceptance: pooledAcceptance(MAIN.evaluationObservationAfterRegression),
        promotionRejected: evidenceError(MAIN.errors.promotionBlockedByRegression),
        promotedEvaluation: {
          recommendation: MAIN.evaluationPromotedRegression.recommendation,
          recommendedArm: MAIN.evaluationPromotedRegression.recommendedArm,
          applied: MAIN.evaluationPromotedRegression.applied,
          autoSwitch: MAIN.evaluationPromotedRegression.autoSwitch,
          status: MAIN.evaluationPromotedRegression.status,
          activeArm: MAIN.evaluationPromotedRegression.activeArm,
          regressionDetected: MAIN.evaluationPromotedRegression.regressionDetected,
          blockers: MAIN.evaluationPromotedRegression.blockers,
          summary: MAIN.evaluationPromotedRegression.summary,
        },
        rollback: {
          errors: {
            explicitRequired: evidenceError(MAIN.errors.rollbackNotExplicit),
            notActiveCandidate: evidenceError(MAIN.errors.rollbackNotActive),
            alreadyRolledBack: evidenceError(MAIN.errors.rollbackRolledBack),
            promoteAfterRollback: evidenceError(MAIN.errors.promoteRolledBack),
          },
          result: {
            status: MAIN.experimentRolledBack.status,
            activeArm: MAIN.experimentRolledBack.activeArm,
            rollbackTrigger: MAIN.experimentRolledBack.rollbackTrigger,
            rolledBackAt: MAIN.experimentRolledBack.rolledBackAt,
            override: MAIN.experimentRolledBack.override,
            history: historyDigest(MAIN.experimentRolledBack),
          },
          evaluationAfterRollback: {
            recommendation: MAIN.evaluationAfterRollback.recommendation,
            recommendationReason: MAIN.evaluationAfterRollback.recommendationReason,
            recommendedArm: MAIN.evaluationAfterRollback.recommendedArm,
            applied: MAIN.evaluationAfterRollback.applied,
            autoSwitch: MAIN.evaluationAfterRollback.autoSwitch,
            status: MAIN.evaluationAfterRollback.status,
            activeArm: MAIN.evaluationAfterRollback.activeArm,
          },
        },
      },
    },
    negativeControls: {
      insufficientSamples: {
        description: '12 completed holdout attempts per arm per stratum is below minHoldoutSamples/minSamples 20 even though Wilson intervals happen to separate.',
        minSamples: DEFAULT_SCORECARD_POLICY.minSamples,
        minHoldoutSamples: DEFAULT_SCORECARD_POLICY.minHoldoutSamples,
        workload: {
          taskCount: INSUFFICIENT.workload.length,
          holdoutCount: INSUFFICIENT.holdout.length,
          strata: INSUFFICIENT.experiment.split.strata,
        },
        evaluation: evidenceEvaluation(INSUFFICIENT.evaluation),
        ranking: evidenceRanking(INSUFFICIENT.scorecard),
        promotionRejected: evidenceError(INSUFFICIENT.promotionError),
      },
      unpricedLocal: {
        description: 'A local candidate with 19/20 accepted per stratum (Wilson lower bound above baseline upper bound) is still not promotable because all its attempts are unpriced: cost is null, never zero. Scorecard routingQualified/confidentLeader cover sample, freshness, quality and regression gates but not cost, so the experiment evaluation is the cost gate.',
        evaluation: evidenceEvaluation(UNPRICED.evaluation),
        ranking: evidenceRanking(UNPRICED.scorecard),
        promotionRejected: evidenceError(UNPRICED.promotionError),
      },
      criticalRegression: {
        description: 'A synthetic confirmed regression is added after promotion; pooled acceptance still favours candidate but the affected homogeneous stratum is not ready and promotion is rejected.',
        regressionId: MAIN.regressionId,
        pooledAcceptance: pooledAcceptance(MAIN.evaluationObservationAfterRegression),
        observationEvaluation: evidenceEvaluation(MAIN.evaluationObservationAfterRegression),
        observationRanking: evidenceRanking(MAIN.scorecardAfterRegression),
        promotionRejected: evidenceError(MAIN.errors.promotionBlockedByRegression),
      },
    },
    verification: {
      focusedCommand: 'node --test test/v7-p107-routing-experiment.test.js',
      focusedResult: '10 tests, 10 pass, 0 fail',
      coreCommand: 'node --test packages/shall-product/test/adaptiveRoutingScorecards.test.js',
      coreResult: '22 tests, 22 pass, 0 fail',
      fullLocalRuntimeCommand: 'npm test (apps/local-runtime)',
      fullLocalRuntimeResult: '1522 tests, 1472 pass, 0 fail, 50 skipped',
      fullLocalRuntimeNote: 'One first-run transient ECONNRESET in the unrelated v64-owner-migration.test.js passed 14/14 when rerun alone; the full suite then passed cleanly.',
      node: 'v24.15.0',
    },
    limits: [
      'All outcomes, costs, regressions, latencies and user-acceptance values are synthetic caller input recorded through the core API; they are not measurements of any real model or provider.',
      'Methodology and negative-control evidence only; not E3 qualification, production readiness, causal evidence or a routing recommendation for real traffic.',
      'The core is pure and unwired: no dispatcher, scheduler, HTTP route, UI, persistence or provider was touched or called by this slice.',
      'Wilson intervals assume independent trials; no multiple-comparison, optional-stopping, paired-task or drift adjustment is claimed.',
      'The deterministic sha256 split is reproducible by the caller and is not a secret or cryptographic holdout oracle; process discipline remains caller-owned.',
      'Caller-supplied reviewer identity independence, synthetic sensitivity classification and cost basis are validated structurally, not attested.',
      'Regressions are equal-weighted counts/ids; the synthetic "critical" id has no severity weighting in the core.',
      'Any unpriced attempt makes candidate total cost and cost per verified outcome null; unknown is never treated as zero.',
      'Retries add completed attempts to the candidate arm denominator (52 vs 50 easy; 54 vs 50 hard), so acceptance rates are per attempt, not per unique task.',
      'No promotion, override or rollback happens automatically; every evaluation reports applied:false and autoSwitch:false, and every state change requires explicit:true with actor and reason.',
    ],
  };
}

if (process.env.SW345_WRITE_EVIDENCE === '1') {
  writeFileSync(EVIDENCE_URL, `${JSON.stringify(buildRoutingExperimentEvidence(), null, 2)}\n`);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('workload: 200 synthetic tasks across two difficulty strata are sealed by the deterministic split API', () => {
  const { workload, experiment, holdout } = MAIN;
  assert.equal(workload.length, 200);
  assert.equal(workload.every((task) => task.sensitivity === 'synthetic'), true);
  assert.deepEqual(
    STRATA.map((stratum) => workload.filter((task) =>
      task.taskType === stratum.taskType && task.difficultyBucket === stratum.difficultyBucket).length),
    [100, 100],
  );
  assert.equal(new Set(workload.map((task) => task.taskId)).size, 200);
  assert.equal(experiment.schema, EXPERIMENT_SCHEMA);
  assert.equal(experiment.version, ADAPTIVE_ROUTING_VERSION);
  assert.equal(experiment.mode, 'observation');
  assert.equal(experiment.status, 'observation');
  assert.equal(experiment.activeArm, BASELINE);
  assert.equal(experiment.override, null);
  assert.equal(experiment.split.algorithm, WORKLOAD_SPLIT_ALGORITHM);
  assert.equal(experiment.split.taskCount, 200);
  assert.equal(experiment.split.trainCount, 100);
  assert.equal(experiment.split.holdoutCount, 100);
  assert.deepEqual(
    experiment.split.strata.map((stratum) => [stratum.difficultyBucket, stratum.taskCount, stratum.trainCount, stratum.holdoutCount]),
    [['easy', 100, 50, 50], ['hard', 100, 50, 50]],
  );
  assert.match(experiment.split.digest, /^[0-9a-f]{64}$/);
  assert.equal(experiment.split.trainDigests.length, 100);
  assert.equal(experiment.split.holdoutDigests.length, 100);
  assert.equal(new Set([...experiment.split.trainDigests, ...experiment.split.holdoutDigests]).size, 200);
  assert.equal(experiment.split.trainDigests.filter((digest) => experiment.split.holdoutDigests.includes(digest)).length, 0);
  assert.equal(holdout.length, 100);
  assert.equal(workload.some((task) => JSON.stringify(experiment.split).includes(task.taskId)), false);
  assert.equal(holdout.every((task) =>
    experiment.split.holdoutDigests.includes(experimentTaskDigest(experiment.experimentId, task.taskId))), true);
  assert.deepEqual(
    ['easy', 'hard'].map((bucket) => holdout.filter((task) => task.difficultyBucket === bucket).length),
    [50, 50],
  );

  const sameExperiment = createRoutingExperiment({
    experimentId: EXPERIMENT_ID,
    name: experiment.name,
    baseline: experiment.baseline,
    candidate: experiment.candidate,
    workload,
    holdoutFraction: 0.5,
    createdAt: experiment.createdAt,
  });
  assert.deepEqual(sameExperiment, experiment);
  assert.deepEqual(
    splitSyntheticWorkload({ experimentId: EXPERIMENT_ID, tasks: workload, holdoutFraction: 0.5 }),
    experiment.split,
  );
  const otherSplit = splitSyntheticWorkload({
    experimentId: `${EXPERIMENT_ID}:other`,
    tasks: workload,
    holdoutFraction: 0.5,
  });
  assert.notEqual(otherSplit.digest, experiment.split.digest);

  const publicTask = { ...workload[0], taskId: 'public-task', sensitivity: 'public' };
  assert.throws(
    () => createRoutingExperiment({
      experimentId: 'exp:sw345:privacy-control',
      baseline: BASELINE,
      candidate: CANDIDATE,
      workload: [publicTask],
      createdAt: iso(T0),
    }),
    (error) => error.code === 'experiment/synthetic-workload-required',
  );
  const unclassifiedTask = { taskId: 'unknown-task', taskType: 'coding', difficultyBucket: 'easy' };
  assert.throws(
    () => createRoutingExperiment({
      experimentId: 'exp:sw345:privacy-control-2',
      baseline: BASELINE,
      candidate: CANDIDATE,
      workload: [unclassifiedTask],
      createdAt: iso(T0),
    }),
    (error) => error.code === 'adaptiveRouting/privacy-sensitive-task',
  );
});

test('main ledger: recorded attempts give per-stratum sample sizes, Wilson bounds, retries and cost per verified outcome', () => {
  const { ledger, evaluation, experiment } = MAIN;
  assert.equal(ledger.schema, SCORECARD_LEDGER_SCHEMA);
  assert.equal(Object.keys(ledger.acceptances).length, 2);
  assert.equal(Object.keys(ledger.attempts).length, 246);
  assert.equal(Object.values(ledger.attempts).every((attempt) => attempt.outcome !== null), true);
  assert.equal(Object.values(ledger.attempts).every((attempt) =>
    attempt.acceptanceDigest === ledger.acceptances[attempt.acceptanceId].digest), true);
  assert.equal(Object.values(ledger.attempts).every((attempt) =>
    attempt.sensitivity === 'synthetic' && attempt.outcome.independent === true &&
    attempt.outcome.reviewer !== attempt.workerId), true);

  const easy = stratumOf(evaluation, 'easy');
  const hard = stratumOf(evaluation, 'hard');
  assert.equal(easy.otherArms, 20);
  assert.equal(hard.otherArms, 20);

  assert.equal(easy.baseline.attempts, 50);
  assert.equal(easy.baseline.completedAttempts, 50);
  assert.equal(easy.baseline.verifiedOutcomes, 35);
  assert.equal(easy.baseline.rejectedOutcomes, 15);
  assert.equal(easy.baseline.acceptanceRate, 0.7);
  assert.deepEqual(easy.baseline.confidence, wilsonInterval(35, 50, 0.95));
  assert.equal(easy.baseline.confidence.lower, 0.562496);
  assert.equal(easy.baseline.confidence.upper, 0.808965);
  assert.equal(easy.baseline.retries.total, 0);
  assert.equal(easy.baseline.regressions.total, 0);
  assert.equal(easy.baseline.cost.totalCostMinor, 3500);
  assert.equal(easy.baseline.cost.costPerVerifiedOutcomeMinor, 100);
  assert.equal(easy.baseline.cost.failedAttemptCostMinor, 1050);
  assert.equal(easy.baseline.cost.costComplete, true);

  assert.equal(easy.candidate.attempts, 52);
  assert.equal(easy.candidate.completedAttempts, 52);
  assert.equal(easy.candidate.verifiedOutcomes, 49);
  assert.equal(easy.candidate.rejectedOutcomes, 3);
  assert.equal(easy.candidate.acceptanceRate, 0.942308);
  assert.deepEqual(easy.candidate.confidence, wilsonInterval(49, 52, 0.95));
  assert.equal(easy.candidate.confidence.lower, 0.843574);
  assert.equal(easy.candidate.confidence.upper, 0.980186);
  assert.equal(easy.candidate.retries.total, 2);
  assert.equal(easy.candidate.regressions.total, 0);
  assert.equal(easy.candidate.cost.totalCostMinor, 3120);
  assert.equal(easy.candidate.cost.costPerVerifiedOutcomeMinor, 63.673469);
  assert.equal(easy.candidate.cost.failedAttemptCostMinor, 180);
  assert.equal(easy.candidate.cost.costComplete, true);
  assert.equal(easy.candidate.cost.unpricedAttempts, 0);

  assert.equal(hard.baseline.attempts, 50);
  assert.equal(hard.baseline.verifiedOutcomes, 25);
  assert.equal(hard.baseline.rejectedOutcomes, 25);
  assert.equal(hard.baseline.acceptanceRate, 0.5);
  assert.deepEqual(hard.baseline.confidence, wilsonInterval(25, 50, 0.95));
  assert.equal(hard.baseline.confidence.lower, 0.366445);
  assert.equal(hard.baseline.confidence.upper, 0.633555);
  assert.equal(hard.baseline.cost.totalCostMinor, 4500);
  assert.equal(hard.baseline.cost.costPerVerifiedOutcomeMinor, 180);
  assert.equal(hard.baseline.cost.failedAttemptCostMinor, 2250);

  assert.equal(hard.candidate.attempts, 54);
  assert.equal(hard.candidate.completedAttempts, 54);
  assert.equal(hard.candidate.verifiedOutcomes, 44);
  assert.equal(hard.candidate.rejectedOutcomes, 10);
  assert.equal(hard.candidate.acceptanceRate, 0.814815);
  assert.deepEqual(hard.candidate.confidence, wilsonInterval(44, 54, 0.95));
  assert.equal(hard.candidate.confidence.lower, 0.69164);
  assert.equal(hard.candidate.confidence.upper, 0.896174);
  assert.equal(hard.candidate.retries.total, 4);
  assert.equal(hard.candidate.cost.totalCostMinor, 3780);
  assert.equal(hard.candidate.cost.costPerVerifiedOutcomeMinor, 85.909091);
  assert.equal(hard.candidate.cost.failedAttemptCostMinor, 700);

  const retry = ledger.attempts[`${EXPERIMENT_ID}:easy:candidate:48:retry-1`];
  const original = ledger.attempts[`${EXPERIMENT_ID}:easy:candidate:48`];
  assert.equal(retry.retryOf, original.attemptId);
  assert.equal(retry.retries, 1);
  assert.equal(retry.outcome.independentAcceptance, 'accept');
  assert.equal(original.outcome.independentAcceptance, 'reject');
  assert.equal(experiment.history.length, 1);
});

test('scorecard ranking: candidate is confident leader per stratum and the unpriced local series keeps null cost', () => {
  const scorecard = MAIN.scorecard;
  assert.equal(scorecard.schema, SCORECARD_REPORT_SCHEMA);
  assert.equal(scorecard.version, ADAPTIVE_ROUTING_VERSION);
  assert.equal(scorecard.generatedAt, NOW_MAIN);
  assert.deepEqual(scorecard.policy, DEFAULT_SCORECARD_POLICY);
  assert.equal(scorecard.groups.length, 2);
  assert.deepEqual(scorecard.totals, {
    groups: 2,
    attempts: 246,
    completedAttempts: 246,
    pendingAttempts: 0,
    verifiedOutcomes: 177,
    rejectedOutcomes: 69,
  });

  for (const group of scorecard.groups) {
    assert.equal(group.seriesCount, 3);
    const candidate = group.series.find((series) => series.policyArm === CANDIDATE);
    const baseline = group.series.find((series) => series.policyArm === BASELINE);
    const local = group.series.find((series) => series.policyArm === LOCAL);
    assert.ok(candidate && baseline && local);
    assert.equal(group.ranking.topKey, candidate.seriesKey);
    assert.equal(group.ranking.confidentLeader, candidate.seriesKey);
    assert.equal(group.ranking.confidentSeparation, true);
    assert.equal(group.ranking.tiedAtTop, false);
    assert.equal(group.ranking.reason, 'Top series Wilson lower bound is above the runner-up upper bound.');
    assert.deepEqual(group.ranking.orderedKeys, [candidate.seriesKey, baseline.seriesKey, local.seriesKey]);
    assert.equal(candidate.sampleSufficient, true);
    assert.equal(candidate.qualityMet, true);
    assert.equal(candidate.routingQualified, true);
    assert.deepEqual(candidate.flags, []);
    assert.equal(baseline.regressions.total, 0);
    assert.equal(candidate.regressions.total, 0);
    assert.equal(local.cost.totalCostMinor, null);
    assert.equal(local.cost.costPerVerifiedOutcomeMinor, null);
    assert.equal(local.cost.costComplete, false);
    assert.equal(local.cost.unpricedAttempts, 20);
    assert.equal(local.cost.costBasisStatus, 'incomplete');
    assert.equal(local.cost.basisCounts.unpriced, 20);
    assert.equal(local.cost.knownCostMinor, 0);
    assert.equal(local.flags.includes('unpriced_not_free'), true);
    assert.equal(local.flags.includes('below_min_quality'), true);
    assert.equal(local.sampleSufficient, true);
    assert.equal(local.routingQualified, false);
    assert.equal(local.confidence.lower <= local.confidence.upper, true);
    assert.equal(candidate.confidence.lower > baseline.confidence.upper, true);
  }
  assert.equal(scorecard.groups[0].difficultyBucket, 'easy');
  assert.equal(scorecard.groups[1].difficultyBucket, 'hard');
});

test('observation evaluation: promote_candidate on complete fresh evidence, with applied:false and autoSwitch:false', () => {
  const { evaluation, experiment, ledger } = MAIN;
  assert.equal(evaluation.schema, EXPERIMENT_EVALUATION_SCHEMA);
  assert.equal(evaluation.version, ADAPTIVE_ROUTING_VERSION);
  assert.equal(evaluation.experimentId, EXPERIMENT_ID);
  assert.equal(evaluation.evaluatedAt, NOW_MAIN);
  assert.equal(evaluation.mode, 'observation');
  assert.equal(evaluation.applied, false);
  assert.equal(evaluation.autoSwitch, false);
  assert.equal(evaluation.status, 'observation');
  assert.equal(evaluation.activeArm, BASELINE);
  assert.equal(evaluation.overrideActive, false);
  assert.equal(evaluation.recommendation, 'promote_candidate');
  assert.equal(evaluation.recommendedArm, CANDIDATE);
  assert.equal(evaluation.recommendationReason, 'All homogeneous strata show a confident, fresh, cost-acceptable improvement with sufficient samples.');
  assert.equal(evaluation.evidenceReadyForPromotion, true);
  assert.equal(evaluation.regressionDetected, false);
  assert.deepEqual(evaluation.blockers, []);
  assert.deepEqual(evaluation.summary, {
    strata: 2,
    readyStrata: 2,
    insufficientStrata: 0,
    candidateWins: 2,
    baselineWins: 0,
    inconclusive: 0,
    candidateRegressions: 0,
    baselineRegressions: 0,
    regressionDetected: false,
  });
  assert.deepEqual(evaluation.coverage, {
    holdoutTasks: 100,
    holdoutAttempts: 246,
    baselineAttempts: 100,
    candidateAttempts: 106,
    otherArmAttempts: 40,
    ignoredTrainAttempts: 0,
    ignoredOtherAttempts: 0,
  });
  assert.match(evaluation.explanation, /applied: false; autoSwitch: false/);
  assert.equal(Object.isFrozen(evaluation), true);
  assert.equal(evaluation.strata.length, 2);
  for (const stratum of evaluation.strata) {
    assert.equal(stratum.comparison, 'candidate_confidently_better');
    assert.equal(stratum.readyForPromotion, true);
    assert.deepEqual(stratum.promotionBlockers, []);
    assert.deepEqual(stratum.regressionSignals, []);
    assert.equal(stratum.baseline.completedAttempts >= 20, true);
    assert.equal(stratum.candidate.completedAttempts >= 20, true);
    assert.equal(stratum.candidate.confidence.lower > stratum.baseline.confidence.upper, true);
    assert.equal(stratum.candidate.regressions.total, 0);
    assert.equal(stratum.baseline.regressions.total, 0);
    assert.equal(stratum.candidate.cost.costComplete, true);
    assert.equal(stratum.baseline.cost.costComplete, true);
    assert.equal(
      stratum.candidate.cost.costPerVerifiedOutcomeMinor <= stratum.baseline.cost.costPerVerifiedOutcomeMinor,
      true,
    );
  }
  assert.equal(stratumOf(evaluation, 'easy').baseline.confidence.lower, 0.562496);
  assert.equal(stratumOf(evaluation, 'easy').candidate.confidence.lower, 0.843574);
  assert.equal(stratumOf(evaluation, 'hard').baseline.confidence.upper, 0.633555);
  assert.equal(stratumOf(evaluation, 'hard').candidate.confidence.lower, 0.69164);

  // Evaluation is pure observation: nothing about the experiment or ledger changed.
  assert.equal(experiment.status, 'observation');
  assert.equal(experiment.activeArm, BASELINE);
  assert.equal(experiment.override, null);
  assert.equal(experiment.history.length, 1);
  assert.deepEqual(evaluateRoutingExperiment({ experiment, ledger, now: NOW_MAIN }), evaluation);
});

test('manual override: explicit and audited, reversible, and not available after promotion', () => {
  const {
    experiment,
    experimentOverridden,
    experimentOverrideCleared,
    evaluationOverridden,
    evaluationOverrideCleared,
    experimentRolledBackManual,
    evaluation,
    ledger,
    errors,
  } = MAIN;
  assert.equal(errors.manualOverrideNotExplicit.code, 'experiment/explicit-override-required');
  assert.equal(errors.manualOverrideNoActor.code, 'experiment/actor-required');
  assert.equal(errors.manualOverrideInvalidArm.code, 'experiment/invalid-arm');
  assert.equal(errors.manualOverrideNoChange.code, 'experiment/override-no-change');
  assert.equal(errors.overridePromoted.code, 'experiment/cannot-override-promoted');

  assert.equal(experimentOverridden.status, 'observation');
  assert.equal(experimentOverridden.activeArm, CANDIDATE);
  assert.deepEqual(experimentOverridden.override, {
    arm: CANDIDATE,
    actor: ACTOR,
    reason: OVERRIDE_REASON,
    at: NOW_OVERRIDE,
  });
  assert.equal(experimentOverridden.history.length, 2);
  assert.equal(experimentOverridden.history[1].type, 'manual_override');
  assert.equal(experimentOverridden.history[1].explicit, true);
  assert.equal(experimentOverridden.history[1].seq, 2);
  assert.deepEqual(experimentOverridden.history[1].detail, { previousArm: BASELINE, arm: CANDIDATE });
  assert.equal(experiment.history.length, 1);
  assert.equal(experiment.activeArm, BASELINE);

  assert.equal(evaluationOverridden.recommendation, 'promote_candidate');
  assert.equal(evaluationOverridden.applied, false);
  assert.equal(evaluationOverridden.autoSwitch, false);
  assert.equal(evaluationOverridden.overrideActive, true);
  assert.equal(evaluationOverridden.activeArm, CANDIDATE);
  assert.equal(evaluationOverridden.status, 'observation');

  assert.equal(experimentOverrideCleared.activeArm, BASELINE);
  assert.equal(experimentOverrideCleared.override, null);
  assert.equal(experimentOverrideCleared.history.length, 3);
  assert.equal(experimentOverrideCleared.history[2].type, 'override_cleared');
  assert.deepEqual(experimentOverrideCleared.history[2].detail, { previousArm: CANDIDATE, arm: BASELINE });
  assert.equal(evaluationOverrideCleared.applied, false);
  assert.equal(evaluationOverrideCleared.autoSwitch, false);
  assert.equal(evaluationOverrideCleared.overrideActive, false);
  assert.equal(evaluationOverrideCleared.activeArm, BASELINE);

  assert.equal(experimentRolledBackManual.status, 'rolled_back');
  assert.equal(experimentRolledBackManual.activeArm, BASELINE);
  assert.equal(experimentRolledBackManual.rollbackTrigger, 'manual');
  assert.equal(experimentRolledBackManual.history.length, 3);
  assert.equal(experimentRolledBackManual.history[2].type, 'rolled_back');
  assert.equal(experimentRolledBackManual.history[2].detail.trigger, 'manual');
  assert.equal(errors.rollbackNotExplicit.code, 'experiment/explicit-rollback-required');
  assert.equal(errors.rollbackNotActive.code, 'experiment/not-active-candidate');

  // No-op/unauthorized calls did not mutate the original observation snapshot.
  assert.equal(experiment.activeArm, BASELINE);
  assert.equal(experiment.history.length, 1);
  assert.deepEqual(evaluateRoutingExperiment({ experiment, ledger, now: NOW_MAIN }), evaluation);
});

test('explicit promotion: positive evidence promotes, then a confirmed regression recommends rollback without switching', () => {
  const {
    experiment,
    ledger,
    experimentPromoted,
    evaluationKeepPromoted,
    ledgerWithRegression,
    evaluationPromotedRegression,
    evaluationObservationAfterRegression,
    experimentRolledBack,
    evaluationAfterRollback,
    errors,
    regressionId,
  } = MAIN;

  assert.equal(errors.promotionNotExplicit.code, 'experiment/explicit-promotion-required');
  assert.equal(errors.alreadyPromoted.code, 'experiment/already-promoted');
  assert.equal(errors.promotionBlockedByRegression.code, 'experiment/promotion-blocked');
  assert.deepEqual(errors.promotionBlockedByRegression.details, {
    recommendation: 'keep_baseline',
    blockers: ['candidate_regression'],
    applied: false,
  });

  assert.equal(experimentPromoted.status, 'promoted');
  assert.equal(experimentPromoted.activeArm, CANDIDATE);
  assert.equal(experimentPromoted.promotedAt, NOW_PROMOTE);
  assert.equal(experimentPromoted.override, null);
  assert.equal(experimentPromoted.history.length, 2);
  assert.equal(experimentPromoted.history[1].type, 'promoted');
  assert.equal(experimentPromoted.history[1].explicit, true);
  assert.equal(experimentPromoted.history[1].actor, ACTOR);
  assert.equal(experimentPromoted.history[1].reason, PROMOTE_REASON);
  assert.equal(experimentPromoted.history[1].detail.recommendation, 'promote_candidate');
  assert.equal(experimentPromoted.history[1].detail.readyStrata, 2);
  assert.equal(experiment.status, 'observation');

  assert.equal(evaluationKeepPromoted.recommendation, 'keep_promoted');
  assert.equal(evaluationKeepPromoted.recommendedArm, CANDIDATE);
  assert.equal(evaluationKeepPromoted.applied, false);
  assert.equal(evaluationKeepPromoted.autoSwitch, false);
  assert.equal(evaluationKeepPromoted.status, 'promoted');
  assert.equal(evaluationKeepPromoted.activeArm, CANDIDATE);
  assert.equal(evaluationKeepPromoted.regressionDetected, false);
  assert.deepEqual(evaluationKeepPromoted.blockers, []);

  // The post-promotion regression attempt was recorded through the core API.
  assert.equal(Object.keys(ledgerWithRegression.attempts).length, 247);
  const regressionAttempt = ledgerWithRegression.attempts[MAIN.regressionAttemptId];
  assert.equal(regressionAttempt.retryOf, `${EXPERIMENT_ID}:easy:candidate:1`);
  assert.equal(regressionAttempt.retries, 1);
  assert.equal(regressionAttempt.costBasis, 'measured');
  assert.equal(regressionAttempt.costMinor, 60);
  assert.equal(regressionAttempt.outcome.independentAcceptance, 'reject');
  assert.deepEqual(regressionAttempt.outcome.regressions, { count: 1, ids: [regressionId] });
  const easyAfter = stratumOf(evaluationObservationAfterRegression, 'easy');
  assert.equal(easyAfter.candidate.attempts, 53);
  assert.equal(easyAfter.candidate.completedAttempts, 53);
  assert.equal(easyAfter.candidate.verifiedOutcomes, 49);
  assert.equal(easyAfter.candidate.rejectedOutcomes, 4);
  assert.equal(easyAfter.candidate.acceptanceRate, 0.924528);
  assert.equal(easyAfter.candidate.confidence.lower, 0.821415);
  assert.equal(easyAfter.candidate.confidence.upper, 0.970261);
  assert.equal(easyAfter.candidate.regressions.total, 1);
  assert.equal(easyAfter.candidate.cost.totalCostMinor, 3180);
  assert.equal(easyAfter.candidate.cost.costPerVerifiedOutcomeMinor, 64.897959);
  assert.equal(easyAfter.candidate.cost.failedAttemptCostMinor, 240);
  assert.equal(easyAfter.candidate.retries.total, 3);

  // A live promoted candidate gets a rollback recommendation; the active arm is
  // still candidate until an explicit owner rollback is recorded.
  assert.equal(evaluationPromotedRegression.recommendation, 'rollback');
  assert.equal(evaluationPromotedRegression.recommendedArm, BASELINE);
  assert.equal(evaluationPromotedRegression.regressionDetected, true);
  assert.equal(evaluationPromotedRegression.activeArm, CANDIDATE);
  assert.equal(evaluationPromotedRegression.status, 'promoted');
  assert.equal(evaluationPromotedRegression.applied, false);
  assert.equal(evaluationPromotedRegression.autoSwitch, false);
  assert.deepEqual(evaluationPromotedRegression.blockers, ['candidate_regression']);
  assert.equal(evaluationPromotedRegression.summary.readyStrata, 1);
  assert.equal(evaluationPromotedRegression.summary.candidateWins, 2);
  assert.equal(evaluationPromotedRegression.summary.candidateRegressions, 1);
  assert.deepEqual(stratumOf(evaluationPromotedRegression, 'easy').promotionBlockers, ['candidate_regression']);
  assert.deepEqual(
    stratumOf(evaluationPromotedRegression, 'easy').regressionSignals,
    ['regressions_exceed_limit', 'regressions_above_baseline'],
  );

  assert.equal(errors.rollbackNotExplicit.code, 'experiment/explicit-rollback-required');
  assert.equal(experimentRolledBack.status, 'rolled_back');
  assert.equal(experimentRolledBack.activeArm, BASELINE);
  assert.equal(experimentRolledBack.rollbackTrigger, 'regression');
  assert.equal(experimentRolledBack.rolledBackAt, NOW_ROLLBACK);
  assert.equal(experimentRolledBack.override, null);
  assert.equal(experimentRolledBack.history.length, 3);
  assert.equal(experimentRolledBack.history[2].type, 'rolled_back');
  assert.equal(experimentRolledBack.history[2].explicit, true);
  assert.equal(experimentRolledBack.history[2].detail.trigger, 'regression');
  assert.equal(experimentRolledBack.history[2].detail.recommendation, 'rollback');
  assert.equal(evaluationAfterRollback.recommendation, 'none');
  assert.equal(evaluationAfterRollback.recommendationReason, 'Experiment is rolled back; the baseline policy is active.');
  assert.equal(evaluationAfterRollback.recommendedArm, null);
  assert.equal(evaluationAfterRollback.applied, false);
  assert.equal(evaluationAfterRollback.autoSwitch, false);
  assert.equal(evaluationAfterRollback.status, 'rolled_back');
  assert.equal(evaluationAfterRollback.activeArm, BASELINE);
  assert.equal(errors.promoteRolledBack.code, 'experiment/already-rolled-back');
  assert.equal(errors.rollbackRolledBack.code, 'experiment/already-rolled-back');
});

test('negative control: insufficient holdout samples (12 vs 20) cannot be a confident leader or promote', () => {
  const { evaluation, scorecard, promotionError, workload, holdout, experiment } = INSUFFICIENT;
  assert.equal(workload.length, 48);
  assert.equal(holdout.length, 24);
  assert.equal(evaluation.recommendation, 'collect_more_data');
  assert.equal(evaluation.recommendedArm, null);
  assert.equal(evaluation.evidenceReadyForPromotion, false);
  assert.equal(evaluation.applied, false);
  assert.equal(evaluation.autoSwitch, false);
  assert.deepEqual(evaluation.blockers, ['insufficient_holdout_samples']);
  assert.equal(evaluation.summary.insufficientStrata, 2);
  assert.equal(evaluation.summary.readyStrata, 0);
  assert.equal(evaluation.summary.candidateWins, 2);
  assert.equal(evaluation.summary.regressionDetected, false);
  assert.equal(scorecard.groups.length, 2);
  for (const stratum of evaluation.strata) {
    assert.equal(stratum.baseline.completedAttempts, 12);
    assert.equal(stratum.candidate.completedAttempts, 12);
    assert.equal(stratum.baseline.confidence.lower, 0.253781);
    assert.equal(stratum.baseline.confidence.upper, 0.746219);
    assert.equal(stratum.candidate.confidence.lower, 0.757505);
    assert.equal(stratum.candidate.confidence.upper, 1);
    // Wilson bounds happen to separate, but the sample gate still blocks.
    assert.equal(stratum.candidate.confidence.lower > stratum.baseline.confidence.upper, true);
    assert.equal(stratum.comparison, 'candidate_confidently_better');
    assert.deepEqual(stratum.promotionBlockers, ['insufficient_holdout_samples']);
    assert.equal(stratum.readyForPromotion, false);
  }
  for (const group of scorecard.groups) {
    assert.equal(group.ranking.confidentLeader, null);
    assert.equal(group.ranking.confidentSeparation, false);
    assert.equal(group.ranking.reason, 'Top series has insufficient samples.');
    assert.equal(group.series.find((series) => series.policyArm === CANDIDATE).sampleSufficient, false);
  }
  assert.equal(promotionError.code, 'experiment/promotion-blocked');
  assert.deepEqual(promotionError.details, {
    recommendation: 'collect_more_data',
    blockers: ['insufficient_holdout_samples'],
    applied: false,
  });
  assert.equal(experiment.status, 'observation');
  assert.equal(experiment.activeArm, BASELINE);
});

test('negative control: unpriced local candidate has null cost, never zero, and evidence cannot promote it', () => {
  const { evaluation, scorecard, promotionError } = UNPRICED;
  assert.equal(evaluation.recommendation, 'collect_more_data');
  assert.equal(evaluation.recommendedArm, null);
  assert.equal(evaluation.evidenceReadyForPromotion, false);
  assert.equal(evaluation.applied, false);
  assert.equal(evaluation.autoSwitch, false);
  assert.deepEqual(evaluation.blockers, ['candidate_cost_unknown']);
  assert.equal(evaluation.summary.candidateWins, 2);
  assert.equal(evaluation.summary.readyStrata, 0);
  for (const stratum of evaluation.strata) {
    assert.equal(stratum.candidate.completedAttempts, 20);
    assert.equal(stratum.candidate.verifiedOutcomes, 19);
    assert.equal(stratum.candidate.acceptanceRate, 0.95);
    assert.equal(stratum.candidate.confidence.lower, 0.763868);
    assert.equal(stratum.candidate.confidence.upper, 0.991119);
    assert.equal(stratum.baseline.acceptanceRate, 0.4);
    assert.equal(stratum.baseline.confidence.upper, 0.613419);
    assert.equal(stratum.comparison, 'candidate_confidently_better');
    assert.equal(stratum.candidate.cost.totalCostMinor, null);
    assert.equal(stratum.candidate.cost.costPerVerifiedOutcomeMinor, null);
    assert.equal(stratum.candidate.cost.costComplete, false);
    assert.equal(stratum.candidate.cost.unpricedAttempts, 20);
    assert.equal(stratum.candidate.cost.knownCostMinor, 0);
    assert.equal(stratum.candidate.cost.costBasisStatus, 'incomplete');
    assert.equal(stratum.candidate.flags.includes('unpriced_not_free'), true);
    assert.equal(stratum.candidate.flags.includes('below_min_quality'), false);
    // routingQualified covers sample/freshness/quality/regressions only; the
    // experiment evaluator adds the candidate_cost_unknown promotion blocker.
    assert.equal(stratum.candidate.routingQualified, true);
    assert.equal(stratum.baseline.cost.totalCostMinor, 2000);
    assert.equal(stratum.baseline.cost.costPerVerifiedOutcomeMinor, 250);
    assert.deepEqual(stratum.promotionBlockers, ['candidate_cost_unknown']);
  }
  for (const group of scorecard.groups) {
    // Acceptance ranking alone can name a confident leader; it never authorizes
    // promotion and the evaluation still blocks on unknown cost.
    assert.equal(group.ranking.confidentLeader, group.series.find((series) => series.policyArm === LOCAL).seriesKey);
    assert.equal(
      group.series.find((series) => series.policyArm === LOCAL).cost.costPerVerifiedOutcomeMinor,
      null,
    );
  }
  assert.equal(promotionError.code, 'experiment/promotion-blocked');
  assert.deepEqual(promotionError.details, {
    recommendation: 'collect_more_data',
    blockers: ['candidate_cost_unknown'],
    applied: false,
  });
});

test('negative control: better pooled and per-stratum acceptance cannot hide a confirmed regression', () => {
  const {
    evaluationObservationAfterRegression,
    scorecardAfterRegression,
    evaluationPromotedRegression,
  } = MAIN;
  const evaluation = evaluationObservationAfterRegression;
  assert.equal(evaluation.applied, false);
  assert.equal(evaluation.autoSwitch, false);
  assert.equal(evaluation.recommendation, 'keep_baseline');
  assert.equal(evaluation.recommendedArm, BASELINE);
  assert.equal(evaluation.regressionDetected, true);
  assert.equal(evaluation.evidenceReadyForPromotion, false);
  assert.deepEqual(evaluation.blockers, ['candidate_regression']);
  assert.equal(evaluation.summary.readyStrata, 1);
  assert.equal(evaluation.summary.candidateWins, 2);
  assert.equal(evaluation.summary.candidateRegressions, 1);
  assert.equal(evaluation.summary.baselineRegressions, 0);
  for (const stratum of evaluation.strata) {
    // Acceptance still favours candidate in both strata (the regression is separate evidence).
    assert.equal(stratum.comparison, 'candidate_confidently_better');
  }
  assert.deepEqual(stratumOf(evaluation, 'easy').promotionBlockers, ['candidate_regression']);
  assert.deepEqual(stratumOf(evaluation, 'hard').promotionBlockers, []);
  assert.deepEqual(
    stratumOf(evaluation, 'easy').regressionSignals,
    ['regressions_exceed_limit', 'regressions_above_baseline'],
  );

  // The pooled illustrative rate is better for candidate but is never an
  // evaluable scorecard group and never overrides the per-stratum regression.
  const pooled = pooledAcceptance(evaluation);
  assert.equal(pooled.baseline.verified, 60);
  assert.equal(pooled.baseline.completed, 100);
  assert.equal(pooled.baseline.acceptanceRate, 0.6);
  assert.equal(pooled.candidate.verified, 93);
  assert.equal(pooled.candidate.completed, 107);
  assert.equal(pooled.candidate.acceptanceRate, 0.869159);
  assert.equal(pooled.candidate.acceptanceRate > pooled.baseline.acceptanceRate, true);

  // The affected homogeneous stratum loses confidentLeader status even though
  // candidate still ranks top by acceptance; the other stratum is unchanged.
  const easyRanking = scorecardAfterRegression.groups.find((group) => group.difficultyBucket === 'easy').ranking;
  const hardRanking = scorecardAfterRegression.groups.find((group) => group.difficultyBucket === 'hard').ranking;
  assert.equal(easyRanking.topKey, scorecardAfterRegression.groups[0].series.find((series) => series.policyArm === CANDIDATE).seriesKey);
  assert.equal(easyRanking.confidentLeader, null);
  assert.equal(easyRanking.confidentSeparation, false);
  assert.equal(easyRanking.reason, 'Top series exceeds the regression limit.');
  assert.equal(hardRanking.confidentLeader, hardRanking.topKey);
  assert.equal(hardRanking.confidentSeparation, true);

  // A promoted experiment gets rollback recommended, but only explicitly applied.
  assert.equal(evaluationPromotedRegression.recommendation, 'rollback');
  assert.equal(evaluationPromotedRegression.activeArm, CANDIDATE);
  assert.equal(evaluationPromotedRegression.applied, false);
  assert.equal(evaluationPromotedRegression.autoSwitch, false);
});

test('evidence JSON: matches core recomputation and explicitly marks synthetic methodology-only limits', () => {
  const evidence = JSON.parse(readFileSync(EVIDENCE_URL, 'utf8'));
  assert.deepEqual(evidence, buildRoutingExperimentEvidence());
  assert.equal(evidence.synthetic, true);
  assert.equal(evidence.realProviderPerformance, false);
  assert.equal(evidence.e3Qualification, false);
  assert.equal(evidence.methodologyOnly, true);
  assert.equal(evidence.task, 'SW-345/P1-07');
  assert.equal(evidence.labels.includes('SYNTHETIC_ONLY'), true);
  assert.equal(evidence.labels.includes('METHODOLOGY_ONLY'), true);
  assert.equal(evidence.labels.includes('NOT_E3_QUALIFICATION'), true);
  assert.equal(evidence.notClaimed.some((line) => /not real provider/i.test(line)), true);
  assert.equal(evidence.notClaimed.some((line) => /not E3 qualification/i.test(line)), true);
  assert.equal(evidence.workload.taskCount, 200);
  assert.equal(evidence.workload.rawHoldoutTaskIdsExposedBySplit, false);
  assert.equal(evidence.mainEvaluation.applied, false);
  assert.equal(evidence.mainEvaluation.autoSwitch, false);
  assert.equal(evidence.mainEvaluation.recommendation, 'promote_candidate');
  assert.equal(evidence.mainHighlights.easy.candidate.completedAttempts, 52);
  assert.equal(evidence.mainHighlights.easy.baseline.completedAttempts, 50);
  assert.equal(evidence.mainHighlights.hard.candidate.completedAttempts, 54);
  assert.equal(evidence.mainHighlights.hard.baseline.completedAttempts, 50);
  assert.equal(evidence.negativeControls.insufficientSamples.evaluation.recommendation, 'collect_more_data');
  assert.equal(evidence.negativeControls.insufficientSamples.ranking.every((entry) => entry.confidentLeader === null), true);
  assert.equal(
    evidence.negativeControls.insufficientSamples.ranking.every((entry) =>
      entry.reason === 'Top series has insufficient samples.'),
    true,
  );
  assert.equal(evidence.negativeControls.unpricedLocal.evaluation.recommendation, 'collect_more_data');
  assert.equal(
    evidence.negativeControls.unpricedLocal.evaluation.strata.every((stratum) =>
      stratum.candidate.cost.totalCostMinor === null &&
      stratum.candidate.cost.costPerVerifiedOutcomeMinor === null &&
      stratum.candidate.cost.unpricedAttempts === 20),
    true,
  );
  assert.equal(evidence.negativeControls.criticalRegression.pooledAcceptance.candidate.acceptanceRate, 0.869159);
  assert.equal(evidence.negativeControls.criticalRegression.observationEvaluation.recommendation, 'keep_baseline');
  assert.equal(evidence.negativeControls.criticalRegression.promotionRejected.code, 'experiment/promotion-blocked');
  assert.equal(evidence.limits.length >= 10, true);
  assert.equal(evidence.limits.some((line) => /not real model|not measurements of any real model/i.test(line)), true);
});

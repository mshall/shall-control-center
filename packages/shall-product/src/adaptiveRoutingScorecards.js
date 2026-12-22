/**
 * V7.1 P1-07 — pure deterministic verified-outcome scorecards and
 * observation-mode routing experiments.
 *
 * This module is the evidence layer for adaptive provider routing. It records
 * predeclared acceptance criteria, dispatched attempts, independent outcomes,
 * retries, latency, user acceptance, regressions and cost basis; it summarises
 * only homogeneous task groups and evaluates held-out synthetic workloads
 * against the existing policy. It never reads a wall clock, never uses
 * randomness, never touches the filesystem, database or network and never
 * dispatches, switches or promotes anything on its own.
 *
 * Observation mode is the only experiment mode: evaluation returns a
 * recommendation with `applied: false` and `autoSwitch: false`. Promotion,
 * rollback and manual override require an explicit owner action carrying
 * `explicit: true`, an actor and a reason.
 *
 * Cost rules:
 *   - measured / estimated amounts are summed over ALL attempts (accepted,
 *     rejected and pending); the denominator is independently accepted
 *     (verified) outcomes. Failed attempts therefore raise the cost per
 *     verified outcome.
 *   - `included` (subscription-covered) attempts contribute a known zero
 *     marginal amount and are reported as unallocated included cost; the
 *     subscription fee itself is not amortised here.
 *   - `unpriced` attempts (for example local compute without a measured
 *     price) have NO amount. Any unpriced attempt makes `totalCostMinor` and
 *     `costPerVerifiedOutcomeMinor` null and adds the `unpriced_not_free`
 *     flag: unknown cost is never treated as zero.
 *
 * Privacy: only explicitly classified `synthetic` and `public` tasks are
 * accepted into scorecards; experiments accept `synthetic` tasks only. Every
 * other (including missing/unknown) classification fails closed.
 *
 * Directive anchors:
 *   docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md P1-07
 *   docs/implementation/V7_REQUIREMENTS_REGISTER.md V7-B2-03 / B2-04
 *   docs/implementation/workstreams/v66-provider-routing.md
 *   docs/implementation/workstreams/v7-routing-team-wiring.md
 */

import { createHash } from 'node:crypto';

export const SCORECARD_LEDGER_SCHEMA = 'shall.adaptiveRouting.scorecardLedger.v1';
export const SCORECARD_REPORT_SCHEMA = 'shall.adaptiveRouting.scorecardReport.v1';
export const EXPERIMENT_SCHEMA = 'shall.adaptiveRouting.experiment.v1';
export const EXPERIMENT_EVALUATION_SCHEMA = 'shall.adaptiveRouting.experimentEvaluation.v1';
export const ADAPTIVE_ROUTING_VERSION = 1;

export const COST_BASES = Object.freeze(['estimated', 'included', 'unpriced', 'measured']);
export const ACCEPTANCE_DECISIONS = Object.freeze(['accept', 'reject']);
export const USER_ACCEPTANCE_DECISIONS = Object.freeze(['accepted', 'rejected', 'unknown']);
export const SCORECARD_SENSITIVITIES = Object.freeze(['synthetic', 'public']);
export const EXPERIMENT_SENSITIVITIES = Object.freeze(['synthetic']);
export const EXPERIMENT_STATUSES = Object.freeze(['observation', 'promoted', 'rolled_back']);
export const RECOMMENDATIONS = Object.freeze([
  'promote_candidate',
  'keep_baseline',
  'keep_promoted',
  'collect_more_data',
  'rollback',
  'none',
]);
export const WORKLOAD_SPLIT_ALGORITHM = 'sha256-stratified-sort-v1';

/** Two-sided normal quantiles for the Wilson score interval (fixed table). */
export const WILSON_Z = Object.freeze({
  '0.8': 1.2815515655446004,
  '0.9': 1.6448536269514722,
  '0.95': 1.959963984540054,
  '0.99': 2.5758293035489004,
});

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const DEFAULT_SCORECARD_POLICY = Object.freeze({
  minSamples: 20,
  minHoldoutSamples: 20,
  confidenceLevel: 0.95,
  freshnessMs: 7 * DAY_MS,
  minQuality: 0.5,
  maxRegressions: 0,
  maxCostRatio: 1,
  requireCompleteOutcomes: true,
});

const FLAG_ORDER = Object.freeze([
  'no_outcomes',
  'insufficient_samples',
  'stale_evidence',
  'missing_outcome',
  'missing_latency',
  'missing_user_acceptance',
  'regressions_present',
  'above_max_regressions',
  'unpriced_not_free',
  'estimated_cost_present',
  'included_cost_unallocated',
  'below_min_quality',
]);

const BLOCKER_ORDER = Object.freeze([
  'insufficient_holdout_samples',
  'missing_holdout_outcomes',
  'stale_evidence',
  'pending_outcomes',
  'missing_latency',
  'missing_user_acceptance',
  'candidate_below_min_quality',
  'not_confidently_better',
  'candidate_regression',
  'candidate_cost_unknown',
  'baseline_cost_unknown',
  'candidate_cost_worse',
]);

export class AdaptiveRoutingScorecardError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'AdaptiveRoutingScorecardError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = null) {
  throw new AdaptiveRoutingScorecardError(code, message, details);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requireObject(value, code, label) {
  if (!isPlainObject(value)) fail(code, `${label} must be a plain object`);
  return value;
}

function requireString(value, code, label) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    fail(code, `${label} must be a non-empty string`);
  }
  return value;
}

function optionalString(value, code, label) {
  if (value === undefined || value === null) return null;
  return requireString(value, code, label);
}

function requireFiniteNumber(value, code, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    fail(code, `${label} must be a finite number`);
  }
  return value;
}

function requireNonNegativeInteger(value, code, label) {
  if (!Number.isInteger(value) || value < 0) {
    fail(code, `${label} must be a non-negative integer`);
  }
  return value;
}

function requirePositiveInteger(value, code, label) {
  if (!Number.isInteger(value) || value < 1) {
    fail(code, `${label} must be a positive integer`);
  }
  return value;
}

function cmpStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function round6(value) {
  return Math.round((value + Number.EPSILON) * 1e6) / 1e6;
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const keys = Object.keys(value).sort(cmpStrings);
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  Object.freeze(value);
  if (Array.isArray(value)) {
    for (const entry of value) deepFreeze(entry);
  } else {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/** Parse an explicitly supplied clock value. No implicit clock is ever read. */
export function scorecardTimeMs(value, label = 'time') {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) fail('adaptiveRouting/invalid-time', `${label} is not a valid Date`);
    return ms;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) fail('adaptiveRouting/invalid-time', `${label} must be finite`);
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) fail('adaptiveRouting/invalid-time', `${label} is not a valid time string`);
    return ms;
  }
  fail('adaptiveRouting/missing-clock', `${label} is required and must be an injected time`);
}

export function scorecardIso(ms) {
  return new Date(ms).toISOString();
}

function requireClock(value, label = 'now') {
  if (value === undefined || value === null) fail('adaptiveRouting/missing-clock', `${label} is required`);
  return scorecardTimeMs(value, label);
}

/** Validate and normalise a scorecard policy. Unknown fields fail closed. */
export function normalizeScorecardPolicy(policy) {
  if (policy === undefined || policy === null) return DEFAULT_SCORECARD_POLICY;
  requireObject(policy, 'adaptiveRouting/invalid-policy', 'policy');
  const known = new Set(Object.keys(DEFAULT_SCORECARD_POLICY));
  for (const key of Object.keys(policy)) {
    if (!known.has(key)) fail('adaptiveRouting/invalid-policy', `unknown policy field "${key}"`);
  }
  const merged = { ...DEFAULT_SCORECARD_POLICY, ...policy };
  requirePositiveInteger(merged.minSamples, 'adaptiveRouting/invalid-policy', 'policy.minSamples');
  requirePositiveInteger(merged.minHoldoutSamples, 'adaptiveRouting/invalid-policy', 'policy.minHoldoutSamples');
  if (typeof merged.confidenceLevel !== 'number' || !Object.prototype.hasOwnProperty.call(WILSON_Z, String(merged.confidenceLevel))) {
    fail(
      'adaptiveRouting/invalid-policy',
      `policy.confidenceLevel must be one of ${Object.keys(WILSON_Z).join(', ')}`,
    );
  }
  if (typeof merged.freshnessMs !== 'number' || !Number.isFinite(merged.freshnessMs) || merged.freshnessMs <= 0) {
    fail('adaptiveRouting/invalid-policy', 'policy.freshnessMs must be a positive finite number');
  }
  if (typeof merged.minQuality !== 'number' || !Number.isFinite(merged.minQuality) || merged.minQuality < 0 || merged.minQuality > 1) {
    fail('adaptiveRouting/invalid-policy', 'policy.minQuality must be a number in [0, 1]');
  }
  requireNonNegativeInteger(merged.maxRegressions, 'adaptiveRouting/invalid-policy', 'policy.maxRegressions');
  if (typeof merged.maxCostRatio !== 'number' || !Number.isFinite(merged.maxCostRatio) || merged.maxCostRatio < 0) {
    fail('adaptiveRouting/invalid-policy', 'policy.maxCostRatio must be a non-negative finite number');
  }
  if (typeof merged.requireCompleteOutcomes !== 'boolean') {
    fail('adaptiveRouting/invalid-policy', 'policy.requireCompleteOutcomes must be a boolean');
  }
  return deepFreeze(merged);
}

function assertLedger(ledger) {
  if (
    !isPlainObject(ledger) ||
    ledger.schema !== SCORECARD_LEDGER_SCHEMA ||
    ledger.version !== ADAPTIVE_ROUTING_VERSION ||
    !isPlainObject(ledger.acceptances) ||
    !isPlainObject(ledger.attempts)
  ) {
    fail('adaptiveRouting/invalid-ledger', 'ledger must be a scorecard ledger created by createScorecardLedger()');
  }
}

export function createScorecardLedger() {
  return deepFreeze({
    schema: SCORECARD_LEDGER_SCHEMA,
    version: ADAPTIVE_ROUTING_VERSION,
    acceptances: {},
    attempts: {},
  });
}

function normalizeCriteria(criteria) {
  if (!Array.isArray(criteria) || criteria.length === 0) {
    fail('adaptiveRouting/invalid-acceptance', 'criteria must be a non-empty array');
  }
  const seen = new Set();
  const normalized = criteria.map((criterion, index) => {
    if (typeof criterion === 'string') {
      const id = `criterion-${index + 1}`;
      if (seen.has(id)) fail('adaptiveRouting/invalid-acceptance', `duplicate criterion id "${id}"`);
      seen.add(id);
      const description = requireString(criterion, 'adaptiveRouting/invalid-acceptance', 'criterion description');
      return { id, description, required: true };
    }
    requireObject(criterion, 'adaptiveRouting/invalid-acceptance', 'criterion');
    const id = requireString(criterion.id, 'adaptiveRouting/invalid-acceptance', 'criterion.id');
    if (seen.has(id)) fail('adaptiveRouting/invalid-acceptance', `duplicate criterion id "${id}"`);
    seen.add(id);
    const description = requireString(criterion.description, 'adaptiveRouting/invalid-acceptance', 'criterion.description');
    const required = criterion.required === undefined ? true : criterion.required;
    if (typeof required !== 'boolean') {
      fail('adaptiveRouting/invalid-acceptance', 'criterion.required must be a boolean');
    }
    return { id, description, required };
  });
  return normalized;
}

/**
 * Predeclare the acceptance criteria for one homogeneous task type /
 * difficulty bucket. Definitions are immutable; redefining the same id fails.
 * This must happen no later than the dispatch time of every attempt bound to it.
 */
export function defineAcceptance(ledger, input) {
  assertLedger(ledger);
  requireObject(input, 'adaptiveRouting/invalid-acceptance', 'acceptance input');
  const acceptanceId = requireString(input.acceptanceId, 'adaptiveRouting/invalid-acceptance', 'acceptanceId');
  if (Object.prototype.hasOwnProperty.call(ledger.acceptances, acceptanceId)) {
    fail('adaptiveRouting/acceptance-exists', `acceptance "${acceptanceId}" is already defined`);
  }
  const taskType = requireString(input.taskType, 'adaptiveRouting/invalid-acceptance', 'taskType');
  const difficultyBucket = requireString(input.difficultyBucket, 'adaptiveRouting/invalid-acceptance', 'difficultyBucket');
  if (!SCORECARD_SENSITIVITIES.includes(input.sensitivity)) {
    fail(
      'adaptiveRouting/privacy-sensitive-task',
      'sensitivity must be explicitly "synthetic" or "public"; sensitive or unknown tasks are rejected',
    );
  }
  const sensitivity = input.sensitivity;
  const criteria = normalizeCriteria(input.criteria);
  const definedMs = scorecardTimeMs(input.definedAt, 'definedAt');
  const definedAt = scorecardIso(definedMs);
  const digest = sha256Hex(canonicalJson({
    acceptanceId,
    taskType,
    difficultyBucket,
    sensitivity,
    criteria,
    definedAt,
  }));
  const acceptance = {
    acceptanceId,
    taskType,
    difficultyBucket,
    sensitivity,
    criteria,
    definedAt,
    digest,
  };
  return deepFreeze({
    ...ledger,
    acceptances: { ...ledger.acceptances, [acceptanceId]: acceptance },
  });
}

function normalizeCost(costBasis, costMinor) {
  if (!COST_BASES.includes(costBasis)) {
    fail('adaptiveRouting/invalid-cost-basis', `costBasis must be one of ${COST_BASES.join(', ')}`);
  }
  if (costBasis === 'unpriced') {
    if (costMinor !== undefined && costMinor !== null) {
      fail(
        'adaptiveRouting/unpriced-amount-forbidden',
        'costBasis "unpriced" must not carry an amount: unknown cost is not zero',
      );
    }
    return { costBasis, costMinor: null };
  }
  if (costBasis === 'included') {
    if (costMinor !== undefined && costMinor !== null && costMinor !== 0) {
      fail('adaptiveRouting/included-amount-forbidden', 'costBasis "included" must carry zero marginal amount');
    }
    return { costBasis, costMinor: 0 };
  }
  if (typeof costMinor !== 'number' || !Number.isFinite(costMinor) || costMinor < 0) {
    fail('adaptiveRouting/cost-amount-required', `costBasis "${costBasis}" requires a non-negative costMinor amount`);
  }
  return { costBasis, costMinor: round6(costMinor) };
}

function normalizeRegressions(input) {
  if (input === undefined || input === null) {
    fail('adaptiveRouting/regressions-required', 'regressions must be an explicit count or an array of ids');
  }
  if (typeof input === 'number') {
    requireNonNegativeInteger(input, 'adaptiveRouting/invalid-regressions', 'regressions');
    return { count: input, ids: [] };
  }
  if (!Array.isArray(input)) {
    fail('adaptiveRouting/invalid-regressions', 'regressions must be a non-negative integer or an array of ids');
  }
  const ids = [];
  const seen = new Set();
  for (const id of input) {
    const value = requireString(id, 'adaptiveRouting/invalid-regressions', 'regression id');
    if (seen.has(value)) fail('adaptiveRouting/invalid-regressions', `duplicate regression id "${value}"`);
    seen.add(value);
    ids.push(value);
  }
  ids.sort(cmpStrings);
  return { count: ids.length, ids };
}

/**
 * Record a dispatched attempt. Acceptance must already exist and have been
 * defined no later than `dispatchedAt`; task type / difficulty / sensitivity
 * must match the bound acceptance definition.
 */
export function recordAttempt(ledger, input) {
  assertLedger(ledger);
  requireObject(input, 'adaptiveRouting/invalid-attempt', 'attempt input');
  const attemptId = requireString(input.attemptId, 'adaptiveRouting/invalid-attempt', 'attemptId');
  if (Object.prototype.hasOwnProperty.call(ledger.attempts, attemptId)) {
    fail('adaptiveRouting/duplicate-attempt', `attempt "${attemptId}" already exists`);
  }
  const acceptanceId = requireString(input.acceptanceId, 'adaptiveRouting/invalid-attempt', 'acceptanceId');
  const acceptance = ledger.acceptances[acceptanceId];
  if (!acceptance) {
    fail('adaptiveRouting/acceptance-not-found', `acceptance "${acceptanceId}" must be defined before dispatch`);
  }
  if (!SCORECARD_SENSITIVITIES.includes(input.sensitivity)) {
    fail(
      'adaptiveRouting/privacy-sensitive-task',
      'sensitivity must be explicitly "synthetic" or "public"; sensitive or unknown tasks are rejected',
    );
  }
  const sensitivity = input.sensitivity;
  if (sensitivity !== acceptance.sensitivity) {
    fail('adaptiveRouting/acceptance-sensitivity-mismatch', 'attempt sensitivity must match its acceptance definition');
  }
  const taskType = requireString(input.taskType, 'adaptiveRouting/invalid-attempt', 'taskType');
  const difficultyBucket = requireString(input.difficultyBucket, 'adaptiveRouting/invalid-attempt', 'difficultyBucket');
  if (taskType !== acceptance.taskType || difficultyBucket !== acceptance.difficultyBucket) {
    fail(
      'adaptiveRouting/acceptance-scope-mismatch',
      'attempt taskType/difficultyBucket must match the acceptance definition (homogeneous scope only)',
    );
  }
  const taskId = requireString(input.taskId, 'adaptiveRouting/invalid-attempt', 'taskId');
  const modelVersion = requireString(input.modelVersion, 'adaptiveRouting/invalid-attempt', 'modelVersion');
  const policyArm = requireString(input.policyArm, 'adaptiveRouting/invalid-attempt', 'policyArm');
  const provider = requireString(input.provider, 'adaptiveRouting/invalid-attempt', 'provider');
  const workerId = requireString(input.workerId, 'adaptiveRouting/invalid-attempt', 'workerId');
  const dispatchedMs = scorecardTimeMs(input.dispatchedAt, 'dispatchedAt');
  if (dispatchedMs < scorecardTimeMs(acceptance.definedAt, 'definedAt')) {
    fail(
      'adaptiveRouting/acceptance-after-dispatch',
      'acceptance criteria must be defined before (no later than) the attempt dispatch time',
    );
  }
  const { costBasis, costMinor } = normalizeCost(input.costBasis, input.costMinor);
  const retries = input.retries === undefined
    ? 0
    : requireNonNegativeInteger(input.retries, 'adaptiveRouting/invalid-attempt', 'retries');
  let retryOf = null;
  if (input.retryOf !== undefined && input.retryOf !== null) {
    retryOf = requireString(input.retryOf, 'adaptiveRouting/invalid-attempt', 'retryOf');
    const previous = ledger.attempts[retryOf];
    if (!previous) fail('adaptiveRouting/retry-not-found', `retryOf "${retryOf}" does not exist`);
    if (previous.taskId !== taskId) {
      fail('adaptiveRouting/retry-task-mismatch', 'retryOf must reference an attempt on the same taskId');
    }
  }
  const attempt = {
    attemptId,
    acceptanceId,
    acceptanceDigest: acceptance.digest,
    taskId,
    taskType,
    difficultyBucket,
    modelVersion,
    policyArm,
    provider,
    workerId,
    costBasis,
    costMinor,
    dispatchedAt: scorecardIso(dispatchedMs),
    sensitivity,
    retryOf,
    retries,
    outcome: null,
  };
  return deepFreeze({
    ...ledger,
    attempts: { ...ledger.attempts, [attemptId]: attempt },
  });
}

/**
 * Finalise an attempt with an independent accept/reject decision, user
 * acceptance, confirmed regressions, latency and retries. The reviewer must
 * be named and must differ from the worker that produced the attempt.
 */
export function completeAttempt(ledger, input) {
  assertLedger(ledger);
  requireObject(input, 'adaptiveRouting/invalid-outcome', 'outcome input');
  const attemptId = requireString(input.attemptId, 'adaptiveRouting/invalid-outcome', 'attemptId');
  const attempt = ledger.attempts[attemptId];
  if (!attempt) fail('adaptiveRouting/attempt-not-found', `attempt "${attemptId}" does not exist`);
  if (attempt.outcome) fail('adaptiveRouting/attempt-already-completed', `attempt "${attemptId}" already has an outcome`);
  if (input.independent !== true) {
    fail('adaptiveRouting/independent-review-required', 'independent review must be explicitly confirmed with independent: true');
  }
  const reviewer = requireString(input.reviewer, 'adaptiveRouting/invalid-outcome', 'reviewer');
  if (reviewer === attempt.workerId) {
    fail('adaptiveRouting/self-review-forbidden', 'reviewer must be independent of the worker that produced the attempt');
  }
  if (!ACCEPTANCE_DECISIONS.includes(input.independentAcceptance)) {
    fail('adaptiveRouting/invalid-outcome', 'independentAcceptance must be "accept" or "reject"');
  }
  const completedMs = scorecardTimeMs(input.completedAt, 'completedAt');
  if (completedMs < scorecardTimeMs(attempt.dispatchedAt, 'dispatchedAt')) {
    fail('adaptiveRouting/completion-before-dispatch', 'completedAt must not precede dispatchedAt');
  }
  const userAcceptance = input.userAcceptance === undefined ? 'unknown' : input.userAcceptance;
  if (!USER_ACCEPTANCE_DECISIONS.includes(userAcceptance)) {
    fail('adaptiveRouting/invalid-user-acceptance', 'userAcceptance must be accepted, rejected or unknown');
  }
  const regressions = normalizeRegressions(input.regressions);
  let latencyMs = null;
  if (input.latencyMs !== undefined && input.latencyMs !== null) {
    latencyMs = requireFiniteNumber(input.latencyMs, 'adaptiveRouting/invalid-latency', 'latencyMs');
    if (latencyMs < 0) fail('adaptiveRouting/invalid-latency', 'latencyMs must be non-negative');
    latencyMs = round6(latencyMs);
  }
  const retries = input.retries === undefined
    ? attempt.retries
    : requireNonNegativeInteger(input.retries, 'adaptiveRouting/invalid-outcome', 'retries');
  const outcome = {
    completedAt: scorecardIso(completedMs),
    independentAcceptance: input.independentAcceptance,
    independent: true,
    reviewer,
    userAcceptance,
    regressions,
    latencyMs,
    retries,
  };
  return deepFreeze({
    ...ledger,
    attempts: {
      ...ledger.attempts,
      [attemptId]: { ...attempt, outcome },
    },
  });
}

/** Deterministic Wilson score interval with conservative 6-dp bounds. */
export function wilsonInterval(successes, trials, confidenceLevel = 0.95) {
  requireNonNegativeInteger(successes, 'adaptiveRouting/invalid-interval', 'successes');
  requireNonNegativeInteger(trials, 'adaptiveRouting/invalid-interval', 'trials');
  if (successes > trials) fail('adaptiveRouting/invalid-interval', 'successes must not exceed trials');
  const z = WILSON_Z[String(confidenceLevel)];
  if (z === undefined) fail('adaptiveRouting/invalid-interval', `unsupported confidence level ${confidenceLevel}`);
  if (trials === 0) {
    return Object.freeze({ level: confidenceLevel, z, lower: 0, upper: 1 });
  }
  const p = successes / trials;
  const z2 = z * z;
  const denominator = 1 + z2 / trials;
  const centre = (p + z2 / (2 * trials)) / denominator;
  const half = (z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / denominator;
  const rawLower = Math.max(0, centre - half);
  const rawUpper = Math.min(1, centre + half);
  return Object.freeze({
    level: confidenceLevel,
    z,
    lower: Math.floor(rawLower * 1e6) / 1e6,
    upper: Math.ceil(rawUpper * 1e6) / 1e6,
  });
}

function percentile95(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.max(0, Math.ceil(0.95 * sorted.length) - 1);
  return round6(sorted[index]);
}

function costBasisStatusFor(counts) {
  const present = COST_BASES.filter((basis) => counts[basis] > 0);
  if (present.length === 0) return 'none';
  if (counts.unpriced > 0) return 'incomplete';
  if (present.length === 1) return present[0];
  return 'mixed';
}

/**
 * Summarise a set of attempts. Used for each homogeneous scorecard series and
 * for each experiment arm within a homogeneous stratum.
 */
export function summarizeAttempts(attempts, policyInput, now, options = {}) {
  if (!Array.isArray(attempts)) fail('adaptiveRouting/invalid-attempts', 'attempts must be an array');
  const policy = normalizeScorecardPolicy(policyInput);
  const nowMs = requireClock(now, 'now');
  const minSamples = options.minSamples === undefined
    ? policy.minSamples
    : requirePositiveInteger(options.minSamples, 'adaptiveRouting/invalid-policy', 'minSamples override');
  const list = [...attempts].sort((a, b) => cmpStrings(a.attemptId, b.attemptId));

  let completed = 0;
  let accepted = 0;
  let rejected = 0;
  let pending = 0;
  let retriesTotal = 0;
  const latencies = [];
  let latencyMissing = 0;
  let userAccepted = 0;
  let userRejected = 0;
  let userUnknown = 0;
  let regressionsTotal = 0;
  let attemptsWithRegressions = 0;
  const regressionIds = new Set();
  const basisCounts = { estimated: 0, included: 0, unpriced: 0, measured: 0 };
  let measuredMinor = 0;
  let estimatedMinor = 0;
  let failedAttemptCostMinor = 0;
  let unpricedFailedAttempts = 0;
  let latestCompletedMs = null;

  for (const attempt of list) {
    const dispatchedMs = scorecardTimeMs(attempt.dispatchedAt, 'dispatchedAt');
    if (dispatchedMs > nowMs) {
      fail('adaptiveRouting/future-timestamp', `attempt "${attempt.attemptId}" dispatchedAt is after now`, {
        attemptId: attempt.attemptId,
      });
    }
    basisCounts[attempt.costBasis] += 1;
    if (attempt.costBasis === 'measured') measuredMinor += attempt.costMinor;
    if (attempt.costBasis === 'estimated') estimatedMinor += attempt.costMinor;
    if (!attempt.outcome) {
      pending += 1;
      retriesTotal += attempt.retries;
      continue;
    }
    const outcome = attempt.outcome;
    const completedMs = scorecardTimeMs(outcome.completedAt, 'completedAt');
    if (completedMs > nowMs) {
      fail('adaptiveRouting/future-timestamp', `attempt "${attempt.attemptId}" completedAt is after now`, {
        attemptId: attempt.attemptId,
      });
    }
    if (completedMs < dispatchedMs) {
      fail('adaptiveRouting/completion-before-dispatch', `attempt "${attempt.attemptId}" completion precedes dispatch`);
    }
    completed += 1;
    if (latestCompletedMs === null || completedMs > latestCompletedMs) latestCompletedMs = completedMs;
    retriesTotal += outcome.retries;
    if (outcome.latencyMs === null) {
      latencyMissing += 1;
    } else {
      latencies.push(outcome.latencyMs);
    }
    if (outcome.userAcceptance === 'accepted') userAccepted += 1;
    else if (outcome.userAcceptance === 'rejected') userRejected += 1;
    else userUnknown += 1;
    if (outcome.regressions.count > 0) {
      attemptsWithRegressions += 1;
      regressionsTotal += outcome.regressions.count;
      for (const id of outcome.regressions.ids) regressionIds.add(id);
    }
    if (outcome.independentAcceptance === 'accept') {
      accepted += 1;
    } else {
      rejected += 1;
      if (attempt.costBasis === 'unpriced') unpricedFailedAttempts += 1;
      else failedAttemptCostMinor += attempt.costMinor;
    }
  }

  const acceptanceRate = completed > 0 ? round6(accepted / completed) : null;
  const confidence = wilsonInterval(accepted, completed, policy.confidenceLevel);
  const knownCostMinor = round6(measuredMinor + estimatedMinor);
  const unpricedAttempts = basisCounts.unpriced;
  const totalCostMinor = unpricedAttempts > 0 ? null : knownCostMinor;
  const costPerVerifiedOutcomeMinor = totalCostMinor !== null && accepted > 0
    ? round6(totalCostMinor / accepted)
    : null;
  const latencyMean = latencies.length > 0
    ? round6(latencies.reduce((sum, value) => sum + value, 0) / latencies.length)
    : null;
  const userKnown = userAccepted + userRejected;
  const latestCompletedAt = latestCompletedMs === null ? null : scorecardIso(latestCompletedMs);
  const ageMs = latestCompletedMs === null ? null : nowMs - latestCompletedMs;
  const stale = ageMs !== null && ageMs > policy.freshnessMs;
  const sampleSufficient = completed >= minSamples;
  const qualityMet = sampleSufficient && confidence.lower >= policy.minQuality;
  const routingQualified = qualityMet && !stale && pending === 0 && regressionsTotal <= policy.maxRegressions;

  const flagSet = new Set();
  if (completed === 0) flagSet.add('no_outcomes');
  if (completed < minSamples) flagSet.add('insufficient_samples');
  if (stale) flagSet.add('stale_evidence');
  if (pending > 0) flagSet.add('missing_outcome');
  if (latencyMissing > 0) flagSet.add('missing_latency');
  if (userUnknown > 0) flagSet.add('missing_user_acceptance');
  if (regressionsTotal > 0) flagSet.add('regressions_present');
  if (regressionsTotal > policy.maxRegressions) flagSet.add('above_max_regressions');
  if (unpricedAttempts > 0) flagSet.add('unpriced_not_free');
  if (basisCounts.estimated > 0) flagSet.add('estimated_cost_present');
  if (basisCounts.included > 0) flagSet.add('included_cost_unallocated');
  if (completed > 0 && confidence.lower < policy.minQuality) flagSet.add('below_min_quality');
  const flags = FLAG_ORDER.filter((flag) => flagSet.has(flag));

  const explanation = [
    `${accepted}/${completed} verified outcomes${acceptanceRate === null ? ' (no completed outcomes)' : ` (rate ${acceptanceRate})`}`,
    `Wilson ${Math.round(policy.confidenceLevel * 100)}% interval [${confidence.lower}, ${confidence.upper}]`,
    totalCostMinor === null
      ? `cost per verified outcome unknown because ${unpricedAttempts} attempt(s) are unpriced`
      : `total cost ${totalCostMinor} minor over ${accepted} verified outcome(s): ${costPerVerifiedOutcomeMinor === null ? 'not available' : `${costPerVerifiedOutcomeMinor} minor each`}`,
    `latency mean ${latencyMean === null ? 'missing' : `${latencyMean} ms`}`,
    `regressions ${regressionsTotal}`,
    `retries ${retriesTotal}`,
    `flags: ${flags.length > 0 ? flags.join(', ') : 'none'}`,
  ].join('; ');

  const summary = {
    attempts: list.length,
    completedAttempts: completed,
    pendingAttempts: pending,
    verifiedOutcomes: accepted,
    rejectedOutcomes: rejected,
    acceptanceRate,
    confidence,
    retries: {
      total: retriesTotal,
      mean: list.length > 0 ? round6(retriesTotal / list.length) : null,
    },
    latency: {
      samples: latencies.length,
      missing: latencyMissing,
      meanMs: latencyMean,
      p95Ms: percentile95(latencies),
    },
    userAcceptance: {
      accepted: userAccepted,
      rejected: userRejected,
      unknown: userUnknown,
      known: userKnown,
      rate: userKnown > 0 ? round6(userAccepted / userKnown) : null,
    },
    regressions: {
      total: regressionsTotal,
      attemptsWithRegressions,
      ids: [...regressionIds].sort(cmpStrings),
    },
    cost: {
      basisCounts,
      measuredMinor: round6(measuredMinor),
      estimatedMinor: round6(estimatedMinor),
      knownCostMinor,
      totalCostMinor,
      failedAttemptCostMinor: round6(failedAttemptCostMinor),
      unpricedFailedAttempts,
      unpricedAttempts,
      includedAttempts: basisCounts.included,
      verifiedOutcomes: accepted,
      costPerVerifiedOutcomeMinor,
      costComplete: unpricedAttempts === 0,
      costBasisStatus: costBasisStatusFor(basisCounts),
      costProvisional: pending > 0,
    },
    freshness: {
      latestCompletedAt,
      ageMs,
      stale,
    },
    flags,
    sampleSufficient,
    qualityMet,
    routingQualified,
    explanation,
  };
  return deepFreeze(summary);
}

function compareSeriesForRanking(a, b) {
  const aRate = a.acceptanceRate === null ? -1 : a.acceptanceRate;
  const bRate = b.acceptanceRate === null ? -1 : b.acceptanceRate;
  if (aRate !== bRate) return bRate - aRate;
  if (a.confidence.lower !== b.confidence.lower) return b.confidence.lower - a.confidence.lower;
  return cmpStrings(a.seriesKey, b.seriesKey);
}

function seriesEligibleForLeader(series, policy) {
  return (
    series.sampleSufficient &&
    !series.freshness.stale &&
    series.pendingAttempts === 0 &&
    series.qualityMet &&
    series.regressions.total <= policy.maxRegressions
  );
}

function seriesComparable(series) {
  return series.sampleSufficient && !series.freshness.stale && series.pendingAttempts === 0;
}

/**
 * Rank series inside one homogeneous (taskType, difficultyBucket) group.
 * A confident leader requires both top series to be eligible and the top
 * series' Wilson lower bound to sit strictly above the runner-up's upper bound.
 */
export function rankScorecardSeries(seriesList, policyInput) {
  if (!Array.isArray(seriesList)) fail('adaptiveRouting/invalid-series', 'seriesList must be an array');
  const policy = normalizeScorecardPolicy(policyInput);
  const sorted = [...seriesList].sort(compareSeriesForRanking);
  const orderedKeys = sorted.map((series) => series.seriesKey);
  if (sorted.length === 0) {
    return deepFreeze({
      orderedKeys,
      topKey: null,
      confidentLeader: null,
      confidentSeparation: false,
      tiedAtTop: false,
      reason: 'No series to rank.',
    });
  }
  if (sorted.length === 1) {
    return deepFreeze({
      orderedKeys,
      topKey: sorted[0].seriesKey,
      confidentLeader: null,
      confidentSeparation: false,
      tiedAtTop: false,
      reason: 'Only one series exists for this homogeneous group; no comparison is possible.',
    });
  }
  const top = sorted[0];
  const second = sorted[1];
  const topEligible = seriesEligibleForLeader(top, policy);
  const secondEligible = seriesComparable(second);
  const separated = topEligible && secondEligible && top.confidence.lower > second.confidence.upper;
  const tiedAtTop = top.acceptanceRate !== null && second.acceptanceRate !== null
    && top.acceptanceRate === second.acceptanceRate;
  let reason;
  if (!top.sampleSufficient) reason = 'Top series has insufficient samples.';
  else if (top.freshness.stale) reason = 'Top series evidence is stale.';
  else if (top.pendingAttempts > 0) reason = 'Top series has pending outcomes.';
  else if (top.regressions.total > policy.maxRegressions) reason = 'Top series exceeds the regression limit.';
  else if (!top.qualityMet) reason = 'Top series is below the minimum quality floor.';
  else if (!second.sampleSufficient) reason = 'Runner-up series has insufficient samples.';
  else if (second.freshness.stale) reason = 'Runner-up series evidence is stale.';
  else if (second.pendingAttempts > 0) reason = 'Runner-up series has pending outcomes.';
  else if (separated) reason = 'Top series Wilson lower bound is above the runner-up upper bound.';
  else if (tiedAtTop) reason = 'Top series are tied and confidence intervals overlap.';
  else reason = 'Top two confidence intervals overlap; the ranking is not confident.';
  return deepFreeze({
    orderedKeys,
    topKey: top.seriesKey,
    confidentLeader: separated ? top.seriesKey : null,
    confidentSeparation: separated,
    tiedAtTop,
    reason,
  });
}

/**
 * Build the deterministic scorecard. Groups are ONLY homogeneous
 * (taskType, difficultyBucket) buckets; within a group each (modelVersion,
 * policyArm, provider) has its own series and ranking.
 */
export function buildScorecard(input) {
  requireObject(input, 'adaptiveRouting/invalid-input', 'buildScorecard input');
  const ledger = input.ledger;
  assertLedger(ledger);
  const policy = normalizeScorecardPolicy(input.policy);
  const nowMs = requireClock(input.now, 'now');
  const attempts = Object.values(ledger.attempts);
  const groupBuckets = new Map();
  const seriesBuckets = new Map();
  let completedAttempts = 0;
  let pendingAttempts = 0;
  let verifiedOutcomes = 0;
  let rejectedOutcomes = 0;
  for (const attempt of attempts) {
    if (attempt.outcome) {
      completedAttempts += 1;
      if (attempt.outcome.independentAcceptance === 'accept') verifiedOutcomes += 1;
      else rejectedOutcomes += 1;
    } else {
      pendingAttempts += 1;
    }
    const groupKey = JSON.stringify([attempt.taskType, attempt.difficultyBucket]);
    if (!groupBuckets.has(groupKey)) {
      groupBuckets.set(groupKey, {
        groupKey,
        taskType: attempt.taskType,
        difficultyBucket: attempt.difficultyBucket,
        attempts: [],
      });
    }
    groupBuckets.get(groupKey).attempts.push(attempt);
    const seriesKey = JSON.stringify([attempt.modelVersion, attempt.policyArm, attempt.provider]);
    if (!seriesBuckets.has(groupKey)) seriesBuckets.set(groupKey, new Map());
    const map = seriesBuckets.get(groupKey);
    if (!map.has(seriesKey)) {
      map.set(seriesKey, {
        seriesKey,
        taskType: attempt.taskType,
        difficultyBucket: attempt.difficultyBucket,
        modelVersion: attempt.modelVersion,
        policyArm: attempt.policyArm,
        provider: attempt.provider,
        attempts: [],
      });
    }
    map.get(seriesKey).attempts.push(attempt);
  }
  const groups = [];
  const sortedGroupKeys = [...groupBuckets.keys()].sort(cmpStrings);
  for (const groupKey of sortedGroupKeys) {
    const group = groupBuckets.get(groupKey);
    const seriesMap = seriesBuckets.get(groupKey);
    const series = [...seriesMap.values()]
      .sort((a, b) => cmpStrings(a.seriesKey, b.seriesKey))
      .map((bucket) => {
        const summarized = summarizeAttempts(bucket.attempts, policy, input.now);
        return {
          seriesKey: bucket.seriesKey,
          taskType: bucket.taskType,
          difficultyBucket: bucket.difficultyBucket,
          modelVersion: bucket.modelVersion,
          policyArm: bucket.policyArm,
          provider: bucket.provider,
          ...summarized,
          explanation: `${bucket.taskType}/${bucket.difficultyBucket} · ${bucket.modelVersion} · ${bucket.policyArm} · ${bucket.provider}: ${summarized.explanation}`,
        };
      });
    const ranking = rankScorecardSeries(series, policy);
    groups.push({
      groupKey,
      taskType: group.taskType,
      difficultyBucket: group.difficultyBucket,
      attempts: group.attempts.length,
      seriesCount: series.length,
      series,
      ranking,
    });
  }
  return deepFreeze({
    schema: SCORECARD_REPORT_SCHEMA,
    version: ADAPTIVE_ROUTING_VERSION,
    generatedAt: scorecardIso(nowMs),
    policy,
    totals: {
      groups: groups.length,
      attempts: attempts.length,
      completedAttempts,
      pendingAttempts,
      verifiedOutcomes,
      rejectedOutcomes,
    },
    groups,
  });
}

/** Deterministic per-experiment task digest used for the hidden holdout split. */
export function experimentTaskDigest(experimentId, taskId) {
  requireString(experimentId, 'experiment/invalid-id', 'experimentId');
  requireString(taskId, 'experiment/invalid-task', 'taskId');
  return sha256Hex(canonicalJson(['shall.adaptiveRouting.experimentTask.v1', experimentId, taskId]));
}

function normalizeExperimentTasks(tasks) {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    fail('experiment/invalid-workload', 'workload must be a non-empty array of synthetic tasks');
  }
  const seen = new Set();
  const normalized = [];
  for (const task of tasks) {
    requireObject(task, 'experiment/invalid-task', 'workload task');
    const taskId = requireString(task.taskId, 'experiment/invalid-task', 'task.taskId');
    if (seen.has(taskId)) fail('experiment/duplicate-task', `duplicate workload taskId "${taskId}"`);
    seen.add(taskId);
    const taskType = requireString(task.taskType, 'experiment/invalid-task', 'task.taskType');
    const difficultyBucket = requireString(task.difficultyBucket, 'experiment/invalid-task', 'task.difficultyBucket');
    if (!SCORECARD_SENSITIVITIES.includes(task.sensitivity)) {
      fail(
        'adaptiveRouting/privacy-sensitive-task',
        'workload tasks must be explicitly classified "synthetic" (or public); sensitive or unknown tasks are rejected',
      );
    }
    if (task.sensitivity !== 'synthetic') {
      fail('experiment/synthetic-workload-required', 'routing experiments accept synthetic workload tasks only');
    }
    normalized.push({ taskId, taskType, difficultyBucket, sensitivity: task.sensitivity });
  }
  return normalized;
}

/**
 * Deterministic stratified split. Within each (taskType, difficultyBucket)
 * stratum tasks are ordered by sha256(experimentId, taskId) and the first
 * round(n * holdoutFraction) (clamped to 1..n-1 for n >= 2) form the holdout.
 * Only digests and counts are returned; raw holdout task ids are not exposed.
 */
export function splitSyntheticWorkload(input) {
  requireObject(input, 'experiment/invalid-split', 'split input');
  const experimentId = requireString(input.experimentId, 'experiment/invalid-id', 'experimentId');
  const holdoutFraction = input.holdoutFraction === undefined ? 0.5 : input.holdoutFraction;
  if (typeof holdoutFraction !== 'number' || !Number.isFinite(holdoutFraction) || holdoutFraction <= 0 || holdoutFraction >= 1) {
    fail('experiment/invalid-holdout-fraction', 'holdoutFraction must be strictly between 0 and 1');
  }
  const tasks = normalizeExperimentTasks(input.tasks);
  const strataMap = new Map();
  for (const task of tasks) {
    const key = JSON.stringify([task.taskType, task.difficultyBucket]);
    if (!strataMap.has(key)) {
      strataMap.set(key, {
        taskType: task.taskType,
        difficultyBucket: task.difficultyBucket,
        entries: [],
      });
    }
    strataMap.get(key).entries.push({
      digest: experimentTaskDigest(experimentId, task.taskId),
    });
  }
  const strata = [];
  const trainDigests = [];
  const holdoutDigests = [];
  const keys = [...strataMap.keys()].sort(cmpStrings);
  for (const key of keys) {
    const stratum = strataMap.get(key);
    const entries = [...stratum.entries].sort((a, b) => cmpStrings(a.digest, b.digest));
    const count = entries.length;
    const holdoutCount = count <= 1
      ? 0
      : Math.min(count - 1, Math.max(1, Math.round(count * holdoutFraction)));
    for (let index = 0; index < entries.length; index += 1) {
      if (index < holdoutCount) holdoutDigests.push(entries[index].digest);
      else trainDigests.push(entries[index].digest);
    }
    strata.push({
      taskType: stratum.taskType,
      difficultyBucket: stratum.difficultyBucket,
      taskCount: count,
      trainCount: count - holdoutCount,
      holdoutCount,
    });
  }
  trainDigests.sort(cmpStrings);
  holdoutDigests.sort(cmpStrings);
  const digest = sha256Hex(canonicalJson({
    algorithm: WORKLOAD_SPLIT_ALGORITHM,
    experimentId,
    trainDigests,
    holdoutDigests,
  }));
  return deepFreeze({
    algorithm: WORKLOAD_SPLIT_ALGORITHM,
    experimentId,
    holdoutFraction,
    strata,
    taskCount: tasks.length,
    trainCount: trainDigests.length,
    holdoutCount: holdoutDigests.length,
    trainDigests,
    holdoutDigests,
    digest,
  });
}

function normalizeArm(input, role) {
  if (typeof input === 'string') {
    const arm = requireString(input, 'experiment/invalid-arm', `${role} arm`);
    return { arm, label: arm };
  }
  requireObject(input, 'experiment/invalid-arm', `${role} arm`);
  const arm = requireString(input.arm, 'experiment/invalid-arm', `${role}.arm`);
  const label = input.label === undefined ? arm : requireString(input.label, 'experiment/invalid-arm', `${role}.label`);
  return { arm, label };
}

function assertExperiment(experiment) {
  if (
    !isPlainObject(experiment) ||
    experiment.schema !== EXPERIMENT_SCHEMA ||
    experiment.version !== ADAPTIVE_ROUTING_VERSION ||
    !Array.isArray(experiment.history) ||
    !isPlainObject(experiment.split) ||
    !Array.isArray(experiment.split.strata) ||
    !Array.isArray(experiment.split.trainDigests) ||
    !Array.isArray(experiment.split.holdoutDigests) ||
    !isPlainObject(experiment.baseline) ||
    !isPlainObject(experiment.candidate) ||
    !isPlainObject(experiment.policy)
  ) {
    fail('experiment/invalid-experiment', 'experiment must be created by createRoutingExperiment()');
  }
}

/**
 * Create an observation-mode experiment over a synthetic workload. The
 * experiment is immutable state: evaluation never writes to it and never
 * switches the active arm.
 */
export function createRoutingExperiment(input) {
  requireObject(input, 'experiment/invalid-input', 'createRoutingExperiment input');
  const experimentId = requireString(input.experimentId, 'experiment/invalid-id', 'experimentId');
  const createdAtMs = scorecardTimeMs(input.createdAt, 'createdAt');
  if (input.mode !== undefined && input.mode !== 'observation') {
    fail('experiment/observation-mode-only', 'experiments support observation mode only; automatic switching is not available');
  }
  const baseline = normalizeArm(input.baseline, 'baseline');
  const candidate = normalizeArm(input.candidate, 'candidate');
  if (baseline.arm === candidate.arm) {
    fail('experiment/arms-must-differ', 'baseline.arm and candidate.arm must differ');
  }
  const policy = normalizeScorecardPolicy(input.policy);
  const split = splitSyntheticWorkload({
    experimentId,
    tasks: input.workload,
    holdoutFraction: input.holdoutFraction,
  });
  if (split.holdoutCount < 1) {
    fail('experiment/holdout-required', 'workload must produce at least one holdout task');
  }
  const name = input.name === undefined ? experimentId : requireString(input.name, 'experiment/invalid-input', 'name');
  const createdAt = scorecardIso(createdAtMs);
  return deepFreeze({
    schema: EXPERIMENT_SCHEMA,
    version: ADAPTIVE_ROUTING_VERSION,
    experimentId,
    name,
    createdAt,
    mode: 'observation',
    baseline,
    candidate,
    policy,
    split,
    status: 'observation',
    activeArm: baseline.arm,
    override: null,
    history: [{ seq: 1, type: 'created', at: createdAt, explicit: false }],
  });
}

function appendHistory(experiment, entry) {
  const last = experiment.history[experiment.history.length - 1];
  const lastMs = scorecardTimeMs(last.at, 'history.at');
  const entryMs = scorecardTimeMs(entry.at, 'at');
  if (entryMs < lastMs) {
    fail('experiment/non-monotonic-time', 'experiment action time must not precede the previous history entry');
  }
  return [
    ...experiment.history,
    { ...entry, seq: experiment.history.length + 1, at: scorecardIso(entryMs) },
  ];
}

function orderedUniqueBlockers(blockers) {
  const set = new Set(blockers);
  const ordered = BLOCKER_ORDER.filter((code) => set.has(code));
  for (const code of [...set].sort(cmpStrings)) {
    if (!ordered.includes(code)) ordered.push(code);
  }
  return ordered;
}

/**
 * Evaluate a routing experiment on its held-out synthetic tasks only. Returns
 * a recommendation; NEVER applies it (`applied: false`, `autoSwitch: false`)
 * and never mutates the experiment or ledger.
 */
export function evaluateRoutingExperiment(input) {
  requireObject(input, 'experiment/invalid-evaluation', 'evaluation input');
  const experiment = input.experiment;
  assertExperiment(experiment);
  if (experiment.mode !== 'observation') {
    fail('experiment/observation-mode-only', 'only observation-mode experiments can be evaluated');
  }
  const ledger = input.ledger;
  assertLedger(ledger);
  const nowMs = requireClock(input.now, 'now');
  const createdMs = scorecardTimeMs(experiment.createdAt, 'createdAt');
  if (nowMs < createdMs) {
    fail('experiment/clock-before-created', 'now must not precede the experiment createdAt time');
  }
  let lastHistoryMs = createdMs;
  for (const entry of experiment.history) {
    const entryMs = scorecardTimeMs(entry.at, 'history.at');
    if (entryMs > lastHistoryMs) lastHistoryMs = entryMs;
  }
  if (nowMs < lastHistoryMs) {
    fail('experiment/clock-before-history', 'now must not precede the latest recorded experiment action');
  }
  const policy = normalizeScorecardPolicy(experiment.policy);
  const holdoutSet = new Set(experiment.split.holdoutDigests);
  const trainSet = new Set(experiment.split.trainDigests);
  const strataBuckets = new Map();
  for (const stratum of experiment.split.strata) {
    const key = JSON.stringify([stratum.taskType, stratum.difficultyBucket]);
    strataBuckets.set(key, {
      taskType: stratum.taskType,
      difficultyBucket: stratum.difficultyBucket,
      all: [],
      baseline: [],
      candidate: [],
      otherArms: 0,
    });
  }
  let holdoutAttempts = 0;
  let ignoredTrainAttempts = 0;
  let ignoredOtherAttempts = 0;
  for (const attempt of Object.values(ledger.attempts)) {
    const digest = experimentTaskDigest(experiment.experimentId, attempt.taskId);
    if (holdoutSet.has(digest)) {
      const key = JSON.stringify([attempt.taskType, attempt.difficultyBucket]);
      const bucket = strataBuckets.get(key);
      if (!bucket) {
        ignoredOtherAttempts += 1;
        continue;
      }
      holdoutAttempts += 1;
      bucket.all.push(attempt);
      if (attempt.policyArm === experiment.baseline.arm) bucket.baseline.push(attempt);
      else if (attempt.policyArm === experiment.candidate.arm) bucket.candidate.push(attempt);
      else bucket.otherArms += 1;
    } else if (trainSet.has(digest)) {
      ignoredTrainAttempts += 1;
    } else {
      ignoredOtherAttempts += 1;
    }
  }

  const strata = [];
  for (const bucket of strataBuckets.values()) {
    const baseline = summarizeAttempts(bucket.baseline, policy, input.now, {
      minSamples: policy.minHoldoutSamples,
    });
    const candidate = summarizeAttempts(bucket.candidate, policy, input.now, {
      minSamples: policy.minHoldoutSamples,
    });
    let comparison = 'overlapping';
    if (candidate.completedAttempts > 0 && baseline.completedAttempts > 0) {
      if (candidate.confidence.lower > baseline.confidence.upper) comparison = 'candidate_confidently_better';
      else if (baseline.confidence.lower > candidate.confidence.upper) comparison = 'baseline_confidently_better';
    }
    const candidateCost = candidate.cost.costPerVerifiedOutcomeMinor;
    const baselineCost = baseline.cost.costPerVerifiedOutcomeMinor;
    const blockers = [];
    if (
      candidate.completedAttempts < policy.minHoldoutSamples ||
      baseline.completedAttempts < policy.minHoldoutSamples
    ) {
      blockers.push('insufficient_holdout_samples');
    }
    if (candidate.completedAttempts === 0 || baseline.completedAttempts === 0) {
      blockers.push('missing_holdout_outcomes');
    }
    if (candidate.freshness.stale || baseline.freshness.stale) blockers.push('stale_evidence');
    if (candidate.pendingAttempts > 0 || baseline.pendingAttempts > 0) blockers.push('pending_outcomes');
    if (policy.requireCompleteOutcomes) {
      if (candidate.latency.missing > 0 || baseline.latency.missing > 0) blockers.push('missing_latency');
      if (candidate.userAcceptance.unknown > 0 || baseline.userAcceptance.unknown > 0) {
        blockers.push('missing_user_acceptance');
      }
    }
    if (candidate.completedAttempts > 0 && candidate.confidence.lower < policy.minQuality) {
      blockers.push('candidate_below_min_quality');
    }
    if (comparison !== 'candidate_confidently_better') blockers.push('not_confidently_better');
    if (
      candidate.regressions.total > policy.maxRegressions ||
      candidate.regressions.total > baseline.regressions.total
    ) {
      blockers.push('candidate_regression');
    }
    if (candidateCost === null || candidate.cost.unpricedAttempts > 0) blockers.push('candidate_cost_unknown');
    if (baselineCost === null || baseline.cost.unpricedAttempts > 0) blockers.push('baseline_cost_unknown');
    if (
      candidateCost !== null && baselineCost !== null &&
      candidateCost > baselineCost * policy.maxCostRatio + 1e-9
    ) {
      blockers.push('candidate_cost_worse');
    }
    const regressionSignals = [];
    if (candidate.regressions.total > policy.maxRegressions) regressionSignals.push('regressions_exceed_limit');
    if (candidate.regressions.total > baseline.regressions.total) regressionSignals.push('regressions_above_baseline');
    if (comparison === 'baseline_confidently_better') regressionSignals.push('acceptance_below_baseline');
    if (
      candidateCost !== null && baselineCost !== null &&
      candidateCost > baselineCost * policy.maxCostRatio + 1e-9
    ) {
      regressionSignals.push('cost_above_baseline');
    }
    if (
      candidate.completedAttempts >= policy.minHoldoutSamples &&
      !candidate.freshness.stale &&
      candidate.confidence.lower < policy.minQuality
    ) {
      regressionSignals.push('quality_below_floor');
    }
    const orderedBlockers = orderedUniqueBlockers(blockers);
    strata.push({
      taskType: bucket.taskType,
      difficultyBucket: bucket.difficultyBucket,
      baseline,
      candidate,
      comparison,
      regressionSignals,
      readyForPromotion: orderedBlockers.length === 0,
      promotionBlockers: orderedBlockers,
      otherArms: bucket.otherArms,
    });
  }
  const regressionDetected = strata.some((stratum) => stratum.regressionSignals.length > 0);
  const evidenceReadyForPromotion = strata.length > 0 && strata.every((stratum) => stratum.readyForPromotion);
  const blockers = orderedUniqueBlockers(strata.flatMap((stratum) => stratum.promotionBlockers));
  const overrideActive = experiment.override !== null;
  const activeCandidate = experiment.status === 'promoted' || overrideActive;

  let recommendation;
  let recommendationReason;
  if (experiment.status === 'rolled_back') {
    recommendation = 'none';
    recommendationReason = 'Experiment is rolled back; the baseline policy is active.';
  } else if (activeCandidate && regressionDetected) {
    recommendation = 'rollback';
    recommendationReason = 'Active candidate shows a regression in held-out evidence; explicit owner rollback is recommended.';
  } else if (experiment.status === 'promoted') {
    recommendation = 'keep_promoted';
    recommendationReason = 'Promoted candidate remains active; no regression is detected in held-out evidence.';
  } else if (evidenceReadyForPromotion) {
    recommendation = 'promote_candidate';
    recommendationReason = 'All homogeneous strata show a confident, fresh, cost-acceptable improvement with sufficient samples.';
  } else {
    const keepBaseline = strata.some((stratum) =>
      stratum.promotionBlockers.includes('candidate_regression') ||
      stratum.promotionBlockers.includes('candidate_cost_worse') ||
      stratum.promotionBlockers.includes('candidate_below_min_quality') ||
      stratum.comparison === 'baseline_confidently_better');
    recommendation = keepBaseline ? 'keep_baseline' : 'collect_more_data';
    recommendationReason = keepBaseline
      ? 'Held-out evidence favors keeping the existing baseline policy.'
      : 'Insufficient, stale, missing or inconclusive holdout evidence; collect more verified outcomes before changing policy.';
  }
  let recommendedArm = null;
  if (recommendation === 'promote_candidate' || recommendation === 'keep_promoted') {
    recommendedArm = experiment.candidate.arm;
  } else if (recommendation === 'keep_baseline' || recommendation === 'rollback') {
    recommendedArm = experiment.baseline.arm;
  }
  const summary = {
    strata: strata.length,
    readyStrata: strata.filter((stratum) => stratum.readyForPromotion).length,
    insufficientStrata: strata.filter((stratum) =>
      stratum.promotionBlockers.includes('insufficient_holdout_samples')).length,
    candidateWins: strata.filter((stratum) => stratum.comparison === 'candidate_confidently_better').length,
    baselineWins: strata.filter((stratum) => stratum.comparison === 'baseline_confidently_better').length,
    inconclusive: strata.filter((stratum) => stratum.comparison === 'overlapping').length,
    candidateRegressions: strata.reduce((sum, stratum) => sum + stratum.candidate.regressions.total, 0),
    baselineRegressions: strata.reduce((sum, stratum) => sum + stratum.baseline.regressions.total, 0),
    regressionDetected,
  };
  const explanation = [
    `Experiment "${experiment.experimentId}" (${experiment.mode}) recommendation: ${recommendation}.`,
    `Active arm: ${experiment.activeArm}; recommended arm: ${recommendedArm ?? 'none'}; applied: false; autoSwitch: false.`,
    `${summary.strata} homogeneous holdout strata, ${summary.readyStrata} ready; candidate wins ${summary.candidateWins}, baseline wins ${summary.baselineWins}, inconclusive ${summary.inconclusive}.`,
  ].join(' ');
  return deepFreeze({
    schema: EXPERIMENT_EVALUATION_SCHEMA,
    version: ADAPTIVE_ROUTING_VERSION,
    experimentId: experiment.experimentId,
    evaluatedAt: scorecardIso(nowMs),
    mode: 'observation',
    applied: false,
    autoSwitch: false,
    status: experiment.status,
    activeArm: experiment.activeArm,
    overrideActive,
    recommendation,
    recommendedArm,
    recommendationReason,
    regressionDetected,
    evidenceReadyForPromotion,
    blockers,
    coverage: {
      holdoutTasks: experiment.split.holdoutCount,
      holdoutAttempts,
      baselineAttempts: strata.reduce((sum, stratum) => sum + stratum.baseline.attempts, 0),
      candidateAttempts: strata.reduce((sum, stratum) => sum + stratum.candidate.attempts, 0),
      otherArmAttempts: strata.reduce((sum, stratum) => sum + stratum.otherArms, 0),
      ignoredTrainAttempts,
      ignoredOtherAttempts,
    },
    summary,
    strata,
    explanation,
  });
}

function requireExplicitActorReason(input, action) {
  if (input.explicit !== true) {
    fail(`experiment/explicit-${action}-required`, `${action} requires explicit: true from the owner`);
  }
  const actor = requireString(input.actor, 'experiment/actor-required', 'actor');
  const reason = requireString(input.reason, 'experiment/reason-required', 'reason');
  return { actor, reason };
}

/**
 * Explicitly promote the candidate to the active arm. Requires evidence that
 * `evaluateRoutingExperiment` at the same `now` recommends `promote_candidate`.
 */
export function promoteExperiment(input) {
  requireObject(input, 'experiment/invalid-action', 'promote input');
  const experiment = input.experiment;
  assertExperiment(experiment);
  const { actor, reason } = requireExplicitActorReason(input, 'promotion');
  if (experiment.status === 'promoted') fail('experiment/already-promoted', 'experiment is already promoted');
  if (experiment.status === 'rolled_back') fail('experiment/already-rolled-back', 'experiment is rolled back');
  const nowMs = requireClock(input.now, 'now');
  const evaluation = evaluateRoutingExperiment({
    experiment,
    ledger: input.ledger,
    now: input.now,
  });
  if (evaluation.recommendation !== 'promote_candidate') {
    fail('experiment/promotion-blocked', 'promotion is blocked by the current held-out evaluation', {
      recommendation: evaluation.recommendation,
      blockers: evaluation.blockers,
      applied: false,
    });
  }
  const at = scorecardIso(nowMs);
  const history = appendHistory(experiment, {
    type: 'promoted',
    at,
    actor,
    reason,
    explicit: true,
    detail: {
      recommendation: evaluation.recommendation,
      evaluatedAt: evaluation.evaluatedAt,
      readyStrata: evaluation.summary.readyStrata,
    },
  });
  return deepFreeze({
    ...experiment,
    status: 'promoted',
    activeArm: experiment.candidate.arm,
    override: null,
    promotedAt: at,
    history,
  });
}

/**
 * Explicit rollback to the baseline arm. Allowed from a promoted state or an
 * active manual override. Records whether the evaluation detected a
 * regression (`trigger: "regression"`) or this was a pure owner choice.
 */
export function rollbackExperiment(input) {
  requireObject(input, 'experiment/invalid-action', 'rollback input');
  const experiment = input.experiment;
  assertExperiment(experiment);
  const { actor, reason } = requireExplicitActorReason(input, 'rollback');
  if (experiment.status === 'rolled_back') fail('experiment/already-rolled-back', 'experiment is already rolled back');
  const overrideActive = experiment.override !== null;
  if (experiment.status !== 'promoted' && !overrideActive) {
    fail('experiment/not-active-candidate', 'rollback requires a promoted experiment or an active manual override');
  }
  const nowMs = requireClock(input.now, 'now');
  const evaluation = evaluateRoutingExperiment({
    experiment,
    ledger: input.ledger,
    now: input.now,
  });
  const trigger = evaluation.regressionDetected ? 'regression' : 'manual';
  const at = scorecardIso(nowMs);
  const history = appendHistory(experiment, {
    type: 'rolled_back',
    at,
    actor,
    reason,
    explicit: true,
    detail: {
      trigger,
      recommendation: evaluation.recommendation,
      evaluatedAt: evaluation.evaluatedAt,
    },
  });
  return deepFreeze({
    ...experiment,
    status: 'rolled_back',
    activeArm: experiment.baseline.arm,
    override: null,
    rolledBackAt: at,
    rollbackTrigger: trigger,
    history,
  });
}

/**
 * Explicit owner manual override of the active arm in observation mode. This
 * is the only path that changes `activeArm` without promotion, and it records
 * actor, reason, time and the previous arm in history.
 */
export function manualOverrideExperiment(input) {
  requireObject(input, 'experiment/invalid-action', 'override input');
  const experiment = input.experiment;
  assertExperiment(experiment);
  const { actor, reason } = requireExplicitActorReason(input, 'override');
  if (experiment.status === 'promoted') {
    fail('experiment/cannot-override-promoted', 'a promoted experiment must be rolled back, not overridden');
  }
  if (experiment.status === 'rolled_back') fail('experiment/already-rolled-back', 'experiment is already rolled back');
  const arm = requireString(input.arm, 'experiment/invalid-arm', 'arm');
  if (arm !== experiment.baseline.arm && arm !== experiment.candidate.arm) {
    fail('experiment/invalid-arm', 'arm must equal the baseline or candidate arm');
  }
  const atMs = scorecardTimeMs(input.at, 'at');
  const at = scorecardIso(atMs);
  const isNoChange = arm === experiment.activeArm &&
    ((arm === experiment.baseline.arm && experiment.override === null) ||
     (arm === experiment.candidate.arm && experiment.override !== null));
  if (isNoChange) fail('experiment/override-no-change', 'manual override does not change the active arm');
  const override = arm === experiment.baseline.arm
    ? null
    : { arm, actor, reason, at };
  const history = appendHistory(experiment, {
    type: arm === experiment.baseline.arm ? 'override_cleared' : 'manual_override',
    at,
    actor,
    reason,
    explicit: true,
    detail: { previousArm: experiment.activeArm, arm },
  });
  return deepFreeze({
    ...experiment,
    activeArm: arm,
    override,
    history,
  });
}

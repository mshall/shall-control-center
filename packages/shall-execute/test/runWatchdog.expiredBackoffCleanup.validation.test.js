// SW-463 / P1-04 / R05 — independent validation of the SW-459 fix
// (W456-F1): an expired retry schedule must be cleared only on the terminal
// retry-exhausted, safe_reassignment-blocked escalation.
//
// VALIDATION ONLY: no product source was edited. These fixtures were authored
// from the reducer and the SW-459 report/commit diff, not copied from the
// SW-459 regression file. They use their own run id, policy shape, observation
// sequence and provider names. All observations are synthetic and
// deterministic; no clock, timer, provider, worker, network or other I/O.
//
// Evidence: reports/evidence/v7-watchdog-expired-backoff-cleanup-validation-2026-12-23.json
// Report: docs/implementation/workstreams/v7-watchdog-expired-backoff-cleanup-validation.md

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  applyWatchdogObservation,
  createWatchdogState,
  serializeWatchdogDecision,
  serializeWatchdogState,
} from '../src/runWatchdog.js';

const T0 = 1_700_000_000;
const RUN_ID = 'w463-independent-expired-backoff-validation';
const PRIMARY = 'provider-alpha';
const SECONDARY = 'provider-beta';

// baseBackoffMs 1500 with factor 2 => attempt 1 delay 1500, attempt 2 delay 3000.
// repeatedFailureThreshold 2 keeps the ladder short; the long heartbeat and
// no-progress timeouts keep repeated_failure the only adverse condition.
const POLICY = Object.freeze({
  heartbeatTimeoutMs: 600_000,
  noProgressTimeoutMs: 600_000,
  baseBackoffMs: 1_500,
  backoffFactor: 2,
  maxBackoffMs: 60_000,
  maxRetriesPerRun: 2,
  globalRetryBudget: 2,
  maxReassignments: 1,
  repeatedFailureThreshold: 2,
  providerFailureThreshold: 50,
  providerCooldownMs: 60_000,
  runFailureThreshold: 50,
  runCooldownMs: 120_000,
  tokenCap: 1_000,
});

const TRANSIENT = Object.freeze({
  signature: 'validation-rate-limited',
  kind: 'rate_limited',
  retryable: true,
  handoffRecommended: false,
});

function stateWith(overrides = {}) {
  return createWatchdogState({ ...POLICY, ...overrides });
}

function observe(state, seq, at, extra = {}) {
  return applyWatchdogObservation(state, {
    seq,
    at,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: at,
    progressTokens: 0,
    ...extra,
  });
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/**
 * Drive the first retry: failure at T0+10 -> continue (healthy), failure at
 * T0+20 -> repeated_failure -> retry attempt 1, delay 1500, nextRetryAt T0+1520,
 * retriesUsed 1, shared budget {2,1,1}. Returns the seq-2 result.
 */
function firstRetry(policyOverrides = {}) {
  const initial = stateWith(policyOverrides);
  const first = observe(initial, 1, T0 + 10, { failure: TRANSIENT });
  assert.equal(first.decision.condition, 'healthy', 'fixture: first transient failure is below the 2-failure threshold');
  assert.equal(first.decision.action, 'continue');

  const second = observe(first.state, 2, T0 + 20, { failure: TRANSIENT });
  assert.equal(second.decision.condition, 'repeated_failure');
  assert.equal(second.decision.action, 'retry');
  assert.equal(second.decision.reason, 'backoff_scheduled');
  assert.deepEqual(second.decision.backoff, {
    attempt: 1,
    delayMs: 1_500,
    nextRetryAt: T0 + 1_520,
    remainingMs: 1_500,
  });
  assert.deepEqual(second.state.runs[RUN_ID].backoff, {
    attempt: 1,
    delayMs: 1_500,
    scheduledAt: T0 + 20,
    nextRetryAt: T0 + 1_520,
  });
  assert.equal(second.state.runs[RUN_ID].retriesUsed, 1);
  const budgetLimit = policyOverrides.globalRetryBudget ?? POLICY.globalRetryBudget;
  assert.deepEqual(second.state.retryBudget, { limit: budgetLimit, used: 1, remaining: budgetLimit - 1 });
  return second;
}

/**
 * Drive attempt 2 at the first schedule's exact expiry (T0+1520): retry
 * attempt 2, delay 3000, nextRetryAt T0+4520, retriesUsed 2, budget {2,2,0}.
 * Returns the seq-3 result.
 */
function secondRetry() {
  const pending = firstRetry();
  const second = observe(pending.state, 3, T0 + 1_520, { failure: TRANSIENT });
  assert.equal(second.decision.condition, 'repeated_failure');
  assert.equal(second.decision.action, 'retry');
  assert.equal(second.decision.reason, 'backoff_scheduled');
  assert.deepEqual(second.decision.backoff, {
    attempt: 2,
    delayMs: 3_000,
    nextRetryAt: T0 + 4_520,
    remainingMs: 3_000,
  });
  assert.deepEqual(second.state.runs[RUN_ID].backoff, {
    attempt: 2,
    delayMs: 3_000,
    scheduledAt: T0 + 1_520,
    nextRetryAt: T0 + 4_520,
  });
  assert.equal(second.state.runs[RUN_ID].retriesUsed, 2);
  assert.deepEqual(second.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  return second;
}

/** Clone with the expired schedule removed: the no-backoff equivalence baseline. */
function cleanBaseline(state) {
  const clone = structuredClone(state);
  clone.runs[RUN_ID].backoff = null;
  return clone;
}

/**
 * The SW-459 semantics: an escalation whose backoff was expired must equal the
 * same observation applied to an otherwise identical state already without
 * truthy backoff. Decision, state and events must all match byte-for-byte.
 */
function assertCleanBaselineEquivalence(prior, observation, result) {
  const baseline = applyWatchdogObservation(cleanBaseline(prior), observation);
  assert.equal(
    serializeWatchdogDecision(result.decision),
    serializeWatchdogDecision(baseline.decision),
    'decision must equal the no-backoff baseline',
  );
  assert.equal(
    serializeWatchdogState(result.state),
    serializeWatchdogState(baseline.state),
    'state must equal the no-backoff baseline after the cleanup',
  );
  assert.deepEqual(result.events, baseline.events, 'events must equal the no-backoff baseline');
}

/**
 * Detector for W456-F1's terminal invariants. On the fixed result it must
 * return []; a broken caller that re-attaches the prior expired schedule is
 * reported as 'run_backoff_not_cleared'.
 */
function expiredBackoffViolations(before, result) {
  const pre = before.runs[RUN_ID];
  const post = result.state.runs[RUN_ID];
  const violations = [];
  if (result.decision.action !== 'escalate') violations.push('not_escalated');
  if (result.decision.backoff !== null) violations.push('decision_backoff_not_null');
  if (post.backoff !== null) violations.push('run_backoff_not_cleared');
  if (pre.backoff !== null && pre.backoff.nextRetryAt > result.decision.at) violations.push('fixture_schedule_not_expired');
  if (post.retriesUsed !== pre.retriesUsed) violations.push('retries_used_changed');
  if (post.reassignmentsUsed !== pre.reassignmentsUsed) violations.push('reassignments_changed');
  if (post.provider !== pre.provider) violations.push('provider_changed');
  if (post.ownershipEpoch !== pre.ownershipEpoch) violations.push('ownership_epoch_changed');
  if (JSON.stringify(result.state.retryBudget) !== JSON.stringify(before.retryBudget)) violations.push('retry_budget_changed');
  if (JSON.stringify(result.decision.diagnostics.retryBudget) !== JSON.stringify(before.retryBudget)) {
    violations.push('decision_retry_budget_changed');
  }
  return violations;
}

/**
 * Detector for the still-waiting path: a future schedule must stay on the run
 * exactly as it was, and the decision must advertise it. A broken caller that
 * over-eagerly nulls it is reported as 'future_backoff_changed'.
 */
function futureBackoffViolations(before, result) {
  const pre = before.runs[RUN_ID];
  const post = result.state.runs[RUN_ID];
  const violations = [];
  if (result.decision.action !== 'wait') violations.push('not_waiting');
  if (result.decision.reason !== 'backoff_pending') violations.push('reason_not_backoff_pending');
  if (result.decision.backoff === null || result.decision.backoff === undefined) violations.push('decision_backoff_missing');
  if (JSON.stringify(post.backoff) !== JSON.stringify(pre.backoff)) violations.push('future_backoff_changed');
  if (post.retriesUsed !== pre.retriesUsed) violations.push('retries_used_changed');
  if (post.reassignmentsUsed !== pre.reassignmentsUsed) violations.push('reassignments_changed');
  if (JSON.stringify(result.state.retryBudget) !== JSON.stringify(before.retryBudget)) violations.push('retry_budget_changed');
  return violations;
}

/** Broken caller double: run the reducer, then re-apply the stale prior schedule. */
function brokenCallerReattachesPriorBackoff(before, observation) {
  const result = applyWatchdogObservation(before, observation);
  return {
    ...result,
    state: {
      ...result.state,
      runs: {
        ...result.state.runs,
        [RUN_ID]: {
          ...result.state.runs[RUN_ID],
          backoff: structuredClone(before.runs[RUN_ID].backoff),
        },
      },
    },
  };
}

/** Broken caller double: run the reducer, then wrongly drop a future schedule. */
function brokenCallerClearsFutureBackoff(before, observation) {
  const result = applyWatchdogObservation(before, observation);
  return {
    ...result,
    state: {
      ...result.state,
      runs: {
        ...result.state.runs,
        [RUN_ID]: { ...result.state.runs[RUN_ID], backoff: null },
      },
    },
  };
}

test('W463-C1 retry-exhausted blocked escalation at the exact expiry boundary clears only run.backoff: action, reason, guidance, counters, budget and events equal the no-backoff baseline', () => {
  const exhausted = secondRetry();
  const prior = exhausted.state;
  assert.equal(prior.runs[RUN_ID].backoff.nextRetryAt, T0 + 4_520, 'fixture schedule expires exactly at the escalation observation');
  assert.deepEqual(prior.retryBudget, { limit: 2, used: 2, remaining: 0 });

  const observation = deepFreeze({
    seq: 4,
    at: T0 + 4_520,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: T0 + 4_520,
    progressTokens: 0,
    failure: TRANSIENT,
  });

  const result = observe(prior, 4, T0 + 4_520, { failure: TRANSIENT });
  assert.deepEqual(expiredBackoffViolations(prior, result), []);

  // Action, reason, severity, condition, guidance, blocked reasons and the
  // shared budget/retry state cannot depend on whether the expired schedule
  // happened to be present.
  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'checkpoint_missing');
  assert.equal(result.decision.severity, 'critical');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.reassign.allowed, false);
  assert.deepEqual(result.decision.reassign.blockedReasons, [
    'checkpoint_missing',
    'global_retry_budget_exhausted',
    'alternate_provider_required',
  ]);
  assert.deepEqual(result.decision.diagnostics.blockedReasons, [
    'checkpoint_missing',
    'global_retry_budget_exhausted',
    'alternate_provider_required',
  ]);
  assert.deepEqual(result.decision.diagnostics.guidance, [
    'capture_checkpoint_before_reassignment',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);
  assert.deepEqual(result.decision.diagnostics.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.equal(result.decision.diagnostics.evidence.retriesUsed, 2);
  assert.equal(result.decision.diagnostics.evidence.reassignmentsUsed, 0);
  assert.equal(result.decision.diagnostics.evidence.ownershipEpoch, 1);

  const run = result.state.runs[RUN_ID];
  assert.equal(run.backoff, null);
  assert.equal(run.lastDecision.backoff, null);
  assert.equal(run.lastAction, 'escalate');
  assert.equal(run.lastCondition, 'repeated_failure');
  assert.equal(run.retriesUsed, 2);
  assert.equal(run.reassignmentsUsed, 0);
  assert.equal(run.provider, PRIMARY);
  assert.equal(run.ownershipEpoch, 1);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_waiting'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
  assert.deepEqual(result.events.map((event) => event.type), ['watchdog.escalated']);
  assert.deepEqual(result.events[0].data.blockedReasons, [
    'checkpoint_missing',
    'global_retry_budget_exhausted',
    'alternate_provider_required',
  ]);

  assertCleanBaselineEquivalence(prior, observation, result);
});

test('W463-C2a maxRetriesPerRun alone denies retry (shared budget left): expired backoff is cleared, the unused budget and retry counter are untouched', () => {
  const pending = firstRetry({ maxRetriesPerRun: 1, globalRetryBudget: 4 });
  assert.equal(pending.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(pending.state.retryBudget, { limit: 4, used: 1, remaining: 3 });

  const before = pending.state;
  const observation = deepFreeze({
    seq: 3,
    at: T0 + 2_000,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: T0 + 2_000,
    progressTokens: 0,
    failure: TRANSIENT,
  });
  const result = observe(before, 3, T0 + 2_000, { failure: TRANSIENT });

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'checkpoint_missing');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.decision.reassign.allowed, false);
  assert.deepEqual(result.decision.reassign.blockedReasons, ['checkpoint_missing', 'alternate_provider_required']);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 1);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.equal(result.state.runs[RUN_ID].ownershipEpoch, 1);
  assert.deepEqual(result.state.retryBudget, { limit: 4, used: 1, remaining: 3 });
  assert.deepEqual(result.decision.diagnostics.retryBudget, { limit: 4, used: 1, remaining: 3 });
  assert.deepEqual(expiredBackoffViolations(before, result), []);
  assert.deepEqual(result.events.map((event) => event.type), ['watchdog.escalated']);
  assertCleanBaselineEquivalence(before, observation, result);
});

test('W463-C2b global shared budget alone denies retry (per-run retries left): expired backoff is cleared, retriesUsed stays 1 and budget stays exhausted', () => {
  const pending = firstRetry({ maxRetriesPerRun: 5, globalRetryBudget: 1 });
  assert.equal(pending.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(pending.state.retryBudget, { limit: 1, used: 1, remaining: 0 });

  const before = pending.state;
  const observation = deepFreeze({
    seq: 3,
    at: T0 + 2_000,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: T0 + 2_000,
    progressTokens: 0,
    failure: TRANSIENT,
  });
  const result = observe(before, 3, T0 + 2_000, { failure: TRANSIENT });

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'checkpoint_missing');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.decision.reassign.allowed, false);
  assert.deepEqual(result.decision.reassign.blockedReasons, [
    'checkpoint_missing',
    'global_retry_budget_exhausted',
    'alternate_provider_required',
  ]);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 1);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.deepEqual(result.state.retryBudget, { limit: 1, used: 1, remaining: 0 });
  assert.deepEqual(expiredBackoffViolations(before, result), []);
  assert.deepEqual(result.events.map((event) => event.type), ['watchdog.escalated']);
  assertCleanBaselineEquivalence(before, observation, result);
});

test('W463-C2c an open run circuit denies retry: the expired backoff is cleared, retries/budget are unchanged and run_circuit_open stays the reason', () => {
  const pending = firstRetry({ runFailureThreshold: 3, providerFailureThreshold: 20 });
  assert.equal(pending.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(pending.state.retryBudget, { limit: 2, used: 1, remaining: 1 });

  const before = pending.state;
  const observation = deepFreeze({
    seq: 3,
    at: T0 + 2_000,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: T0 + 2_000,
    progressTokens: 0,
    failure: TRANSIENT,
  });
  const result = observe(before, 3, T0 + 2_000, { failure: TRANSIENT });

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'run_circuit_open');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.decision.circuits.run.state, 'open');
  assert.equal(result.decision.circuits.provider.state, 'closed');
  assert.equal(result.decision.diagnostics.circuitsBeforeRecovery.run.state, 'open');
  assert.equal(result.decision.reassign.allowed, false);
  assert.deepEqual(result.decision.reassign.blockedReasons, [
    'run_circuit_open',
    'checkpoint_missing',
    'alternate_provider_required',
  ]);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 1);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.equal(result.state.runs[RUN_ID].provider, PRIMARY);
  assert.equal(result.state.runs[RUN_ID].ownershipEpoch, 1);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(expiredBackoffViolations(before, result), []);
  assert.deepEqual(result.events.map((event) => event.type), ['watchdog.circuit_opened', 'watchdog.escalated']);
  assert.equal(result.events[0].data.circuit, 'run');
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
  assertCleanBaselineEquivalence(before, observation, result);
});

test('W463-C2d an open provider circuit denies retry: the expired backoff is cleared, retries/budget are unchanged and the blocked reassignment reason is reported', () => {
  const pending = firstRetry({ providerFailureThreshold: 3, runFailureThreshold: 20 });
  assert.equal(pending.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(pending.state.retryBudget, { limit: 2, used: 1, remaining: 1 });

  const before = pending.state;
  const observation = deepFreeze({
    seq: 3,
    at: T0 + 2_000,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: T0 + 2_000,
    progressTokens: 0,
    failure: TRANSIENT,
  });
  const result = observe(before, 3, T0 + 2_000, { failure: TRANSIENT });

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'checkpoint_missing');
  assert.equal(result.decision.severity, 'critical');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.decision.circuits.provider.state, 'open');
  assert.equal(result.decision.circuits.run.state, 'closed');
  assert.equal(result.decision.diagnostics.circuitsBeforeRecovery.provider.state, 'open');
  assert.equal(result.decision.diagnostics.circuitsBeforeRecovery.run.state, 'closed');
  assert.equal(result.decision.reassign.allowed, false);
  assert.deepEqual(result.decision.reassign.blockedReasons, ['checkpoint_missing', 'alternate_provider_required']);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 1);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.equal(result.state.runs[RUN_ID].provider, PRIMARY);
  assert.equal(result.state.runs[RUN_ID].ownershipEpoch, 1);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(expiredBackoffViolations(before, result), []);
  assert.deepEqual(result.events.map((event) => event.type), ['watchdog.circuit_opened', 'watchdog.escalated']);
  assert.equal(result.events[0].data.circuit, 'provider');
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
  assertCleanBaselineEquivalence(before, observation, result);
});

test('W463-C2e a shared retry-budget unit consumed by another run denies retry for the expired-schedule run: its backoff is cleared, its counters stay put and the other run record is untouched', () => {
  const OTHER_RUN = 'w463-other-run-consuming-shared-budget';
  const OTHER_PROVIDER = 'provider-gamma';
  let state = stateWith({ maxRetriesPerRun: 5, globalRetryBudget: 2 });
  const step = (runId, provider, seq, at, extra = {}) => {
    const result = applyWatchdogObservation(state, {
      seq,
      at,
      runId,
      provider,
      heartbeatAt: at,
      progressTokens: 0,
      ...extra,
    });
    state = result.state;
    return result;
  };

  const b1 = step(RUN_ID, PRIMARY, 1, T0 + 10, { failure: TRANSIENT });
  assert.equal(b1.decision.action, 'continue');
  const b2 = step(RUN_ID, PRIMARY, 2, T0 + 20, { failure: TRANSIENT });
  assert.equal(b2.decision.action, 'retry');
  assert.deepEqual(b2.decision.backoff, {
    attempt: 1,
    delayMs: 1_500,
    nextRetryAt: T0 + 1_520,
    remainingMs: 1_500,
  });
  assert.deepEqual(b2.state.retryBudget, { limit: 2, used: 1, remaining: 1 });

  const a1 = step(OTHER_RUN, OTHER_PROVIDER, 1, T0 + 30, { failure: TRANSIENT });
  assert.equal(a1.decision.action, 'continue');
  const a2 = step(OTHER_RUN, OTHER_PROVIDER, 2, T0 + 40, { failure: TRANSIENT });
  assert.equal(a2.decision.action, 'retry');
  assert.equal(a2.decision.condition, 'repeated_failure');
  assert.deepEqual(a2.decision.backoff, {
    attempt: 1,
    delayMs: 1_500,
    nextRetryAt: T0 + 1_540,
    remainingMs: 1_500,
  });
  assert.deepEqual(a2.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.equal(a2.state.runs[OTHER_RUN].retriesUsed, 1);
  assert.equal(a2.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(a2.state.runs[RUN_ID], b2.state.runs[RUN_ID], 'the other run must not touch this run record');

  const otherRunBefore = structuredClone(a2.state.runs[OTHER_RUN]);
  const otherProviderBefore = structuredClone(a2.state.providers[OTHER_PROVIDER]);

  const b3 = step(RUN_ID, PRIMARY, 3, T0 + 2_000, { failure: TRANSIENT });
  assert.equal(b3.decision.condition, 'repeated_failure');
  assert.equal(b3.decision.action, 'escalate');
  assert.equal(b3.decision.reason, 'checkpoint_missing');
  assert.equal(b3.decision.backoff, null);
  assert.equal(b3.state.runs[RUN_ID].backoff, null);
  assert.equal(b3.state.runs[RUN_ID].retriesUsed, 1);
  assert.equal(b3.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.equal(b3.state.runs[RUN_ID].provider, PRIMARY);
  assert.equal(b3.state.runs[RUN_ID].ownershipEpoch, 1);
  assert.deepEqual(b3.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(b3.decision.diagnostics.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(b3.decision.reassign.blockedReasons, [
    'checkpoint_missing',
    'global_retry_budget_exhausted',
    'alternate_provider_required',
  ]);
  assert.deepEqual(expiredBackoffViolations(a2.state, b3), []);
  assert.deepEqual(b3.events.map((event) => event.type), ['watchdog.escalated']);
  assert.deepEqual(b3.state.runs[OTHER_RUN], otherRunBefore, 'the other run record must survive the cleanup untouched');
  assert.deepEqual(b3.state.providers[OTHER_PROVIDER], otherProviderBefore);
  assert.deepEqual(
    a2.state.runs[RUN_ID].backoff,
    b2.state.runs[RUN_ID].backoff,
    'the other run observations must not clear this run schedule',
  );
});

test('W463-C3 a still-future backoff is preserved while waiting, including when retries are already exhausted: neither another retry nor any budget unit is consumed', () => {
  // Waiting with retry budget still available: attempt 1, nextRetryAt T0+1520.
  const pending = firstRetry();
  const pendingBefore = structuredClone(pending.state);
  const early = observe(pending.state, 3, T0 + 700, { failure: TRANSIENT });
  assert.equal(early.decision.condition, 'repeated_failure');
  assert.equal(early.decision.action, 'wait');
  assert.equal(early.decision.reason, 'backoff_pending');
  assert.equal(early.decision.severity, 'warning');
  assert.deepEqual(early.decision.backoff, {
    attempt: 1,
    delayMs: 1_500,
    nextRetryAt: T0 + 1_520,
    remainingMs: 820,
  });
  assert.deepEqual(early.state.runs[RUN_ID].backoff, pendingBefore.runs[RUN_ID].backoff);
  assert.equal(early.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(early.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(futureBackoffViolations(pending.state, early), []);
  assert.deepEqual(early.events.map((event) => event.type), ['watchdog.retry_waiting']);
  assert.equal(early.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);

  // A second wait inside the same window still leaves the same schedule alone.
  const late = observe(early.state, 4, T0 + 1_500, { failure: TRANSIENT });
  assert.equal(late.decision.action, 'wait');
  assert.equal(late.decision.reason, 'backoff_pending');
  assert.deepEqual(late.decision.backoff, {
    attempt: 1,
    delayMs: 1_500,
    nextRetryAt: T0 + 1_520,
    remainingMs: 20,
  });
  assert.deepEqual(late.state.runs[RUN_ID].backoff, pendingBefore.runs[RUN_ID].backoff);
  assert.equal(late.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(late.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(futureBackoffViolations(early.state, late), []);
  assert.deepEqual(late.events, [], 'a consecutive wait is not a new transition and must not emit again');

  // Retries and shared budget are BOTH already exhausted at attempt 2
  // (nextRetryAt T0+4520). One millisecond before expiry the wait branch must
  // still win: the schedule is not yet expired and must not be cleared.
  const exhausted = secondRetry().state;
  const exhaustedBefore = structuredClone(exhausted);
  const lastMoment = observe(exhausted, 4, T0 + 4_519, { failure: TRANSIENT });
  assert.equal(lastMoment.decision.condition, 'repeated_failure');
  assert.equal(lastMoment.decision.action, 'wait');
  assert.equal(lastMoment.decision.reason, 'backoff_pending');
  assert.deepEqual(lastMoment.decision.backoff, {
    attempt: 2,
    delayMs: 3_000,
    nextRetryAt: T0 + 4_520,
    remainingMs: 1,
  });
  assert.deepEqual(lastMoment.state.runs[RUN_ID].backoff, exhaustedBefore.runs[RUN_ID].backoff);
  assert.equal(lastMoment.state.runs[RUN_ID].retriesUsed, 2);
  assert.deepEqual(lastMoment.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(futureBackoffViolations(exhausted, lastMoment), []);
  assert.equal(lastMoment.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(lastMoment.events.some((event) => event.type === 'watchdog.escalated'), false);
});

test('W463-C4 a retry-eligible expiry (at the exact nextRetryAt boundary) still schedules the next attempt and replaces the expired backoff instead of clearing it', () => {
  const pending = firstRetry();
  const before = pending.state;
  assert.equal(before.runs[RUN_ID].backoff.nextRetryAt, T0 + 1_520);

  const result = observe(before, 3, T0 + 1_520, { failure: TRANSIENT });

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'retry');
  assert.equal(result.decision.reason, 'backoff_scheduled');
  assert.deepEqual(result.decision.backoff, {
    attempt: 2,
    delayMs: 3_000,
    nextRetryAt: T0 + 4_520,
    remainingMs: 3_000,
  });
  assert.deepEqual(result.state.runs[RUN_ID].backoff, {
    attempt: 2,
    delayMs: 3_000,
    scheduledAt: T0 + 1_520,
    nextRetryAt: T0 + 4_520,
  });
  assert.notEqual(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 2);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(result.state.runs[RUN_ID].lastDecision.backoff, {
    attempt: 2,
    delayMs: 3_000,
    nextRetryAt: T0 + 4_520,
    remainingMs: 3_000,
  });
  assert.deepEqual(result.events.map((event) => event.type), ['watchdog.retry_scheduled']);
  assert.equal(result.events[0].data.attempt, 2);
  assert.equal(result.events[0].data.retryBudgetRemaining, 0);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_waiting'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.escalated'), false);
});

test('W463-C5a safe reassignment still works when maxRetriesPerRun denies retry: reassign/safe_reassignment, provider switch, epoch bump, one budget unit and no stale backoff', () => {
  const pending = firstRetry({ maxRetriesPerRun: 1, globalRetryBudget: 4, maxReassignments: 1 });
  const before = pending.state;
  assert.equal(before.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(before.retryBudget, { limit: 4, used: 1, remaining: 3 });
  assert.notEqual(before.runs[RUN_ID].backoff, null);

  const observation = {
    seq: 3,
    at: T0 + 2_000,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: T0 + 2_000,
    progressTokens: 0,
    failure: TRANSIENT,
    checkpoint: { id: 'cp-validation-reassign-max-retries', at: T0 + 1_900 },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
    reassignAllowed: true,
  };
  const result = applyWatchdogObservation(before, observation);

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'reassign');
  assert.equal(result.decision.reason, 'safe_reassignment');
  assert.equal(result.decision.severity, 'warning');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.provider, SECONDARY);
  assert.deepEqual(result.decision.reassign, {
    allowed: true,
    reason: 'safe_reassignment',
    blockedReasons: [],
    fromProvider: PRIMARY,
    toProvider: SECONDARY,
    checkpointId: 'cp-validation-reassign-max-retries',
    invalidatePreviousWorker: true,
    ownershipEpoch: 2,
  });
  assert.deepEqual(result.decision.diagnostics.blockedReasons, []);
  assert.deepEqual(result.decision.diagnostics.guidance, []);
  assert.equal(result.decision.checkpoint.available, true);
  assert.equal(result.decision.checkpoint.checkpointId, 'cp-validation-reassign-max-retries');

  const run = result.state.runs[RUN_ID];
  assert.equal(run.backoff, null);
  assert.equal(run.provider, SECONDARY);
  assert.equal(run.retriesUsed, 1);
  assert.equal(run.reassignmentsUsed, 1);
  assert.equal(run.ownershipEpoch, 2);
  assert.equal(run.lastAction, 'reassign');
  assert.deepEqual(result.state.retryBudget, { limit: 4, used: 2, remaining: 2 });
  assert.deepEqual(result.state.providers[SECONDARY], { failures: 0, openedAt: null });
  assert.deepEqual(result.events.map((event) => event.type), ['watchdog.reassign_requested']);
  assert.equal(result.events[0].data.fromProvider, PRIMARY);
  assert.equal(result.events[0].data.toProvider, SECONDARY);
  assert.equal(result.events[0].data.ownershipEpoch, 2);
  assert.equal(result.events.some((event) => event.type === 'watchdog.escalated'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_waiting'), false);
});

test('W463-C5b safe reassignment still works when an open provider circuit denies retry: reassign/safe_reassignment wins and the switch evidence stays visible', () => {
  const pending = firstRetry({
    providerFailureThreshold: 3,
    runFailureThreshold: 20,
    maxRetriesPerRun: 5,
    globalRetryBudget: 4,
    maxReassignments: 1,
  });
  const before = pending.state;
  assert.equal(before.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(before.retryBudget, { limit: 4, used: 1, remaining: 3 });

  const result = observe(before, 3, T0 + 2_000, {
    failure: TRANSIENT,
    checkpoint: { id: 'cp-validation-reassign-circuit' },
    alternateProvider: SECONDARY,
  });

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'reassign');
  assert.equal(result.decision.reason, 'safe_reassignment');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.provider, SECONDARY);
  assert.equal(result.decision.reassign.allowed, true);
  assert.equal(result.decision.reassign.reason, 'safe_reassignment');
  assert.equal(result.decision.reassign.fromProvider, PRIMARY);
  assert.equal(result.decision.reassign.toProvider, SECONDARY);
  assert.equal(result.decision.reassign.ownershipEpoch, 2);
  // The PROVIDER circuit that blocked retry was open before the switch; the
  // post-decision provider circuit is the new provider's fresh closed breaker.
  assert.equal(result.decision.diagnostics.circuitsBeforeRecovery.provider.state, 'open');
  assert.equal(result.decision.diagnostics.circuitsBeforeRecovery.run.state, 'closed');
  assert.equal(result.decision.circuits.provider.state, 'closed');
  assert.equal(result.decision.circuits.run.state, 'closed');

  const run = result.state.runs[RUN_ID];
  assert.equal(run.backoff, null);
  assert.equal(run.provider, SECONDARY);
  assert.equal(run.retriesUsed, 1);
  assert.equal(run.reassignmentsUsed, 1);
  assert.equal(run.ownershipEpoch, 2);
  assert.deepEqual(result.state.retryBudget, { limit: 4, used: 2, remaining: 2 });
  assert.deepEqual(result.events.map((event) => event.type), ['watchdog.circuit_opened', 'watchdog.reassign_requested']);
  assert.equal(result.events[0].data.circuit, 'provider');
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.escalated'), false);
});

test('W463-C6 purity: deep-frozen state and observation survive each branch unchanged; repeated application is deterministic; reducer source has no import/clock/random/IO surface', () => {
  const p = firstRetry();
  const missing = secondRetry();
  const reassignPending = firstRetry({ maxRetriesPerRun: 1, globalRetryBudget: 4, maxReassignments: 1 });

  const scenarios = [
    {
      name: 'escalate at explicit expiry',
      prior: missing.state,
      observation: {
        seq: 4, at: T0 + 5_000, runId: RUN_ID, provider: PRIMARY,
        heartbeatAt: T0 + 5_000, progressTokens: 0, failure: TRANSIENT,
      },
      expectedAction: 'escalate',
      expectedBackoffInState: false,
    },
    {
      name: 'wait on a future schedule with retries exhausted',
      prior: missing.state,
      observation: {
        seq: 4, at: T0 + 4_519, runId: RUN_ID, provider: PRIMARY,
        heartbeatAt: T0 + 4_519, progressTokens: 0, failure: TRANSIENT,
      },
      expectedAction: 'wait',
      expectedBackoffInState: true,
    },
    {
      name: 'retry-eligible expiry',
      prior: p.state,
      observation: {
        seq: 3, at: T0 + 1_520, runId: RUN_ID, provider: PRIMARY,
        heartbeatAt: T0 + 1_520, progressTokens: 0, failure: TRANSIENT,
      },
      expectedAction: 'retry',
      expectedBackoffInState: true,
    },
    {
      name: 'safe reassign',
      prior: reassignPending.state,
      observation: {
        seq: 3, at: T0 + 2_000, runId: RUN_ID, provider: PRIMARY,
        heartbeatAt: T0 + 2_000, progressTokens: 0, failure: TRANSIENT,
        checkpoint: { id: 'cp-validation-frozen', at: T0 + 1_900 },
        alternateProvider: SECONDARY, sideEffectState: 'none', reassignAllowed: true,
      },
      expectedAction: 'reassign',
      expectedBackoffInState: false,
    },
  ];

  for (const scenario of scenarios) {
    const frozenState = deepFreeze(structuredClone(scenario.prior));
    const frozenObservation = deepFreeze(structuredClone(scenario.observation));
    const stateSnapshot = JSON.stringify(frozenState);
    const observationSnapshot = JSON.stringify(frozenObservation);
    const priorBackoff = JSON.stringify(frozenState.runs[RUN_ID].backoff);

    const first = applyWatchdogObservation(frozenState, frozenObservation);
    const second = applyWatchdogObservation(frozenState, frozenObservation);

    assert.equal(JSON.stringify(frozenState), stateSnapshot, `${scenario.name}: frozen state mutated`);
    assert.equal(JSON.stringify(frozenObservation), observationSnapshot, `${scenario.name}: frozen observation mutated`);
    assert.notEqual(first.state, frozenState, `${scenario.name}: must return a new state object`);
    assert.equal(serializeWatchdogState(first.state), serializeWatchdogState(second.state), `${scenario.name}: state not deterministic`);
    assert.equal(serializeWatchdogDecision(first.decision), serializeWatchdogDecision(second.decision), `${scenario.name}: decision not deterministic`);
    assert.deepEqual(first.events, second.events, `${scenario.name}: events not deterministic`);
    assert.equal(first.decision.action, scenario.expectedAction, `${scenario.name}: unexpected action`);
    assert.equal(first.state.runs[RUN_ID].backoff !== null, scenario.expectedBackoffInState, `${scenario.name}: backoff presence`);
    if (scenario.expectedBackoffInState) {
      assert.equal(JSON.stringify(first.state.runs[RUN_ID].backoff) !== null, true);
      if (scenario.expectedAction === 'wait') {
        assert.equal(JSON.stringify(first.state.runs[RUN_ID].backoff), priorBackoff, `${scenario.name}: future schedule must survive unchanged`);
      }
    }
  }

  const source = readFileSync(new URL('../src/runWatchdog.js', import.meta.url), 'utf8');
  assert.equal(/^\s*import\s/m.test(source), false, 'runWatchdog.js must stay free of import declarations');
  assert.equal(
    /\bDate\.now\b|\bnew Date\b|\bMath\.random\b|\bsetTimeout\b|\bsetInterval\b|\bsetImmediate\b|\bprocess\.|\bfetch\s*\(|\brequire\s*\(|\bchild_process\b|\bnode:(?:fs|http|https|net|child_process)\b/.test(source),
    false,
    'runWatchdog.js must stay free of clock/random/IO/process tokens',
  );
});

test('W463-C7 negative control: a broken caller that re-attaches the prior expired backoff after a terminal escalation is detected for every retry-denial gate; the fixed result is clean', () => {
  const cases = [
    { name: 'max retries + shared budget exhausted', prior: secondRetry().state, observation: { seq: 4, at: T0 + 4_520 } },
    { name: 'maxRetriesPerRun exhausted with budget left', prior: firstRetry({ maxRetriesPerRun: 1, globalRetryBudget: 4 }).state, observation: { seq: 3, at: T0 + 2_000 } },
    { name: 'shared budget exhausted with retries left', prior: firstRetry({ maxRetriesPerRun: 5, globalRetryBudget: 1 }).state, observation: { seq: 3, at: T0 + 2_000 } },
    { name: 'run circuit open', prior: firstRetry({ runFailureThreshold: 3, providerFailureThreshold: 20 }).state, observation: { seq: 3, at: T0 + 2_000 } },
    { name: 'provider circuit open', prior: firstRetry({ providerFailureThreshold: 3, runFailureThreshold: 20 }).state, observation: { seq: 3, at: T0 + 2_000 } },
  ];

  for (const entry of cases) {
    const observation = {
      ...entry.observation,
      runId: RUN_ID,
      provider: PRIMARY,
      heartbeatAt: entry.observation.at,
      progressTokens: 0,
      failure: TRANSIENT,
    };
    const fixed = applyWatchdogObservation(entry.prior, observation);
    assert.deepEqual(expiredBackoffViolations(entry.prior, fixed), [], `${entry.name}: fixed result must be clean`);
    assert.equal(fixed.state.runs[RUN_ID].backoff, null, `${entry.name}: fixed run.backoff must be null`);

    const broken = brokenCallerReattachesPriorBackoff(entry.prior, observation);
    assert.equal(serializeWatchdogDecision(broken.decision), serializeWatchdogDecision(fixed.decision), `${entry.name}: broken caller must not alter the decision`);
    assert.deepEqual(broken.state.runs[RUN_ID].backoff, entry.prior.runs[RUN_ID].backoff, `${entry.name}: broken state retains the expired schedule`);
    assert.deepEqual(expiredBackoffViolations(entry.prior, broken), ['run_backoff_not_cleared'], `${entry.name}: detector must name the stale schedule`);
    assert.notEqual(serializeWatchdogState(broken.state), serializeWatchdogState(fixed.state), `${entry.name}: broken state must differ from the fixed one`);
  }
});

test('W463-C8 negative control (over-clear): a broken caller that nulls a still-future backoff while waiting is detected, while the fixed wait is clean', () => {
  const pending = firstRetry();
  const before = pending.state;
  const observation = {
    seq: 3,
    at: T0 + 700,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: T0 + 700,
    progressTokens: 0,
    failure: TRANSIENT,
  };

  const fixed = applyWatchdogObservation(before, observation);
  assert.equal(fixed.decision.action, 'wait');
  assert.deepEqual(futureBackoffViolations(before, fixed), []);
  assert.deepEqual(fixed.state.runs[RUN_ID].backoff, before.runs[RUN_ID].backoff);

  const broken = brokenCallerClearsFutureBackoff(before, observation);
  assert.equal(broken.decision.action, 'wait');
  assert.equal(broken.decision.reason, 'backoff_pending');
  assert.equal(broken.state.runs[RUN_ID].backoff, null);
  assert.deepEqual(futureBackoffViolations(before, broken), ['future_backoff_changed']);
  assert.notEqual(serializeWatchdogState(broken.state), serializeWatchdogState(fixed.state));
});

test('W463-C9 the hardened terminal state stays backoff-free on the next failure: still escalate, no wait/retry, retries and budget unchanged', () => {
  const exhausted = secondRetry().state;
  const escalation = observe(exhausted, 4, T0 + 4_520, { failure: TRANSIENT });
  assert.equal(escalation.decision.action, 'escalate');
  assert.equal(escalation.state.runs[RUN_ID].backoff, null);
  assert.deepEqual(expiredBackoffViolations(exhausted, escalation), []);

  const next = observe(escalation.state, 5, T0 + 5_000, { failure: TRANSIENT });
  assert.equal(next.decision.condition, 'repeated_failure');
  assert.equal(next.decision.action, 'escalate');
  assert.equal(next.decision.reason, 'checkpoint_missing');
  assert.equal(next.decision.severity, 'critical');
  assert.equal(next.decision.backoff, null);
  assert.equal(next.state.runs[RUN_ID].backoff, null);
  assert.equal(next.state.runs[RUN_ID].retriesUsed, 2);
  assert.equal(next.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.equal(next.state.runs[RUN_ID].provider, PRIMARY);
  assert.equal(next.state.runs[RUN_ID].ownershipEpoch, 1);
  assert.deepEqual(next.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(expiredBackoffViolations(escalation.state, next), []);
  assert.equal(next.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(next.events.some((event) => event.type === 'watchdog.retry_waiting'), false);
  assert.equal(next.events.some((event) => event.type === 'watchdog.escalated'), false);
  assert.deepEqual(next.events, []);
});

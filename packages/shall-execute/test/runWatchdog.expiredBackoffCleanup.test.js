// SW-459 / P1-04 — W456-F1 regression: an expired retry schedule must not
// remain on state.runs[*].backoff after a retry-exhausted, blocked
// safe_reassignment terminal escalation.
//
// Scope of guards:
//   - blocked reassignment escalations for every retry-denial gate clear the
//     expired schedule and preserve action/reason/retries/budget/counters;
//   - a pending future schedule is kept while action is wait/backoff_pending;
//   - a retry-eligible expiry still schedules the next attempt;
//   - a terminal state stays backoff-free on the next failed observation.
//
// Pure deterministic reducer fixtures only. No clock, timer, network, provider,
// worker or other I/O is used.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyWatchdogObservation,
  createWatchdogState,
  serializeWatchdogDecision,
  serializeWatchdogState,
} from '../src/runWatchdog.js';

const T0 = 1_600_000;
const RUN_ID = 'w459-expired-backoff-cleanup-run';
const PRIMARY = 'primary';

const POLICY = Object.freeze({
  heartbeatTimeoutMs: 600_000,
  noProgressTimeoutMs: 900,
  baseBackoffMs: 2_000,
  backoffFactor: 2,
  maxBackoffMs: 30_000,
  maxRetriesPerRun: 2,
  globalRetryBudget: 2,
  maxReassignments: 1,
  repeatedFailureThreshold: 2,
  providerFailureThreshold: 50,
  runFailureThreshold: 50,
  tokenCap: 500,
});

const TRANSIENT = Object.freeze({
  signature: 'rate_limited',
  kind: 'rate_limited',
  retryable: true,
  handoffRecommended: true,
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
 * First retryable failure -> continue; second -> retry attempt 1 at T0+200
 * with nextRetryAt T0+2200 (base delay 2000ms), consuming one budget unit.
 */
function pendingRetryState(policyOverrides = {}) {
  const initial = stateWith(policyOverrides);
  const first = observe(initial, 1, T0 + 100, { failure: TRANSIENT });
  assert.equal(first.decision.action, 'continue');
  assert.equal(first.decision.condition, 'healthy');
  const second = observe(first.state, 2, T0 + 200, { failure: TRANSIENT });
  assert.equal(second.decision.condition, 'repeated_failure');
  assert.equal(second.decision.action, 'retry');
  assert.equal(second.decision.reason, 'backoff_scheduled');
  assert.deepEqual(second.decision.backoff, {
    attempt: 1,
    delayMs: 2_000,
    nextRetryAt: T0 + 2_200,
    remainingMs: 2_000,
  });
  assert.deepEqual(second.state.runs[RUN_ID].backoff, {
    attempt: 1,
    delayMs: 2_000,
    scheduledAt: T0 + 200,
    nextRetryAt: T0 + 2_200,
  });
  assert.equal(second.state.runs[RUN_ID].retriesUsed, 1);
  return second.state;
}

/**
 * At the first schedule's expiry (T0+2200) a further retryable failure is
 * still retriable, so attempt 2 is scheduled for T0+6200 and the final budget
 * unit is consumed: retriesUsed 2, budget {2,2,0}.
 */
function retryExhaustedState(policyOverrides = {}) {
  const pending = pendingRetryState(policyOverrides);
  const second = observe(pending, 3, T0 + 2_200, { failure: TRANSIENT });
  assert.equal(second.decision.condition, 'repeated_failure');
  assert.equal(second.decision.action, 'retry');
  assert.equal(second.decision.reason, 'backoff_scheduled');
  assert.deepEqual(second.decision.backoff, {
    attempt: 2,
    delayMs: 4_000,
    nextRetryAt: T0 + 6_200,
    remainingMs: 4_000,
  });
  assert.deepEqual(second.state.runs[RUN_ID].backoff, {
    attempt: 2,
    delayMs: 4_000,
    scheduledAt: T0 + 2_200,
    nextRetryAt: T0 + 6_200,
  });
  assert.equal(second.state.runs[RUN_ID].retriesUsed, 2);
  assert.deepEqual(second.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  return second.state;
}

/** Invariants for the W456-F1 terminal state-hygiene fix. */
function expiredBackoffViolations(before, result) {
  const priorRun = before.runs[RUN_ID];
  const nextRun = result.state.runs[RUN_ID];
  const violations = [];
  if (result.decision.action !== 'escalate') violations.push('not_escalated');
  if (result.decision.backoff !== null) violations.push('decision_backoff_not_null');
  if (nextRun.backoff !== null) violations.push('run_backoff_not_cleared');
  if (priorRun.backoff !== null && priorRun.backoff.nextRetryAt > result.decision.at) {
    violations.push('fixture_backoff_not_expired');
  }
  if (nextRun.retriesUsed !== priorRun.retriesUsed) violations.push('retries_used_changed');
  if (nextRun.reassignmentsUsed !== priorRun.reassignmentsUsed) violations.push('reassignments_changed');
  if (nextRun.provider !== priorRun.provider) violations.push('provider_changed');
  if (nextRun.ownershipEpoch !== priorRun.ownershipEpoch) violations.push('ownership_epoch_changed');
  if (JSON.stringify(result.state.retryBudget) !== JSON.stringify(before.retryBudget)) {
    violations.push('retry_budget_changed');
  }
  return violations;
}

test('W456-F1 retry-exhausted blocked reassignment escalation clears the expired run.backoff without changing the decision, retries or budget', () => {
  const prior = retryExhaustedState();
  assert.equal(prior.runs[RUN_ID].backoff.nextRetryAt <= T0 + 7_000, true, 'fixture schedule must be expired at the escalation');
  const frozen = deepFreeze(prior);
  const beforeState = JSON.stringify(frozen);
  const observation = deepFreeze({
    seq: 4,
    at: T0 + 7_000,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: T0 + 7_000,
    progressTokens: 0,
    failure: TRANSIENT,
  });
  const beforeObservation = JSON.stringify(observation);

  const result = applyWatchdogObservation(frozen, observation);
  const repeated = applyWatchdogObservation(frozen, observation);

  assert.equal(JSON.stringify(frozen), beforeState, 'frozen prior state must not be mutated');
  assert.equal(JSON.stringify(observation), beforeObservation, 'frozen observation must not be mutated');
  assert.equal(serializeWatchdogDecision(result.decision), serializeWatchdogDecision(repeated.decision));
  assert.equal(serializeWatchdogState(result.state), serializeWatchdogState(repeated.state));
  assert.deepEqual(result.events, repeated.events);

  const run = result.state.runs[RUN_ID];
  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'checkpoint_missing');
  assert.equal(result.decision.severity, 'critical');
  assert.equal(result.decision.backoff, null);
  assert.equal(run.backoff, null);
  assert.equal(run.lastDecision.backoff, null);
  assert.equal(run.lastAction, 'escalate');
  assert.equal(run.lastCondition, 'repeated_failure');
  assert.equal(result.decision.reassign.allowed, false);
  assert.deepEqual(result.decision.reassign.blockedReasons, [
    'checkpoint_missing',
    'global_retry_budget_exhausted',
    'alternate_provider_required',
  ]);

  // Action/reason/severity/guidance/thresholds and all recovery counters and
  // budget are byte-for-byte what the same observation produces once the
  // expired schedule has already been cleared; only the cleanup differs.
  const cleanBaseline = structuredClone(prior);
  cleanBaseline.runs[RUN_ID].backoff = null;
  const baseline = observe(cleanBaseline, 4, T0 + 7_000, { failure: TRANSIENT });
  assert.equal(serializeWatchdogDecision(result.decision), serializeWatchdogDecision(baseline.decision));
  assert.equal(serializeWatchdogState(result.state), serializeWatchdogState(baseline.state));
  assert.deepEqual(result.events, baseline.events);

  assert.equal(run.retriesUsed, prior.runs[RUN_ID].retriesUsed);
  assert.equal(run.reassignmentsUsed, prior.runs[RUN_ID].reassignmentsUsed);
  assert.equal(run.provider, prior.runs[RUN_ID].provider);
  assert.equal(run.ownershipEpoch, prior.runs[RUN_ID].ownershipEpoch);
  assert.deepEqual(result.state.retryBudget, prior.retryBudget);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(result.decision.diagnostics.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(result.events.map((event) => event.type), ['watchdog.escalated']);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
});

test('W456-F1 a pending future backoff is preserved while waiting and consumes neither another retry nor budget', () => {
  const prior = pendingRetryState();
  const priorBackoff = structuredClone(prior.runs[RUN_ID].backoff);
  const priorBudget = structuredClone(prior.retryBudget);
  const frozen = deepFreeze(prior);
  const beforeState = JSON.stringify(frozen);

  const waiting = observe(frozen, 3, T0 + 700, { failure: TRANSIENT });
  assert.equal(JSON.stringify(frozen), beforeState);
  assert.equal(waiting.decision.condition, 'repeated_failure');
  assert.equal(waiting.decision.action, 'wait');
  assert.equal(waiting.decision.reason, 'backoff_pending');
  assert.deepEqual(waiting.decision.backoff, {
    attempt: 1,
    delayMs: 2_000,
    nextRetryAt: T0 + 2_200,
    remainingMs: 1_500,
  });
  assert.deepEqual(waiting.state.runs[RUN_ID].backoff, priorBackoff);
  assert.equal(waiting.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(waiting.state.retryBudget, priorBudget);
  assert.deepEqual(waiting.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.equal(waiting.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(waiting.events.some((event) => event.type === 'watchdog.retry_waiting'), true);

  // Still inside the same window: the future schedule survives another wait.
  const stillWaiting = observe(waiting.state, 4, T0 + 1_500, { failure: TRANSIENT });
  assert.equal(stillWaiting.decision.action, 'wait');
  assert.equal(stillWaiting.decision.reason, 'backoff_pending');
  assert.deepEqual(stillWaiting.decision.backoff, {
    attempt: 1,
    delayMs: 2_000,
    nextRetryAt: T0 + 2_200,
    remainingMs: 700,
  });
  assert.deepEqual(stillWaiting.state.runs[RUN_ID].backoff, priorBackoff);
  assert.equal(stillWaiting.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(stillWaiting.state.retryBudget, priorBudget);
});

test('W456-F1 a retry-eligible expiry still schedules the next attempt and replaces the expired backoff', () => {
  const prior = pendingRetryState();
  const result = observe(prior, 3, T0 + 2_200, { failure: TRANSIENT });

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'retry');
  assert.equal(result.decision.reason, 'backoff_scheduled');
  assert.deepEqual(result.decision.backoff, {
    attempt: 2,
    delayMs: 4_000,
    nextRetryAt: T0 + 6_200,
    remainingMs: 4_000,
  });
  assert.deepEqual(result.state.runs[RUN_ID].backoff, {
    attempt: 2,
    delayMs: 4_000,
    scheduledAt: T0 + 2_200,
    nextRetryAt: T0 + 6_200,
  });
  assert.equal(result.state.runs[RUN_ID].backoff !== null, true);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 2);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), true);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_waiting'), false);
});

test('W456-F1 global retry-budget exhaustion with retries still available clears the expired backoff and keeps the blocked decision and budget', () => {
  const initial = stateWith({ maxRetriesPerRun: 3, globalRetryBudget: 1 });
  const first = observe(initial, 1, T0 + 100, { failure: TRANSIENT });
  const second = observe(first.state, 2, T0 + 200, { failure: TRANSIENT });
  assert.equal(second.decision.action, 'retry');
  assert.deepEqual(second.state.retryBudget, { limit: 1, used: 1, remaining: 0 });
  assert.equal(second.state.runs[RUN_ID].retriesUsed, 1);

  const result = observe(second.state, 3, T0 + 2_200, { failure: TRANSIENT });

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'checkpoint_missing');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.decision.reassign.allowed, false);
  assert.ok(result.decision.reassign.blockedReasons.includes('global_retry_budget_exhausted'));
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(result.state.retryBudget, { limit: 1, used: 1, remaining: 0 });
  assert.deepEqual(expiredBackoffViolations(second.state, result), []);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
});

test('W456-F1 maxRetriesPerRun exhaustion with shared budget remaining clears the expired backoff and preserves the unused budget', () => {
  const initial = stateWith({ maxRetriesPerRun: 1, globalRetryBudget: 10 });
  const first = observe(initial, 1, T0 + 100, { failure: TRANSIENT });
  const second = observe(first.state, 2, T0 + 200, { failure: TRANSIENT });
  assert.equal(second.decision.action, 'retry');
  assert.deepEqual(second.state.retryBudget, { limit: 10, used: 1, remaining: 9 });
  assert.equal(second.state.runs[RUN_ID].retriesUsed, 1);

  const result = observe(second.state, 3, T0 + 2_200, { failure: TRANSIENT });

  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'checkpoint_missing');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.decision.reassign.allowed, false);
  assert.deepEqual(result.decision.reassign.blockedReasons, [
    'checkpoint_missing',
    'alternate_provider_required',
  ]);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(result.state.retryBudget, { limit: 10, used: 1, remaining: 9 });
  assert.deepEqual(expiredBackoffViolations(second.state, result), []);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
});

test('W456-F1 an opened provider or run circuit blocks retry and reassignment: the expired backoff is cleared with retries, budget and circuit state preserved', () => {
  const scenarios = [
    { name: 'run circuit open', overrides: { providerFailureThreshold: 3, runFailureThreshold: 3 }, reason: 'run_circuit_open', runCircuit: 'open' },
    { name: 'provider circuit only open', overrides: { providerFailureThreshold: 3 }, reason: 'checkpoint_missing', runCircuit: 'closed' },
  ];

  for (const scenario of scenarios) {
    const initial = stateWith(scenario.overrides);
    const first = observe(initial, 1, T0 + 100, { failure: TRANSIENT });
    const second = observe(first.state, 2, T0 + 200, { failure: TRANSIENT });
    assert.equal(second.decision.action, 'retry', scenario.name);
    assert.deepEqual(second.state.retryBudget, { limit: 2, used: 1, remaining: 1 }, scenario.name);

    const result = observe(second.state, 3, T0 + 2_200, { failure: TRANSIENT });

    assert.equal(result.decision.condition, 'repeated_failure', scenario.name);
    assert.equal(result.decision.action, 'escalate', scenario.name);
    assert.equal(result.decision.reason, scenario.reason, scenario.name);
    assert.equal(result.decision.circuits.provider.state, 'open', scenario.name);
    assert.equal(result.decision.circuits.run.state, scenario.runCircuit, scenario.name);
    assert.equal(result.decision.backoff, null, scenario.name);
    assert.equal(result.state.runs[RUN_ID].backoff, null, scenario.name);
    assert.equal(result.decision.reassign.allowed, false, scenario.name);
    assert.equal(result.decision.reassign.blockedReasons[0], scenario.reason, scenario.name);
    assert.equal(result.state.runs[RUN_ID].retriesUsed, 1, scenario.name);
    assert.deepEqual(result.state.retryBudget, { limit: 2, used: 1, remaining: 1 }, scenario.name);
    assert.deepEqual(expiredBackoffViolations(second.state, result), [], scenario.name);
    assert.equal(result.events.some((event) => event.type === 'watchdog.circuit_opened'), true, scenario.name);
    assert.equal(result.events.some((event) => event.type === 'watchdog.escalated'), true, scenario.name);
    assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false, scenario.name);
    assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false, scenario.name);
  }
});

test('W456-F1 the terminal state stays backoff-free on the next failed observation: no wait, retry or budget movement', () => {
  const prior = retryExhaustedState();
  const escalation = observe(prior, 4, T0 + 7_000, { failure: TRANSIENT });
  assert.equal(escalation.decision.action, 'escalate');
  assert.equal(escalation.state.runs[RUN_ID].backoff, null);

  const next = observe(escalation.state, 5, T0 + 8_000, { failure: TRANSIENT });

  assert.equal(next.decision.condition, 'repeated_failure');
  assert.equal(next.decision.action, 'escalate');
  assert.equal(next.decision.reason, 'checkpoint_missing');
  assert.equal(next.decision.backoff, null);
  assert.equal(next.state.runs[RUN_ID].backoff, null);
  assert.equal(next.state.runs[RUN_ID].retriesUsed, 2);
  assert.equal(next.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.deepEqual(next.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.deepEqual(expiredBackoffViolations(escalation.state, next), []);
  assert.equal(next.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(next.events.some((event) => event.type === 'watchdog.retry_waiting'), false);
});

test('W456-F1 negative control: a damaged state that re-applies the prior expired schedule is detected, while the fixed result is clean', () => {
  const prior = retryExhaustedState();
  const fixed = observe(prior, 4, T0 + 7_000, { failure: TRANSIENT });
  assert.deepEqual(expiredBackoffViolations(prior, fixed), []);
  assert.equal(fixed.state.runs[RUN_ID].backoff, null);

  // In-test only: simulate a caller/state merge that re-attaches the prior
  // expired schedule to the otherwise terminal result. No source is mutated.
  const damaged = {
    ...fixed,
    state: {
      ...fixed.state,
      runs: {
        ...fixed.state.runs,
        [RUN_ID]: {
          ...fixed.state.runs[RUN_ID],
          backoff: structuredClone(prior.runs[RUN_ID].backoff),
        },
      },
    },
  };
  assert.equal(damaged.decision.action, 'escalate');
  assert.equal(damaged.decision.reason, 'checkpoint_missing');
  assert.equal(damaged.decision.backoff, null);
  assert.deepEqual(expiredBackoffViolations(prior, damaged), ['run_backoff_not_cleared']);
  assert.notEqual(serializeWatchdogState(damaged.state), serializeWatchdogState(fixed.state));
});

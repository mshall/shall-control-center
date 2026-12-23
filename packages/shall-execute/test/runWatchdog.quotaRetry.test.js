import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyWatchdogObservation,
  createWatchdogState,
} from '../src/runWatchdog.js';
import { classifyProviderFailure } from '../../shall-router/src/failover.js';

const T0 = 1_000_000;
const RUN_ID = 'quota-policy-run';
const PROVIDER = 'primary';

const POLICY = Object.freeze({
  heartbeatTimeoutMs: 1_000_000,
  noProgressTimeoutMs: 1_000_000,
  baseBackoffMs: 1_000,
  backoffFactor: 2,
  maxBackoffMs: 10_000,
  maxRetriesPerRun: 2,
  globalRetryBudget: 2,
  maxReassignments: 1,
  providerFailureThreshold: 100,
  runFailureThreshold: 100,
  repeatedFailureThreshold: 3,
});

function failureFromClassification(classification) {
  return {
    signature: classification.state,
    kind: classification.state,
    retryable: classification.retryable,
    handoffRecommended: classification.handoffRecommended,
  };
}

function observation(seq, at, classification, extra = {}) {
  return {
    seq,
    at,
    runId: RUN_ID,
    provider: PROVIDER,
    heartbeatAt: at,
    progressTokens: 0,
    failure: failureFromClassification(classification),
    ...extra,
  };
}

const quota = classifyProviderFailure({
  output: 'Error: You have exceeded your quota for this billing period',
});
const rateLimited = classifyProviderFailure({ output: 'HTTP 429 Too Many Requests' });
const unknown = classifyProviderFailure({ output: 'Something went wrong' });

test('quota_exhausted is non-retryable: the first failure escalates with handoff reason and no retry budget is consumed', () => {
  assert.deepEqual(
    { state: quota.state, retryable: quota.retryable, handoffRecommended: quota.handoffRecommended },
    { state: 'quota_exhausted', retryable: false, handoffRecommended: true },
  );

  const first = applyWatchdogObservation(createWatchdogState(POLICY),
    observation(1, T0, quota));
  assert.equal(first.decision.condition, 'non_retryable_failure');
  assert.equal(first.decision.action, 'escalate');
  assert.equal(first.decision.reason, 'handoff_recommended');
  assert.equal(first.decision.severity, 'critical');
  assert.equal(first.decision.backoff, null);
  assert.equal(first.decision.reassign.allowed, false);
  assert.ok(first.decision.reassign.blockedReasons.includes('checkpoint_missing'));
  assert.ok(first.decision.reassign.blockedReasons.includes('alternate_provider_required'));
  assert.equal(first.decision.diagnostics.evidence.consecutiveFailures, 1);
  assert.equal(first.decision.diagnostics.evidence.retriesUsed, 0);
  assert.equal(first.decision.diagnostics.evidence.lastFailureSignature, 'quota_exhausted');
  assert.equal(first.decision.diagnostics.evidence.lastFailureRetryable, false);
  assert.equal(first.decision.diagnostics.evidence.lastFailureHandoffRecommended, true);
  assert.equal(first.state.runs[RUN_ID].retriesUsed, 0);
  assert.equal(first.state.runs[RUN_ID].backoff, null);
  assert.deepEqual(first.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
  assert.deepEqual(first.events.map((event) => event.type), [
    'watchdog.condition_detected',
    'watchdog.checkpoint_recommended',
    'watchdog.escalated',
  ]);
  assert.equal(first.events.find((event) => event.type === 'watchdog.condition_detected').data.condition,
    'non_retryable_failure');
  assert.equal(first.events.find((event) => event.type === 'watchdog.escalated').data.reason,
    'handoff_recommended');
  assert.equal(first.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.ok(first.decision.diagnostics.guidance.includes('do_not_retry_failure'));
  assert.ok(first.decision.diagnostics.guidance.includes('handoff_recommended'));

  // Subsequent quota failures stay escalated: no retry is ever scheduled and
  // the retry budget still has not moved.
  const second = applyWatchdogObservation(first.state, observation(2, T0 + 1_000, quota));
  assert.equal(second.decision.action, 'escalate');
  assert.equal(second.decision.condition, 'non_retryable_failure');
  assert.equal(second.decision.diagnostics.evidence.retriesUsed, 0);
  assert.equal(second.state.runs[RUN_ID].retriesUsed, 0);
  assert.deepEqual(second.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
  assert.deepEqual(second.events, []);
});

test('quota_exhausted with a safe checkpoint and alternate provider hands off once via reassign, never retry', () => {
  const extra = {
    checkpoint: { id: 'cp-1', at: T0 },
    alternateProvider: 'secondary',
    sideEffectState: 'none',
  };
  const first = applyWatchdogObservation(createWatchdogState(POLICY),
    observation(1, T0, quota, extra));
  assert.equal(first.decision.condition, 'non_retryable_failure');
  assert.equal(first.decision.action, 'reassign');
  assert.equal(first.decision.reason, 'handoff_recommended');
  assert.equal(first.decision.provider, 'secondary');
  assert.equal(first.decision.reassign.allowed, true);
  assert.equal(first.decision.reassign.fromProvider, 'primary');
  assert.equal(first.decision.reassign.toProvider, 'secondary');
  assert.equal(first.decision.reassign.checkpointId, 'cp-1');
  assert.equal(first.decision.reassign.ownershipEpoch, 2);
  assert.deepEqual(first.decision.reassign.blockedReasons, []);
  assert.equal(first.decision.diagnostics.evidence.retriesUsed, 0);
  assert.equal(first.state.runs[RUN_ID].retriesUsed, 0);
  assert.equal(first.state.runs[RUN_ID].reassignmentsUsed, 1);
  assert.equal(first.state.runs[RUN_ID].ownershipEpoch, 2);
  assert.equal(first.state.runs[RUN_ID].provider, 'secondary');
  assert.deepEqual(first.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(first.events.map((event) => event.type), [
    'watchdog.condition_detected',
    'watchdog.checkpoint_recommended',
    'watchdog.reassign_requested',
  ]);
  assert.equal(first.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);

  // The one allowed handoff is used up. A repeated quota failure escalates
  // with the same handoff reason and schedules no retry.
  const second = applyWatchdogObservation(first.state, {
    ...observation(2, T0 + 1_000, quota, { alternateProvider: 'secondary', checkpoint: { id: 'cp-1' } }),
    provider: 'secondary',
  });
  assert.equal(second.decision.action, 'escalate');
  assert.equal(second.decision.reason, 'handoff_recommended');
  assert.ok(second.decision.reassign.blockedReasons.includes('reassign_limit_reached'));
  assert.equal(second.decision.diagnostics.evidence.retriesUsed, 0);
  assert.equal(second.state.runs[RUN_ID].retriesUsed, 0);
  assert.deepEqual(second.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.equal(second.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
});

test('retryable transient control still retries with bounded backoff and escalates only after the budget', () => {
  assert.deepEqual(
    { state: rateLimited.state, retryable: rateLimited.retryable, handoffRecommended: rateLimited.handoffRecommended },
    { state: 'rate_limited', retryable: true, handoffRecommended: true },
  );
  const policy = { ...POLICY, maxReassignments: 0 };
  let state = createWatchdogState(policy);
  const results = [];
  const at = [T0, T0 + 100, T0 + 200, T0 + 1_200, T0 + 3_200];
  for (let index = 0; index < at.length; index += 1) {
    const result = applyWatchdogObservation(state, observation(index + 1, at[index], rateLimited));
    state = result.state;
    results.push(result);
  }
  assert.deepEqual(results.map((result) => result.decision.condition), [
    'healthy', 'healthy', 'repeated_failure', 'repeated_failure', 'repeated_failure',
  ]);
  assert.deepEqual(results.map((result) => result.decision.action), [
    'continue', 'continue', 'retry', 'retry', 'escalate',
  ]);
  assert.deepEqual(results.filter((result) => result.decision.action === 'retry')
    .map((result) => result.decision.backoff.delayMs), [1_000, 2_000]);
  assert.equal(results[2].decision.backoff.nextRetryAt, T0 + 1_200);
  assert.equal(results[3].decision.backoff.nextRetryAt, T0 + 3_200);
  assert.equal(results[4].decision.reason, 'reassign_limit_reached');
  assert.equal(results[4].decision.diagnostics.evidence.retriesUsed, 2);
  assert.equal(results[4].decision.diagnostics.evidence.lastFailureRetryable, true);
  assert.equal(results[4].decision.diagnostics.evidence.lastFailureHandoffRecommended, true);
  assert.deepEqual(state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  const events = results.flatMap((result) => result.events);
  assert.equal(events.filter((event) => event.type === 'watchdog.retry_scheduled').length, 2);
  assert.equal(events.filter((event) => event.type === 'watchdog.escalated').length, 1);
  assert.equal(events.some((event) => event.type === 'watchdog.reassign_requested'), false);
});

test('non-retryable failure without a handoff recommendation escalates without reassignment or retry', () => {
  assert.deepEqual(
    { state: unknown.state, retryable: unknown.retryable, handoffRecommended: unknown.handoffRecommended },
    { state: 'unknown', retryable: false, handoffRecommended: false },
  );
  const result = applyWatchdogObservation(createWatchdogState(POLICY), observation(1, T0, unknown, {
    checkpoint: { id: 'cp-1' },
    alternateProvider: 'secondary',
  }));
  assert.equal(result.decision.condition, 'non_retryable_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'non_retryable_failure');
  assert.equal(result.decision.reassign, null);
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.diagnostics.evidence.retriesUsed, 0);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
  assert.ok(result.decision.diagnostics.guidance.includes('do_not_retry_failure'));
  assert.ok(result.decision.diagnostics.guidance.includes('escalate_to_owner'));
  assert.equal(result.decision.diagnostics.guidance.includes('handoff_recommended'), false);
});

test('a quota failure arriving during a pending retry backoff escalates immediately and clears the schedule', () => {
  let state = createWatchdogState(POLICY);
  const transient = {
    signature: 'transient', kind: 'transient', retryable: true, handoffRecommended: true,
  };
  const base = (seq, at) => ({
    seq, at, runId: RUN_ID, provider: PROVIDER, heartbeatAt: at, progressTokens: 0,
  });
  let result = applyWatchdogObservation(state, { ...base(1, T0), failure: transient });
  state = result.state;
  result = applyWatchdogObservation(state, { ...base(2, T0 + 100), failure: transient });
  state = result.state;
  result = applyWatchdogObservation(state, { ...base(3, T0 + 200), failure: transient });
  state = result.state;
  assert.equal(result.decision.action, 'retry');
  assert.equal(result.decision.backoff.nextRetryAt, T0 + 1_200);
  assert.equal(state.runs[RUN_ID].backoff.nextRetryAt, T0 + 1_200);

  const quotaDuringBackoff = observation(4, T0 + 500, quota);
  result = applyWatchdogObservation(state, quotaDuringBackoff);
  state = result.state;
  assert.equal(result.decision.condition, 'non_retryable_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'handoff_recommended');
  assert.equal(result.decision.backoff, null);
  assert.equal(state.runs[RUN_ID].backoff, null);
  assert.equal(result.decision.diagnostics.evidence.retriesUsed, 1);
  assert.deepEqual(state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);

  // Past the old nextRetryAt, the quota failure must still not schedule retry.
  result = applyWatchdogObservation(state, observation(5, T0 + 1_500, quota));
  state = result.state;
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.diagnostics.evidence.retriesUsed, 1);
  assert.deepEqual(state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
});

test('failure retryability flags are validated, kept across an omitted-flag streak, and cleared by success', () => {
  assert.throws(
    () => applyWatchdogObservation(createWatchdogState(POLICY), {
      seq: 1, at: T0, runId: RUN_ID, provider: PROVIDER,
      failure: { signature: 'quota_exhausted', retryable: 'no' },
    }),
    (error) => error.code === 'watchdog/invalid-observation',
  );
  assert.throws(
    () => applyWatchdogObservation(createWatchdogState(POLICY), {
      seq: 1, at: T0, runId: RUN_ID, provider: PROVIDER,
      failure: { signature: 'quota_exhausted', handoffRecommended: 'yes' },
    }),
    (error) => error.code === 'watchdog/invalid-observation',
  );

  const first = applyWatchdogObservation(createWatchdogState(POLICY), observation(1, T0, quota));
  assert.equal(first.decision.action, 'escalate');
  const withoutFlags = applyWatchdogObservation(first.state, {
    seq: 2, at: T0 + 100, runId: RUN_ID, provider: PROVIDER, heartbeatAt: T0 + 100,
    progressTokens: 0, failure: { signature: 'quota_exhausted' },
  });
  assert.equal(withoutFlags.decision.condition, 'non_retryable_failure');
  assert.equal(withoutFlags.decision.action, 'escalate');
  assert.equal(withoutFlags.decision.diagnostics.evidence.lastFailureRetryable, false);
  assert.equal(withoutFlags.decision.diagnostics.evidence.lastFailureHandoffRecommended, true);
  assert.equal(withoutFlags.decision.diagnostics.evidence.retriesUsed, 0);

  const success = applyWatchdogObservation(withoutFlags.state, {
    seq: 3, at: T0 + 200, runId: RUN_ID, provider: PROVIDER, heartbeatAt: T0 + 200,
    progressTokens: 0, success: true,
  });
  assert.equal(success.decision.action, 'continue');
  assert.equal(success.state.runs[RUN_ID].lastFailureRetryable, null);
  assert.equal(success.state.runs[RUN_ID].lastFailureHandoffRecommended, null);
  assert.equal(success.decision.diagnostics.evidence.lastFailureRetryable, null);
});

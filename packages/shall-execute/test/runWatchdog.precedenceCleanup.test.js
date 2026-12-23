// SW-448 / P1-04 — regression coverage for W434-O1 and W434-O2.
//
// W434-O1: precedence escalations for token_cap_exceeded and unsafe
// sideEffectState now clear a prior pending retry schedule from
// state.runs[*].backoff, while action/reason/reassign/guidance stay unchanged.
// W434-O2: quota + unsafe sideEffectState guidance now includes the
// reconciliation hints without adding them to safe/normal decisions.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyWatchdogObservation,
  createWatchdogState,
} from '../src/runWatchdog.js';
import { classifyProviderFailure } from '../../shall-router/src/failover.js';

const T0 = 1_000_000;
const RUN_ID = 'precedence-cleanup-run';
const PRIMARY = 'primary';
const SECONDARY = 'secondary';

const POLICY = Object.freeze({
  heartbeatTimeoutMs: 10_000_000,
  noProgressTimeoutMs: 10_000_000,
  baseBackoffMs: 1_000,
  backoffFactor: 2,
  maxBackoffMs: 10_000,
  maxRetriesPerRun: 2,
  globalRetryBudget: 2,
  maxReassignments: 1,
  repeatedFailureThreshold: 3,
  providerFailureThreshold: 100,
  runFailureThreshold: 100,
  tokenCap: 100,
});

const quota = classifyProviderFailure({
  output: 'Error: You have exceeded your quota for this billing period',
});
const rateLimited = classifyProviderFailure({ output: 'HTTP 429 Too Many Requests' });

const failureOf = (classification) => ({
  signature: classification.state,
  kind: classification.state,
  retryable: classification.retryable,
  handoffRecommended: classification.handoffRecommended,
});

const quotaFailure = failureOf(quota);
const transientFailure = failureOf(rateLimited);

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

/** Three retryable failures schedule attempt 1 (delay 1000ms) at T0+200. */
function pendingRetryState() {
  let state = createWatchdogState(POLICY);
  let last;
  for (let seq = 1; seq <= 3; seq += 1) {
    last = observe(state, seq, T0 + (seq - 1) * 100, { failure: transientFailure });
    state = last.state;
  }
  assert.equal(last.decision.action, 'retry');
  assert.equal(last.decision.reason, 'backoff_scheduled');
  assert.deepEqual(state.runs[RUN_ID].backoff, {
    attempt: 1,
    delayMs: 1_000,
    scheduledAt: T0 + 200,
    nextRetryAt: T0 + 1_200,
  });
  assert.equal(state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  return state;
}

test('W434-O1 token cap: a terminal precedence escalation clears a prior retry backoff and keeps its decision semantics', () => {
  const prior = pendingRetryState();
  const result = observe(prior, 4, T0 + 500, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-1' },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
    tokensUsed: POLICY.tokenCap,
  });

  assert.equal(result.decision.condition, 'token_cap_exceeded');
  assert.deepEqual(result.decision.diagnostics.conditions, ['token_cap_exceeded', 'non_retryable_failure']);
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'token_cap_exceeded');
  assert.equal(result.decision.severity, 'critical');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.reassign, null);
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 1);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.equal(result.state.runs[RUN_ID].provider, PRIMARY);
  assert.equal(result.state.runs[RUN_ID].ownershipEpoch, 1);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(result.decision.diagnostics.guidance, [
    'stop_further_provider_calls_for_this_run',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);
  assert.deepEqual(result.events.map((event) => event.type), [
    'watchdog.condition_detected',
    'watchdog.escalated',
  ]);
  assert.deepEqual(result.events[1].data, {
    condition: 'token_cap_exceeded',
    reason: 'token_cap_exceeded',
    blockedReasons: [],
  });
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
});

test('W434-O1 unsafe side effects: in_flight, uncertain and quarantined each clear a prior retry backoff and stay terminal', () => {
  for (const sideEffectState of ['in_flight', 'uncertain', 'quarantined']) {
    const prior = pendingRetryState();
    const result = observe(prior, 4, T0 + 500, {
      failure: quotaFailure,
      checkpoint: { id: 'cp-1' },
      alternateProvider: SECONDARY,
      sideEffectState,
    });

    assert.equal(result.decision.condition, 'non_retryable_failure', sideEffectState);
    assert.equal(result.decision.action, 'escalate', sideEffectState);
    assert.equal(result.decision.reason, `side_effect_${sideEffectState}`, sideEffectState);
    assert.equal(result.decision.severity, 'critical', sideEffectState);
    assert.equal(result.decision.backoff, null, sideEffectState);
    assert.equal(result.state.runs[RUN_ID].backoff, null, sideEffectState);
    assert.equal(result.decision.reassign.allowed, false, sideEffectState);
    assert.deepEqual(result.decision.reassign.blockedReasons, [`side_effect_${sideEffectState}`], sideEffectState);
    assert.equal(result.decision.reassign.ownershipEpoch, 1, sideEffectState);
    assert.equal(result.state.runs[RUN_ID].retriesUsed, 1, sideEffectState);
    assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0, sideEffectState);
    assert.equal(result.state.runs[RUN_ID].provider, PRIMARY, sideEffectState);
    assert.equal(result.state.runs[RUN_ID].ownershipEpoch, 1, sideEffectState);
    assert.deepEqual(result.state.retryBudget, { limit: 2, used: 1, remaining: 1 }, sideEffectState);
    assert.deepEqual(result.decision.diagnostics.guidance, [
      'do_not_retry_or_reassign_until_side_effects_are_reconciled',
      'inspect_remote_state',
      'do_not_retry_failure',
      'handoff_recommended',
      'preserve_checkpoint',
      'escalate_to_owner',
    ], sideEffectState);
    assert.deepEqual(result.events.map((event) => event.type), [
      'watchdog.condition_detected',
      'watchdog.escalated',
    ], sideEffectState);
    assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false, sideEffectState);
    assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false, sideEffectState);
  }
});

test('W434-O2 quota + unsafe guidance adds reconciliation hints while normal quota, token-cap and safe guidance stays uncluttered', () => {
  const unsafeQuota = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-1' },
    alternateProvider: SECONDARY,
    sideEffectState: 'uncertain',
  });
  assert.equal(unsafeQuota.decision.action, 'escalate');
  assert.equal(unsafeQuota.decision.reason, 'side_effect_uncertain');
  assert.deepEqual(unsafeQuota.decision.diagnostics.guidance, [
    'do_not_retry_or_reassign_until_side_effects_are_reconciled',
    'inspect_remote_state',
    'do_not_retry_failure',
    'handoff_recommended',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);

  const safeQuotaEscalation = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-1' },
    sideEffectState: 'none',
  });
  assert.equal(safeQuotaEscalation.decision.action, 'escalate');
  assert.equal(safeQuotaEscalation.decision.reason, 'handoff_recommended');
  assert.deepEqual(safeQuotaEscalation.decision.diagnostics.guidance, [
    'do_not_retry_failure',
    'handoff_recommended',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);

  const safeQuotaHandoff = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-1' },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
  });
  assert.equal(safeQuotaHandoff.decision.action, 'reassign');
  assert.equal(safeQuotaHandoff.decision.reason, 'handoff_recommended');
  assert.deepEqual(safeQuotaHandoff.decision.diagnostics.guidance, [
    'do_not_retry_failure',
    'handoff_recommended',
    'preserve_checkpoint',
  ]);

  const safeTokenCap = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-1' },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
    tokensUsed: POLICY.tokenCap,
  });
  assert.equal(safeTokenCap.decision.action, 'escalate');
  assert.deepEqual(safeTokenCap.decision.diagnostics.guidance, [
    'stop_further_provider_calls_for_this_run',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);
});

test('W434-O2 token cap + unsafe side effects also carries reconciliation hints without adding retryability', () => {
  const result = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-1' },
    alternateProvider: SECONDARY,
    sideEffectState: 'quarantined',
    tokensUsed: POLICY.tokenCap,
  });

  assert.equal(result.decision.condition, 'token_cap_exceeded');
  assert.deepEqual(result.decision.diagnostics.conditions, ['token_cap_exceeded', 'non_retryable_failure']);
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'token_cap_exceeded');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.reassign, null);
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 0);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
  assert.deepEqual(result.decision.diagnostics.guidance, [
    'do_not_retry_or_reassign_until_side_effects_are_reconciled',
    'inspect_remote_state',
    'stop_further_provider_calls_for_this_run',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
});

test('W434-O2 ordinary unsafe side-effect guidance order is unchanged for non-quota conditions', () => {
  const prior = pendingRetryState();
  const result = observe(prior, 4, T0 + 300, {
    failure: transientFailure,
    sideEffectState: 'uncertain',
  });
  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'side_effect_uncertain');
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.deepEqual(result.decision.diagnostics.guidance, [
    'do_not_retry_or_reassign_until_side_effects_are_reconciled',
    'inspect_remote_state',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);
});

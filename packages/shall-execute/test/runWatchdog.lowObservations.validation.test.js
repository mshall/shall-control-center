// SW-456 / P1-04 / R05 — independent validation of the SW-448 fixes for
// W434-O1 (precedence escalations clear a prior pending retry schedule) and
// W434-O2 (unsafe side-effect guidance includes reconciliation hints).
//
// SW-459 follow-up: the W456-F1 residual recorded in that validation report
// (expired state.runs[*].backoff retained on the retry-exhausted
// safe_reassignment-blocked escalation) is fixed; the "W456-F1 fixed by
// SW-459" test below is its defect probe.
//
// VALIDATION ONLY: no product source was edited. These fixtures are authored
// independently of the SW-448 regression file and drive only the pure
// runWatchdog reducer plus the real failover classifier. All observations are
// synthetic and deterministic; no live provider, worker, tool, network, clock,
// timer or database is used.
//
// Evidence: reports/evidence/v7-watchdog-low-observations-validation-2026-12-23.json
// Report: docs/implementation/workstreams/v7-watchdog-low-observations-validation.md

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  CONDITION_PRIORITY,
  SAFE_RECOVERY_SIDE_EFFECT_STATES,
  applyWatchdogObservation,
  createWatchdogState,
  serializeWatchdogDecision,
  serializeWatchdogState,
} from '../src/runWatchdog.js';
import { classifyProviderFailure } from '../../shall-router/src/failover.js';

const T0 = 1_600_000;
const RUN_ID = 'w456-low-observations-validation-run';
const PRIMARY = 'primary';
const SECONDARY = 'secondary';
const UNSAFE_SIDE_EFFECT_STATES = ['in_flight', 'uncertain', 'quarantined'];
const SIDE_EFFECT_HINTS = [
  'do_not_retry_or_reassign_until_side_effects_are_reconciled',
  'inspect_remote_state',
];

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

const quota = classifyProviderFailure({
  output: 'Error: You have exceeded your quota for this billing period',
});
const rateLimited = classifyProviderFailure({ output: 'HTTP 429 Too Many Requests' });

const quotaFailure = {
  signature: quota.state,
  kind: quota.state,
  retryable: quota.retryable,
  handoffRecommended: quota.handoffRecommended,
};
const transientFailure = {
  signature: rateLimited.state,
  kind: rateLimited.state,
  retryable: rateLimited.retryable,
  handoffRecommended: rateLimited.handoffRecommended,
};

const observe = (state, seq, at, extra = {}) => applyWatchdogObservation(state, {
  seq,
  at,
  runId: RUN_ID,
  provider: PRIMARY,
  heartbeatAt: at,
  progressTokens: 0,
  ...extra,
});

/**
 * Drive the two-failure repeated_failure ladder: continue at seq 1, retry at
 * seq 2 with attempt 1 scheduled for T0+200 -> T0+2_200 and one shared budget
 * unit consumed (limit 2, used 1, remaining 1).
 */
function pendingRetry() {
  let state = createWatchdogState(POLICY);
  const first = observe(state, 1, T0 + 100, { failure: transientFailure });
  state = first.state;
  assert.equal(first.decision.action, 'continue');
  assert.equal(first.decision.condition, 'healthy');

  const second = observe(state, 2, T0 + 200, { failure: transientFailure });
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
  assert.deepEqual(second.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.equal(second.events.some((event) => event.type === 'watchdog.retry_scheduled'), true);
  return second.state;
}

/** Decision fields that must not change merely because a prior backoff existed. */
function recoveryView(decision) {
  return {
    provider: decision.provider,
    condition: decision.condition,
    severity: decision.severity,
    action: decision.action,
    reason: decision.reason,
    checkpoint: decision.checkpoint,
    backoff: decision.backoff,
    reassign: decision.reassign,
    conditions: decision.diagnostics.conditions,
    blockedReasons: decision.diagnostics.blockedReasons,
    guidance: decision.diagnostics.guidance,
    thresholds: decision.diagnostics.thresholds,
  };
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/**
 * Detector for the post-escalation invariants W434-O1 is about. Applied to the
 * real fixed result it returns []; applied to a deliberately broken caller
 * state it names the stale-backoff violation (negative control below).
 */
function precedenceHygieneViolations(before, after) {
  const violations = [];
  const priorRun = before.runs[RUN_ID];
  const nextRun = after.state.runs[RUN_ID];
  if (after.decision.action !== 'escalate') violations.push('not_escalated');
  if (after.decision.backoff !== null) violations.push('decision_backoff_not_null');
  if (nextRun.backoff !== null) violations.push('run_backoff_not_cleared');
  if (nextRun.retriesUsed !== priorRun.retriesUsed) violations.push('retries_used_changed');
  if (JSON.stringify(after.state.retryBudget) !== JSON.stringify(before.retryBudget)) violations.push('retry_budget_changed');
  if (nextRun.reassignmentsUsed !== priorRun.reassignmentsUsed) violations.push('reassignments_changed');
  if (nextRun.provider !== priorRun.provider) violations.push('provider_changed');
  if (nextRun.ownershipEpoch !== priorRun.ownershipEpoch) violations.push('ownership_epoch_changed');
  return violations;
}

/**
 * A deliberately broken caller: it lets the pure reducer run, then re-merges
 * the previous run record's backoff onto the new state (a stale-write bug).
 * This stays inside the test process; it does not alter product source.
 */
function brokenCallerReappliesPriorBackoff(before, observation) {
  const result = applyWatchdogObservation(before, observation);
  const stale = before.runs[RUN_ID].backoff;
  const damagedRun = { ...result.state.runs[RUN_ID], backoff: stale };
  return {
    ...result,
    state: {
      ...result.state,
      runs: { ...result.state.runs, [RUN_ID]: damagedRun },
    },
  };
}

test('fixtures: the real classifier gives quota non-retryable handoff and rate-limit retryable flags; precedence is token cap then non-retryable then unsafe', () => {
  assert.deepEqual(
    { state: quota.state, retryable: quota.retryable, handoffRecommended: quota.handoffRecommended },
    { state: 'quota_exhausted', retryable: false, handoffRecommended: true },
  );
  assert.equal(rateLimited.state, 'rate_limited');
  assert.equal(rateLimited.retryable, true);
  assert.deepEqual([...SAFE_RECOVERY_SIDE_EFFECT_STATES], ['none', 'reconciled']);
  assert.deepEqual([...UNSAFE_SIDE_EFFECT_STATES], ['in_flight', 'uncertain', 'quarantined']);
  assert.ok(CONDITION_PRIORITY.indexOf('token_cap_exceeded') < CONDITION_PRIORITY.indexOf('non_retryable_failure'));
  assert.ok(CONDITION_PRIORITY.indexOf('non_retryable_failure') < CONDITION_PRIORITY.indexOf('repeated_failure'));
});

test('W434-O1 token_cap_exceeded precedence clears pending state backoff while action, reason, reassign, retriesUsed and budget match the no-backoff baseline', () => {
  const prior = pendingRetry();
  const priorRun = structuredClone(prior.runs[RUN_ID]);
  const priorBudget = structuredClone(prior.retryBudget);
  const observation = {
    failure: quotaFailure,
    checkpoint: { id: 'cp-token' },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
    tokensUsed: POLICY.tokenCap,
  };

  const result = observe(prior, 3, T0 + 700, observation);

  assert.equal(result.decision.condition, 'token_cap_exceeded');
  assert.deepEqual(result.decision.diagnostics.conditions, ['token_cap_exceeded', 'non_retryable_failure']);
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'token_cap_exceeded');
  assert.equal(result.decision.severity, 'critical');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.reassign, null);
  assert.deepEqual(result.decision.diagnostics.guidance, [
    'stop_further_provider_calls_for_this_run',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);
  assert.deepEqual(result.decision.diagnostics.blockedReasons, []);
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
  assert.deepEqual(result.events.map((event) => event.type), [
    'watchdog.condition_detected',
    'watchdog.escalated',
  ]);

  assert.equal(priorRun.backoff !== null, true, 'fixture must start with a pending retry schedule');
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, priorRun.retriesUsed);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, priorRun.reassignmentsUsed);
  assert.equal(result.state.runs[RUN_ID].provider, priorRun.provider);
  assert.equal(result.state.runs[RUN_ID].ownershipEpoch, priorRun.ownershipEpoch);
  assert.deepEqual(result.state.retryBudget, priorBudget);

  const fresh = observe(createWatchdogState(POLICY), 1, T0 + 700, observation);
  assert.deepEqual(recoveryView(result.decision), recoveryView(fresh.decision));
  assert.equal(fresh.decision.action, 'escalate');
});

test('W434-O1 unsafe sideEffectState precedence clears pending state backoff for in_flight, uncertain and quarantined with identical decision semantics', () => {
  for (const sideEffectState of UNSAFE_SIDE_EFFECT_STATES) {
    const prior = pendingRetry();
    const priorRun = structuredClone(prior.runs[RUN_ID]);
    const priorBudget = structuredClone(prior.retryBudget);
    const checkpointId = `cp-${sideEffectState}`;
    const observation = {
      failure: quotaFailure,
      checkpoint: { id: checkpointId },
      alternateProvider: SECONDARY,
      sideEffectState,
    };

    const result = observe(prior, 3, T0 + 700, observation);

    assert.equal(result.decision.condition, 'non_retryable_failure', sideEffectState);
    assert.equal(result.decision.action, 'escalate', sideEffectState);
    assert.equal(result.decision.reason, `side_effect_${sideEffectState}`, sideEffectState);
    assert.equal(result.decision.severity, 'critical', sideEffectState);
    assert.equal(result.decision.backoff, null, sideEffectState);
    assert.deepEqual(result.decision.reassign, {
      allowed: false,
      reason: `side_effect_${sideEffectState}`,
      blockedReasons: [`side_effect_${sideEffectState}`],
      fromProvider: PRIMARY,
      toProvider: SECONDARY,
      checkpointId,
      invalidatePreviousWorker: false,
      ownershipEpoch: 1,
    }, sideEffectState);
    assert.deepEqual(result.decision.diagnostics.guidance, [
      ...SIDE_EFFECT_HINTS,
      'do_not_retry_failure',
      'handoff_recommended',
      'preserve_checkpoint',
      'escalate_to_owner',
    ], sideEffectState);

    assert.equal(result.state.runs[RUN_ID].backoff, null, sideEffectState);
    assert.equal(result.state.runs[RUN_ID].retriesUsed, priorRun.retriesUsed, sideEffectState);
    assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, priorRun.reassignmentsUsed, sideEffectState);
    assert.equal(result.state.runs[RUN_ID].provider, priorRun.provider, sideEffectState);
    assert.equal(result.state.runs[RUN_ID].ownershipEpoch, priorRun.ownershipEpoch, sideEffectState);
    assert.deepEqual(result.state.retryBudget, priorBudget, sideEffectState);
    assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false, sideEffectState);
    assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false, sideEffectState);
    assert.deepEqual(result.events.map((event) => event.type), [
      'watchdog.condition_detected',
      'watchdog.escalated',
    ], sideEffectState);

    const fresh = observe(createWatchdogState(POLICY), 1, T0 + 700, observation);
    assert.deepEqual(recoveryView(result.decision), recoveryView(fresh.decision), sideEffectState);
  }
});

test('W434-O1+O2 token cap with an unsafe sideEffectState clears pending backoff, keeps token-cap precedence and includes both hint families', () => {
  const prior = pendingRetry();
  const priorRun = structuredClone(prior.runs[RUN_ID]);
  const priorBudget = structuredClone(prior.retryBudget);
  const observation = {
    failure: quotaFailure,
    checkpoint: { id: 'cp-cap-unsafe' },
    alternateProvider: SECONDARY,
    sideEffectState: 'quarantined',
    tokensUsed: POLICY.tokenCap,
  };

  const result = observe(prior, 3, T0 + 700, observation);

  assert.equal(result.decision.condition, 'token_cap_exceeded');
  assert.deepEqual(result.decision.diagnostics.conditions, ['token_cap_exceeded', 'non_retryable_failure']);
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'token_cap_exceeded');
  assert.equal(result.decision.severity, 'critical');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.reassign, null);
  assert.deepEqual(result.decision.diagnostics.guidance, [
    ...SIDE_EFFECT_HINTS,
    'stop_further_provider_calls_for_this_run',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.equal(result.state.runs[RUN_ID].retriesUsed, priorRun.retriesUsed);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, priorRun.reassignmentsUsed);
  assert.equal(result.state.runs[RUN_ID].provider, priorRun.provider);
  assert.equal(result.state.runs[RUN_ID].ownershipEpoch, priorRun.ownershipEpoch);
  assert.deepEqual(result.state.retryBudget, priorBudget);
  assert.deepEqual(result.events.map((event) => event.type), [
    'watchdog.condition_detected',
    'watchdog.escalated',
  ]);

  const fresh = observe(createWatchdogState(POLICY), 1, T0 + 700, observation);
  assert.deepEqual(recoveryView(result.decision), recoveryView(fresh.decision));
});

test('W434-O2 safe/normal guidance is not cluttered with side-effect hints', () => {
  const healthy = observe(createWatchdogState(POLICY), 1, T0, {});
  assert.equal(healthy.decision.action, 'continue');
  assert.deepEqual(healthy.decision.diagnostics.guidance, []);

  let retryState = createWatchdogState(POLICY);
  const firstTransient = observe(retryState, 1, T0 + 100, { failure: transientFailure });
  retryState = firstTransient.state;
  const retry = observe(retryState, 2, T0 + 200, { failure: transientFailure });
  assert.equal(retry.decision.action, 'retry');
  assert.deepEqual(retry.decision.diagnostics.guidance, []);
  assert.equal(retry.decision.diagnostics.guidance.some((hint) => SIDE_EFFECT_HINTS.includes(hint)), false);

  const safeQuotaEscalation = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-safe-escalate' },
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

  const safeQuotaReassign = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-safe-reassign' },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
  });
  assert.equal(safeQuotaReassign.decision.action, 'reassign');
  assert.equal(safeQuotaReassign.decision.reason, 'handoff_recommended');
  assert.deepEqual(safeQuotaReassign.decision.diagnostics.guidance, [
    'do_not_retry_failure',
    'handoff_recommended',
    'preserve_checkpoint',
  ]);

  const reconciledQuotaReassign = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-reconciled' },
    alternateProvider: SECONDARY,
    sideEffectState: 'reconciled',
  });
  assert.equal(reconciledQuotaReassign.decision.action, 'reassign');
  assert.deepEqual(reconciledQuotaReassign.decision.diagnostics.guidance, [
    'do_not_retry_failure',
    'handoff_recommended',
    'preserve_checkpoint',
  ]);

  const safeTokenCap = observe(createWatchdogState(POLICY), 1, T0, {
    tokensUsed: POLICY.tokenCap,
    sideEffectState: 'none',
  });
  assert.equal(safeTokenCap.decision.action, 'escalate');
  assert.equal(safeTokenCap.decision.reason, 'token_cap_exceeded');
  assert.deepEqual(safeTokenCap.decision.diagnostics.guidance, [
    'stop_further_provider_calls_for_this_run',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);

  for (const decision of [
    healthy.decision,
    retry.decision,
    safeQuotaEscalation.decision,
    safeQuotaReassign.decision,
    reconciledQuotaReassign.decision,
    safeTokenCap.decision,
  ]) {
    assert.equal(decision.diagnostics.guidance.some((hint) => SIDE_EFFECT_HINTS.includes(hint)), false);
  }
});

test('quota non-retryable/handoff policy still holds: first quota hands off or escalates, repeated quotas never retry, handoff:false and omitted handoff escalate non_retryable_failure', () => {
  const firstHandoff = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    checkpoint: { id: 'cp-handoff' },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
  });
  assert.equal(firstHandoff.decision.condition, 'non_retryable_failure');
  assert.equal(firstHandoff.decision.action, 'reassign');
  assert.equal(firstHandoff.decision.reason, 'handoff_recommended');
  assert.equal(firstHandoff.decision.provider, SECONDARY);
  assert.equal(firstHandoff.state.runs[RUN_ID].ownershipEpoch, 2);
  assert.equal(firstHandoff.state.runs[RUN_ID].retriesUsed, 0);
  assert.equal(firstHandoff.state.runs[RUN_ID].reassignmentsUsed, 1);
  assert.deepEqual(firstHandoff.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(firstHandoff.decision.diagnostics.guidance, [
    'do_not_retry_failure',
    'handoff_recommended',
    'preserve_checkpoint',
  ]);
  assert.deepEqual(firstHandoff.events.map((event) => event.type), [
    'watchdog.condition_detected',
    'watchdog.checkpoint_recommended',
    'watchdog.reassign_requested',
  ]);
  assert.equal(firstHandoff.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);

  const secondQuota = observe(firstHandoff.state, 2, T0 + 100, {
    provider: SECONDARY,
    failure: quotaFailure,
  });
  assert.equal(secondQuota.decision.action, 'escalate');
  assert.equal(secondQuota.decision.reason, 'handoff_recommended');
  assert.equal(secondQuota.decision.reassign.allowed, false);
  assert.deepEqual(secondQuota.decision.reassign.blockedReasons, ['reassign_limit_reached', 'alternate_provider_required']);
  assert.equal(secondQuota.state.runs[RUN_ID].retriesUsed, 0);
  assert.equal(secondQuota.state.runs[RUN_ID].reassignmentsUsed, 1);
  assert.deepEqual(secondQuota.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(secondQuota.decision.diagnostics.guidance, [
    'do_not_retry_failure',
    'handoff_recommended',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);
  assert.equal(secondQuota.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);

  const blockedHandoff = observe(createWatchdogState(POLICY), 1, T0, {
    failure: quotaFailure,
    sideEffectState: 'none',
  });
  assert.equal(blockedHandoff.decision.action, 'escalate');
  assert.equal(blockedHandoff.decision.reason, 'handoff_recommended');
  assert.equal(blockedHandoff.decision.reassign.allowed, false);
  assert.ok(blockedHandoff.decision.reassign.blockedReasons.includes('checkpoint_missing'));
  assert.ok(blockedHandoff.decision.reassign.blockedReasons.includes('alternate_provider_required'));
  assert.equal(blockedHandoff.state.runs[RUN_ID].retriesUsed, 0);
  assert.deepEqual(blockedHandoff.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
  assert.deepEqual(blockedHandoff.decision.diagnostics.guidance, [
    'do_not_retry_failure',
    'handoff_recommended',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);

  const noHandoff = observe(createWatchdogState(POLICY), 1, T0, {
    failure: { signature: 'quota_exhausted', kind: 'quota_exhausted', retryable: false, handoffRecommended: false },
    checkpoint: { id: 'cp-no-handoff' },
    alternateProvider: SECONDARY,
  });
  assert.equal(noHandoff.decision.action, 'escalate');
  assert.equal(noHandoff.decision.reason, 'non_retryable_failure');
  assert.equal(noHandoff.decision.reassign, null);
  assert.equal(noHandoff.state.runs[RUN_ID].retriesUsed, 0);
  assert.deepEqual(noHandoff.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
  assert.deepEqual(noHandoff.decision.diagnostics.guidance, [
    'do_not_retry_failure',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);

  const omittedHandoff = observe(createWatchdogState(POLICY), 1, T0, {
    failure: { signature: 'quota_exhausted', kind: 'quota_exhausted', retryable: false },
    checkpoint: { id: 'cp-omitted-handoff' },
    alternateProvider: SECONDARY,
  });
  assert.equal(omittedHandoff.decision.action, 'escalate');
  assert.equal(omittedHandoff.decision.reason, 'non_retryable_failure');
  assert.equal(omittedHandoff.decision.reassign, null);
  assert.deepEqual(omittedHandoff.decision.diagnostics.guidance, [
    'do_not_retry_failure',
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);

  let repeated = createWatchdogState(POLICY);
  for (let seq = 1; seq <= 4; seq += 1) {
    const step = observe(repeated, seq, T0 + seq * 100, {
      failure: { signature: 'quota_exhausted', kind: 'quota_exhausted', retryable: false, handoffRecommended: false },
    });
    repeated = step.state;
    assert.equal(step.decision.condition, 'non_retryable_failure');
    assert.equal(step.decision.action, 'escalate');
    assert.equal(step.decision.reason, 'non_retryable_failure');
    assert.equal(step.decision.backoff, null);
    assert.equal(step.state.runs[RUN_ID].retriesUsed, 0);
    assert.deepEqual(step.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
    assert.equal(step.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
    assert.equal(step.decision.diagnostics.guidance.includes('handoff_recommended'), false);
  }
  assert.deepEqual(repeated.runs[RUN_ID].lastDecision.diagnostics.conditions, ['non_retryable_failure', 'repeated_failure']);
});

test('ordinary non-quota unsafe side-effect guidance still starts with the reconciliation hints and unchanged order', () => {
  let state = pendingRetry();
  const result = observe(state, 3, T0 + 700, {
    failure: transientFailure,
    sideEffectState: 'uncertain',
  });
  state = result.state;
  assert.equal(result.decision.condition, 'repeated_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'side_effect_uncertain');
  assert.equal(result.state.runs[RUN_ID].backoff, null);
  assert.deepEqual(result.decision.diagnostics.guidance, [
    ...SIDE_EFFECT_HINTS,
    'preserve_checkpoint',
    'escalate_to_owner',
  ]);
  assert.equal(state.runs[RUN_ID].backoff, null);
});

test('purity: deep-frozen state and observations are untouched, positive precedence cases are deterministic, and runWatchdog.js has no import/clock/random/IO surface', () => {
  const scenarios = [
    {
      name: 'token_cap_exceeded',
      extra: {
        failure: quotaFailure,
        checkpoint: { id: 'cp-freeze-token' },
        alternateProvider: SECONDARY,
        sideEffectState: 'none',
        tokensUsed: POLICY.tokenCap,
      },
    },
    {
      name: 'token_cap_exceeded+quarantined',
      extra: {
        failure: quotaFailure,
        checkpoint: { id: 'cp-freeze-token-unsafe' },
        alternateProvider: SECONDARY,
        sideEffectState: 'quarantined',
        tokensUsed: POLICY.tokenCap,
      },
    },
    ...UNSAFE_SIDE_EFFECT_STATES.map((sideEffectState) => ({
      name: `side_effect_${sideEffectState}`,
      extra: {
        failure: quotaFailure,
        checkpoint: { id: `cp-freeze-${sideEffectState}` },
        alternateProvider: SECONDARY,
        sideEffectState,
      },
    })),
  ];

  for (const { name, extra } of scenarios) {
    const base = pendingRetry();
    const frozenState = deepFreeze(base);
    const stateBefore = JSON.stringify(frozenState);
    const observation = deepFreeze({
      seq: 3,
      at: T0 + 700,
      runId: RUN_ID,
      provider: PRIMARY,
      heartbeatAt: T0 + 700,
      progressTokens: 0,
      ...extra,
    });
    const observationBefore = JSON.stringify(observation);

    const first = applyWatchdogObservation(frozenState, observation);
    const second = applyWatchdogObservation(frozenState, observation);

    assert.equal(JSON.stringify(frozenState), stateBefore, name);
    assert.equal(JSON.stringify(observation), observationBefore, name);
    assert.notEqual(first.state, frozenState, name);
    assert.equal(first.decision.action, 'escalate', name);
    assert.equal(first.decision.backoff, null, name);
    assert.equal(first.state.runs[RUN_ID].backoff, null, name);
    assert.equal(serializeWatchdogState(first.state), serializeWatchdogState(second.state), name);
    assert.equal(serializeWatchdogDecision(first.decision), serializeWatchdogDecision(second.decision), name);
    assert.deepEqual(first.events, second.events, name);
  }

  const source = readFileSync(new URL('../src/runWatchdog.js', import.meta.url), 'utf8');
  assert.equal(/^\s*import\s/m.test(source), false, 'runWatchdog.js must stay free of import declarations');
  assert.equal(
    /\bDate\.now\b|\bnew Date\b|\bMath\.random\b|\bsetTimeout\b|\bsetInterval\b|\bsetImmediate\b|\bprocess\.|\bfetch\s*\(|\brequire\s*\(|\bchild_process\b|\bnode:(?:fs|http|https|net|child_process)\b/.test(source),
    false,
    'runWatchdog.js must stay free of clock/random/IO/process tokens',
  );
});

test('negative control: a deliberately broken caller that re-applies the prior backoff is detected, and the stale schedule changes the next decision to wait/backoff_pending', () => {
  const prior = pendingRetry();
  const observation = {
    failure: quotaFailure,
    checkpoint: { id: 'cp-negative' },
    alternateProvider: SECONDARY,
    sideEffectState: 'uncertain',
  };

  const fixed = observe(prior, 3, T0 + 700, observation);
  assert.deepEqual(precedenceHygieneViolations(prior, fixed), []);
  assert.equal(fixed.decision.action, 'escalate');
  assert.equal(fixed.decision.reason, 'side_effect_uncertain');
  assert.equal(fixed.state.runs[RUN_ID].backoff, null);

  const wireObservation = {
    seq: 3,
    at: T0 + 700,
    runId: RUN_ID,
    provider: PRIMARY,
    heartbeatAt: T0 + 700,
    progressTokens: 0,
    ...observation,
  };
  const broken = brokenCallerReappliesPriorBackoff(prior, wireObservation);
  assert.equal(broken.decision.action, 'escalate');
  assert.equal(broken.decision.reason, 'side_effect_uncertain');
  assert.equal(broken.decision.backoff, null);
  assert.deepEqual(broken.state.runs[RUN_ID].backoff, prior.runs[RUN_ID].backoff);
  assert.deepEqual(precedenceHygieneViolations(prior, broken), ['run_backoff_not_cleared']);

  const brokenToken = brokenCallerReappliesPriorBackoff(prior, {
    ...wireObservation,
    failure: quotaFailure,
    checkpoint: { id: 'cp-negative-token' },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
    tokensUsed: POLICY.tokenCap,
  });
  assert.equal(brokenToken.decision.reason, 'token_cap_exceeded');
  assert.deepEqual(precedenceHygieneViolations(prior, brokenToken), ['run_backoff_not_cleared']);

  // Behavioural consequence of the stale schedule: after the side effects are
  // reconciled and the next normal condition appears before the old
  // nextRetryAt, the fixed state schedules retry attempt 2 while the broken
  // state wrongly returns wait/backoff_pending.
  const nextObservation = {
    failure: transientFailure,
    sideEffectState: 'reconciled',
  };
  const fixedNext = observe(fixed.state, 4, T0 + 1_000, nextObservation);
  assert.equal(fixedNext.decision.condition, 'stalled');
  assert.equal(fixedNext.decision.action, 'retry');
  assert.equal(fixedNext.decision.reason, 'backoff_scheduled');
  assert.deepEqual(fixedNext.decision.backoff, {
    attempt: 2,
    delayMs: 4_000,
    nextRetryAt: T0 + 5_000,
    remainingMs: 4_000,
  });
  assert.equal(fixedNext.state.runs[RUN_ID].retriesUsed, 2);
  assert.deepEqual(fixedNext.state.retryBudget, { limit: 2, used: 2, remaining: 0 });

  const brokenNext = observe(broken.state, 4, T0 + 1_000, nextObservation);
  assert.equal(brokenNext.decision.condition, 'stalled');
  assert.equal(brokenNext.decision.action, 'wait');
  assert.equal(brokenNext.decision.reason, 'backoff_pending');
  assert.deepEqual(brokenNext.decision.backoff, {
    attempt: 1,
    delayMs: 2_000,
    nextRetryAt: T0 + 2_200,
    remainingMs: 1_200,
  });
  assert.equal(brokenNext.state.runs[RUN_ID].retriesUsed, 1);
  assert.deepEqual(brokenNext.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
});

test('W456-F1 fixed by SW-459: retry-exhausted safe_reassignment-blocked escalation clears the expired state backoff and preserves action, reason, retries and budget', () => {
  const pending = pendingRetry(); // attempt 1, nextRetryAt T0+2200
  const second = observe(pending, 3, T0 + 2_200, { failure: transientFailure });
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
  assert.equal(second.state.runs[RUN_ID].backoff.nextRetryAt <= T0 + 7_000, true, 'fixture schedule is expired at the escalation');

  const result = observe(second.state, 4, T0 + 7_000, { failure: transientFailure });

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
  assert.equal(result.state.runs[RUN_ID].retriesUsed, 2);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
  assert.deepEqual(precedenceHygieneViolations(second.state, result), []);
});

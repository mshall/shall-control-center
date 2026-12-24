// SW-434 / R05 — independent validation of the SW-425 quota_exhausted
// non-retryable watchdog policy on base 9ca9b832 (which includes the SW-428
// app.js +17-line release-provenance merge).
//
// VALIDATION ONLY: no product source edits. Every fixture drives the pure
// runWatchdog reducer and the real failover classifier with synthetic,
// deterministic observations. No live provider, worker, tool, network, DB or
// timer is exercised.
//
// Covered: quota_exhausted(retryable:false) first-failure non_retryable_failure
// -> immediate handoff/escalate; zero retry_scheduled; retriesUsed 0; budget
// intact on escalation (one shared unit on a successful safe reassign); pending
// backoff cleared; handoffRecommended:false; unsafe sideEffectState and token
// cap precedence; retryable:true transient still bounded [1000, 2000]; flag
// validation, omitted-flag persistence, latest-explicit override and reset on
// different signature/progress/success/failure:null; omitted-flags legacy
// behavior; purity. Low observations W434-O1/O2 were recorded in the evidence;
// SW-448 fixed both (see packages/shall-execute/test/runWatchdog.precedenceCleanup.test.js).
//
// Evidence: reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json
// Report: docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md
//
// SW-471/R05 (branch swarm/v10-r05-fault-evidence-fingerprints-refresh, base
// bfcfeeac): provenance-only refresh after SW-448/SW-459 changed
// runWatchdog.js, SW-461/SW-445/SW-428 changed app.js, and SW-448 changed this
// test file (a later scenario assertion edit). The historical refresh values
// stay; fingerprintRefreshW471 records the chain to current bytes. Counts,
// digests, fixture facts and verdicts are unchanged.
// See docs/implementation/workstreams/v10-r05-fault-evidence-fingerprints-refresh.md.
//
// SW-482/R05 (branch swarm/v10-r05-fault-evidence-fingerprints-refresh-2,
// base 86f37fc5): provenance-only refresh after SW-473 wired the plugin action
// route through the action boundary and changed app.js. Historical refresh
// values stay; fingerprintRefreshW482 records the chain to current bytes.
// Counts, digests, fixture facts and verdicts are unchanged.
// See docs/implementation/workstreams/v10-r05-fault-evidence-fingerprints-refresh-2.md.
//
// SW-488/R05 (branch swarm/v10-r05-evidence-timestamp-chain-fix, base
// 0a5d36fa): W480-F1/F2 remediation cascaded through the referenced w417
// evidence JSON, its test and its doc. Historical refresh values stay;
// fingerprintRefreshW488 (w417 and w434 evidence) carries the chain to current
// bytes. Counts, digests, fixture facts and verdicts are unchanged.
// See docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md.
//
// SW-496/R05 (branch swarm/v10-r05-evidence-final-pin-refresh, base bec43408):
// SW-484's signing gate changed app.js from 997382 to 998704 bytes after the
// W488 pins. Historical refresh values stay; fingerprintRefreshW496 carries
// the chain to current bytes. Counts, digests, fixture facts and verdicts are
// unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-final-pin-refresh.md.
//
// SW-520/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w513, base f3c1d5c5):
// main's merge of SW-513's permission-admin change grew app.js from 998704 to
// 999014 bytes after the W496 pins. Historical refresh values stay;
// fingerprintRefreshW520 carries the chain to current bytes. Counts, digests,
// fixture facts and verdicts are unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w513.md.
//
// SW-529/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w521, base d1a7f94b):
// main's merge of SW-521's plugin health route grew app.js from 999014 to
// 999517 bytes after the W520 pins. Historical refresh values stay;
// fingerprintRefreshW529 carries the chain to current bytes. Counts, digests,
// fixture facts and verdicts are unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w521.md.
//
// SW-533/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w531, base 8f6fa92b):
// main's merge of SW-531's project graph owner GET route grew app.js from
// 999517 to 999858 bytes after the W529 pins. Historical refresh values stay;
// fingerprintRefreshW533 carries the chain to current bytes. Counts, digests,
// fixture facts and verdicts are unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w531.md.
//
// SW-550/R05 (branch swarm/v7-appjs-pins-after-w549, base eaea4553):
// main's merge of SW-549's runtime build observation grew app.js from
// 999858 to 999901 bytes after the W533 pins. Historical refresh values stay;
// fingerprintRefreshW550 carries the chain to current bytes. Counts, digests,
// fixture facts and verdicts are unchanged. See
// docs/implementation/workstreams/v7-appjs-pins-after-w549.md.
//
// SW-601/R05 (branch swarm/v7-r05-runtime-current-validation-reconcile, base 3aa3f402):
// later legitimate merges changed app.js to 1001927 bytes, v7Runtime.js to
// 99017 bytes and the w417 JSON/test/doc plus this test/doc after the W550
// pins. Historical refresh values stay; fingerprintRefreshW601 carries the
// chain to current bytes. Counts, digests, fixture facts and verdicts are
// unchanged. See
// docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  CONDITION_PRIORITY,
  applyWatchdogObservation,
  createWatchdogState,
  serializeWatchdogDecision,
  serializeWatchdogState,
} from '../../../packages/shall-execute/src/runWatchdog.js';
import { classifyProviderFailure } from '../../../packages/shall-router/src/failover.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const NEW_EVIDENCE_FILE = 'reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json';
const W417_EVIDENCE_FILE = 'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json';
const RUN_WATCHDOG_FILE = 'packages/shall-execute/src/runWatchdog.js';
const W417_TEST_FILE = 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js';
const W417_DOC_FILE = 'docs/implementation/workstreams/v10-r05-additional-fault-evidence.md';
const APP_FILE = 'apps/local-runtime/src/app.js';
const OWN_TEST_FILE = 'apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js';
const OWN_DOC_FILE = 'docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md';

const T0 = 1_000_000;
const RUN_ID = 'w434-watchdog-validation-run';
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
const unknown = classifyProviderFailure({ output: 'Something went wrong' });

const failureOf = (classification) => ({
  signature: classification.state,
  kind: classification.state,
  retryable: classification.retryable,
  handoffRecommended: classification.handoffRecommended,
});

const obs = (seq, at, extra = {}) => ({
  seq,
  at,
  runId: RUN_ID,
  provider: PRIMARY,
  heartbeatAt: at,
  progressTokens: 0,
  ...extra,
});

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

test('quota_exhausted retryable:false: first failure is non_retryable_failure, escalates, never retries, retriesUsed 0 and budget intact', () => {
  assert.deepEqual(
    { state: quota.state, retryable: quota.retryable, handoffRecommended: quota.handoffRecommended },
    { state: 'quota_exhausted', retryable: false, handoffRecommended: true },
  );
  assert.ok(CONDITION_PRIORITY.indexOf('token_cap_exceeded')
    < CONDITION_PRIORITY.indexOf('non_retryable_failure'));
  assert.ok(CONDITION_PRIORITY.indexOf('non_retryable_failure')
    < CONDITION_PRIORITY.indexOf('repeated_failure'));

  const first = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
    failure: failureOf(quota),
  }));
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
  assert.deepEqual(first.decision.diagnostics.conditions, ['non_retryable_failure']);
  assert.equal(first.state.runs[RUN_ID].retriesUsed, 0);
  assert.equal(first.state.runs[RUN_ID].reassignmentsUsed, 0);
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
  for (const required of [
    'do_not_retry_failure', 'handoff_recommended', 'preserve_checkpoint', 'escalate_to_owner',
  ]) {
    assert.ok(first.decision.diagnostics.guidance.includes(required), `guidance includes ${required}`);
  }
  assert.equal(first.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);

  // Repeated quota failures stay non-retryable (even past repeatedFailureThreshold),
  // emit no further events, never retry and never touch the shared budget.
  let current = first;
  let retryScheduledTotal = 0;
  for (let index = 2; index <= 6; index += 1) {
    const result = applyWatchdogObservation(current.state, obs(index, T0 + index * 100, {
      failure: failureOf(quota),
    }));
    assert.equal(result.decision.condition, 'non_retryable_failure');
    assert.equal(result.decision.action, 'escalate');
    assert.equal(result.decision.reason, 'handoff_recommended');
    assert.equal(result.decision.diagnostics.evidence.consecutiveFailures, index);
    assert.equal(result.decision.diagnostics.evidence.retriesUsed, 0);
    assert.deepEqual(result.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
    assert.equal(result.decision.backoff, null);
    assert.equal(result.decision.reassign.allowed, false);
    assert.deepEqual(result.events, []);
    retryScheduledTotal += result.events
      .filter((event) => event.type === 'watchdog.retry_scheduled').length;
    current = result;
  }
  assert.equal(retryScheduledTotal, 0);
  assert.ok(current.decision.diagnostics.conditions.includes('non_retryable_failure'));
  assert.ok(current.decision.diagnostics.conditions.includes('repeated_failure'));
  assert.equal(current.decision.diagnostics.conditions[0], 'non_retryable_failure');
  assert.equal(current.decision.diagnostics.evidence.retriesUsed, 0);
  assert.deepEqual(current.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
});

test('quota_exhausted handoffRecommended:true with safe gates reassigns once, never retries, and spends one shared budget unit', () => {
  const safeExtra = {
    checkpoint: { id: 'cp-1', at: T0 },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
  };
  const first = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
    failure: failureOf(quota), ...safeExtra,
  }));
  assert.equal(first.decision.condition, 'non_retryable_failure');
  assert.equal(first.decision.action, 'reassign');
  assert.equal(first.decision.reason, 'handoff_recommended');
  assert.equal(first.decision.provider, SECONDARY);
  assert.equal(first.decision.reassign.allowed, true);
  assert.equal(first.decision.reassign.fromProvider, PRIMARY);
  assert.equal(first.decision.reassign.toProvider, SECONDARY);
  assert.equal(first.decision.reassign.checkpointId, 'cp-1');
  assert.equal(first.decision.reassign.ownershipEpoch, 2);
  assert.deepEqual(first.decision.reassign.blockedReasons, []);
  assert.equal(first.decision.diagnostics.evidence.retriesUsed, 0);
  assert.equal(first.state.runs[RUN_ID].retriesUsed, 0);
  assert.equal(first.state.runs[RUN_ID].reassignmentsUsed, 1);
  assert.equal(first.state.runs[RUN_ID].ownershipEpoch, 2);
  assert.equal(first.state.runs[RUN_ID].provider, SECONDARY);
  assert.equal(first.state.runs[RUN_ID].backoff, null);
  assert.deepEqual(first.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.deepEqual(first.events.map((event) => event.type), [
    'watchdog.condition_detected',
    'watchdog.checkpoint_recommended',
    'watchdog.reassign_requested',
  ]);
  assert.equal(first.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);

  const second = applyWatchdogObservation(first.state, {
    seq: 2,
    at: T0 + 1_000,
    runId: RUN_ID,
    provider: SECONDARY,
    heartbeatAt: T0 + 1_000,
    progressTokens: 0,
    failure: failureOf(quota),
  });
  assert.equal(second.decision.condition, 'non_retryable_failure');
  assert.equal(second.decision.action, 'escalate');
  assert.equal(second.decision.reason, 'handoff_recommended');
  assert.ok(second.decision.reassign.blockedReasons.includes('reassign_limit_reached'));
  assert.equal(second.decision.diagnostics.evidence.retriesUsed, 0);
  assert.equal(second.state.runs[RUN_ID].retriesUsed, 0);
  assert.deepEqual(second.state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.equal(second.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
});

test('handoffRecommended:false (and omitted) retryable:false escalates with non_retryable_failure and never reassigns or retries', () => {
  const safeExtra = { checkpoint: { id: 'cp-1' }, alternateProvider: SECONDARY };
  assert.deepEqual(
    { state: unknown.state, retryable: unknown.retryable, handoffRecommended: unknown.handoffRecommended },
    { state: 'unknown', retryable: false, handoffRecommended: false },
  );
  const result = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
    failure: failureOf(unknown), ...safeExtra,
  }));
  assert.equal(result.decision.condition, 'non_retryable_failure');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'non_retryable_failure');
  assert.equal(result.decision.reassign, null);
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.diagnostics.evidence.retriesUsed, 0);
  assert.equal(result.decision.diagnostics.evidence.lastFailureRetryable, false);
  assert.equal(result.decision.diagnostics.evidence.lastFailureHandoffRecommended, false);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.equal(result.state.runs[RUN_ID].ownershipEpoch, 1);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
  assert.ok(result.decision.diagnostics.guidance.includes('do_not_retry_failure'));
  assert.ok(result.decision.diagnostics.guidance.includes('escalate_to_owner'));
  assert.equal(result.decision.diagnostics.guidance.includes('handoff_recommended'), false);

  const omitted = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
    failure: { signature: 'classified-no-handoff', kind: 'other', retryable: false },
    ...safeExtra,
  }));
  assert.equal(omitted.decision.condition, 'non_retryable_failure');
  assert.equal(omitted.decision.action, 'escalate');
  assert.equal(omitted.decision.reason, 'non_retryable_failure');
  assert.equal(omitted.decision.reassign, null);
  assert.equal(omitted.decision.diagnostics.evidence.lastFailureHandoffRecommended, null);
  assert.equal(omitted.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.deepEqual(omitted.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
});

test('unsafe sideEffectState wins over quota handoff and retry: side_effect_<state> escalation, no retry, no reassign, budget intact', () => {
  for (const state of ['in_flight', 'uncertain', 'quarantined']) {
    const result = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
      failure: failureOf(quota),
      checkpoint: { id: 'cp-1', at: T0 },
      alternateProvider: SECONDARY,
      sideEffectState: state,
    }));
    assert.equal(result.decision.condition, 'non_retryable_failure', state);
    assert.equal(result.decision.action, 'escalate', state);
    assert.equal(result.decision.reason, `side_effect_${state}`, state);
    assert.equal(result.decision.severity, 'critical', state);
    assert.equal(result.decision.backoff, null, state);
    assert.equal(result.decision.reassign.allowed, false, state);
    assert.deepEqual(result.decision.reassign.blockedReasons, [`side_effect_${state}`], state);
    assert.equal(result.decision.diagnostics.evidence.retriesUsed, 0, state);
    assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0, state);
    assert.equal(result.state.runs[RUN_ID].ownershipEpoch, 1, state);
    assert.equal(result.state.runs[RUN_ID].provider, PRIMARY, state);
    assert.deepEqual(result.state.retryBudget, { limit: 2, used: 0, remaining: 2 }, state);
    assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false, state);
    assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false, state);
    const escalated = result.events.find((event) => event.type === 'watchdog.escalated');
    assert.equal(escalated.data.reason, `side_effect_${state}`, state);
  }
  for (const state of ['none', 'reconciled']) {
    const result = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
      failure: failureOf(quota),
      checkpoint: { id: 'cp-1', at: T0 },
      alternateProvider: SECONDARY,
      sideEffectState: state,
    }));
    assert.equal(result.decision.action, 'reassign', state);
    assert.equal(result.decision.reason, 'handoff_recommended', state);
    assert.equal(result.decision.reassign.allowed, true, state);
    assert.equal(result.state.runs[RUN_ID].retriesUsed, 0, state);
    assert.deepEqual(result.state.retryBudget, { limit: 2, used: 1, remaining: 1 }, state);
  }
});

test('token cap takes precedence over quota handoff: token_cap_exceeded escalates with no reassign or retry', () => {
  const result = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
    failure: failureOf(quota),
    checkpoint: { id: 'cp-1', at: T0 },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
    tokensUsed: POLICY.tokenCap,
  }));
  assert.equal(result.decision.condition, 'token_cap_exceeded');
  assert.equal(result.decision.action, 'escalate');
  assert.equal(result.decision.reason, 'token_cap_exceeded');
  assert.equal(result.decision.severity, 'critical');
  assert.equal(result.decision.backoff, null);
  assert.equal(result.decision.reassign, null);
  assert.deepEqual(result.decision.diagnostics.conditions, ['token_cap_exceeded', 'non_retryable_failure']);
  assert.equal(result.decision.diagnostics.evidence.retriesUsed, 0);
  assert.equal(result.state.runs[RUN_ID].reassignmentsUsed, 0);
  assert.equal(result.state.runs[RUN_ID].ownershipEpoch, 1);
  assert.equal(result.state.runs[RUN_ID].provider, PRIMARY);
  assert.deepEqual(result.state.retryBudget, { limit: 2, used: 0, remaining: 2 });
  assert.equal(result.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(result.events.some((event) => event.type === 'watchdog.reassign_requested'), false);
  assert.ok(result.decision.diagnostics.guidance.includes('stop_further_provider_calls_for_this_run'));
  assert.ok(result.decision.diagnostics.guidance.includes('escalate_to_owner'));

  const belowCap = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
    failure: failureOf(quota),
    checkpoint: { id: 'cp-1', at: T0 },
    alternateProvider: SECONDARY,
    sideEffectState: 'none',
    tokensUsed: POLICY.tokenCap - 1,
  }));
  assert.equal(belowCap.decision.condition, 'non_retryable_failure');
  assert.equal(belowCap.decision.action, 'reassign');
  assert.equal(belowCap.decision.reason, 'handoff_recommended');
  assert.equal(belowCap.decision.diagnostics.conditions.includes('token_cap_exceeded'), false);
});

test('retryable:true transient still gets bounded retries [1000, 2000] and escalates only after the 2-retry budget', () => {
  assert.deepEqual(
    { state: rateLimited.state, retryable: rateLimited.retryable, handoffRecommended: rateLimited.handoffRecommended },
    { state: 'rate_limited', retryable: true, handoffRecommended: true },
  );
  const policy = { ...POLICY, maxReassignments: 0 };
  let state = createWatchdogState(policy);
  const times = [T0, T0 + 100, T0 + 200, T0 + 1_200, T0 + 3_200];
  const results = [];
  for (let index = 0; index < times.length; index += 1) {
    const result = applyWatchdogObservation(state, obs(index + 1, times[index], {
      failure: failureOf(rateLimited),
    }));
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

  // retryable:true without a handoff recommendation uses the same legacy ladder.
  const syntheticNoHandoff = {
    signature: 'transient-no-handoff', kind: 'transient', retryable: true, handoffRecommended: false,
  };
  let s = createWatchdogState(policy);
  let third;
  for (let index = 0; index < 3; index += 1) {
    third = applyWatchdogObservation(s, obs(index + 1, T0 + index * 100, {
      failure: syntheticNoHandoff,
    }));
    s = third.state;
  }
  assert.equal(third.decision.condition, 'repeated_failure');
  assert.equal(third.decision.action, 'retry');
  assert.equal(third.decision.backoff.delayMs, 1_000);
  assert.equal(third.decision.diagnostics.evidence.lastFailureRetryable, true);
});

test('a quota failure during a pending retry backoff clears the schedule and escalates immediately; no retry past the old nextRetryAt', () => {
  const transient = { signature: 'transient', kind: 'transient', retryable: true, handoffRecommended: true };
  let state = createWatchdogState(POLICY);
  state = applyWatchdogObservation(state, obs(1, T0, { failure: transient })).state;
  state = applyWatchdogObservation(state, obs(2, T0 + 100, { failure: transient })).state;
  const third = applyWatchdogObservation(state, obs(3, T0 + 200, { failure: transient }));
  state = third.state;
  assert.equal(third.decision.action, 'retry');
  assert.equal(third.decision.backoff.nextRetryAt, T0 + 1_200);
  assert.equal(state.runs[RUN_ID].backoff.nextRetryAt, T0 + 1_200);

  const duringBackoff = applyWatchdogObservation(state, obs(4, T0 + 500, {
    failure: failureOf(quota),
  }));
  state = duringBackoff.state;
  assert.equal(duringBackoff.decision.condition, 'non_retryable_failure');
  assert.equal(duringBackoff.decision.action, 'escalate');
  assert.equal(duringBackoff.decision.reason, 'handoff_recommended');
  assert.equal(duringBackoff.decision.backoff, null);
  assert.equal(state.runs[RUN_ID].backoff, null);
  assert.equal(duringBackoff.decision.diagnostics.evidence.retriesUsed, 1);
  assert.deepEqual(state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.equal(duringBackoff.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);

  const pastOldDeadline = applyWatchdogObservation(state, obs(5, T0 + 1_500, {
    failure: failureOf(quota),
  }));
  state = pastOldDeadline.state;
  assert.equal(pastOldDeadline.decision.action, 'escalate');
  assert.equal(pastOldDeadline.decision.diagnostics.evidence.retriesUsed, 1);
  assert.equal(state.runs[RUN_ID].backoff, null);
  assert.deepEqual(state.retryBudget, { limit: 2, used: 1, remaining: 1 });
  assert.equal(pastOldDeadline.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);

  // The handoff path during a pending backoff also clears the old schedule.
  const handed = applyWatchdogObservation(third.state, obs(4, T0 + 500, {
    failure: failureOf(quota),
    checkpoint: { id: 'cp-1' },
    alternateProvider: SECONDARY,
  }));
  assert.equal(handed.decision.condition, 'non_retryable_failure');
  assert.equal(handed.decision.action, 'reassign');
  assert.equal(handed.decision.reason, 'handoff_recommended');
  assert.equal(handed.decision.diagnostics.evidence.retriesUsed, 1);
  assert.equal(handed.state.runs[RUN_ID].backoff, null);
  assert.equal(handed.state.runs[RUN_ID].provider, SECONDARY);
  assert.equal(handed.state.runs[RUN_ID].ownershipEpoch, 2);
  assert.deepEqual(handed.state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.equal(handed.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
});

test('retryable/handoffRecommended must be booleans; same-streak omitted flags persist and the latest explicit flag governs', () => {
  for (const bad of [
    { retryable: 'no' },
    { handoffRecommended: 'yes' },
    { retryable: null },
    { handoffRecommended: 1 },
  ]) {
    assert.throws(
      () => applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
        failure: { signature: 'quota_exhausted', ...bad },
      })),
      (error) => error.code === 'watchdog/invalid-observation',
    );
  }

  const first = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
    failure: failureOf(quota),
  }));
  assert.equal(first.decision.action, 'escalate');

  const omitted = applyWatchdogObservation(first.state, obs(2, T0 + 100, {
    failure: { signature: 'quota_exhausted' },
  }));
  assert.equal(omitted.decision.condition, 'non_retryable_failure');
  assert.equal(omitted.decision.action, 'escalate');
  assert.equal(omitted.decision.reason, 'handoff_recommended');
  assert.equal(omitted.decision.diagnostics.evidence.lastFailureRetryable, false);
  assert.equal(omitted.decision.diagnostics.evidence.lastFailureHandoffRecommended, true);
  assert.equal(omitted.state.runs[RUN_ID].lastFailureRetryable, false);
  assert.equal(omitted.state.runs[RUN_ID].lastFailureHandoffRecommended, true);
  assert.equal(omitted.decision.diagnostics.evidence.consecutiveFailures, 2);
  assert.equal(omitted.decision.diagnostics.evidence.retriesUsed, 0);

  const handoffOff = applyWatchdogObservation(omitted.state, obs(3, T0 + 200, {
    failure: { signature: 'quota_exhausted', handoffRecommended: false },
  }));
  assert.equal(handoffOff.decision.condition, 'non_retryable_failure');
  assert.equal(handoffOff.decision.action, 'escalate');
  assert.equal(handoffOff.decision.reason, 'non_retryable_failure');
  assert.equal(handoffOff.decision.reassign, null);
  assert.equal(handoffOff.decision.diagnostics.evidence.lastFailureRetryable, false);
  assert.equal(handoffOff.decision.diagnostics.evidence.lastFailureHandoffRecommended, false);

  const retryableOn = applyWatchdogObservation(omitted.state, obs(3, T0 + 200, {
    failure: { signature: 'quota_exhausted', retryable: true },
  }));
  assert.equal(retryableOn.decision.condition, 'repeated_failure');
  assert.equal(retryableOn.decision.action, 'retry');
  assert.equal(retryableOn.decision.reason, 'backoff_scheduled');
  assert.equal(retryableOn.decision.backoff.delayMs, 1_000);
  assert.equal(retryableOn.decision.diagnostics.evidence.lastFailureRetryable, true);
  assert.equal(retryableOn.decision.diagnostics.evidence.lastFailureHandoffRecommended, true);
});

test('retryable:false/handoff flags reset on different signature, progress, success and failure:null', () => {
  const initial = applyWatchdogObservation(createWatchdogState(POLICY), obs(1, T0, {
    failure: failureOf(quota),
  })).state;
  assert.equal(initial.runs[RUN_ID].lastFailureRetryable, false);
  assert.equal(initial.runs[RUN_ID].lastFailureHandoffRecommended, true);

  const different = applyWatchdogObservation(initial, obs(2, T0 + 100, {
    failure: { signature: 'different_signature' },
  }));
  assert.equal(different.decision.condition, 'healthy');
  assert.equal(different.decision.action, 'continue');
  assert.equal(different.state.runs[RUN_ID].lastFailureRetryable, null);
  assert.equal(different.state.runs[RUN_ID].lastFailureHandoffRecommended, null);
  assert.equal(different.decision.diagnostics.evidence.lastFailureRetryable, null);
  assert.equal(different.decision.diagnostics.evidence.lastFailureHandoffRecommended, null);
  assert.equal(different.state.runs[RUN_ID].consecutiveFailures, 1);
  const differentAgain = applyWatchdogObservation(different.state, obs(3, T0 + 200, {
    failure: { signature: 'different_signature' },
  }));
  assert.equal(differentAgain.decision.condition, 'healthy');
  assert.equal(differentAgain.decision.diagnostics.evidence.lastFailureRetryable, null);
  assert.equal(differentAgain.decision.diagnostics.evidence.lastFailureHandoffRecommended, null);

  const progress = applyWatchdogObservation(initial, obs(2, T0 + 100, {
    failure: { signature: 'quota_exhausted' }, progressTokens: 5,
  }));
  assert.equal(progress.decision.condition, 'healthy');
  assert.equal(progress.decision.action, 'continue');
  assert.equal(progress.state.runs[RUN_ID].lastFailureRetryable, null);
  assert.equal(progress.state.runs[RUN_ID].lastFailureHandoffRecommended, null);
  assert.equal(progress.state.runs[RUN_ID].consecutiveFailures, 0);
  assert.equal(progress.decision.diagnostics.evidence.lastFailureRetryable, null);

  const success = applyWatchdogObservation(initial, obs(2, T0 + 100, { success: true }));
  assert.equal(success.decision.condition, 'healthy');
  assert.equal(success.state.runs[RUN_ID].lastFailureRetryable, null);
  assert.equal(success.state.runs[RUN_ID].lastFailureHandoffRecommended, null);
  assert.equal(success.state.runs[RUN_ID].consecutiveFailures, 0);

  const cleared = applyWatchdogObservation(initial, obs(2, T0 + 100, { failure: null }));
  assert.equal(cleared.decision.condition, 'healthy');
  assert.equal(cleared.state.runs[RUN_ID].lastFailureRetryable, null);
  assert.equal(cleared.state.runs[RUN_ID].lastFailureHandoffRecommended, null);
  assert.equal(cleared.state.runs[RUN_ID].consecutiveFailures, 0);

  const afterClear = applyWatchdogObservation(cleared.state, obs(3, T0 + 200, {
    failure: { signature: 'quota_exhausted' },
  }));
  assert.equal(afterClear.decision.condition, 'healthy');
  assert.equal(afterClear.decision.diagnostics.evidence.lastFailureRetryable, null);
});

test('omitted flags keep the legacy repeated_failure ladder (retries 1000/2000); signature name alone never implies retryable:false', () => {
  const legacyFailure = { signature: 'quota_exhausted', kind: 'quota_exhausted' };
  const times = [T0, T0 + 100, T0 + 200, T0 + 1_200, T0 + 3_200];
  let state = createWatchdogState({ ...POLICY, maxReassignments: 0 });
  const results = [];
  for (let index = 0; index < times.length; index += 1) {
    const result = applyWatchdogObservation(state, obs(index + 1, times[index], {
      failure: legacyFailure,
    }));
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
  assert.equal(results[4].decision.reason, 'reassign_limit_reached');
  assert.equal(results[4].decision.diagnostics.evidence.retriesUsed, 2);
  assert.equal(results[4].decision.diagnostics.evidence.lastFailureRetryable, null);
  assert.equal(results[4].decision.diagnostics.evidence.lastFailureHandoffRecommended, null);
  assert.deepEqual(state.retryBudget, { limit: 2, used: 2, remaining: 0 });
  assert.equal(results.flatMap((result) => result.events)
    .filter((event) => event.type === 'watchdog.retry_scheduled').length, 2);

  // A flagged retryable:true sequence has the same ladder/actions with a
  // different signature: the new booleans are the only policy switch.
  let flaggedState = createWatchdogState({ ...POLICY, maxReassignments: 0 });
  const flagged = [];
  for (let index = 0; index < times.length; index += 1) {
    const result = applyWatchdogObservation(flaggedState, obs(index + 1, times[index], {
      failure: failureOf(rateLimited),
    }));
    flaggedState = result.state;
    flagged.push(result);
  }
  assert.deepEqual(flagged.map((result) => result.decision.condition), results.map((result) => result.decision.condition));
  assert.deepEqual(flagged.map((result) => result.decision.action), results.map((result) => result.decision.action));
  assert.deepEqual(flagged.map((result) => result.decision.reason), results.map((result) => result.decision.reason));
  assert.deepEqual(flagged.map((result) => result.decision.backoff?.delayMs ?? null),
    results.map((result) => result.decision.backoff?.delayMs ?? null));
  assert.deepEqual(flaggedState.retryBudget, state.retryBudget);
});

test('purity: frozen inputs are not mutated, output is deterministic, and the reducer has no clock/random/IO/import surface', () => {
  const initial = createWatchdogState(POLICY);
  const initialSnapshot = serializeWatchdogState(initial);
  const input = obs(1, T0, {
    failure: failureOf(quota),
    checkpoint: { id: 'cp-1', at: T0 },
    alternateProvider: SECONDARY,
  });
  const inputSnapshot = JSON.stringify(input);
  deepFreeze(initial);
  deepFreeze(input);
  const first = applyWatchdogObservation(initial, input);
  assert.equal(serializeWatchdogState(initial), initialSnapshot);
  assert.equal(JSON.stringify(input), inputSnapshot);
  assert.notEqual(first.state, initial);
  assert.equal(first.decision.action, 'reassign');
  assert.equal(first.decision.reason, 'handoff_recommended');

  let stateA = createWatchdogState(POLICY);
  let stateB = createWatchdogState(POLICY);
  for (let seq = 1; seq <= 2; seq += 1) {
    const nextA = applyWatchdogObservation(stateA, obs(seq, T0 + seq * 100, {
      failure: failureOf(quota),
    }));
    const nextB = applyWatchdogObservation(stateB, obs(seq, T0 + seq * 100, {
      failure: failureOf(quota),
    }));
    assert.equal(serializeWatchdogState(nextA.state), serializeWatchdogState(nextB.state));
    assert.equal(serializeWatchdogDecision(nextA.decision), serializeWatchdogDecision(nextB.decision));
    assert.deepEqual(nextA.events, nextB.events);
    stateA = nextA.state;
    stateB = nextB.state;
  }

  const source = readFileSync(join(REPO_ROOT, RUN_WATCHDOG_FILE), 'utf8');
  assert.equal(/^\s*import\s/m.test(source), false, 'no import declarations in the pure reducer module');
  for (const token of [
    'Date.now', 'new Date', 'Math.random', 'setTimeout', 'setInterval', 'setImmediate',
    'queueMicrotask', 'process.', 'fetch(', 'require(', 'child_process', 'node:fs',
    'node:http', 'node:net',
  ]) {
    assert.equal(source.includes(token), false, `runWatchdog.js must not contain ${token}`);
  }
});

test('fixed low observations (SW-448): precedence escalations clear a prior pending backoff; quota+unsafe guidance includes side-effect hints', () => {
  const transient = { signature: 'transient', kind: 'transient', retryable: true, handoffRecommended: true };
  let state = createWatchdogState(POLICY);
  for (let seq = 1; seq <= 3; seq += 1) {
    state = applyWatchdogObservation(state, obs(seq, T0 + (seq - 1) * 100, {
      failure: transient,
    })).state;
  }
  assert.equal(state.runs[RUN_ID].backoff.nextRetryAt, T0 + 1_200);

  const unsafe = applyWatchdogObservation(state, obs(4, T0 + 500, {
    failure: failureOf(quota),
    checkpoint: { id: 'cp-1' },
    alternateProvider: SECONDARY,
    sideEffectState: 'uncertain',
  }));
  assert.equal(unsafe.decision.action, 'escalate');
  assert.equal(unsafe.decision.reason, 'side_effect_uncertain');
  assert.equal(unsafe.decision.backoff, null);
  assert.equal(unsafe.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
  assert.equal(unsafe.state.runs[RUN_ID].backoff, null);

  const sideGuided = unsafe.decision.diagnostics.guidance;
  assert.equal(sideGuided.includes('do_not_retry_or_reassign_until_side_effects_are_reconciled'), true);
  assert.equal(sideGuided.includes('inspect_remote_state'), true);
  assert.equal(sideGuided.includes('do_not_retry_failure'), true);
  assert.equal(sideGuided.includes('escalate_to_owner'), true);

  const cap = applyWatchdogObservation(state, obs(4, T0 + 500, {
    failure: failureOf(quota),
    checkpoint: { id: 'cp-1' },
    alternateProvider: SECONDARY,
    tokensUsed: POLICY.tokenCap,
  }));
  assert.equal(cap.decision.action, 'escalate');
  assert.equal(cap.decision.reason, 'token_cap_exceeded');
  assert.equal(cap.decision.backoff, null);
  assert.equal(cap.state.runs[RUN_ID].backoff, null);
  assert.equal(cap.events.some((event) => event.type === 'watchdog.retry_scheduled'), false);
});

test('evidence JSON: fingerprints, scope, claims, and the w417 app.js provenance refresh match the live tree', () => {
  const evidence = JSON.parse(readFileSync(join(REPO_ROOT, NEW_EVIDENCE_FILE), 'utf8'));
  assert.equal(evidence.schema, 'shall.v10.r05WatchdogQuotaValidation.v1');
  assert.equal(evidence.kind, 'v10-r05-watchdog-quota-validation');
  assert.equal(evidence.task, 'SW-434/R05');
  assert.equal(evidence.validatedTask, 'SW-425/P1-04/R05');
  assert.equal(evidence.branch, 'swarm/v10-r05-watchdog-quota-validation');
  assert.equal(evidence.baseCommit, '9ca9b8323453c10c2ca5afb5dc6c89c836b4be3f');
  assert.equal(evidence.sourceEditsByValidation, 0);
  assert.equal(evidence.evidenceLabel, 'INDEPENDENT_FIXTURE_TESTED — PASS WITH LOW OBSERVATIONS');
  assert.equal(evidence.claims.length, 12);
  assert.equal(evidence.claims.every((claim) => claim.result === 'pass'), true);
  assert.equal(evidence.observations.some((entry) => entry.id === 'W434-O1'), true);
  assert.equal(evidence.observations.some((entry) => entry.id === 'W434-O2'), true);
  assert.ok(evidence.limits.length > 0);

  assert.ok(Array.isArray(evidence.referencedFileFingerprints));
  assert.ok(evidence.referencedFileFingerprints.length >= 8);
  for (const entry of evidence.referencedFileFingerprints) {
    const bytes = readFileSync(join(REPO_ROOT, entry.path));
    assert.equal(entry.bytes, bytes.length, `fingerprint bytes mismatch for ${entry.path}`);
    assert.equal(entry.sha256, sha256(bytes), `fingerprint digest mismatch for ${entry.path}`);
  }
  assert.equal(evidence.referencedFileFingerprints.some((entry) => entry.path === RUN_WATCHDOG_FILE), true);
  assert.equal(evidence.referencedFileFingerprints.some((entry) => entry.path === W417_TEST_FILE), true);
  assert.equal(evidence.referencedFileFingerprints.some((entry) => entry.path === APP_FILE), true);

  // w417 provenance refresh: the app.js pin must be the actual current bytes,
  // while the SW-426 after values stay recorded as history. Fixture facts and
  // plan/report digests/counts/verdict below are the unchanged w417 values.
  const w417 = JSON.parse(readFileSync(join(REPO_ROOT, W417_EVIDENCE_FILE), 'utf8'));
  assert.ok(Array.isArray(w417.referencedFileFingerprints));
  for (const entry of w417.referencedFileFingerprints) {
    const bytes = readFileSync(join(REPO_ROOT, entry.path));
    assert.equal(entry.bytes, bytes.length, `w417 fingerprint bytes mismatch for ${entry.path}`);
    assert.equal(entry.sha256, sha256(bytes), `w417 fingerprint digest mismatch for ${entry.path}`);
  }
  assert.equal(w417.scope.newFiles.includes(W417_TEST_FILE), true);
  assert.equal(w417.sourceEditsByValidation, 0);
  assert.equal(w417.schema, 'shall.evidence.v1');
  assert.equal(w417.report.verdict, 'fail');
  assert.equal(w417.report.digest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.equal(w417.plan.digest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.deepEqual(w417.report.counts, {
    scenarios: 9,
    scenariosPassed: 1,
    scenariosFailed: 0,
    scenariosBlocked: 8,
    criteria: 31,
    criteriaPassed: 8,
    criteriaFailed: 0,
    criteriaMissing: 23,
    criteriaBlocked: 0,
    criticalCriteria: 31,
    observations: 8,
    negativeControls: 8,
    negativeControlsRequired: 31,
    negativeControlsDetected: 8,
    negativeControlsMissing: 23,
    negativeControlsMissed: 0,
  });
  assert.deepEqual(w417.passedScenarios, ['duplicate_events']);
  const refresh = w417.fingerprintRefreshW434;
  assert.equal(refresh.task, 'SW-434/R05');
  assert.equal(refresh.worker, 'w434-watchdog-validation');
  assert.equal(refresh.branch, 'swarm/v10-r05-watchdog-quota-validation');
  assert.equal(refresh.baseCommit, '9ca9b8323453c10c2ca5afb5dc6c89c836b4be3f');
  assert.equal(refresh.factsChanged, false);
  assert.equal(refresh.countsChanged, false);
  assert.equal(refresh.planDigestUnchanged, true);
  assert.equal(refresh.reportDigestUnchanged, true);
  assert.equal(refresh.sourceEdits, 0);
  assert.equal(refresh.unchangedFingerprintCount, 7);
  const appPin = w417.referencedFileFingerprints.find((entry) => entry.path === APP_FILE);
  const appBytes = readFileSync(join(REPO_ROOT, APP_FILE));
  assert.equal(appPin.bytes, appBytes.length);
  assert.equal(appPin.sha256, sha256(appBytes));
  const appRefresh = refresh.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(appRefresh.before.bytes, 995342);
  assert.equal(appRefresh.before.sha256,
    '4d3b7e8339e54cd424639c48a6b151c73d9ee9a280d181273576022898e1efca');
  const testRefresh = refresh.changedFingerprints.find((entry) => entry.path === W417_TEST_FILE);
  const testPin = w417.referencedFileFingerprints.find((entry) => entry.path === W417_TEST_FILE);
  // SW-471 refresh: the SW-434 after values are history; the W471 block
  // carries the chain to the current w417 evidence fingerprints.
  const refreshW471 = w417.fingerprintRefreshW471;
  assert.equal(refreshW471.task, 'SW-471/R05');
  assert.equal(refreshW471.worker, 'w471-fault-evidence-refresh');
  assert.equal(refreshW471.branch, 'swarm/v10-r05-fault-evidence-fingerprints-refresh');
  assert.equal(refreshW471.baseCommit, 'bfcfeeace7b6a01f9282ffa6a4e6df9891b172f6');
  assert.equal(refreshW471.factsChanged, false);
  assert.equal(refreshW471.countsChanged, false);
  assert.equal(refreshW471.planDigestUnchanged, true);
  assert.equal(refreshW471.reportDigestUnchanged, true);
  assert.equal(refreshW471.sourceEdits, 0);
  assert.equal(refreshW471.unchangedFingerprintCount, 6);
  assert.equal(refreshW471.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW471.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW471.changedFingerprints.map((entry) => entry.path), [
    W417_TEST_FILE,
    RUN_WATCHDOG_FILE,
    APP_FILE,
  ]);
  const appRefreshW471 = refreshW471.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(appRefreshW471.before.bytes, appRefresh.after.bytes);
  assert.equal(appRefreshW471.before.sha256, appRefresh.after.sha256);
  assert.notEqual(appRefreshW471.before.sha256, appRefreshW471.after.sha256);
  const testRefreshW471 = refreshW471.changedFingerprints.find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(testRefreshW471.before.bytes, testRefresh.after.bytes);
  assert.equal(testRefreshW471.before.sha256, testRefresh.after.sha256);
  assert.notEqual(testRefreshW471.before.sha256, testRefreshW471.after.sha256);
  const testBytes = readFileSync(join(REPO_ROOT, W417_TEST_FILE));
  assert.equal(testPin.bytes, testBytes.length);
  assert.equal(testPin.sha256, sha256(testBytes));
  const watchdogPin = w417.referencedFileFingerprints.find((entry) => entry.path === RUN_WATCHDOG_FILE);
  const watchdogBytes = readFileSync(join(REPO_ROOT, RUN_WATCHDOG_FILE));
  assert.equal(watchdogPin.bytes, watchdogBytes.length);
  assert.equal(watchdogPin.sha256, sha256(watchdogBytes));
  const watchdogRefreshW471 = refreshW471.changedFingerprints
    .find((entry) => entry.path === RUN_WATCHDOG_FILE);
  assert.equal(watchdogRefreshW471.before.bytes, 44741);
  assert.equal(watchdogRefreshW471.before.sha256,
    '315c711c77c72cc1c2d415b77593d3c9489e16e6a787a4732c44e0a0b9055b37');
  assert.equal(watchdogRefreshW471.after.bytes, watchdogPin.bytes);
  assert.equal(watchdogRefreshW471.after.sha256, watchdogPin.sha256);
  // SW-482 refresh: SW-473 changed app.js after SW-471; the W471 after values
  // are history and the W482 block carries the chain to the current w417
  // evidence fingerprints.
  const refreshW482 = w417.fingerprintRefreshW482;
  assert.equal(refreshW482.task, 'SW-482/R05');
  assert.equal(refreshW482.worker, 'w482-fault-evidence-refresh');
  assert.equal(refreshW482.branch, 'swarm/v10-r05-fault-evidence-fingerprints-refresh-2');
  assert.equal(refreshW482.baseCommit, '86f37fc5f5414f1643c9e3adbaa47ef05ddf7ca7');
  assert.equal(refreshW482.factsChanged, false);
  assert.equal(refreshW482.countsChanged, false);
  assert.equal(refreshW482.planDigestUnchanged, true);
  assert.equal(refreshW482.reportDigestUnchanged, true);
  assert.equal(refreshW482.sourceEdits, 0);
  assert.equal(refreshW482.unchangedFingerprintCount, 7);
  assert.equal(refreshW482.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW482.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW482.changedFingerprints.map((entry) => entry.path), [
    W417_TEST_FILE,
    APP_FILE,
  ]);
  const appRefreshW482 = refreshW482.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(appRefreshW482.before.bytes, appRefreshW471.after.bytes);
  assert.equal(appRefreshW482.before.sha256, appRefreshW471.after.sha256);
  const w417RefreshW496 = w417.fingerprintRefreshW496;
  const appRefreshW496 = w417RefreshW496.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(appRefreshW482.after.bytes, appRefreshW496.before.bytes);
  assert.equal(appRefreshW482.after.sha256, appRefreshW496.before.sha256);
  assert.equal(appRefreshW482.after.bytes, 997382);
  assert.equal(appRefreshW482.after.sha256,
    '79d7231859396f9f841fa08ed39458b9afa27e0ff840694ad5e0cfa70a827877');
  assert.notEqual(appRefreshW482.before.sha256, appRefreshW482.after.sha256);
  // SW-520 refresh: main's merge of SW-513's permission-admin change grew
  // app.js from 998704 to 999014 bytes after the W496 pins; the W496 after
  // values stay recorded and W520 carries the chain to the current w417 pins.
  const w417RefreshW520 = w417.fingerprintRefreshW520;
  assert.equal(w417RefreshW520.task, 'SW-520/R05');
  assert.equal(w417RefreshW520.worker, 'w520-r05-refresh');
  assert.equal(w417RefreshW520.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w513');
  assert.equal(w417RefreshW520.baseCommit, 'f3c1d5c505e1443c9e8676452d9fc158fd993ae3');
  assert.equal(w417RefreshW520.factsChanged, false);
  assert.equal(w417RefreshW520.countsChanged, false);
  assert.equal(w417RefreshW520.planDigestUnchanged, true);
  assert.equal(w417RefreshW520.reportDigestUnchanged, true);
  assert.equal(w417RefreshW520.sourceEdits, 0);
  assert.equal(w417RefreshW520.unchangedFingerprintCount, 7);
  assert.deepEqual(w417RefreshW520.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
  ]);
  const appRefreshW520 = w417RefreshW520.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(appRefreshW496.after.bytes, appRefreshW520.before.bytes);
  assert.equal(appRefreshW496.after.sha256, appRefreshW520.before.sha256);
  const w417RefreshW529 = w417.fingerprintRefreshW529;
  assert.equal(w417RefreshW529.task, 'SW-529/R05');
  assert.equal(w417RefreshW529.worker, 'w529-r05-refresh');
  assert.equal(w417RefreshW529.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w521');
  assert.equal(w417RefreshW529.baseCommit, 'd1a7f94be3bcf80cc84903c494b959c30d32865a');
  assert.equal(w417RefreshW529.factsChanged, false);
  assert.equal(w417RefreshW529.countsChanged, false);
  assert.equal(w417RefreshW529.planDigestUnchanged, true);
  assert.equal(w417RefreshW529.reportDigestUnchanged, true);
  assert.equal(w417RefreshW529.sourceEdits, 0);
  assert.equal(w417RefreshW529.unchangedFingerprintCount, 7);
  assert.deepEqual(w417RefreshW529.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
  ]);
  const appRefreshW529 = w417RefreshW529.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(appRefreshW520.after.bytes, appRefreshW529.before.bytes);
  assert.equal(appRefreshW520.after.sha256, appRefreshW529.before.sha256);
  const w417RefreshW533 = w417.fingerprintRefreshW533;
  assert.equal(w417RefreshW533.task, 'SW-533/R05');
  assert.equal(w417RefreshW533.worker, 'w533-r05-refresh');
  assert.equal(w417RefreshW533.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w531');
  assert.equal(w417RefreshW533.baseCommit, '8f6fa92bbed1b0f0f2fd71e5b47525793720fafe');
  assert.equal(w417RefreshW533.factsChanged, false);
  assert.equal(w417RefreshW533.countsChanged, false);
  assert.equal(w417RefreshW533.planDigestUnchanged, true);
  assert.equal(w417RefreshW533.reportDigestUnchanged, true);
  assert.equal(w417RefreshW533.sourceEdits, 0);
  assert.equal(w417RefreshW533.unchangedFingerprintCount, 7);
  assert.deepEqual(w417RefreshW533.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
  ]);
  const appRefreshW533 = w417RefreshW533.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(appRefreshW529.after.bytes, appRefreshW533.before.bytes);
  assert.equal(appRefreshW529.after.sha256, appRefreshW533.before.sha256);
  assert.equal(appRefreshW533.after.bytes, 999858);
  assert.equal(appRefreshW533.after.sha256,
    '3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d');
  const w417RefreshW550 = w417.fingerprintRefreshW550;
  const w417RefreshW601 = w417.fingerprintRefreshW601;
  const w417RefreshW617 = w417.fingerprintRefreshW617;
  assert.equal(w417RefreshW550.task, 'SW-550/R05');
  assert.equal(w417RefreshW550.worker, 'w550-appjs-pins');
  assert.equal(w417RefreshW550.branch, 'swarm/v7-appjs-pins-after-w549');
  assert.equal(w417RefreshW550.baseCommit, 'eaea455372fb968841f2cb67a18a3686c924c72b');
  assert.equal(w417RefreshW550.factsChanged, false);
  assert.equal(w417RefreshW550.countsChanged, false);
  assert.equal(w417RefreshW550.planDigestUnchanged, true);
  assert.equal(w417RefreshW550.reportDigestUnchanged, true);
  assert.equal(w417RefreshW550.sourceEdits, 0);
  assert.equal(w417RefreshW550.unchangedFingerprintCount, 7);
  assert.deepEqual(w417RefreshW550.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
  ]);
  const appRefreshW550 = w417RefreshW550.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(appRefreshW533.after.bytes, appRefreshW550.before.bytes);
  assert.equal(appRefreshW533.after.sha256, appRefreshW550.before.sha256);
  const appRefreshW601 = w417RefreshW601.changedFingerprints
    .find((entry) => entry.path === APP_FILE);
  assert.equal(appRefreshW550.after.bytes, appRefreshW601.before.bytes);
  assert.equal(appRefreshW550.after.sha256, appRefreshW601.before.sha256);
  assert.equal(appRefreshW601.after.bytes, w417RefreshW617.changedFingerprints.find((entry) => entry.path === APP_FILE).before.bytes);
  assert.equal(appRefreshW601.after.sha256, w417RefreshW617.changedFingerprints.find((entry) => entry.path === APP_FILE).before.sha256);
  assert.equal(w417RefreshW617.changedFingerprints.find((entry) => entry.path === APP_FILE).after.bytes, appPin.bytes);
  assert.equal(w417RefreshW617.changedFingerprints.find((entry) => entry.path === APP_FILE).after.sha256, appPin.sha256);
  assert.equal(appRefreshW550.after.bytes, 999901);
  assert.equal(appRefreshW550.after.sha256,
    'f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034');
  // SW-601 refresh on the w417 evidence: later legitimate merges changed
  // app.js to 1001927 bytes (b364e787...), v7Runtime.js to 99017 bytes
  // (aa87184f...) and the w417 test/doc after the W550 pins. Facts, counts,
  // digests and the fail verdict are unchanged.
  assert.equal(w417RefreshW601.task, 'SW-601/R05');
  assert.equal(w417RefreshW601.worker, 'w601-runtime-pins-batch');
  assert.equal(w417RefreshW601.branch, 'swarm/v7-r05-runtime-current-validation-reconcile');
  assert.equal(w417RefreshW601.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.equal(w417RefreshW601.factsChanged, false);
  assert.equal(w417RefreshW601.countsChanged, false);
  assert.equal(w417RefreshW601.planDigestUnchanged, true);
  assert.equal(w417RefreshW601.reportDigestUnchanged, true);
  assert.equal(w417RefreshW601.sourceEdits, 0);
  assert.equal(w417RefreshW601.unchangedFingerprintCount, 6);
  assert.equal(w417RefreshW601.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(w417RefreshW601.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(w417RefreshW601.changedFingerprints.map((entry) => entry.path), [
    W417_TEST_FILE,
    'apps/local-runtime/src/v7Runtime.js',
    APP_FILE,
  ]);
  const v7RefreshW601 = w417RefreshW601.changedFingerprints
    .find((entry) => entry.path === 'apps/local-runtime/src/v7Runtime.js');
  assert.equal(v7RefreshW601.before.bytes, 98011);
  assert.equal(v7RefreshW601.before.sha256,
    'c4f29bca07fc9db4c5a91b43f9120afaf985d2338d236fbb8393bbeea53dfa0c');
  assert.equal(v7RefreshW601.after.bytes, 99017);
  assert.equal(v7RefreshW601.after.sha256,
    'aa87184fffaa5e569e4deaeb84e6bb27f49d6f4ad1d5dc8ac24a6ed860361b3f');
  assert.equal(appRefreshW601.before.bytes, 999901);
  assert.equal(appRefreshW601.before.sha256,
    'f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034');
  assert.equal(appRefreshW601.after.bytes, 1001927);
  assert.equal(appRefreshW601.after.sha256,
    'b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185');
  // SW-617 refresh block (current-pin block, re-pinned in place by SW-627 after
  // w620 grew app.js to 1003917 bytes at the same 16370 lines; this test was
  // edited again). Facts, counts, digests and verdict are unchanged.
  assert.equal(w417RefreshW617.task, 'SW-617/R05');
  assert.equal(w417RefreshW617.worker, 'w617-final-pins');
  assert.equal(w417RefreshW617.branch, 'swarm/v7-final-current-validation-pins-0c113267');
  assert.equal(w417RefreshW617.baseCommit, '0c1132672cf3bb7d52c791faf2522634a043c44a');
  assert.equal(w417RefreshW617.factsChanged, false);
  assert.equal(w417RefreshW617.countsChanged, false);
  assert.equal(w417RefreshW617.planDigestUnchanged, true);
  assert.equal(w417RefreshW617.reportDigestUnchanged, true);
  assert.equal(w417RefreshW617.sourceEdits, 0);
  assert.equal(w417RefreshW617.unchangedFingerprintCount, 7);
  assert.equal(w417RefreshW617.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(w417RefreshW617.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(w417RefreshW617.changedFingerprints.map((entry) => entry.path), [
    W417_TEST_FILE,
    APP_FILE,
  ]);
  const appRefreshW617 = w417RefreshW617.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(appRefreshW617.before.bytes, 1001927);
  assert.equal(appRefreshW617.before.sha256,
    'b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185');
  assert.equal(appRefreshW617.after.bytes, 1009935);
  assert.equal(appRefreshW617.after.sha256,
    'fdc3d186480258dd1fed31bf364f36077bf3a0210d70ae26bf9c4d6bbd56ffc5');
  const testRefreshW482 = refreshW482.changedFingerprints.find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(testRefreshW482.before.bytes, testRefreshW471.after.bytes);
  assert.equal(testRefreshW482.before.sha256, testRefreshW471.after.sha256);
  assert.notEqual(testRefreshW482.before.sha256, testRefreshW482.after.sha256);
  // SW-488 refresh: the W480-F1 timestamp correction and the W480-F2 doc
  // supersession changed the w417 JSON, test and doc; this test file and its
  // evidence doc were also edited. The W482 after values stay recorded and the
  // W488 block carries the chain to the current fingerprints.
  const refreshW488 = w417.fingerprintRefreshW488;
  assert.equal(refreshW488.task, 'SW-488/R05');
  assert.equal(refreshW488.worker, 'w488-r05-timestamp-fix');
  assert.equal(refreshW488.branch, 'swarm/v10-r05-evidence-timestamp-chain-fix');
  assert.equal(refreshW488.baseCommit, '0a5d36fa0fc64fccfcb2c5cf3c7a999f4a76bb10');
  assert.equal(refreshW488.factsChanged, false);
  assert.equal(refreshW488.countsChanged, false);
  assert.equal(refreshW488.planDigestUnchanged, true);
  assert.equal(refreshW488.reportDigestUnchanged, true);
  assert.equal(refreshW488.sourceEdits, 0);
  assert.equal(refreshW488.unchangedFingerprintCount, 8);
  assert.equal(refreshW488.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW488.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW488.changedFingerprints.map((entry) => entry.path), [
    W417_TEST_FILE,
  ]);
  const testRefreshW488 = refreshW488.changedFingerprints.find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(testRefreshW488.before.bytes, testRefreshW482.after.bytes);
  assert.equal(testRefreshW488.before.sha256, testRefreshW482.after.sha256);
  const w417TestRefreshW496 = w417RefreshW496.changedFingerprints
    .find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(testRefreshW488.after.bytes, w417TestRefreshW496.before.bytes);
  assert.equal(testRefreshW488.after.sha256, w417TestRefreshW496.before.sha256);
  const w417TestRefreshW520 = w417RefreshW520.changedFingerprints
    .find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(w417TestRefreshW496.after.bytes, w417TestRefreshW520.before.bytes);
  assert.equal(w417TestRefreshW496.after.sha256, w417TestRefreshW520.before.sha256);
  const w417TestRefreshW529 = w417RefreshW529.changedFingerprints
    .find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(w417TestRefreshW520.after.bytes, w417TestRefreshW529.before.bytes);
  assert.equal(w417TestRefreshW520.after.sha256, w417TestRefreshW529.before.sha256);
  const w417TestRefreshW533 = w417RefreshW533.changedFingerprints
    .find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(w417TestRefreshW529.after.bytes, w417TestRefreshW533.before.bytes);
  assert.equal(w417TestRefreshW529.after.sha256, w417TestRefreshW533.before.sha256);
  const w417TestRefreshW550 = w417RefreshW550.changedFingerprints
    .find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(w417TestRefreshW533.after.bytes, w417TestRefreshW550.before.bytes);
  assert.equal(w417TestRefreshW533.after.sha256, w417TestRefreshW550.before.sha256);
  const w417TestRefreshW601 = w417RefreshW601.changedFingerprints
    .find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(w417TestRefreshW550.after.bytes, w417TestRefreshW601.before.bytes);
  assert.equal(w417TestRefreshW550.after.sha256, w417TestRefreshW601.before.sha256);
  const w417TestRefreshW617 = w417RefreshW617.changedFingerprints
    .find((entry) => entry.path === W417_TEST_FILE);
  assert.equal(w417TestRefreshW601.after.bytes, w417TestRefreshW617.before.bytes);
  assert.equal(w417TestRefreshW601.after.sha256, w417TestRefreshW617.before.sha256);
  assert.equal(w417TestRefreshW617.after.bytes, testPin.bytes);
  assert.equal(w417TestRefreshW617.after.sha256, testPin.sha256);
  assert.notEqual(testRefreshW488.before.sha256, testRefreshW488.after.sha256);

  // The w434 evidence JSON itself gained the same SW-488 provenance block for
  // the cascaded w417 files and its own test/doc edit.
  const ownRefreshW488 = evidence.fingerprintRefreshW488;
  assert.equal(ownRefreshW488.task, 'SW-488/R05');
  assert.equal(ownRefreshW488.worker, 'w488-r05-timestamp-fix');
  assert.equal(ownRefreshW488.branch, 'swarm/v10-r05-evidence-timestamp-chain-fix');
  assert.equal(ownRefreshW488.baseCommit, '0a5d36fa0fc64fccfcb2c5cf3c7a999f4a76bb10');
  assert.equal(ownRefreshW488.factsChanged, false);
  assert.equal(ownRefreshW488.countsChanged, false);
  assert.equal(ownRefreshW488.planDigestUnchanged, true);
  assert.equal(ownRefreshW488.reportDigestUnchanged, true);
  assert.equal(ownRefreshW488.sourceEdits, 0);
  assert.equal(ownRefreshW488.unchangedFingerprintCount, 7);
  assert.deepEqual(ownRefreshW488.changedFingerprints.map((entry) => entry.path), [
    W417_EVIDENCE_FILE,
    W417_TEST_FILE,
    W417_DOC_FILE,
    OWN_TEST_FILE,
    OWN_DOC_FILE,
  ]);
  // SW-496 refresh: SW-484 changed app.js after the W488 pins, cascading into
  // the referenced w417 JSON/test/doc and this test/doc. The historical W488
  // after values stay recorded; W496 carries the chain to current bytes.
  const ownRefreshW496 = evidence.fingerprintRefreshW496;
  assert.equal(ownRefreshW496.task, 'SW-496/R05');
  assert.equal(ownRefreshW496.worker, 'w496-r05-final-refresh');
  assert.equal(ownRefreshW496.branch, 'swarm/v10-r05-evidence-final-pin-refresh');
  assert.equal(ownRefreshW496.baseCommit, 'bec434088ab18a8481fb934be6f5e296596f0cee');
  assert.equal(ownRefreshW496.factsChanged, false);
  assert.equal(ownRefreshW496.countsChanged, false);
  assert.equal(ownRefreshW496.planDigestUnchanged, true);
  assert.equal(ownRefreshW496.reportDigestUnchanged, true);
  assert.equal(ownRefreshW496.sourceEdits, 0);
  assert.equal(ownRefreshW496.unchangedFingerprintCount, 6);
  assert.equal(ownRefreshW496.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(ownRefreshW496.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(ownRefreshW496.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
    W417_EVIDENCE_FILE,
    W417_DOC_FILE,
    OWN_TEST_FILE,
    OWN_DOC_FILE,
  ]);
  // SW-520 refresh: main's merge of SW-513's permission-admin change grew
  // app.js after the W496 pins, cascading into the referenced w417
  // JSON/test/doc and this test/doc. The historical W496 after values stay
  // recorded; W520 carries the chain to current bytes.
  const ownRefreshW520 = evidence.fingerprintRefreshW520;
  assert.equal(ownRefreshW520.task, 'SW-520/R05');
  assert.equal(ownRefreshW520.worker, 'w520-r05-refresh');
  assert.equal(ownRefreshW520.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w513');
  assert.equal(ownRefreshW520.baseCommit, 'f3c1d5c505e1443c9e8676452d9fc158fd993ae3');
  assert.equal(ownRefreshW520.factsChanged, false);
  assert.equal(ownRefreshW520.countsChanged, false);
  assert.equal(ownRefreshW520.planDigestUnchanged, true);
  assert.equal(ownRefreshW520.reportDigestUnchanged, true);
  assert.equal(ownRefreshW520.sourceEdits, 0);
  assert.equal(ownRefreshW520.unchangedFingerprintCount, 6);
  assert.equal(ownRefreshW520.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(ownRefreshW520.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(ownRefreshW520.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
    W417_EVIDENCE_FILE,
    W417_DOC_FILE,
    OWN_TEST_FILE,
    OWN_DOC_FILE,
  ]);
  const ownRefreshW529 = evidence.fingerprintRefreshW529;
  assert.equal(ownRefreshW529.task, 'SW-529/R05');
  assert.equal(ownRefreshW529.worker, 'w529-r05-refresh');
  assert.equal(ownRefreshW529.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w521');
  assert.equal(ownRefreshW529.baseCommit, 'd1a7f94be3bcf80cc84903c494b959c30d32865a');
  assert.equal(ownRefreshW529.factsChanged, false);
  assert.equal(ownRefreshW529.countsChanged, false);
  assert.equal(ownRefreshW529.planDigestUnchanged, true);
  assert.equal(ownRefreshW529.reportDigestUnchanged, true);
  assert.equal(ownRefreshW529.sourceEdits, 0);
  assert.equal(ownRefreshW529.unchangedFingerprintCount, 6);
  assert.equal(ownRefreshW529.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(ownRefreshW529.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(ownRefreshW529.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
    W417_EVIDENCE_FILE,
    W417_DOC_FILE,
    OWN_TEST_FILE,
    OWN_DOC_FILE,
  ]);
  const ownRefreshW533 = evidence.fingerprintRefreshW533;
  assert.equal(ownRefreshW533.task, 'SW-533/R05');
  assert.equal(ownRefreshW533.worker, 'w533-r05-refresh');
  assert.equal(ownRefreshW533.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w531');
  assert.equal(ownRefreshW533.baseCommit, '8f6fa92bbed1b0f0f2fd71e5b47525793720fafe');
  assert.equal(ownRefreshW533.factsChanged, false);
  assert.equal(ownRefreshW533.countsChanged, false);
  assert.equal(ownRefreshW533.planDigestUnchanged, true);
  assert.equal(ownRefreshW533.reportDigestUnchanged, true);
  assert.equal(ownRefreshW533.sourceEdits, 0);
  assert.equal(ownRefreshW533.unchangedFingerprintCount, 6);
  assert.equal(ownRefreshW533.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(ownRefreshW533.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(ownRefreshW533.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
    W417_EVIDENCE_FILE,
    W417_DOC_FILE,
    OWN_TEST_FILE,
    OWN_DOC_FILE,
  ]);
  const ownRefreshW550 = evidence.fingerprintRefreshW550;
  const ownRefreshW601 = evidence.fingerprintRefreshW601;
  const ownRefreshW617 = evidence.fingerprintRefreshW617;
  assert.equal(ownRefreshW550.task, 'SW-550/R05');
  assert.equal(ownRefreshW550.worker, 'w550-appjs-pins');
  assert.equal(ownRefreshW550.branch, 'swarm/v7-appjs-pins-after-w549');
  assert.equal(ownRefreshW550.baseCommit, 'eaea455372fb968841f2cb67a18a3686c924c72b');
  assert.equal(ownRefreshW550.factsChanged, false);
  assert.equal(ownRefreshW550.countsChanged, false);
  assert.equal(ownRefreshW550.planDigestUnchanged, true);
  assert.equal(ownRefreshW550.reportDigestUnchanged, true);
  assert.equal(ownRefreshW550.sourceEdits, 0);
  assert.equal(ownRefreshW550.unchangedFingerprintCount, 6);
  assert.equal(ownRefreshW550.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(ownRefreshW550.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(ownRefreshW550.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
    W417_EVIDENCE_FILE,
    W417_DOC_FILE,
    OWN_TEST_FILE,
    OWN_DOC_FILE,
  ]);
  // SW-601 refresh on this w434 evidence: app.js, v7Runtime.js, the cascaded
  // w417 JSON/test/doc and this test/doc changed after the W550 pins.
  // Historical W550 after values stay recorded; W601 carries the chain to
  // current bytes; facts, counts, digests and the verdict are unchanged.
  assert.equal(ownRefreshW601.task, 'SW-601/R05');
  assert.equal(ownRefreshW601.worker, 'w601-runtime-pins-batch');
  assert.equal(ownRefreshW601.branch, 'swarm/v7-r05-runtime-current-validation-reconcile');
  assert.equal(ownRefreshW601.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.equal(ownRefreshW601.factsChanged, false);
  assert.equal(ownRefreshW601.countsChanged, false);
  assert.equal(ownRefreshW601.planDigestUnchanged, true);
  assert.equal(ownRefreshW601.reportDigestUnchanged, true);
  assert.equal(ownRefreshW601.sourceEdits, 0);
  assert.equal(ownRefreshW601.unchangedFingerprintCount, 5);
  assert.equal(ownRefreshW601.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(ownRefreshW601.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(ownRefreshW601.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/src/v7Runtime.js',
    APP_FILE,
    W417_TEST_FILE,
    W417_EVIDENCE_FILE,
    W417_DOC_FILE,
    OWN_TEST_FILE,
    OWN_DOC_FILE,
  ]);
  // SW-617 refresh block (current-pin block, re-pinned in place by SW-627 after
  // w620 grew app.js to 1003917 bytes at the same 16370 lines and cascaded
  // through the w417 test/evidence JSON and this test). Historical W601 after
  // values stay recorded; W617.before is unchanged and its after fields now
  // carry the SW-627 current pins.
  assert.equal(ownRefreshW617.task, 'SW-617/R05');
  assert.equal(ownRefreshW617.worker, 'w617-final-pins');
  assert.equal(ownRefreshW617.branch, 'swarm/v7-final-current-validation-pins-0c113267');
  assert.equal(ownRefreshW617.baseCommit, '0c1132672cf3bb7d52c791faf2522634a043c44a');
  assert.equal(ownRefreshW617.factsChanged, false);
  assert.equal(ownRefreshW617.countsChanged, false);
  assert.equal(ownRefreshW617.planDigestUnchanged, true);
  assert.equal(ownRefreshW617.reportDigestUnchanged, true);
  assert.equal(ownRefreshW617.sourceEdits, 0);
  assert.equal(ownRefreshW617.unchangedFingerprintCount, 8);
  assert.equal(ownRefreshW617.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(ownRefreshW617.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(ownRefreshW617.changedFingerprints.map((entry) => entry.path), [
    APP_FILE,
    W417_TEST_FILE,
    W417_EVIDENCE_FILE,
    OWN_TEST_FILE,
  ]);
  for (const changed of ownRefreshW617.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-617 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.after.bytes, current.bytes);
    assert.equal(changed.after.sha256, current.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  for (const changed of ownRefreshW488.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const next = ownRefreshW496.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-488 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(next, `SW-496 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  for (const changed of ownRefreshW496.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const next = ownRefreshW520.changedFingerprints.find((entry) => entry.path === changed.path);
    const after529 = ownRefreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const after533 = ownRefreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = ownRefreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = ownRefreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = ownRefreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-496 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(next, `SW-520 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after529, `SW-529 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after533, `SW-533 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after550, `SW-550 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.equal(next.after.bytes, after529.before.bytes);
    assert.equal(next.after.sha256, after529.before.sha256);
    assert.equal(after529.after.bytes, after533.before.bytes);
    assert.equal(after529.after.sha256, after533.before.sha256);
    assert.equal(after533.after.bytes, after550.before.bytes);
    assert.equal(after533.after.sha256, after550.before.sha256);
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  for (const changed of ownRefreshW520.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const bytes = readFileSync(join(REPO_ROOT, changed.path));
    const previous = ownRefreshW496.changedFingerprints.find((entry) => entry.path === changed.path);
    const next = ownRefreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const after533 = ownRefreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = ownRefreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = ownRefreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = ownRefreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-520 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-520 own refresh entry ${changed.path} must follow the W496 pin`);
    assert.ok(next, `SW-529 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after533, `SW-533 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after550, `SW-550 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.equal(next.after.bytes, after533.before.bytes);
    assert.equal(next.after.sha256, after533.before.sha256);
    assert.equal(after533.after.bytes, after550.before.bytes);
    assert.equal(after533.after.sha256, after550.before.sha256);
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after617 ? after617.after.bytes : after601.after.bytes, bytes.length);
    assert.equal(after617 ? after617.after.sha256 : after601.after.sha256, sha256(bytes));
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(after533.before.sha256, after533.after.sha256);
    assert.notEqual(after550.before.sha256, after550.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    if (after617) assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  for (const changed of ownRefreshW529.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const bytes = readFileSync(join(REPO_ROOT, changed.path));
    const previous = ownRefreshW520.changedFingerprints.find((entry) => entry.path === changed.path);
    const next = ownRefreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = ownRefreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = ownRefreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = ownRefreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-529 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-529 own refresh entry ${changed.path} must follow the W520 pin`);
    assert.ok(next, `SW-533 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after550, `SW-550 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.equal(next.after.bytes, after550.before.bytes);
    assert.equal(next.after.sha256, after550.before.sha256);
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after617 ? after617.after.bytes : after601.after.bytes, bytes.length);
    assert.equal(after617 ? after617.after.sha256 : after601.after.sha256, sha256(bytes));
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(after550.before.sha256, after550.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    if (after617) assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  for (const changed of ownRefreshW533.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const bytes = readFileSync(join(REPO_ROOT, changed.path));
    const previous = ownRefreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const next = ownRefreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = ownRefreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = ownRefreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-533 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-533 own refresh entry ${changed.path} must follow the W529 pin`);
    assert.ok(next, `SW-550 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.equal(next.after.bytes, after601.before.bytes);
    assert.equal(next.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.equal(after617 ? after617.after.bytes : after601.after.bytes, bytes.length);
    assert.equal(after617 ? after617.after.sha256 : after601.after.sha256, sha256(bytes));
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    if (after617) assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  for (const changed of ownRefreshW550.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const bytes = readFileSync(join(REPO_ROOT, changed.path));
    const previous = ownRefreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = ownRefreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = ownRefreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-550 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-550 own refresh entry ${changed.path} must follow the W533 pin`);
    assert.ok(after601, `SW-601 own refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, after601.before.bytes);
    assert.equal(changed.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617 ? after617.before.bytes : current.bytes);
    assert.equal(after601.after.sha256, after617 ? after617.before.sha256 : current.sha256);
    if (after617) {
      assert.equal(after617.after.bytes, current.bytes);
      assert.equal(after617.after.sha256, current.sha256);
    }
    assert.equal(after617 ? after617.after.bytes : after601.after.bytes, bytes.length);
    assert.equal(after617 ? after617.after.sha256 : after601.after.sha256, sha256(bytes));
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    if (after617) assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  const ownAppRefreshW496 = ownRefreshW496.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(ownAppRefreshW496.before.bytes, 997382);
  assert.equal(ownAppRefreshW496.before.sha256,
    '79d7231859396f9f841fa08ed39458b9afa27e0ff840694ad5e0cfa70a827877');
  assert.equal(ownAppRefreshW496.after.bytes, 998704);
  assert.equal(ownAppRefreshW496.after.sha256,
    '4db57e9e54b7a41aaf1a487768948444521bd8bffff940843f06167af8f23eb6');
  const ownAppRefreshW520 = ownRefreshW520.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(ownAppRefreshW520.before.bytes, 998704);
  assert.equal(ownAppRefreshW520.before.sha256,
    '4db57e9e54b7a41aaf1a487768948444521bd8bffff940843f06167af8f23eb6');
  assert.equal(ownAppRefreshW520.after.bytes, 999014);
  assert.equal(ownAppRefreshW520.after.sha256,
    '461de4e52e0b24692a83d4a741d609015850d0fe50386413316d3e18de74ebdc');
  const ownAppRefreshW529 = ownRefreshW529.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(ownAppRefreshW529.before.bytes, 999014);
  assert.equal(ownAppRefreshW529.before.sha256,
    '461de4e52e0b24692a83d4a741d609015850d0fe50386413316d3e18de74ebdc');
  assert.equal(ownAppRefreshW529.after.bytes, 999517);
  assert.equal(ownAppRefreshW529.after.sha256,
    '1ad35bbd3a84348d8bfaf5853d60653752971438d0baa8a64ec1b30ac1a9f197');
  const ownAppRefreshW533 = ownRefreshW533.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(ownAppRefreshW533.before.bytes, 999517);
  assert.equal(ownAppRefreshW533.before.sha256,
    '1ad35bbd3a84348d8bfaf5853d60653752971438d0baa8a64ec1b30ac1a9f197');
  assert.equal(ownAppRefreshW533.after.bytes, 999858);
  assert.equal(ownAppRefreshW533.after.sha256,
    '3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d');
  const ownAppRefreshW550 = ownRefreshW550.changedFingerprints.find((entry) => entry.path === APP_FILE);
  assert.equal(ownAppRefreshW550.before.bytes, 999858);
  assert.equal(ownAppRefreshW550.before.sha256,
    '3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d');
  assert.equal(ownAppRefreshW550.after.bytes, 999901);
  assert.equal(ownAppRefreshW550.after.sha256,
    'f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034');
  const sw426AppAfter = w417.fingerprintRefresh.changedFingerprints
    .find((entry) => entry.path === APP_FILE).after;
  assert.deepEqual(appRefresh.before, sw426AppAfter);
});

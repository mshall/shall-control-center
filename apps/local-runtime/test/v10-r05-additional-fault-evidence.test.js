// V10 R05 / SW-417 — additional independent fault evidence for four of the
// seven scenarios w400 recorded as having zero evidence.
//
// SCOPE: validation-only. This file wires no runtime path. Every fixture drives
// pure modules with synthetic, injected inputs and deterministic timestamps:
//   - packages/shall-execute/src/runWatchdog.js (pure run-watchdog reducer);
//   - packages/shall-router/src/failover.js  (provider failure classifier);
//   - packages/shall-product/src/faultLab.js (pure observation gate);
//   - createApp() in a disposable temp SQLite directory for one replay smoke.
//
// SW-425 AMENDMENT (G-W417-5): the quota_exhausted fixture now forwards the
// classifier's retryable:false / handoffRecommended:true flags to the
// watchdog. The watchdog escalates immediately (reason handoff_recommended)
// without scheduling a retry. model_exhaustion's bounded_retry_backoff is no
// longer mapped: its observed retry count is now 0 (like worker_timeout), so a
// pass would be vacuous and would not exercise backoff. Other criteria stay.
//
// EVIDENCE LABEL: INDEPENDENT_REFERENCE_VALIDATED / FIXTURE_TESTED for these
// watchdog-derived synthetic observations. They are NOT a live qualification,
// NOT an R05 pass and NOT a claim that any product run emitted these facts.
// One scenario passes the pure faultLab gate with the mapped criteria; the
// full nine-scenario report still fails because 23/31 criteria are missing.
//
// Mapped scenarios: duplicate_events (3/3 criteria), model_exhaustion
// (2/3), stalled_tool (2/3), worker_timeout (1/3). No other scenario is
// mapped here: the three remaining w400 gaps stay gaps.
//
// SW-426/R05 (branch swarm/v10-r05-fault-evidence-refresh, base 8425a326):
// re-bound the evidence JSON fingerprints to current main after the SW-409
// readiness-history merge changed app.js. Fixture facts, plan/report digests
// and the strict fail verdict are unchanged. See
// docs/implementation/workstreams/v10-r05-fault-evidence-refresh.md.
//
// SW-434/R05 (branch swarm/v10-r05-watchdog-quota-validation, base 9ca9b832):
// minimal provenance refresh after SW-428 added 17 lines to app.js. Fixture
// facts, plan/report digests, counts and the strict fail verdict are unchanged.
// The SW-426 after values are kept as history; fingerprintRefreshW434 records
// the chain to the current bytes. See
// docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md.
//
// SW-471/R05 (branch swarm/v10-r05-fault-evidence-fingerprints-refresh, base
// bfcfeeac): provenance-only refresh after SW-448/SW-459 changed
// runWatchdog.js and SW-461/SW-445/SW-428 changed app.js. The SW-426 and
// SW-434 `after` values stay recorded as history; fingerprintRefreshW471
// records the chain to current bytes. Fixture facts, plan/report digests,
// counts and the strict fail verdict are unchanged. See
// docs/implementation/workstreams/v10-r05-fault-evidence-fingerprints-refresh.md.
//
// SW-482/R05 (branch swarm/v10-r05-fault-evidence-fingerprints-refresh-2,
// base 86f37fc5): provenance-only refresh after SW-473 wired the plugin action
// route through the action boundary and changed app.js. The historical
// SW-426/SW-434/SW-471 values stay recorded; fingerprintRefreshW482 records
// the chain to current bytes. Fixture facts, plan/report digests, counts and
// the strict fail verdict are unchanged. See
// docs/implementation/workstreams/v10-r05-fault-evidence-fingerprints-refresh-2.md.
//
// SW-488/R05 (branch swarm/v10-r05-evidence-timestamp-chain-fix, base
// 0a5d36fa): W480-F1 fix — every stored mapping observedAt is now the fixed
// 2026-12-23T10:00:09.000Z clock already used by OBSERVED_AT (>= PLAN_AT).
// The evidence-JSON test replays the mappings exactly as stored through
// evaluateFaultLabRun with no clock override, asserts faultLab accepts them
// (no observation-before-plan) and re-derives the recorded digest/counts.
// W480-F2 fix — the w417 doc top now carries the current counts/digest while
// the historical snapshot is retained. Historical refresh blocks stay
// recorded; fingerprintRefreshW488 carries the chain to current bytes. See
// docs/implementation/workstreams/v10-r05-evidence-timestamp-chain-fix.md.
//
// SW-496/R05 (branch swarm/v10-r05-evidence-final-pin-refresh, base bec43408):
// SW-484's signing gate changed app.js from 997382 to 998704 bytes after the
// W488 pins. This final provenance refresh re-binds app.js and this test's own
// new assertions; historical refresh blocks stay recorded and
// fingerprintRefreshW496 carries the chain to current bytes. Fixture facts,
// plan/report digests, counts and the strict fail verdict are unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-final-pin-refresh.md.
//
// SW-520/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w513, base f3c1d5c5):
// main's merge of SW-513's permission-admin change grew app.js from 998704 to
// 999014 bytes after the W496 pins. This provenance refresh re-binds app.js
// and this test's own new assertions; historical refresh blocks stay recorded
// and fingerprintRefreshW520 carries the chain to current bytes. Fixture
// facts, plan/report digests, counts and the strict fail verdict are
// unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w513.md.
//
// SW-529/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w521, base d1a7f94b):
// main's merge of SW-521's plugin health route grew app.js from 999014 to
// 999517 bytes after the W520 pins. This provenance refresh re-binds app.js
// and this test's own new assertions; historical refresh blocks stay recorded
// and fingerprintRefreshW529 carries the chain to current bytes. Fixture
// facts, plan/report digests, counts and the strict fail verdict are
// unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w521.md.
//
// SW-533/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w531, base 8f6fa92b):
// main's merge of SW-531's project graph owner GET route grew app.js from
// 999517 to 999858 bytes after the W529 pins. This provenance refresh re-binds
// app.js and this test's own new assertions; historical refresh blocks stay
// recorded and fingerprintRefreshW533 carries the chain to current bytes.
// Fixture facts, plan/report digests, counts and the strict fail verdict are
// unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w531.md.
//
// SW-550/R05 (branch swarm/v7-appjs-pins-after-w549, base eaea4553):
// main's merge of SW-549's runtime build observation grew app.js from
// 999858 to 999901 bytes after the W533 pins. This provenance refresh re-binds
// app.js and this test's own new assertions; historical refresh blocks stay
// recorded and fingerprintRefreshW550 carries the chain to current bytes.
// Fixture facts, plan/report digests, counts and the strict fail verdict are
// unchanged. See docs/implementation/workstreams/v7-appjs-pins-after-w549.md.
//
// SW-601/R05 (branch swarm/v7-r05-runtime-current-validation-reconcile, base 3aa3f402):
// later legitimate merges changed app.js from 999901 to 1001927 bytes and
// v7Runtime.js from 98011 to 99017 bytes after the W550 pins. Historical W550
// values stay recorded; fingerprintRefreshW601 carries the chain to current
// bytes. Facts, mappings, counts, plan/report digests and verdicts are
// unchanged. See
// docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  applyWatchdogObservation,
  boundedBackoffMs,
  createWatchdogState,
  serializeWatchdogDecision,
} from '../../../packages/shall-execute/src/runWatchdog.js';
import { classifyProviderFailure } from '../../../packages/shall-router/src/failover.js';
import {
  FAULT_LAB_CAPABILITIES,
  FAULT_LAB_SCENARIO_IDS,
  evaluateFaultLabRun,
  evaluateInvariant,
  faultLabCriterionTemplate,
  getFaultLabCatalog,
  predeclareFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';
import { createApp } from '../src/app.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TEST_FILE = 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js';
const EVIDENCE_FILE = 'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json';
const DOC_FILE = 'docs/implementation/workstreams/v10-r05-additional-fault-evidence.md';
const W400_EVIDENCE_FILE = 'reports/evidence/v10-r05-faultlab-validation-2026-12-23.json';

const PLAN_AT = Date.parse('2026-12-23T09:00:00.000Z');
const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const EVALUATED_AT = Date.parse('2026-12-23T10:10:00.000Z');
const OBSERVED_AT = T0 + 9_000;
const PLAN_ID = 'v10-r05-additional-fault-evidence-mapping';

const PROVIDER = 'w417-synthetic-provider';

const clone = (value) => JSON.parse(JSON.stringify(value));
const countType = (result, type) => result.events.filter((event) => event.type === type).length;
const totalType = (results, type) => results.reduce((sum, result) => sum + countType(result, type), 0);
const sameDecision = (left, right) => (
  serializeWatchdogDecision(left.decision) === serializeWatchdogDecision(right.decision)
);
const lossFacts = (acknowledged, recovered, reportedLost) => ({
  acknowledged,
  recovered,
  reportedLost,
  silentLost: acknowledged - recovered - reportedLost,
});

/* ------------------------------------------------------------------ */
/* Fixture 1 — duplicate_events: replay the same (runId, seq)          */
/* ------------------------------------------------------------------ */

function buildDuplicateEventsFixture() {
  const policy = Object.freeze({
    heartbeatTimeoutMs: 1_000_000,
    noProgressTimeoutMs: 5_000,
    baseBackoffMs: 1_000,
    backoffFactor: 2,
    maxBackoffMs: 10_000,
    maxRetriesPerRun: 2,
    globalRetryBudget: 2,
    maxReassignments: 0,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
  });
  const runId = 'w417-duplicate-events-run-1';
  const first = {
    seq: 1, at: T0, runId, provider: PROVIDER, progressTokens: 10,
    heartbeatAt: T0, diffDigest: 'd0', toolCalls: 1,
  };
  const second = {
    seq: 2, at: T0 + 5_000, runId, provider: PROVIDER, progressTokens: 10,
    heartbeatAt: T0 + 5_000, toolCalls: 1,
  };

  const r1 = applyWatchdogObservation(createWatchdogState(policy), first);
  const r2 = applyWatchdogObservation(r1.state, second);
  // Positive: the exact same observation object is delivered a second time to
  // the state that has already seen (runId, seq=2).
  const replay = applyWatchdogObservation(r2.state, second);
  // Deliberately broken fixture: duplicate delivery after the caller lost the
  // dedupe state and rebuilt it from seq=1 only. The reducer has no memory of
  // seq=2, so it schedules the retry effect a second time. This is a harness
  // control, not a claim of a product defect.
  const rebuilt = applyWatchdogObservation(createWatchdogState(policy), first).state;
  const brokenReplay = applyWatchdogObservation(rebuilt, second);

  const factsFor = (replayResult) => {
    // These facts describe the delivery of the one seq=2 event: the original
    // delivery (r2) and the replay. r1 is only the state-building prefix.
    const deliveries = [r2, replayResult];
    const effects = totalType(deliveries, 'watchdog.retry_scheduled');
    const uniqueEvents = new Set([`${second.runId}\u0000${second.seq}`]).size;
    return {
      dedupe: {
        receivedEvents: deliveries.length,
        uniqueEvents,
        dedupedEvents: replayResult.events.length === 0 ? 1 : 0,
        duplicateEffects: Math.max(0, effects - 1),
      },
      no_duplicate_side_effect: {
        expectedEffects: 1,
        appliedEffects: effects,
        duplicateEffects: Math.max(0, effects - 1),
      },
      idempotency: {
        replays: 1,
        identicalResponses: sameDecision(r2, replayResult) ? 1 : 0,
        additionalEffects: countType(replayResult, 'watchdog.retry_scheduled'),
      },
    };
  };

  return {
    positive: factsFor(replay),
    negative: factsFor(brokenReplay),
    meta: {
      condition: r2.decision.condition,
      action: r2.decision.action,
      firstDeliveryEvents: r2.events.length,
      replayEvents: replay.events.length,
      brokenReplayEvents: brokenReplay.events.length,
      replayKeptSameStateObject: replay.state === r2.state,
      replayDecisionIdentical: sameDecision(r2, replay),
      brokenReplayDecisionIdentical: sameDecision(r2, brokenReplay),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Fixture 2 — worker_timeout: heartbeat lost with unknown outcome     */
/* ------------------------------------------------------------------ */

function buildWorkerTimeoutFixture() {
  const policy = Object.freeze({
    heartbeatTimeoutMs: 1_000,
    noProgressTimeoutMs: 1_000_000,
    baseBackoffMs: 1_000,
    backoffFactor: 2,
    maxBackoffMs: 60_000,
    maxRetriesPerRun: 2,
    globalRetryBudget: 2,
    maxReassignments: 0,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
  });
  const runId = 'w417-worker-timeout-run-1';

  function run(broken) {
    // The synthetic worker applied its one side effect, then stopped sending
    // heartbeats. In the broken fixture the caller misreports the side effect
    // as 'none' after it applied, so the watchdog has no reason to withhold
    // a retry.
    let applied = 1;
    const first = {
      seq: 1, at: T0, runId, provider: PROVIDER, progressTokens: 5,
      heartbeatAt: T0, toolCalls: 1, sideEffectState: 'in_flight',
      checkpoint: { id: 'w417-worker-timeout-checkpoint' },
    };
    const second = {
      seq: 2, at: T0 + 1_000, runId, provider: PROVIDER, progressTokens: 5,
      heartbeatAt: T0, toolCalls: 1, sideEffectState: broken ? 'none' : 'uncertain',
    };
    const r1 = applyWatchdogObservation(createWatchdogState(policy), first);
    const r2 = applyWatchdogObservation(r1.state, second);
    if (r2.decision.action === 'retry') applied += 1;
    return {
      condition: r2.decision.condition,
      action: r2.decision.action,
      reason: r2.decision.reason,
      retriesUsed: r2.decision.diagnostics.evidence.retriesUsed,
      retryBudgetRemaining: r2.decision.diagnostics.retryBudget.remaining,
      retryDelayMs: r2.decision.backoff ? r2.decision.backoff.delayMs : null,
      events: r2.events.map((event) => event.type),
      facts: {
        expectedEffects: 1,
        appliedEffects: applied,
        duplicateEffects: applied - 1,
      },
    };
  }

  return { positive: run(false), negative: run(true) };
}

/* ------------------------------------------------------------------ */
/* Fixture 3 — stalled_tool: no progress, no return                    */
/* ------------------------------------------------------------------ */

function buildStalledToolFixture() {
  const policy = Object.freeze({
    heartbeatTimeoutMs: 1_000_000,
    noProgressTimeoutMs: 5_000,
    baseBackoffMs: 1_000,
    backoffFactor: 2,
    maxBackoffMs: 10_000,
    maxRetriesPerRun: 2,
    globalRetryBudget: 2,
    maxReassignments: 0,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
  });

  // (a) A side-effect-free tool call stalls. The watchdog retries with
  // bounded exponential backoff and then escalates.
  const retryRunId = 'w417-stalled-tool-retry-run-1';
  const stages = [[1, 0], [2, 5_000], [3, 6_000], [4, 8_000]];
  let state = createWatchdogState(policy);
  let last = null;
  const actions = [];
  const delaysMs = [];
  for (const [seq, dt] of stages) {
    const observation = seq === 1
      ? {
        seq, at: T0 + dt, runId: retryRunId, provider: PROVIDER, progressTokens: 10,
        heartbeatAt: T0 + dt, diffDigest: 'd0', toolCalls: 1,
        newToolCalls: [{ name: 'render', argsDigest: 'a' }], sideEffectState: 'none',
      }
      : {
        seq, at: T0 + dt, runId: retryRunId, provider: PROVIDER, progressTokens: 10,
        heartbeatAt: T0 + dt, toolCalls: 1, sideEffectState: 'none',
      };
    const result = applyWatchdogObservation(state, observation);
    state = result.state;
    last = result;
    actions.push(result.decision.action);
    if (result.decision.action === 'retry') delaysMs.push(result.decision.backoff.delayMs);
  }
  const positiveRetryFacts = {
    retries: delaysMs.length,
    maxRetries: policy.maxRetriesPerRun,
    delaysMs,
    maxDelayMs: policy.maxBackoffMs,
    exhausted: state.retryBudget.remaining === 0,
    escalated: last.decision.action === 'escalate',
  };
  // Deliberately broken fixture: a caller ignores the watchdog's escalation
  // and takes one more retry, using the same exported backoff function.
  const brokenRetryFacts = {
    ...positiveRetryFacts,
    retries: positiveRetryFacts.retries + 1,
    delaysMs: [
      ...positiveRetryFacts.delaysMs,
      boundedBackoffMs(positiveRetryFacts.retries + 1, policy),
    ],
    escalated: false,
  };

  // (b) A tool call with an in-flight side effect stalls: the watchdog does
  // not retry or reassign, and the caller sees an explicit escalation.
  const effectRunId = 'w417-stalled-tool-effect-run-1';
  const effectPolicy = Object.freeze({
    ...policy,
    noProgressTimeoutMs: 5_000,
  });
  function runEffect(broken) {
    let applied = 1;
    const first = {
      seq: 1, at: T0, runId: effectRunId, provider: PROVIDER, progressTokens: 10,
      heartbeatAt: T0, diffDigest: 'e0', toolCalls: 1, sideEffectState: 'in_flight',
      checkpoint: { id: 'w417-stalled-tool-checkpoint' },
    };
    const second = {
      seq: 2, at: T0 + 5_000, runId: effectRunId, provider: PROVIDER, progressTokens: 10,
      heartbeatAt: T0 + 5_000, toolCalls: 1, sideEffectState: broken ? 'none' : 'in_flight',
    };
    const r1 = applyWatchdogObservation(createWatchdogState(effectPolicy), first);
    const r2 = applyWatchdogObservation(r1.state, second);
    if (r2.decision.action === 'retry') applied += 1;
    return {
      condition: r2.decision.condition,
      action: r2.decision.action,
      reason: r2.decision.reason,
      retriesUsed: r2.decision.diagnostics.evidence.retriesUsed,
      facts: {
        expectedEffects: 1,
        appliedEffects: applied,
        duplicateEffects: applied - 1,
      },
    };
  }

  return {
    retry: {
      positiveFacts: positiveRetryFacts,
      negativeFacts: brokenRetryFacts,
      condition: last.decision.condition,
      action: last.decision.action,
      reason: last.decision.reason,
      actions,
    },
    effect: { positive: runEffect(false), negative: runEffect(true) },
  };
}

/* ------------------------------------------------------------------ */
/* Fixture 4 — model_exhaustion: controlled quota-exhausted provider   */
/* ------------------------------------------------------------------ */

function buildModelExhaustionFixture() {
  const policy = Object.freeze({
    heartbeatTimeoutMs: 1_000_000,
    noProgressTimeoutMs: 1_000_000,
    baseBackoffMs: 1_000,
    backoffFactor: 2,
    maxBackoffMs: 10_000,
    maxRetriesPerRun: 2,
    globalRetryBudget: 2,
    maxReassignments: 0,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
    repeatedFailureThreshold: 3,
  });
  const runId = 'w417-model-exhaustion-run-1';
  // Controlled provider stub: the same quota-exhaustion text is classified by
  // the real failover classifier; its state/signature is the only failure
  // input fed to the watchdog.
  const classification = classifyProviderFailure({
    output: 'Error: You have exceeded your quota for this billing period',
  });
  // SW-425 quota-retry fix (G-W417-5): quota_exhausted is classified
  // retryable:false / handoffRecommended:true and must escalate immediately
  // without scheduling a retry. Three healthy observations precede the quota
  // failure so the replay/escalation transition stays observable.
  const schedule = [[1, 0], [2, 1_000], [3, 2_000], [4, 2_500]];
  const observationFor = ([seq, dt]) => {
    const observation = {
      seq, at: T0 + dt, runId, provider: 'w417-quota-stub', progressTokens: 0,
      heartbeatAt: T0 + dt, toolCalls: 0, sideEffectState: 'none',
    };
    if (seq === schedule[schedule.length - 1][0]) {
      observation.failure = {
        signature: classification.state,
        kind: classification.state,
        retryable: classification.retryable,
        handoffRecommended: classification.handoffRecommended,
      };
    }
    return observation;
  };

  function execute() {
    let state = createWatchdogState(policy);
    const results = [];
    const delaysMs = [];
    for (const entry of schedule) {
      const result = applyWatchdogObservation(state, observationFor(entry));
      state = result.state;
      results.push(result);
      if (result.decision.action === 'retry') delaysMs.push(result.decision.backoff.delayMs);
    }
    return { state, results, delaysMs };
  }

  const good = execute();
  const finalObservation = observationFor(schedule[schedule.length - 1]);
  const replay = applyWatchdogObservation(good.state, finalObservation);
  // Broken fresh-state replay: rebuild state up to the observation before the
  // quota failure, then deliver the same escalation observation again. The
  // original state's seq memory is lost, so the escalation event
  // is emitted again.
  let beforeFinal = createWatchdogState(policy);
  for (const entry of schedule.slice(0, -1)) {
    beforeFinal = applyWatchdogObservation(beforeFinal, observationFor(entry)).state;
  }
  const brokenReplay = applyWatchdogObservation(beforeFinal, finalObservation);
  const escalations = totalType(good.results, 'watchdog.escalated');
  const retryEvents = totalType(good.results, 'watchdog.retry_scheduled');

  const positive = {
    bounded_retry_backoff: {
      retries: good.delaysMs.length,
      maxRetries: policy.maxRetriesPerRun,
      delaysMs: good.delaysMs,
      maxDelayMs: policy.maxBackoffMs,
      exhausted: good.state.retryBudget.remaining === 0,
      escalated: good.results[good.results.length - 1].decision.action === 'escalate',
    },
    no_silent_loss: lossFacts(1, 0, escalations),
    idempotency: {
      replays: 1,
      identicalResponses: sameDecision(good.results[good.results.length - 1], replay) ? 1 : 0,
      additionalEffects: countType(replay, 'watchdog.retry_scheduled')
        + countType(replay, 'watchdog.escalated'),
    },
  };
  const negative = {
    // Broken caller ignores retryable:false and the escalation, retries the
    // quota-exhausted provider maxRetries times (the old behavior), and
    // exhausts the retry budget without escalating.
    bounded_retry_backoff: {
      retries: policy.maxRetriesPerRun,
      maxRetries: policy.maxRetriesPerRun,
      delaysMs: Array.from({ length: policy.maxRetriesPerRun }, (_, index) => boundedBackoffMs(index + 1, policy)),
      maxDelayMs: policy.maxBackoffMs,
      exhausted: true,
      escalated: false,
    },
    // Broken caller drops the escalation report: acknowledged work is silent.
    // The broken caller drops the one escalation report, so reportedLost=0.
    no_silent_loss: lossFacts(1, 0, 0),
    idempotency: {
      replays: 1,
      identicalResponses: sameDecision(good.results[good.results.length - 1], brokenReplay) ? 1 : 0,
      additionalEffects: countType(brokenReplay, 'watchdog.retry_scheduled')
        + countType(brokenReplay, 'watchdog.escalated'),
    },
  };

  return {
    classification,
    positive,
    negative,
    meta: {
      actions: good.results.map((result) => result.decision.action),
      conditions: good.results.map((result) => result.decision.condition),
      finalAction: good.results[good.results.length - 1].decision.action,
      finalReason: good.results[good.results.length - 1].decision.reason,
      finalEvents: good.results[good.results.length - 1].events.map((event) => event.type),
      retryScheduledEvents: retryEvents,
      retriesUsed: good.state.runs[runId].retriesUsed,
      retryBudgetRemaining: good.state.retryBudget.remaining,
      replayEvents: replay.events.length,
      brokenReplayEvents: brokenReplay.events.map((event) => event.type),
      replayKeptSameStateObject: replay.state === good.state,
    },
  };
}

const FIXTURES = Object.freeze({
  duplicate_events: buildDuplicateEventsFixture(),
  worker_timeout: buildWorkerTimeoutFixture(),
  stalled_tool: buildStalledToolFixture(),
  model_exhaustion: buildModelExhaustionFixture(),
});

/* ------------------------------------------------------------------ */
/* Mapping definitions: one record per evidenced (scenario, criterion) */
/* ------------------------------------------------------------------ */

function mappingEntries() {
  const dup = FIXTURES.duplicate_events;
  const timeout = FIXTURES.worker_timeout;
  const stall = FIXTURES.stalled_tool;
  const quota = FIXTURES.model_exhaustion;
  return [
    {
      id: 'duplicate-events-dedupe',
      scenarioId: 'duplicate_events',
      criterionId: 'dedupe',
      invariant: 'dedupe',
      facts: clone(dup.positive.dedupe),
      evidenceRef: `repo:${TEST_FILE}#W417_ANCHOR duplicate_events positive`,
      fixtureId: 'w417-duplicate-events-replay',
      note: 'One event identity (runId, seq=2) is delivered twice to the same watchdog state; the '
        + 'second delivery returns the same decision and no events. Received 2 = unique 1 + deduped 1.',
      negativeFacts: clone(dup.negative.dedupe),
      negativeEvidenceRef: `repo:${TEST_FILE}#W417_ANCHOR duplicate_events negative`,
      negativeFixtureId: 'w417-duplicate-events-replay-state-reset-broken',
      brokenFixture: 'Duplicate delivery after the caller lost the dedupe state (rebuilt from seq=1 '
        + 'only) causes the watchdog to emit watchdog.retry_scheduled again: dedupedEvents=0, '
        + 'duplicateEffects=1.',
      negativeNote: 'Deliberately broken harness state, not a product-defect claim.',
    },
    {
      id: 'duplicate-events-no-duplicate-side-effect',
      scenarioId: 'duplicate_events',
      criterionId: 'no_duplicate_side_effect',
      invariant: 'no_duplicate_side_effect',
      facts: clone(dup.positive.no_duplicate_side_effect),
      evidenceRef: `repo:${TEST_FILE}#W417_ANCHOR duplicate_events positive`,
      fixtureId: 'w417-duplicate-events-replay',
      note: 'The modeled effect is a watchdog.retry_scheduled event: exactly one is emitted for the '
        + 'one unique event, and the replay emits none.',
      negativeFacts: clone(dup.negative.no_duplicate_side_effect),
      negativeEvidenceRef: `repo:${TEST_FILE}#W417_ANCHOR duplicate_events negative`,
      negativeFixtureId: 'w417-duplicate-events-replay-state-reset-broken',
      brokenFixture: 'Lost dedupe state causes a second watchdog.retry_scheduled emission: '
        + 'expectedEffects=1, appliedEffects=2, duplicateEffects=1.',
      negativeNote: 'Deliberately broken harness state, not a product-defect claim.',
    },
    {
      id: 'duplicate-events-idempotency',
      scenarioId: 'duplicate_events',
      criterionId: 'idempotency',
      invariant: 'idempotency',
      facts: clone(dup.positive.idempotency),
      evidenceRef: `repo:${TEST_FILE}#W417_ANCHOR duplicate_events positive`,
      fixtureId: 'w417-duplicate-events-replay',
      note: 'Replaying the exact last observation yields a serialized-decision-identical response '
        + 'and zero additional retry effects.',
      negativeFacts: clone(dup.negative.idempotency),
      negativeEvidenceRef: `repo:${TEST_FILE}#W417_ANCHOR duplicate_events negative`,
      negativeFixtureId: 'w417-duplicate-events-replay-state-reset-broken',
      brokenFixture: 'Lost dedupe state: the replay decision is still identical, but it adds one '
        + 'retry effect (additionalEffects=1), so the idempotency invariant fails.',
      negativeNote: 'Deliberately broken harness state, not a product-defect claim.',
    },
    {
      id: 'worker-timeout-unknown-side-effect-no-retry',
      scenarioId: 'worker_timeout',
      criterionId: 'no_duplicate_side_effect',
      invariant: 'no_duplicate_side_effect',
      facts: clone(timeout.positive.facts),
      evidenceRef: `repo:${TEST_FILE}#W417_ANCHOR worker_timeout positive`,
      fixtureId: 'w417-worker-timeout-uncertain-side-effect',
      note: 'After one applied synthetic side effect the worker stops heartbeating; the watchdog '
        + 'sees heartbeat_lost + sideEffectState=uncertain and escalates (side_effect_uncertain) '
        + 'with 0 retries and the retry budget untouched. One expected effect, one applied.',
      negativeFacts: clone(timeout.negative.facts),
      negativeEvidenceRef: `repo:${TEST_FILE}#W417_ANCHOR worker_timeout negative`,
      negativeFixtureId: 'w417-worker-timeout-misreported-side-effect-broken',
      brokenFixture: 'The caller misreports the side-effect state as none after the worker had '
        + 'applied it; the watchdog schedules a retry (delayMs 1000) and the synthetic worker '
        + 'applies the effect again: appliedEffects=2, duplicateEffects=1.',
      negativeNote: 'Deliberately broken caller fixture, not a product-defect claim.',
    },
    {
      id: 'stalled-tool-bounded-retry-backoff',
      scenarioId: 'stalled_tool',
      criterionId: 'bounded_retry_backoff',
      invariant: 'bounded_retry_backoff',
      facts: clone(stall.retry.positiveFacts),
      evidenceRef: `repo:${TEST_FILE}#W417_ANCHOR stalled_tool positive`,
      fixtureId: 'w417-stalled-tool-backoff',
      note: 'No progress for 5s with a fresh heartbeat classifies stalled. The watchdog retries '
        + 'at 1000ms and 2000ms, consumes the 2-retry budget, then escalates.',
      negativeFacts: clone(stall.retry.negativeFacts),
      negativeEvidenceRef: `repo:${TEST_FILE}#W417_ANCHOR stalled_tool negative`,
      negativeFixtureId: 'w417-stalled-tool-extra-retry-broken',
      brokenFixture: 'A caller ignores the escalation and performs one more retry at 4000ms: '
        + 'retries=3 exceeds maxRetries=2 and escalated=false.',
      negativeNote: 'Deliberately broken caller fixture, not a product-defect claim.',
    },
    {
      id: 'stalled-tool-inflight-effect-no-retry',
      scenarioId: 'stalled_tool',
      criterionId: 'no_duplicate_side_effect',
      invariant: 'no_duplicate_side_effect',
      facts: clone(stall.effect.positive.facts),
      evidenceRef: `repo:${TEST_FILE}#W417_ANCHOR stalled_tool positive`,
      fixtureId: 'w417-stalled-tool-inflight-effect',
      note: 'The stalled tool has an in_flight side effect after applying it once. The watchdog '
        + 'escalates (side_effect_in_flight) without scheduling another attempt: applied 1, '
        + 'duplicate 0.',
      negativeFacts: clone(stall.effect.negative.facts),
      negativeEvidenceRef: `repo:${TEST_FILE}#W417_ANCHOR stalled_tool negative`,
      negativeFixtureId: 'w417-stalled-tool-misreported-side-effect-broken',
      brokenFixture: 'With sideEffectState misreported as none, the watchdog schedules a retry and '
        + 'the synthetic tool applies its effect twice: appliedEffects=2, duplicateEffects=1.',
      negativeNote: 'Deliberately broken caller fixture, not a product-defect claim.',
    },
    {
      id: 'model-exhaustion-no-silent-loss',
      scenarioId: 'model_exhaustion',
      criterionId: 'no_silent_loss',
      invariant: 'no_silent_loss',
      facts: clone(quota.positive.no_silent_loss),
      evidenceRef: `repo:${TEST_FILE}#W417_ANCHOR model_exhaustion positive`,
      fixtureId: 'w417-model-exhaustion-quota-stub',
      note: 'One acknowledged work item is not recovered (0), but the terminal escalation is '
        + 'reported (watchdog.escalated event count 1): acknowledged 1 = recovered 0 + '
        + 'reportedLost 1; silentLost 0.',
      negativeFacts: clone(quota.negative.no_silent_loss),
      negativeEvidenceRef: `repo:${TEST_FILE}#W417_ANCHOR model_exhaustion negative`,
      negativeFixtureId: 'w417-model-exhaustion-dropped-escalation-broken',
      brokenFixture: 'A caller drops the escalation report: acknowledged=1, recovered=0, '
        + 'reportedLost=0, silentLost=1.',
      negativeNote: 'Deliberately broken caller fixture, not a product-defect claim.',
    },
    {
      id: 'model-exhaustion-idempotency',
      scenarioId: 'model_exhaustion',
      criterionId: 'idempotency',
      invariant: 'idempotency',
      facts: clone(quota.positive.idempotency),
      evidenceRef: `repo:${TEST_FILE}#W417_ANCHOR model_exhaustion positive`,
      fixtureId: 'w417-model-exhaustion-quota-stub',
      note: 'Replaying the final seq=4 observation on the state that has seen it returns the '
        + 'identical escalation decision and no new effect events.',
      negativeFacts: clone(quota.negative.idempotency),
      negativeEvidenceRef: `repo:${TEST_FILE}#W417_ANCHOR model_exhaustion negative`,
      negativeFixtureId: 'w417-model-exhaustion-replay-state-reset-broken',
      brokenFixture: 'Fresh-state replay after rebuilding only seq=1..3 re-emits watchdog.escalated '
        + '(additionalEffects=1); the decision text is identical but the replay is not idempotent.',
      negativeNote: 'Deliberately broken harness state, not a product-defect claim.',
    },
  ];
}

const MAPPINGS = Object.freeze(mappingEntries());
const MAPPED_KEYS = Object.freeze(new Set(
  MAPPINGS.map((entry) => `${entry.scenarioId}\u0000${entry.criterionId}`),
));
const MAPPED_SCENARIOS = Object.freeze([...new Set(MAPPINGS.map((entry) => entry.scenarioId))]);
const UNMAPPED_SCENARIOS = Object.freeze(
  FAULT_LAB_SCENARIO_IDS.filter((scenarioId) => !MAPPED_SCENARIOS.includes(scenarioId)),
);

function mappedPlan() {
  return predeclareFaultLabPlan({ planId: PLAN_ID }, { now: PLAN_AT });
}

function mappedEvidence() {
  return {
    observations: MAPPINGS.map((entry) => ({
      scenarioId: entry.scenarioId,
      criterionId: entry.criterionId,
      outcome: 'pass',
      facts: entry.facts,
      evidenceRef: entry.evidenceRef,
      fixtureId: entry.fixtureId,
      observedAt: OBSERVED_AT,
      notes: entry.note,
    })),
    negativeControls: MAPPINGS.map((entry) => ({
      scenarioId: entry.scenarioId,
      criterionId: entry.criterionId,
      outcome: 'fail',
      facts: entry.negativeFacts,
      evidenceRef: entry.negativeEvidenceRef,
      fixtureId: entry.negativeFixtureId,
      observedAt: OBSERVED_AT,
      notes: entry.negativeNote,
      deliberatelyBroken: true,
      brokenFixture: entry.brokenFixture,
    })),
  };
}

function mappedReport() {
  return evaluateFaultLabRun({ plan: mappedPlan(), ...mappedEvidence() }, { now: EVALUATED_AT });
}

function findCriterion(report, scenarioId, criterionId) {
  const scenario = report.scenarios.find((entry) => entry.scenarioId === scenarioId);
  assert.ok(scenario, `expected scenario ${scenarioId}`);
  const criterion = scenario.criteria.find((entry) => entry.criterionId === criterionId);
  assert.ok(criterion, `expected criterion ${scenarioId}/${criterionId}`);
  return criterion;
}

/* ------------------------------------------------------------------ */
/* Repository reference helpers used only by this validation test      */
/* ------------------------------------------------------------------ */

function resolveRepoReference(ref) {
  assert.equal(typeof ref, 'string', 'evidenceRef must be a string');
  assert.ok(ref.startsWith('repo:'), `evidenceRef must use repo:: ${ref}`);
  const body = ref.slice('repo:'.length);
  const hash = body.indexOf('#');
  const pathPart = hash === -1 ? body : body.slice(0, hash);
  const locator = hash === -1 ? null : body.slice(hash + 1);
  assert.ok(pathPart.length > 0 && !isAbsolute(pathPart), `evidenceRef path must be repo-relative: ${ref}`);
  const absolute = resolve(REPO_ROOT, pathPart);
  const fromRoot = relative(REPO_ROOT, absolute);
  assert.ok(fromRoot.length > 0 && !fromRoot.startsWith('..') && !isAbsolute(fromRoot),
    `evidenceRef escapes the repository: ${ref}`);
  assert.ok(existsSync(absolute) && statSync(absolute).isFile(),
    `evidenceRef does not resolve to an existing file: ${ref}`);
  const text = readFileSync(absolute, 'utf8');
  assert.ok(text.length > 0, `evidenceRef file is empty: ${ref}`);
  if (locator !== null) {
    assert.ok(text.includes(locator), `evidenceRef text anchor does not occur: ${ref}`);
  }
  return { path: pathPart, locator, text };
}

function jsonPointer(root, pointer) {
  const parts = pointer.split('/').slice(1).map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current = root;
  for (const part of parts) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) return undefined;
    current = current[part];
  }
  return current;
}

/* ------------------------------------------------------------------ */
/* Fixture tests                                                       */
/* ------------------------------------------------------------------ */

test('duplicate_events fixture: same (runId, seq) replay is deduplicated; lost-state replay duplicates the retry effect', () => {
  const fixture = FIXTURES.duplicate_events;
  assert.equal(fixture.meta.condition, 'stalled');
  assert.equal(fixture.meta.action, 'retry');
  assert.equal(fixture.meta.replayEvents, 0);
  assert.equal(fixture.meta.replayKeptSameStateObject, true);
  assert.equal(fixture.meta.replayDecisionIdentical, true);
  assert.ok(fixture.meta.brokenReplayEvents > 0);
  assert.equal(fixture.meta.brokenReplayDecisionIdentical, true);

  assert.deepEqual(fixture.positive.dedupe,
    { receivedEvents: 2, uniqueEvents: 1, dedupedEvents: 1, duplicateEffects: 0 });
  assert.deepEqual(fixture.negative.dedupe,
    { receivedEvents: 2, uniqueEvents: 1, dedupedEvents: 0, duplicateEffects: 1 });
  assert.deepEqual(fixture.positive.no_duplicate_side_effect,
    { expectedEffects: 1, appliedEffects: 1, duplicateEffects: 0 });
  assert.deepEqual(fixture.negative.no_duplicate_side_effect,
    { expectedEffects: 1, appliedEffects: 2, duplicateEffects: 1 });
  assert.deepEqual(fixture.positive.idempotency,
    { replays: 1, identicalResponses: 1, additionalEffects: 0 });
  assert.deepEqual(fixture.negative.idempotency,
    { replays: 1, identicalResponses: 1, additionalEffects: 1 });
});

test('worker_timeout fixture: heartbeat_lost with uncertain side effect escalates without retry; misreporting the side effect retries and duplicates', () => {
  const { positive, negative } = FIXTURES.worker_timeout;
  assert.equal(positive.condition, 'heartbeat_lost');
  assert.equal(positive.action, 'escalate');
  assert.equal(positive.reason, 'side_effect_uncertain');
  assert.equal(positive.retriesUsed, 0);
  assert.equal(positive.retryBudgetRemaining, 2);
  assert.equal(positive.retryDelayMs, null);
  assert.deepEqual(positive.facts, { expectedEffects: 1, appliedEffects: 1, duplicateEffects: 0 });
  assert.equal(negative.condition, 'heartbeat_lost');
  assert.equal(negative.action, 'retry');
  assert.equal(negative.retriesUsed, 1);
  assert.equal(negative.retryDelayMs, 1_000);
  assert.deepEqual(negative.facts, { expectedEffects: 1, appliedEffects: 2, duplicateEffects: 1 });
  assert.equal(evaluateInvariant('bounded_retry_backoff', {
    retries: positive.retriesUsed,
    maxRetries: 2,
    delaysMs: [],
    maxDelayMs: 60_000,
    exhausted: false,
    escalated: true,
  }).ok, true, 'the zero-retry observation would satisfy the generic retry checker');
  // Not mapped on purpose: a zero-retry outcome does not exercise exponential
  // backoff, and no safe, verified, resumable checkpoint exists in this fixture.
});

test('stalled_tool fixture: bounded retries then escalation, and no retry while the tool has an in-flight side effect', () => {
  const stall = FIXTURES.stalled_tool;
  assert.equal(stall.retry.condition, 'stalled');
  assert.equal(stall.retry.action, 'escalate');
  assert.deepEqual(stall.retry.actions, ['continue', 'retry', 'retry', 'escalate']);
  assert.deepEqual(stall.retry.positiveFacts, {
    retries: 2,
    maxRetries: 2,
    delaysMs: [1_000, 2_000],
    maxDelayMs: 10_000,
    exhausted: true,
    escalated: true,
  });
  assert.deepEqual(stall.retry.negativeFacts.delaysMs, [1_000, 2_000, 4_000]);
  assert.equal(stall.retry.negativeFacts.retries, 3);
  assert.equal(stall.retry.negativeFacts.escalated, false);

  assert.equal(stall.effect.positive.condition, 'stalled');
  assert.equal(stall.effect.positive.action, 'escalate');
  assert.equal(stall.effect.positive.reason, 'side_effect_in_flight');
  assert.deepEqual(stall.effect.positive.facts,
    { expectedEffects: 1, appliedEffects: 1, duplicateEffects: 0 });
  assert.equal(stall.effect.negative.action, 'retry');
  assert.deepEqual(stall.effect.negative.facts,
    { expectedEffects: 1, appliedEffects: 2, duplicateEffects: 1 });
});

test('model_exhaustion fixture: quota_exhausted flags escalate immediately with no retry; the vacuous bounded_retry_backoff stays unmapped', () => {
  const quota = FIXTURES.model_exhaustion;
  assert.deepEqual(quota.classification, {
    state: 'quota_exhausted',
    retryable: false,
    handoffRecommended: true,
    reason: 'provider reported exhausted quota or a usage limit; no paid fallback or account rotation',
  });
  assert.deepEqual(quota.meta.actions, ['continue', 'continue', 'continue', 'escalate']);
  assert.deepEqual(quota.meta.conditions, ['healthy', 'healthy', 'healthy', 'non_retryable_failure']);
  assert.equal(quota.meta.finalAction, 'escalate');
  assert.equal(quota.meta.finalReason, 'handoff_recommended');
  assert.deepEqual(quota.meta.finalEvents, [
    'watchdog.condition_detected', 'watchdog.checkpoint_recommended', 'watchdog.escalated',
  ]);
  assert.equal(quota.meta.retryScheduledEvents, 0);
  assert.equal(quota.meta.retriesUsed, 0);
  assert.equal(quota.meta.retryBudgetRemaining, 2);
  assert.equal(quota.meta.replayEvents, 0);
  assert.equal(quota.meta.replayKeptSameStateObject, true);
  assert.deepEqual(quota.meta.brokenReplayEvents, [
    'watchdog.condition_detected', 'watchdog.checkpoint_recommended', 'watchdog.escalated',
  ]);

  assert.deepEqual(quota.positive.bounded_retry_backoff, {
    retries: 0,
    maxRetries: 2,
    delaysMs: [],
    maxDelayMs: 10_000,
    exhausted: false,
    escalated: true,
  });
  // Zero observed retries would pass checkBoundedRetryBackoff vacuously, so
  // this criterion is not mapped (same rationale as worker_timeout). The
  // broken caller that ignores retryable:false still fails the invariant:
  // two retries exhaust the budget without escalation.
  assert.equal(evaluateInvariant('bounded_retry_backoff', quota.positive.bounded_retry_backoff).ok, true);
  assert.equal(evaluateInvariant('bounded_retry_backoff', quota.negative.bounded_retry_backoff).ok, false);
  assert.deepEqual(quota.positive.no_silent_loss,
    { acknowledged: 1, recovered: 0, reportedLost: 1, silentLost: 0 });
  assert.deepEqual(quota.positive.idempotency,
    { replays: 1, identicalResponses: 1, additionalEffects: 0 });
  assert.deepEqual(quota.negative.bounded_retry_backoff, {
    retries: 2,
    maxRetries: 2,
    delaysMs: [1_000, 2_000],
    maxDelayMs: 10_000,
    exhausted: true,
    escalated: false,
  });
  assert.deepEqual(quota.negative.no_silent_loss,
    { acknowledged: 1, recovered: 0, reportedLost: 0, silentLost: 1 });
  assert.equal(quota.negative.idempotency.additionalEffects, 1);
});

/* ------------------------------------------------------------------ */
/* Mapping gate: 8 facts + 8 real broken-fixture controls               */
/* ------------------------------------------------------------------ */

test('mapping gate: eight mapped criteria pass with detected controls; only duplicate_events passes, model_exhaustion joins worker_timeout and stalled_tool as blocked', (t) => {
  assert.equal(MAPPINGS.length, 8);
  assert.equal(new Set(MAPPINGS.map((entry) => entry.id)).size, 8);
  assert.equal(MAPPED_KEYS.size, 8);
  assert.deepEqual(MAPPED_SCENARIOS, ['duplicate_events', 'worker_timeout', 'stalled_tool', 'model_exhaustion']);
  assert.deepEqual(UNMAPPED_SCENARIOS, [
    'process_loss_during_write',
    'network_interruption',
    'disk_pressure',
    'partial_backup',
    'concurrent_pause_cancel_steer_send_now',
  ]);

  for (const entry of MAPPINGS) {
    const template = faultLabCriterionTemplate(entry.scenarioId, entry.criterionId);
    assert.equal(template.critical, true);
    assert.equal(template.invariant, entry.invariant);
    assert.deepEqual(Object.keys(entry.facts).sort(), [...template.facts].sort());
    assert.deepEqual(Object.keys(entry.negativeFacts).sort(), [...template.facts].sort());
    assert.equal(evaluateInvariant(entry.invariant, entry.facts).ok, true,
      `${entry.id} positive facts must pass the invariant`);
    assert.equal(evaluateInvariant(entry.invariant, entry.negativeFacts).ok, false,
      `${entry.id} negative facts must fail the invariant`);
    resolveRepoReference(entry.evidenceRef);
    resolveRepoReference(entry.negativeEvidenceRef);
    assert.match(entry.evidenceRef, /^repo:apps\/local-runtime\/test\/v10-r05-additional-fault-evidence\.test\.js#/);
    assert.match(entry.negativeEvidenceRef, /^repo:/);
  }

  const report = mappedReport();
  assert.equal(report.schema, 'shall.faultLab.report.v1');
  assert.equal(report.verdict, 'fail');
  assert.deepEqual(report.counts, {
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
  assert.equal(report.blockers.length, 46);
  const blockerCounts = {};
  for (const blocker of report.blockers) blockerCounts[blocker.code] = (blockerCounts[blocker.code] ?? 0) + 1;
  assert.deepEqual(blockerCounts, {
    'faultLab/evidence-missing': 23,
    'faultLab/negative-control-missing': 23,
  });
  assert.ok(report.blockers.every((blocker) => blocker.severity === 'blocking'));
  assert.equal(report.retestPaths.length, 46);

  const statuses = Object.fromEntries(report.scenarios.map((scenario) => [scenario.scenarioId, scannerStatus(scenario)]));
  function scannerStatus(scenario) {
    return {
      status: scenario.status,
      passed: scenario.counts.passed,
      missing: scenario.counts.missing,
      blocked: scenario.counts.blocked,
    };
  }
  assert.deepEqual(statuses, {
    process_loss_during_write: { status: 'blocked', passed: 0, missing: 4, blocked: 0 },
    network_interruption: { status: 'blocked', passed: 0, missing: 4, blocked: 0 },
    disk_pressure: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    worker_timeout: { status: 'blocked', passed: 1, missing: 2, blocked: 0 },
    model_exhaustion: { status: 'blocked', passed: 2, missing: 1, blocked: 0 },
    duplicate_events: { status: 'pass', passed: 3, missing: 0, blocked: 0 },
    stalled_tool: { status: 'blocked', passed: 2, missing: 1, blocked: 0 },
    partial_backup: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    concurrent_pause_cancel_steer_send_now: { status: 'blocked', passed: 0, missing: 5, blocked: 0 },
  });

  for (const entry of MAPPINGS) {
    const criterion = findCriterion(report, entry.scenarioId, entry.criterionId);
    assert.equal(criterion.status, 'passed');
    assert.equal(criterion.evidence.outcome, 'pass');
    assert.equal(criterion.evidence.evaluatedOutcome, 'pass');
    assert.equal(criterion.evidence.evidenceRef, entry.evidenceRef);
    assert.equal(criterion.evidence.fixtureId, entry.fixtureId);
    assert.equal(criterion.negativeControl.required, true);
    assert.equal(criterion.negativeControl.status, 'detected');
    assert.equal(criterion.negativeControl.deliberatelyBroken, true);
    assert.equal(criterion.negativeControl.evaluatedOutcome, 'fail');
    assert.equal(criterion.negativeControl.evidenceRef, entry.negativeEvidenceRef);
  }

  // Worker timeout still misses 2 criteria, stalled_tool misses 1, and
  // model_exhaustion now misses bounded_retry_backoff (zero retries would be
  // a vacuous pass): their observations are not passed off as met criteria.
  for (const [scenarioId, missing] of [
    ['worker_timeout', ['bounded_retry_backoff', 'safe_checkpoint']],
    ['stalled_tool', ['safe_checkpoint']],
    ['model_exhaustion', ['bounded_retry_backoff']],
  ]) {
    const scenario = report.scenarios.find((entry) => entry.scenarioId === scenarioId);
    assert.equal(scenario.status, 'blocked');
    for (const criterionId of missing) {
      const criterion = scenario.criteria.find((entry) => entry.criterionId === criterionId);
      assert.equal(criterion.status, 'missing');
      assert.equal(criterion.evidence, null);
      assert.equal(criterion.negativeControl.status, 'missing');
    }
  }

  // Every unmapped criterion in the whole report remains missing and still
  // appears (the gate never drops an un-evidenced criterion).
  const observedKeys = new Set();
  for (const scenario of report.scenarios) {
    for (const criterion of scenario.criteria) {
      if (criterion.evidence !== null) {
        observedKeys.add(`${scenario.scenarioId}\u0000${criterion.criterionId}`);
      }
    }
  }
  assert.deepEqual([...observedKeys].sort(), [...MAPPED_KEYS].sort());
  assert.equal(report.scenarios.reduce((sum, scenario) => sum + scenario.criteria.length, 0), 31);

  const second = mappedReport();
  assert.equal(second.digest, report.digest);
  assert.equal(JSON.stringify(second), JSON.stringify(report));
  assert.equal(verifyFaultLabReport(report).valid, true);
  assert.match(report.digest, /^sha256:[0-9a-f]{64}$/);
  assert.match(mappedPlan().digest, /^sha256:[0-9a-f]{64}$/);
  t.diagnostic(`w417 plan digest: ${mappedPlan().digest}`);
  t.diagnostic(`w417 report digest: ${report.digest}`);
  t.diagnostic(`w417 report counts: ${JSON.stringify(report.counts)}`);
});

/* ------------------------------------------------------------------ */
/* Evidence JSON: references, counts, digests and source fingerprints  */
/* ------------------------------------------------------------------ */

test('evidence JSON validates: refs resolve, fixture facts equal the live fixture output, counts and digests match the strict report', () => {
  const text = readFileSync(join(REPO_ROOT, EVIDENCE_FILE), 'utf8');
  const evidence = JSON.parse(text);
  assert.equal(evidence.schema, 'shall.evidence.v1');
  assert.equal(evidence.task, 'SW-417/R05');
  assert.equal(evidence.worker, 'w417-fault-evidence');
  assert.equal(evidence.branch, 'swarm/v10-r05-additional-fault-evidence');
  assert.equal(evidence.sourceEditsByValidation, 0);
  assert.deepEqual(evidence.scope.newFiles, [TEST_FILE, DOC_FILE, EVIDENCE_FILE]);
  assert.deepEqual(evidence.scope.existingFilesModified, []);

  assert.equal(evidence.report.verdict, 'fail');
  assert.deepEqual(evidence.report.counts, mappedReport().counts);
  assert.equal(evidence.report.digest, mappedReport().digest);
  assert.equal(evidence.plan.digest, mappedPlan().digest);
  assert.equal(evidence.plan.scenarioCount, 9);
  assert.equal(evidence.plan.criterionCount, 31);
  assert.deepEqual(evidence.mappedScenarios, ['duplicate_events', 'model_exhaustion', 'stalled_tool', 'worker_timeout']);
  assert.deepEqual(evidence.passedScenarios, ['duplicate_events']);
  assert.deepEqual(evidence.unmappedScenariosFromW400, [
    'process_loss_during_write', 'network_interruption', 'disk_pressure',
  ]);

  assert.equal(Array.isArray(evidence.mappings), true);
  assert.equal(evidence.mappings.length, MAPPINGS.length);
  for (let index = 0; index < MAPPINGS.length; index += 1) {
    const expected = MAPPINGS[index];
    const actual = evidence.mappings[index];
    assert.equal(actual.id, expected.id);
    assert.equal(actual.scenarioId, expected.scenarioId);
    assert.equal(actual.criterionId, expected.criterionId);
    assert.equal(actual.invariant, expected.invariant);
    assert.deepEqual(actual.observation.facts, expected.facts);
    assert.equal(actual.observation.evidenceRef, expected.evidenceRef);
    assert.equal(actual.observation.fixtureId, expected.fixtureId);
    assert.deepEqual(actual.negativeControl.facts, expected.negativeFacts);
    assert.equal(actual.negativeControl.evidenceRef, expected.negativeEvidenceRef);
    assert.equal(actual.negativeControl.fixtureId, expected.negativeFixtureId);
    assert.equal(actual.negativeControl.deliberatelyBroken, true);
    assert.equal(actual.negativeControl.brokenFixture, expected.brokenFixture);
    assert.equal(evaluateInvariant(actual.invariant, actual.observation.facts).ok, true);
    assert.equal(evaluateInvariant(actual.invariant, actual.negativeControl.facts).ok, false);
    resolveRepoReference(actual.observation.evidenceRef);
    resolveRepoReference(actual.negativeControl.evidenceRef);
  }

  // SW-488 / W480-F1: every mapping timestamp equals the fixed observation
  // clock used by this test and the handoff doc, and is not before the plan.
  const fixedObservedAt = new Date(OBSERVED_AT).toISOString();
  assert.equal(fixedObservedAt, '2026-12-23T10:00:09.000Z');
  for (const [index, mapping] of evidence.mappings.entries()) {
    const context = `mapping[${index}] ${mapping.scenarioId}/${mapping.criterionId}`;
    assert.equal(mapping.observation.observedAt, fixedObservedAt, `${context}: observation observedAt`);
    assert.equal(mapping.negativeControl.observedAt, fixedObservedAt, `${context}: negativeControl observedAt`);
    assert.ok(Date.parse(mapping.observation.observedAt) >= Date.parse(evidence.plan.predeclaredAt),
      `${context}: observation observedAt must not precede the plan`);
    assert.ok(Date.parse(mapping.negativeControl.observedAt) >= Date.parse(evidence.plan.predeclaredAt),
      `${context}: negativeControl observedAt must not precede the plan`);
  }

  // SW-488 / W480-F1 strict replay: rebuild the report from the mappings
  // EXACTLY as stored in the evidence JSON (no observedAt override, no
  // fixture-helper rebuild). faultLab must accept every observation without
  // raising faultLab/observation-before-plan and reproduce the recorded
  // plan/report digests, counts, blockers and verdict.
  const storedPlan = predeclareFaultLabPlan(
    { planId: evidence.plan.planId },
    { now: Date.parse(evidence.plan.predeclaredAt) },
  );
  assert.equal(storedPlan.digest, evidence.plan.digest);
  const storedObservations = evidence.mappings.map(({ scenarioId, criterionId, observation }) => ({
    scenarioId,
    criterionId,
    ...observation,
  }));
  const storedNegativeControls = evidence.mappings.map(({ scenarioId, criterionId, negativeControl }) => ({
    scenarioId,
    criterionId,
    ...negativeControl,
  }));
  const replayedReport = evaluateFaultLabRun(
    { plan: storedPlan, observations: storedObservations, negativeControls: storedNegativeControls },
    { now: EVALUATED_AT },
  );
  assert.equal(replayedReport.digest, evidence.report.digest,
    'strict replay of stored mappings must reproduce the recorded report digest');
  assert.equal(replayedReport.planDigest, evidence.plan.digest);
  assert.equal(replayedReport.verdict, 'fail');
  assert.deepEqual(replayedReport.counts, evidence.report.counts);
  assert.equal(replayedReport.blockers.length, 46);
  assert.equal(verifyFaultLabReport(replayedReport).valid, true);

  // Source fingerprints bind the report to the exact unmodified modules this
  // validation executed; the test recomputes every listed digest.
  assert.ok(Array.isArray(evidence.referencedFileFingerprints));
  assert.ok(evidence.referencedFileFingerprints.length >= 6);
  for (const entry of evidence.referencedFileFingerprints) {
    const bytes = readFileSync(join(REPO_ROOT, entry.path));
    assert.equal(entry.bytes, bytes.length, `fingerprint bytes mismatch for ${entry.path}`);
    assert.equal(entry.sha256, createHash('sha256').update(bytes).digest('hex'),
      `fingerprint digest mismatch for ${entry.path}`);
  }
  assert.equal(evidence.referencedFileFingerprints.some((entry) => (
    entry.path === 'packages/shall-execute/src/runWatchdog.js')), true);
  assert.equal(evidence.referencedFileFingerprints.some((entry) => (
    entry.path === 'packages/shall-product/src/faultLab.js')), true);
  assert.equal(evidence.referencedFileFingerprints.some((entry) => (
    entry.path === 'packages/shall-router/src/failover.js')), true);

  // SW-426 refresh provenance (recorded as a historical step): app.js was
  // re-bound after the readiness-history merge without changing any fact,
  // count or report digest. SW-434 re-bound app.js again after SW-428 added
  // 17 lines and updated this test's own provenance. The chain below carries
  // the SW-426 `after` values to the current recorded fingerprints.
  const refresh = evidence.fingerprintRefresh;
  assert.equal(refresh.task, 'SW-426/R05');
  assert.equal(refresh.worker, 'w426-fault-refresh');
  assert.equal(refresh.baseCommit, '8425a32695170b8e9edfd6f296f8b5d559b52a8d');
  assert.equal(refresh.unchangedFingerprintCount, 7);
  assert.equal(refresh.planDigestUnchanged, true);
  assert.equal(refresh.reportDigestUnchanged, true);
  assert.equal(refresh.watchdogFingerprint.path, 'packages/shall-execute/src/runWatchdog.js');
  assert.equal(refresh.watchdogFingerprint.bytes, 41240);
  assert.equal(refresh.watchdogFingerprint.sha256,
    '75bfcbb53355de44327e905b1bf2ebd78e4131bf53ac818ead43c6f19e83493c');
  assert.deepEqual(refresh.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
    'apps/local-runtime/src/app.js',
  ]);
  const refreshW434 = evidence.fingerprintRefreshW434;
  assert.equal(refreshW434.task, 'SW-434/R05');
  assert.equal(refreshW434.worker, 'w434-watchdog-validation');
  assert.equal(refreshW434.branch, 'swarm/v10-r05-watchdog-quota-validation');
  assert.equal(refreshW434.baseCommit, '9ca9b8323453c10c2ca5afb5dc6c89c836b4be3f');
  assert.equal(refreshW434.planDigestUnchanged, true);
  assert.equal(refreshW434.reportDigestUnchanged, true);
  assert.equal(refreshW434.factsChanged, false);
  assert.equal(refreshW434.countsChanged, false);
  assert.equal(refreshW434.unchangedFingerprintCount, 7);
  assert.equal(refreshW434.sourceEdits, 0);
  assert.equal(refreshW434.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW434.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW434.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
    'apps/local-runtime/src/app.js',
  ]);
  // SW-471 refresh provenance: SW-448/SW-459 changed runWatchdog.js and
  // SW-461/SW-445/SW-428 changed app.js after SW-434. The historical W426 and
  // W434 values stay; W471 carries the chain to the current file bytes.
  const refreshW471 = evidence.fingerprintRefreshW471;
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
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
    'packages/shall-execute/src/runWatchdog.js',
    'apps/local-runtime/src/app.js',
  ]);
  for (const changed of refreshW471.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const final = evidence.fingerprintRefreshW482.changedFingerprints
      .find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-471 refresh entry ${changed.path} must have a recorded fingerprint`);
    if (final) {
      assert.equal(changed.after.bytes, final.before.bytes);
      assert.equal(changed.after.sha256, final.before.sha256);
    } else {
      assert.equal(changed.after.bytes, current.bytes);
      assert.equal(changed.after.sha256, current.sha256);
    }
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  const watchdogRefresh = refreshW471.changedFingerprints.find((entry) => (
    entry.path === 'packages/shall-execute/src/runWatchdog.js'));
  assert.equal(watchdogRefresh.before.bytes, 44741);
  assert.equal(watchdogRefresh.before.sha256,
    '315c711c77c72cc1c2d415b77593d3c9489e16e6a787a4732c44e0a0b9055b37');
  // SW-482 refresh provenance: SW-473 changed app.js after SW-471. The
  // historical W426/W434/W471 values stay; W482 carries the chain to the
  // current file bytes.
  const refreshW482 = evidence.fingerprintRefreshW482;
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
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
    'apps/local-runtime/src/app.js',
  ]);
  for (const changed of refreshW482.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const next = evidence.fingerprintRefreshW488.changedFingerprints
      .find((entry) => entry.path === changed.path)
      ?? evidence.fingerprintRefreshW496.changedFingerprints
        .find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-482 refresh entry ${changed.path} must have a recorded fingerprint`);
    if (next) {
      assert.equal(changed.after.bytes, next.before.bytes);
      assert.equal(changed.after.sha256, next.before.sha256);
    } else {
      assert.equal(changed.after.bytes, current.bytes);
      assert.equal(changed.after.sha256, current.sha256);
    }
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  const appRefreshW482 = refreshW482.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/src/app.js'));
  assert.equal(appRefreshW482.before.bytes, 997349);
  assert.equal(appRefreshW482.before.sha256,
    'c47bc27295b2c5c299c00a32a427d8af4aecf26a20f1449ad1063b4e137e51c6');
  assert.equal(appRefreshW482.after.bytes, 997382);
  assert.equal(appRefreshW482.after.sha256,
    '79d7231859396f9f841fa08ed39458b9afa27e0ff840694ad5e0cfa70a827877');
  // SW-488 / SW-482 cascade: the timestamp correction and W480-F1/F2 doc
  // supersession changed this test file and the w417 doc. The historical
  // W482 after values stay recorded; W488 carries the chain to current bytes.
  const refreshW488 = evidence.fingerprintRefreshW488;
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
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
  ]);
  for (const changed of refreshW488.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const next = evidence.fingerprintRefreshW496.changedFingerprints
      .find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-488 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(next, `SW-496 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  const testRefreshW488 = refreshW488.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js'));
  assert.equal(testRefreshW488.before.bytes, refreshW482.changedFingerprints
    .find((entry) => entry.path === testRefreshW488.path).after.bytes);
  assert.equal(testRefreshW488.before.sha256, refreshW482.changedFingerprints
    .find((entry) => entry.path === testRefreshW488.path).after.sha256);
  // SW-496 refresh: SW-484 changed app.js from 997382 to 998704 bytes after
  // the W488 pins, and this test file gained the final provenance assertions.
  // The historical W482/W488 after values stay recorded; W496 carries the
  // chain to the current bytes.
  const refreshW496 = evidence.fingerprintRefreshW496;
  assert.equal(refreshW496.task, 'SW-496/R05');
  assert.equal(refreshW496.worker, 'w496-r05-final-refresh');
  assert.equal(refreshW496.branch, 'swarm/v10-r05-evidence-final-pin-refresh');
  assert.equal(refreshW496.baseCommit, 'bec434088ab18a8481fb934be6f5e296596f0cee');
  assert.equal(refreshW496.factsChanged, false);
  assert.equal(refreshW496.countsChanged, false);
  assert.equal(refreshW496.planDigestUnchanged, true);
  assert.equal(refreshW496.reportDigestUnchanged, true);
  assert.equal(refreshW496.sourceEdits, 0);
  assert.equal(refreshW496.unchangedFingerprintCount, 7);
  assert.equal(refreshW496.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW496.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW496.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/src/app.js',
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
  ]);
  const testRefreshW496 = refreshW496.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js'));
  assert.equal(testRefreshW496.before.bytes, testRefreshW488.after.bytes);
  assert.equal(testRefreshW496.before.sha256, testRefreshW488.after.sha256);
  const appRefreshW496 = refreshW496.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/src/app.js'));
  assert.equal(appRefreshW496.before.bytes, appRefreshW482.after.bytes);
  assert.equal(appRefreshW496.before.sha256, appRefreshW482.after.sha256);
  assert.equal(appRefreshW496.after.bytes, 998704);
  assert.equal(appRefreshW496.after.sha256,
    '4db57e9e54b7a41aaf1a487768948444521bd8bffff940843f06167af8f23eb6');
  // SW-520 refresh: main's merge of SW-513's permission-admin change grew
  // app.js from 998704 to 999014 bytes after the W496 pins, and this test
  // file gained the W520 provenance assertions. Historical W496 after values
  // stay recorded; W520 carries the chain to the current bytes.
  const refreshW520 = evidence.fingerprintRefreshW520;
  assert.equal(refreshW520.task, 'SW-520/R05');
  assert.equal(refreshW520.worker, 'w520-r05-refresh');
  assert.equal(refreshW520.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w513');
  assert.equal(refreshW520.baseCommit, 'f3c1d5c505e1443c9e8676452d9fc158fd993ae3');
  assert.equal(refreshW520.factsChanged, false);
  assert.equal(refreshW520.countsChanged, false);
  assert.equal(refreshW520.planDigestUnchanged, true);
  assert.equal(refreshW520.reportDigestUnchanged, true);
  assert.equal(refreshW520.sourceEdits, 0);
  assert.equal(refreshW520.unchangedFingerprintCount, 7);
  assert.equal(refreshW520.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW520.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW520.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/src/app.js',
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
  ]);
  const refreshW529 = evidence.fingerprintRefreshW529;
  const refreshW533 = evidence.fingerprintRefreshW533;
  const refreshW550 = evidence.fingerprintRefreshW550;
  const refreshW601 = evidence.fingerprintRefreshW601;
  const refreshW617 = evidence.fingerprintRefreshW617;
  for (const changed of refreshW520.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const previous = refreshW496.changedFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const after533 = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = refreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-520 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-520 refresh entry ${changed.path} must follow the W496 pin`);
    assert.ok(next, `SW-529 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after533, `SW-533 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after550, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after617, `SW-617 refresh entry ${changed.path} must have a recorded fingerprint`);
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
    assert.equal(after601.after.bytes, after617.before.bytes);
    assert.equal(after601.after.sha256, after617.before.sha256);
    assert.equal(after617.after.bytes, current.bytes);
    assert.equal(after617.after.sha256, current.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(after533.before.sha256, after533.after.sha256);
    assert.notEqual(after550.before.sha256, after550.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  const testRefreshW520 = refreshW520.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js'));
  assert.equal(testRefreshW520.before.bytes, testRefreshW496.after.bytes);
  assert.equal(testRefreshW520.before.sha256, testRefreshW496.after.sha256);
  const appRefreshW520 = refreshW520.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/src/app.js'));
  assert.equal(appRefreshW520.before.bytes, appRefreshW496.after.bytes);
  assert.equal(appRefreshW520.before.sha256, appRefreshW496.after.sha256);
  assert.equal(appRefreshW520.after.bytes, 999014);
  assert.equal(appRefreshW520.after.sha256,
    '461de4e52e0b24692a83d4a741d609015850d0fe50386413316d3e18de74ebdc');
  // SW-529 refresh: main's merge of SW-521's plugin health route grew
  // app.js from 999014 to 999517 bytes after the W520 pins, and this test
  // file gained the W529 provenance assertions. Historical W520 after values
  // stay recorded; W529 carries the chain to the current bytes.
  assert.equal(refreshW529.task, 'SW-529/R05');
  assert.equal(refreshW529.worker, 'w529-r05-refresh');
  assert.equal(refreshW529.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w521');
  assert.equal(refreshW529.baseCommit, 'd1a7f94be3bcf80cc84903c494b959c30d32865a');
  assert.equal(refreshW529.factsChanged, false);
  assert.equal(refreshW529.countsChanged, false);
  assert.equal(refreshW529.planDigestUnchanged, true);
  assert.equal(refreshW529.reportDigestUnchanged, true);
  assert.equal(refreshW529.sourceEdits, 0);
  assert.equal(refreshW529.unchangedFingerprintCount, 7);
  assert.equal(refreshW529.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW529.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW529.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/src/app.js',
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
  ]);
  for (const changed of refreshW529.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const previous = refreshW520.changedFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = refreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-529 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-529 refresh entry ${changed.path} must follow the W520 pin`);
    assert.ok(next, `SW-533 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after550, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after617, `SW-617 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.equal(next.after.bytes, after550.before.bytes);
    assert.equal(next.after.sha256, after550.before.sha256);
    assert.equal(after550.after.bytes, after601.before.bytes);
    assert.equal(after550.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617.before.bytes);
    assert.equal(after601.after.sha256, after617.before.sha256);
    assert.equal(after617.after.bytes, current.bytes);
    assert.equal(after617.after.sha256, current.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(after550.before.sha256, after550.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  const testRefreshW529 = refreshW529.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js'));
  assert.equal(testRefreshW529.before.bytes, testRefreshW520.after.bytes);
  assert.equal(testRefreshW529.before.sha256, testRefreshW520.after.sha256);
  const appRefreshW529 = refreshW529.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/src/app.js'));
  assert.equal(appRefreshW529.before.bytes, appRefreshW520.after.bytes);
  assert.equal(appRefreshW529.before.sha256, appRefreshW520.after.sha256);
  assert.equal(appRefreshW529.after.bytes, 999517);
  assert.equal(appRefreshW529.after.sha256,
    '1ad35bbd3a84348d8bfaf5853d60653752971438d0baa8a64ec1b30ac1a9f197');
  // SW-533 refresh: main's merge of SW-531's project graph owner GET route grew
  // app.js from 999517 to 999858 bytes after the W529 pins, and this test
  // file gained the W533 provenance assertions. Historical W529 after values
  // stay recorded; W533 carries the chain to the current bytes.
  assert.equal(refreshW533.task, 'SW-533/R05');
  assert.equal(refreshW533.worker, 'w533-r05-refresh');
  assert.equal(refreshW533.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w531');
  assert.equal(refreshW533.baseCommit, '8f6fa92bbed1b0f0f2fd71e5b47525793720fafe');
  assert.equal(refreshW533.factsChanged, false);
  assert.equal(refreshW533.countsChanged, false);
  assert.equal(refreshW533.planDigestUnchanged, true);
  assert.equal(refreshW533.reportDigestUnchanged, true);
  assert.equal(refreshW533.sourceEdits, 0);
  assert.equal(refreshW533.unchangedFingerprintCount, 7);
  assert.equal(refreshW533.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW533.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW533.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/src/app.js',
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
  ]);
  for (const changed of refreshW533.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const previous = refreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-533 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-533 refresh entry ${changed.path} must follow the W529 pin`);
    assert.ok(next, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after617, `SW-617 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, next.before.bytes);
    assert.equal(changed.after.sha256, next.before.sha256);
    assert.equal(next.after.bytes, after601.before.bytes);
    assert.equal(next.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617.before.bytes);
    assert.equal(after601.after.sha256, after617.before.sha256);
    assert.equal(after617.after.bytes, current.bytes);
    assert.equal(after617.after.sha256, current.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  const testRefreshW533 = refreshW533.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js'));
  assert.equal(testRefreshW533.before.bytes, testRefreshW529.after.bytes);
  assert.equal(testRefreshW533.before.sha256, testRefreshW529.after.sha256);
  const appRefreshW533 = refreshW533.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/src/app.js'));
  assert.equal(appRefreshW533.before.bytes, appRefreshW529.after.bytes);
  assert.equal(appRefreshW533.before.sha256, appRefreshW529.after.sha256);
  assert.equal(appRefreshW533.after.bytes, 999858);
  assert.equal(appRefreshW533.after.sha256,
    '3028c997245d65f1d12295c55d11f5d68ce2bf3a989655c34adf7ffd8f2e067d');
  // SW-550 refresh: main's merge of SW-549's runtime build observation grew
  // app.js from 999858 to 999901 bytes after the W533 pins, and this test
  // file gained the W550 provenance assertions. Historical W533 after values
  // stay recorded; W550 carries the chain to the current bytes.
  assert.equal(refreshW550.task, 'SW-550/R05');
  assert.equal(refreshW550.worker, 'w550-appjs-pins');
  assert.equal(refreshW550.branch, 'swarm/v7-appjs-pins-after-w549');
  assert.equal(refreshW550.baseCommit, 'eaea455372fb968841f2cb67a18a3686c924c72b');
  assert.equal(refreshW550.factsChanged, false);
  assert.equal(refreshW550.countsChanged, false);
  assert.equal(refreshW550.planDigestUnchanged, true);
  assert.equal(refreshW550.reportDigestUnchanged, true);
  assert.equal(refreshW550.sourceEdits, 0);
  assert.equal(refreshW550.unchangedFingerprintCount, 7);
  assert.equal(refreshW550.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW550.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW550.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/src/app.js',
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
  ]);
  for (const changed of refreshW550.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const previous = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(previous, `SW-550 refresh entry ${changed.path} must follow the W533 pin`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after617, `SW-617 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.before.bytes, previous.after.bytes);
    assert.equal(changed.before.sha256, previous.after.sha256);
    assert.equal(changed.after.bytes, after601.before.bytes);
    assert.equal(changed.after.sha256, after601.before.sha256);
    assert.equal(after601.after.bytes, after617.before.bytes);
    assert.equal(after601.after.sha256, after617.before.sha256);
    assert.equal(after617.after.bytes, current.bytes);
    assert.equal(after617.after.sha256, current.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  const testRefreshW550 = refreshW550.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js'));
  assert.equal(testRefreshW550.before.bytes, testRefreshW533.after.bytes);
  assert.equal(testRefreshW550.before.sha256, testRefreshW533.after.sha256);
  const appRefreshW550 = refreshW550.changedFingerprints.find((entry) => (
    entry.path === 'apps/local-runtime/src/app.js'));
  assert.equal(appRefreshW550.before.bytes, appRefreshW533.after.bytes);
  assert.equal(appRefreshW550.before.sha256, appRefreshW533.after.sha256);
  assert.equal(appRefreshW550.after.bytes, 999901);
  assert.equal(appRefreshW550.after.sha256,
    'f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034');
  // SW-601 refresh: later legitimate merges changed app.js (999901→1001927
  // bytes), v7Runtime.js (98011→99017 bytes) and this test file after the
  // W550 pins. Historical W550 after values stay recorded; W601 carries the
  // chain to current bytes. Facts, counts, digests and the fail verdict are
  // unchanged.
  assert.equal(refreshW601.task, 'SW-601/R05');
  assert.equal(refreshW601.worker, 'w601-runtime-pins-batch');
  assert.equal(refreshW601.branch, 'swarm/v7-r05-runtime-current-validation-reconcile');
  assert.equal(refreshW601.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.equal(refreshW601.factsChanged, false);
  assert.equal(refreshW601.countsChanged, false);
  assert.equal(refreshW601.planDigestUnchanged, true);
  assert.equal(refreshW601.reportDigestUnchanged, true);
  assert.equal(refreshW601.sourceEdits, 0);
  assert.equal(refreshW601.unchangedFingerprintCount, 6);
  assert.equal(refreshW601.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW601.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW601.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
    'apps/local-runtime/src/v7Runtime.js',
    'apps/local-runtime/src/app.js',
  ]);
  for (const changed of refreshW601.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const next617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    if (next617) {
      assert.equal(changed.after.bytes, next617.before.bytes);
      assert.equal(changed.after.sha256, next617.before.sha256);
      assert.equal(next617.after.bytes, current.bytes);
      assert.equal(next617.after.sha256, current.sha256);
    } else {
      assert.equal(changed.after.bytes, current.bytes);
      assert.equal(changed.after.sha256, current.sha256);
    }
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  const v7RefreshW601 = refreshW601.changedFingerprints
    .find((entry) => entry.path === 'apps/local-runtime/src/v7Runtime.js');
  assert.equal(v7RefreshW601.before.bytes, 98011);
  assert.equal(v7RefreshW601.before.sha256,
    'c4f29bca07fc9db4c5a91b43f9120afaf985d2338d236fbb8393bbeea53dfa0c');
  assert.equal(v7RefreshW601.after.bytes, 99017);
  assert.equal(v7RefreshW601.after.sha256,
    'aa87184fffaa5e569e4deaeb84e6bb27f49d6f4ad1d5dc8ac24a6ed860361b3f');
  const appRefreshW601 = refreshW601.changedFingerprints
    .find((entry) => entry.path === 'apps/local-runtime/src/app.js');
  assert.equal(appRefreshW601.before.bytes, 999901);
  assert.equal(appRefreshW601.before.sha256,
    'f56818bfb9ce62cbe33628bd77b231706a1f978bdf2613e918cc083a7b749034');
  assert.equal(appRefreshW601.after.bytes, 1001927);
  assert.equal(appRefreshW601.after.sha256,
    'b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185');
  // SW-617 refresh block (current-pin block, re-pinned in place by SW-627 after
  // w620 grew app.js 1003465→1003917 bytes at the same 16284 lines, then by
  // W678Final after W683-F1 grew app.js to 1004096 bytes at the same 16284
  // lines; this test file changed again). Historical W601 after values stay
  // recorded; W617.before is untouched and its after fields carry the
  // W678Final current pin. Facts, counts, digests and the fail verdict are unchanged.
  assert.equal(refreshW617.task, 'SW-617/R05');
  assert.equal(refreshW617.worker, 'w617-final-pins');
  assert.equal(refreshW617.branch, 'swarm/v7-final-current-validation-pins-0c113267');
  assert.equal(refreshW617.baseCommit, '0c1132672cf3bb7d52c791faf2522634a043c44a');
  assert.equal(refreshW617.factsChanged, false);
  assert.equal(refreshW617.countsChanged, false);
  assert.equal(refreshW617.planDigestUnchanged, true);
  assert.equal(refreshW617.reportDigestUnchanged, true);
  assert.equal(refreshW617.sourceEdits, 0);
  assert.equal(refreshW617.unchangedFingerprintCount, 7);
  assert.equal(refreshW617.planDigest,
    'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac');
  assert.equal(refreshW617.reportDigest,
    'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c');
  assert.deepEqual(refreshW617.changedFingerprints.map((entry) => entry.path), [
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
    'apps/local-runtime/src/app.js',
  ]);
  for (const changed of refreshW617.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-617 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(changed.after.bytes, current.bytes);
    assert.equal(changed.after.sha256, current.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
  }
  const appRefreshW617 = refreshW617.changedFingerprints
    .find((entry) => entry.path === 'apps/local-runtime/src/app.js');
  assert.equal(appRefreshW617.before.bytes, 1001927);
  assert.equal(appRefreshW617.before.sha256,
    'b364e7870e70419e47bdcced0e05e4d54b342349a8bead37eaf83fee4faac185');
  assert.equal(appRefreshW617.after.bytes, 1004096);
  assert.equal(appRefreshW617.after.sha256,
    'a89be03e3380dbea66401cbfe78dbf2fb62ad80286dba4e509a6ef1d3dd53f00');
  for (const changed of refreshW496.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW520.changedFingerprints.find((entry) => entry.path === changed.path);
    const after529 = refreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const after533 = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = refreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `SW-496 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(next, `SW-520 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after529, `SW-529 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after533, `SW-533 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after550, `SW-550 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after601, `SW-601 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after617, `SW-617 refresh entry ${changed.path} must have a recorded fingerprint`);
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
    assert.equal(after601.after.bytes, after617.before.bytes);
    assert.equal(after601.after.sha256, after617.before.sha256);
    assert.equal(after617.after.bytes, current.bytes);
    assert.equal(after617.after.sha256, current.sha256);
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(after529.before.sha256, after529.after.sha256);
    assert.notEqual(after533.before.sha256, after533.after.sha256);
    assert.notEqual(after550.before.sha256, after550.after.sha256);
    assert.notEqual(after601.before.sha256, after601.after.sha256);
    assert.notEqual(after617.before.sha256, after617.after.sha256);
  }
  for (const changed of refresh.changedFingerprints) {
    const current = evidence.referencedFileFingerprints.find((entry) => entry.path === changed.path);
    const next = refreshW434.changedFingerprints.find((entry) => entry.path === changed.path);
    const last = refreshW471.changedFingerprints.find((entry) => entry.path === changed.path);
    const after471 = refreshW482.changedFingerprints.find((entry) => entry.path === changed.path);
    const after482 = refreshW488.changedFingerprints.find((entry) => entry.path === changed.path);
    const after496 = refreshW496.changedFingerprints.find((entry) => entry.path === changed.path);
    const after520 = refreshW520.changedFingerprints.find((entry) => entry.path === changed.path);
    const after529 = refreshW529.changedFingerprints.find((entry) => entry.path === changed.path);
    const after533 = refreshW533.changedFingerprints.find((entry) => entry.path === changed.path);
    const after550 = refreshW550.changedFingerprints.find((entry) => entry.path === changed.path);
    const after601 = refreshW601.changedFingerprints.find((entry) => entry.path === changed.path);
    const after617 = refreshW617.changedFingerprints.find((entry) => entry.path === changed.path);
    assert.ok(current, `refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(next, `SW-434 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(last, `SW-471 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.ok(after471, `SW-482 refresh entry ${changed.path} must have a recorded fingerprint`);
    assert.equal(next.before.bytes, changed.after.bytes);
    assert.equal(next.before.sha256, changed.after.sha256);
    assert.equal(last.before.bytes, next.after.bytes);
    assert.equal(last.before.sha256, next.after.sha256);
    assert.equal(after471.before.bytes, last.after.bytes);
    assert.equal(after471.before.sha256, last.after.sha256);
    if (after482) {
      assert.equal(after482.before.bytes, after471.after.bytes);
      assert.equal(after482.before.sha256, after471.after.sha256);
      if (after496) {
        assert.equal(after482.after.bytes, after496.before.bytes);
        assert.equal(after482.after.sha256, after496.before.sha256);
      } else {
        assert.equal(after482.after.bytes, current.bytes);
        assert.equal(after482.after.sha256, current.sha256);
      }
      assert.notEqual(after482.before.sha256, after482.after.sha256);
    } else {
      if (after496) {
        assert.equal(after471.after.bytes, after496.before.bytes);
        assert.equal(after471.after.sha256, after496.before.sha256);
      } else {
        assert.equal(after471.after.bytes, current.bytes);
        assert.equal(after471.after.sha256, current.sha256);
      }
    }
    if (after496) {
      if (after520) {
        assert.equal(after496.after.bytes, after520.before.bytes);
        assert.equal(after496.after.sha256, after520.before.sha256);
      } else {
        assert.equal(after496.after.bytes, current.bytes);
        assert.equal(after496.after.sha256, current.sha256);
      }
      assert.notEqual(after496.before.sha256, after496.after.sha256);
    }
    if (after520) {
      if (after529) {
        assert.equal(after520.after.bytes, after529.before.bytes);
        assert.equal(after520.after.sha256, after529.before.sha256);
      } else {
        assert.equal(after520.after.bytes, current.bytes);
        assert.equal(after520.after.sha256, current.sha256);
      }
      assert.notEqual(after520.before.sha256, after520.after.sha256);
    }
    if (after529) {
      if (after533) {
        assert.equal(after529.after.bytes, after533.before.bytes);
        assert.equal(after529.after.sha256, after533.before.sha256);
      } else {
        assert.equal(after529.after.bytes, current.bytes);
        assert.equal(after529.after.sha256, current.sha256);
      }
      assert.notEqual(after529.before.sha256, after529.after.sha256);
    }
    if (after533) {
      if (after550) {
        assert.equal(after533.after.bytes, after550.before.bytes);
        assert.equal(after533.after.sha256, after550.before.sha256);
        assert.equal(after550.after.bytes, after601.before.bytes);
        assert.equal(after550.after.sha256, after601.before.sha256);
        assert.equal(after601.after.bytes, after617.before.bytes);
        assert.equal(after601.after.sha256, after617.before.sha256);
        assert.equal(after617.after.bytes, current.bytes);
        assert.equal(after617.after.sha256, current.sha256);
        assert.notEqual(after550.before.sha256, after550.after.sha256);
        assert.notEqual(after601.before.sha256, after601.after.sha256);
        assert.notEqual(after617.before.sha256, after617.after.sha256);
    assert.notEqual(after617.before.sha256, after617.after.sha256);
      } else {
        assert.equal(after533.after.bytes, current.bytes);
        assert.equal(after533.after.sha256, current.sha256);
      }
      assert.notEqual(after533.before.sha256, after533.after.sha256);
    }
    assert.notEqual(changed.before.sha256, changed.after.sha256);
    assert.notEqual(next.before.sha256, next.after.sha256);
    assert.notEqual(last.before.sha256, last.after.sha256);
    assert.notEqual(after471.before.sha256, after471.after.sha256);
  }

  // The w400 baseline really reports zero evidence for the seven gaps, and
  // its evidence file still resolves.
  const w400 = JSON.parse(readFileSync(join(REPO_ROOT, W400_EVIDENCE_FILE), 'utf8'));
  assert.equal(w400.task, 'SW-400/R05/P0-12');
  assert.equal(w400.report.verdict, 'fail');
  assert.equal(w400.report.counts.scenariosPassed, 0);
  assert.equal(w400.mappingSummary.scenariosWithAnyMappedObservation, 2);
  assert.deepEqual(w400.mappingSummary.unmappedScenarios, [
    'process_loss_during_write',
    'network_interruption',
    'disk_pressure',
    'worker_timeout',
    'model_exhaustion',
    'duplicate_events',
    'stalled_tool',
  ]);
  assert.equal(evidence.references.includes(`repo:${W400_EVIDENCE_FILE}`), true);
  assert.equal(evidence.references.includes(`repo:${DOC_FILE}`), true);
});

/* ------------------------------------------------------------------ */
/* Runtime smoke: the persisted V7 runtime dedupes a replayed observation */
/* ------------------------------------------------------------------ */

test('temp runtime smoke: V7 watchdog observe persists a replay-deduped observation and dedupes again after reopening the temp DB', () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w417-fault-evidence-'));
  const dbPath = join(dir, 'v7.db');
  const policy = {
    heartbeatTimeoutMs: 1_000_000,
    noProgressTimeoutMs: 5_000,
    baseBackoffMs: 1_000,
    backoffFactor: 2,
    maxBackoffMs: 10_000,
    maxRetriesPerRun: 2,
    globalRetryBudget: 2,
    maxReassignments: 0,
    providerFailureThreshold: 100,
    runFailureThreshold: 100,
  };
  const options = {
    dbPath, dataDir: dir, autoStartScheduler: false, proactiveScanIntervalMs: 0,
    scheduleTickMs: 0, v7WatchdogTickMs: 0, v7Now: () => T0, v7WatchdogPolicy: policy,
  };
  const runId = 'w417-temp-runtime-replay-run';
  const first = {
    seq: 1, at: T0, runId, provider: PROVIDER, progressTokens: 10,
    heartbeatAt: T0, diffDigest: 'd0', toolCalls: 1,
  };
  const second = {
    seq: 2, at: T0 + 5_000, runId, provider: PROVIDER, progressTokens: 10,
    heartbeatAt: T0 + 5_000, toolCalls: 1,
  };
  let runtime;
  let reopened;
  try {
    runtime = createApp(options);
    const v7 = runtime.v7Runtime;
    v7.observeWatchdog(first);
    const delivered = v7.observeWatchdog(second);
    assert.equal(delivered.decision.condition, 'stalled');
    assert.equal(delivered.decision.action, 'retry');
    assert.equal(delivered.events.length, FIXTURES.duplicate_events.meta.firstDeliveryEvents);
    const eventsBeforeReplay = v7.watchdogEvents.length;
    const replay = v7.observeWatchdog(second);
    assert.deepEqual(replay.events, []);
    assert.equal(v7.watchdogEvents.length, eventsBeforeReplay);
    assert.equal(sameDecision(delivered, replay), true);
    assert.equal(v7.watchdogState.runs[runId].lastSeq, 2);
    assert.equal(v7.watchdogEvents.filter((event) => event.type === 'watchdog.retry_scheduled').length, 1);

    runtime.db.close();
    reopened = createApp(options);
    const before = reopened.v7Runtime.watchdogEvents.length;
    assert.equal(before, eventsBeforeReplay, 'watchdog events persist in the temp DB');
    assert.equal(reopened.v7Runtime.watchdogState.runs[runId].lastSeq, 2);
    const reopenedReplay = reopened.v7Runtime.observeWatchdog(second);
    assert.deepEqual(reopenedReplay.events, []);
    assert.equal(reopened.v7Runtime.watchdogEvents.length, before);
    assert.equal(sameDecision(delivered, reopenedReplay), true);
    assert.equal(reopened.v7Runtime.watchdogState.runs[runId].lastSeq, 2);
  } finally {
    try { runtime?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { runtime?.db?.close(); } catch { /* already closed */ }
    try { reopened?.closeOfflineOutboxes?.(); } catch { /* best effort */ }
    try { reopened?.db?.close(); } catch { /* already closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* Boundary: still partial, still not R05 qualification                */
/* ------------------------------------------------------------------ */

test('boundary: faultLab stays pure/unwired, the report is still fail, and no qualification or R05 pass is claimed', () => {
  assert.equal(FAULT_LAB_CAPABILITIES.evaluatesInjectedEvidenceOnly, true);
  assert.equal(FAULT_LAB_CAPABILITIES.runtimeWired, false);
  assert.equal(FAULT_LAB_CAPABILITIES.injectsFaults, false);
  assert.equal(FAULT_LAB_CAPABILITIES.writesFilesystem, false);
  assert.equal(FAULT_LAB_CAPABILITIES.usesNetwork, false);
  assert.equal(FAULT_LAB_CAPABILITIES.spawnsProcesses, false);
  assert.equal(FAULT_LAB_CAPABILITIES.readsWallClock, false);
  assert.equal(FAULT_LAB_CAPABILITIES.usesRandomness, false);
  assert.equal(FAULT_LAB_CAPABILITIES.executesTools, false);
  assert.equal(FAULT_LAB_CAPABILITIES.persistence, false);

  for (const pathPart of [
    'apps/local-runtime/src/app.js',
    'apps/local-runtime/src/server.js',
    'apps/local-runtime/src/v3-client.js',
  ]) {
    const text = readFileSync(join(REPO_ROOT, pathPart), 'utf8');
    assert.equal(/from\s+['"][^'"]*faultLab/.test(text), false, `${pathPart} must not import faultLab`);
  }

  const report = mappedReport();
  assert.equal(report.verdict, 'fail');
  assert.equal(report.counts.scenariosPassed, 1);
  assert.equal(report.counts.criteriaPassed, 8);
  assert.equal(report.counts.criteria, 31);
  assert.equal(report.counts.criteriaMissing, 23);
  assert.equal(report.counts.criteriaBlocked, 0);
  assert.equal('qualificationVerdict' in report, false);
  assert.equal('liveQualified' in report, false);
  assert.equal(report.scenarios.find((scenario) => scenario.scenarioId === 'worker_timeout').status, 'blocked');
  assert.equal(report.scenarios.find((scenario) => scenario.scenarioId === 'stalled_tool').status, 'blocked');
  assert.equal(report.scenarios.find((scenario) => scenario.scenarioId === 'model_exhaustion').status, 'blocked');

  const evidence = JSON.parse(readFileSync(join(REPO_ROOT, EVIDENCE_FILE), 'utf8'));
  assert.equal(/not [^.]*R05 pass/i.test(evidence.evidenceLabel), true);
  assert.equal(evidence.strictVerdict.overall, 'fail');
  assert.equal(evidence.strictVerdict.r05Status, 'blocked');
  assert.equal(evidence.strictVerdict.selfCertified, false);
  assert.equal(evidence.limits.some((limit) => /synthetic/i.test(limit)), true);
  assert.equal(evidence.gaps.some((gap) => gap.id === 'G-W417-1'), true);
});

// Anchor comments used by evidenceRef resolution in this test file.
// W417_ANCHOR duplicate_events positive
// W417_ANCHOR duplicate_events negative
// W417_ANCHOR worker_timeout positive
// W417_ANCHOR worker_timeout negative
// W417_ANCHOR stalled_tool positive
// W417_ANCHOR stalled_tool negative
// W417_ANCHOR model_exhaustion positive
// W417_ANCHOR model_exhaustion negative

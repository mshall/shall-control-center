// Deterministic tests for the pure local-model pool controller.
// Task: DEVICE-B-LOCAL-MODEL-POOL-CONTROLLER · tree tree-5b69afa374319480
//
// Run on Device B with:
//   /usr/local/bin/node --test packages/shall-product/test/localModelPoolController.test.js
//
// No network, no timers, no randomness, no file writes. The only file read is
// this module's own source for the static purity guard; every clock value is
// injected.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  LOCAL_MODEL_POOL_COMPOSITION,
  LOCAL_MODEL_POOL_CONTROLLER_REASON_CODES as CRC,
  LOCAL_MODEL_POOL_CONTROLLER_VERSION,
  LOCAL_MODEL_POOL_DISPOSITIONS,
  LOCAL_MODEL_POOL_LIMITATIONS,
  LOCAL_MODEL_POOL_REPORT_FORMAT,
  LOCAL_MODEL_POOL_REPORT_VERSION,
  LOCAL_MODEL_POOL_STATE_VERSION,
  LocalModelPoolControllerError,
  planLocalModelPool,
  resolveLocalModelPoolPolicy,
  tickLocalModelPool,
} from '../src/localModelPoolController.js';
import {
  LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT,
  LOCAL_MODEL_CONCURRENCY_REPORT_VERSION,
  LOCAL_MODEL_CONCURRENCY_STATE_VERSION,
} from '../src/localModelConcurrencyPolicy.js';
import {
  LOCAL_MODEL_WORKER_BROKER_REPORT_FORMAT,
  LOCAL_MODEL_WORKER_BROKER_REPORT_VERSION,
  LOCAL_MODEL_WORKER_BROKER_STATE_VERSION,
} from '../src/localModelWorkerBroker.js';

const GIB = 1024 ** 3;
const NOW = 1_800_000_000_000;
const WEIGHTS = 397_822_176;

function deviceB(overrides = {}) {
  return {
    id: 'device-b',
    architecture: 'x64',
    totalMemoryBytes: 16 * GIB,
    availableMemoryBytes: 6 * GIB,
    cpuCount: 12,
    loadAverage1m: 2.4,
    ci: { running: 0, pending: 0 },
    thermal: 'nominal',
    power: { onAc: true },
    observedAt: NOW - 1_000,
    ...overrides,
  };
}

function deviceA(overrides = {}) {
  return {
    id: 'device-a',
    architecture: 'arm64',
    totalMemoryBytes: 64 * GIB,
    availableMemoryBytes: 32 * GIB,
    cpuCount: 18,
    loadAverage1m: 2.0,
    thermal: 'nominal',
    power: { onAc: true },
    kiorly: { active: false, priority: 'normal', loadPerCore: null },
    observedAt: NOW - 1_000,
    ...overrides,
  };
}

function measured(deviceId = 'device-b', maxConcurrent = 4, testedLevels = [1, 2, 3, 4]) {
  return {
    maxConcurrent,
    testedLevels,
    deviceId,
    modelId: 'qwen2.5:0.5b',
    contextTokensPerSlot: 2048,
  };
}

function qwen(overrides = {}) {
  return {
    id: 'qwen2.5:0.5b',
    weightsBytes: WEIGHTS,
    contextTokensPerSlot: 2048,
    measuredParallelism: measured('device-b'),
    qualifiedTaskClasses: ['repo_summary', 'docs_prep'],
    qualifiedQualityTiers: ['low'],
    ...overrides,
  };
}

function qwenA(overrides = {}) {
  return qwen({ measuredParallelism: measured('device-a'), ...overrides });
}

function slot(id, overrides = {}) {
  return {
    id,
    modelId: 'qwen2.5:0.5b',
    deviceId: 'device-b',
    qualityTier: 'low',
    qualifiedTaskClasses: ['repo_summary', 'docs_prep'],
    status: 'idle',
    ...overrides,
  };
}
function slots(count, overrides = {}) {
  return Array.from({ length: count }, (_, i) => slot(`s${i + 1}`, overrides));
}
function slotA(id, overrides = {}) {
  return slot(id, { deviceId: 'device-a', ...overrides });
}

function job(id, overrides = {}) {
  return {
    id,
    taskClass: 'repo_summary',
    priority: 10,
    submittedAt: NOW - 1_000,
    requiredTier: 'low',
    idempotencyKey: `key:${id}`,
    attempts: 0,
    maxAttempts: 3,
    owner: 'owner-a',
    modelId: 'qwen2.5:0.5b',
    deviceId: 'device-b',
    ...overrides,
  };
}
function jobs(ids, overrides = {}) {
  return ids.map((id) => job(id, overrides));
}

function plan(overrides = {}) {
  return tickLocalModelPool({
    now: NOW,
    device: deviceB(),
    model: qwen(),
    jobs: [],
    slots: [],
    ...overrides,
  });
}

function decision(report, jobId) {
  return report.decisions.find((entry) => entry.jobId === jobId);
}

function deepFreezeInputs(value) {
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value)) deepFreezeInputs(value[key]);
    Object.freeze(value);
  }
  return value;
}

function rejectWithCode(code) {
  return (error) => error instanceof LocalModelPoolControllerError && error.code === code;
}

// ---------------------------------------------------------------------------
// Report shape, policy resolution, input validation
// ---------------------------------------------------------------------------

test('report format, explicit flags, boundaries and claims are side-effect free', () => {
  const report = plan({ jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(report.format, LOCAL_MODEL_POOL_REPORT_FORMAT);
  assert.equal(report.version, LOCAL_MODEL_POOL_REPORT_VERSION);
  assert.equal(report.format, 'shall-local-model-pool-controller-plan');
  assert.equal(report.version, 1);
  assert.equal(report.now, NOW);
  assert.equal(report.scope, LOCAL_MODEL_POOL_COMPOSITION.scope);
  assert.equal(report.advisoryOnly, true);
  assert.equal(report.sideEffects, false);
  assert.equal(report.spawnsWorkers, false);
  assert.equal(report.performsActions, false);
  assert.equal(report.measuredSpeedup, null);
  assert.deepEqual(report.boundaries, {
    spawnsWorkers: false,
    spawnsSubagents: false,
    usesCloud: false,
    killsOrSignalsWorkers: false,
    loadsOrUnloadsModels: false,
    readsClockOrRandomness: false,
    startsTimers: false,
    performsActions: false,
    writesFiles: false,
    usesNetwork: false,
  });
  assert.equal(report.claims.measuredSpeedup, null);
  assert.equal(report.claims.concurrencySpeedupAssumed, false);
  assert.equal(report.claims.speedupClaim, 'not_asserted');
  assert.equal(report.claims.improvementClaim, 'not_asserted');
  assert.equal(report.claims.workersActuallyStarted, 0);
  assert.ok(Array.isArray(report.decisions));
  assert.ok(Array.isArray(report.plan.starts));
  assert.ok(Array.isArray(report.plan.deferred));
  assert.ok(Array.isArray(report.blockers));
  assert.ok(Array.isArray(report.limitations));
  assert.equal(report.layers.concurrency.format, LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT);
  assert.equal(report.layers.broker.format, LOCAL_MODEL_WORKER_BROKER_REPORT_FORMAT);
  assert.ok(LOCAL_MODEL_POOL_DISPOSITIONS.includes('start'));
  assert.ok(LOCAL_MODEL_POOL_DISPOSITIONS.includes('preempt'));
});

test('default pool policy resolves to the two aligned siblings with min(2,4) ceiling', () => {
  const resolved = resolveLocalModelPoolPolicy();
  assert.equal(resolved.effectiveMaxSlots, 2);
  assert.equal(resolved.concurrency.maxSlots, 2);
  assert.equal(resolved.broker.maxSlots, 4);
  assert.equal(resolved.concurrency.agingIntervalMs, resolved.broker.agingIntervalMs);
  assert.equal(resolved.concurrency.agingBoost, resolved.broker.agingBoost);
  assert.equal(resolved.concurrency.maxAgingBoost, resolved.broker.maxAgingBoost);
  assert.equal(resolved.concurrency.starvationDeadlineMs, resolved.broker.starvationThresholdMs);
  assert.equal(resolved.concurrency.maxQueueDepth, resolved.broker.maxQueueDepth);
  assert.equal(Object.isFrozen(resolved), true);
  assert.equal(Object.isFrozen(resolved.concurrency), true);
  assert.equal(Object.isFrozen(resolved.broker), true);
  assert.equal(LOCAL_MODEL_POOL_CONTROLLER_VERSION, 1);
});

test('policy resolution rejects mismatched aging clocks, queue depth and bad shapes', () => {
  assert.throws(() => resolveLocalModelPoolPolicy({ concurrency: { agingIntervalMs: 1000 } }), rejectWithCode('invalid_policy'));
  assert.throws(() => resolveLocalModelPoolPolicy({ concurrency: { maxQueueDepth: 2 } }), rejectWithCode('invalid_policy'));
  assert.throws(() => resolveLocalModelPoolPolicy({ concurrency: { maxSlots: 65 } }), rejectWithCode('invalid_policy'));
  assert.throws(() => resolveLocalModelPoolPolicy({ broker: { maxSlots: 5 } }), rejectWithCode('invalid_policy'));
  assert.throws(() => resolveLocalModelPoolPolicy({ extra: true }), rejectWithCode('invalid_policy'));
  assert.throws(() => resolveLocalModelPoolPolicy('nope'), rejectWithCode('invalid_policy'));
  assert.throws(() => resolveLocalModelPoolPolicy({ concurrency: 7 }), rejectWithCode('invalid_policy'));
  // matching overrides on both layers are accepted
  const both = resolveLocalModelPoolPolicy({
    concurrency: { agingIntervalMs: 1000, agingBoost: 5, maxAgingBoost: 50, starvationDeadlineMs: 60000, maxQueueDepth: 2 },
    broker: { agingIntervalMs: 1000, agingBoost: 5, maxAgingBoost: 50, starvationThresholdMs: 60000, maxQueueDepth: 2 },
  });
  assert.equal(both.concurrency.agingIntervalMs, 1000);
  assert.equal(both.broker.agingIntervalMs, 1000);
  assert.equal(both.concurrency.maxQueueDepth, 2);
});

test('missing or non-finite now throws typed invalid_clock', () => {
  assert.throws(() => tickLocalModelPool({ jobs: [] }), rejectWithCode('invalid_clock'));
  assert.throws(() => tickLocalModelPool({ now: Number.NaN, jobs: [] }), rejectWithCode('invalid_clock'));
  assert.throws(() => tickLocalModelPool({ now: '1000', jobs: [] }), rejectWithCode('invalid_clock'));
  assert.throws(() => tickLocalModelPool({ now: Infinity, jobs: [] }), rejectWithCode('invalid_clock'));
});

test('malformed top-level input shapes throw typed invalid_input', () => {
  assert.throws(() => tickLocalModelPool(null), rejectWithCode('invalid_input'));
  assert.throws(() => tickLocalModelPool('x'), rejectWithCode('invalid_input'));
  assert.throws(() => plan({ jobs: 'not-an-array' }), rejectWithCode('invalid_input'));
  assert.throws(() => plan({ slots: {} }), rejectWithCode('invalid_input'));
  assert.throws(() => plan({ leases: 7 }), rejectWithCode('invalid_input'));
  assert.throws(() => plan({ events: [] }), rejectWithCode('invalid_input'));
  assert.throws(() => plan({ completed: 'no' }), rejectWithCode('invalid_input'));
  assert.throws(() => plan({ state: 'nope' }), rejectWithCode('invalid_state'));
});

test('invalid policy shapes throw typed invalid_policy through the controller', () => {
  assert.throws(() => plan({ policy: { nope: 1 } }), rejectWithCode('invalid_policy'));
  assert.throws(() => plan({ policy: 'x' }), rejectWithCode('invalid_policy'));
  assert.throws(() => plan({ policy: { concurrency: { maxSlots: -1 } } }), rejectWithCode('invalid_policy'));
  assert.throws(() => plan({ policy: { broker: { nope: 1 } } }), rejectWithCode('invalid_policy'));
});

test('state from a sibling layer or wrong version throws invalid_state', () => {
  assert.throws(() => plan({ state: { version: 99 } }), rejectWithCode('invalid_state'));
  assert.throws(() => plan({ state: { version: 1, active: [], seen: {} } }), rejectWithCode('invalid_state'));
  assert.throws(() => plan({ state: { version: 1, fencingTokenByJob: {} } }), rejectWithCode('invalid_state'));
  assert.throws(() => plan({ state: { concurrency: 'no' } }), rejectWithCode('invalid_state'));
  assert.throws(() => plan({ state: { broker: [] } }), rejectWithCode('invalid_state'));
  assert.throws(() => plan({ state: { leases: {} } }), rejectWithCode('invalid_state'));
});

test('state bound to another device or model throws invalid_state', () => {
  const first = plan({ jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(first.plan.starts.length, 1);
  assert.throws(
    () => plan({ state: { ...first.state, deviceId: 'device-x' }, jobs: [job('a')], slots: [slot('s1')] }),
    rejectWithCode('invalid_state'),
  );
  assert.throws(
    () => plan({ state: { ...first.state, modelId: 'other:model' }, jobs: [job('a')], slots: [slot('s1')] }),
    rejectWithCode('invalid_state'),
  );
  // {} is accepted as no previous state
  const fromEmpty = plan({ state: {}, jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(fromEmpty.plan.starts.length, 1);
});

// ---------------------------------------------------------------------------
// Capacity N = 0..4, slotsAllowed, maxSlots and missing telemetry/models
// ---------------------------------------------------------------------------

test('capacity N=1..4 admits exactly N of N+1 jobs onto distinct slots', () => {
  for (const n of [1, 2, 3, 4]) {
    const report = plan({
      jobs: jobs(['j1', 'j2', 'j3', 'j4', 'j5']),
      slots: slots(n + 1),
      policy: { concurrency: { maxSlots: n } },
    });
    assert.equal(report.blocked, false, `n=${n}`);
    assert.equal(report.blocker, null, `n=${n}`);
    assert.equal(report.slotsAllowed, n, `n=${n}`);
    assert.equal(report.slotsUsed, n, `n=${n}`);
    assert.equal(report.slotsFree, 0, `n=${n}`);
    assert.equal(report.plan.starts.length, n, `n=${n}`);
    assert.equal(new Set(report.plan.starts.map((s) => s.slotId)).size, n, `n=${n}`);
    assert.equal(new Set(report.plan.starts.map((s) => s.jobId)).size, n, `n=${n}`);
    assert.deepEqual(report.plan.starts.map((s) => s.jobId), ['j1', 'j2', 'j3', 'j4', 'j5'].slice(0, n), `n=${n}`);
    const d = decision(report, `j${n + 1}`);
    assert.equal(d.outcome, 'defer', `n=${n}`);
    assert.equal(d.reasonCode, 'defer_capacity', `n=${n}`);
    assert.equal(report.layers.concurrency.counts.admitted, n, `n=${n}`);
    assert.equal(report.layers.broker.assignments.length, n, `n=${n}`);
  }
});

test('capacity 0 blocks the pool and never starts', () => {
  const report = plan({
    jobs: [job('a'), job('b')],
    slots: slots(4),
    policy: { concurrency: { maxSlots: 0 } },
  });
  assert.equal(report.blocked, true);
  assert.equal(report.slotsAllowed, 0);
  assert.equal(report.blocker.source, 'localModelConcurrencyPolicy');
  assert.equal(report.blocker.reasonCode, 'defer_capacity');
  assert.equal(report.blocker.detail, 'concurrency_cap_zero');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(report.layers.broker.assignments.length, 0);
  assert.equal(report.layers.broker.admission.effectiveSlotsAllowed, 0);
  assert.equal(report.decisions.every((d) => d.outcome === 'defer'), true);
  assert.equal(report.decisions.every((d) => d.reasonCode === 'defer_capacity'), true);
  assert.equal(report.state.leases.length, 0);
  assert.equal(report.limits.effectiveMaxSlots, 0);
});

test('policy.maxSlots is respected even with extra idle slots', () => {
  const report = plan({
    jobs: jobs(['a', 'b', 'c', 'd', 'e']),
    slots: slots(4),
    policy: { concurrency: { maxSlots: 2 } },
  });
  assert.equal(report.slotsAllowed, 2);
  assert.equal(report.plan.starts.length, 2);
  assert.equal(report.layers.broker.admission.requestedSlotsAllowed, 2);
  assert.equal(report.layers.broker.admission.effectiveSlotsAllowed, 2);
  assert.equal(report.plan.starts.filter((s) => s.slotId === 's3' || s.slotId === 's4').length, 0);
});

test('broker policy.maxSlots only tightens the effective ceiling', () => {
  const report = plan({
    jobs: jobs(['a', 'b', 'c']),
    slots: slots(4),
    policy: { concurrency: { maxSlots: 4 }, broker: { maxSlots: 1 } },
  });
  assert.equal(report.limits.concurrencyPolicyMaxSlots, 4);
  assert.equal(report.limits.brokerPolicyMaxSlots, 1);
  assert.equal(report.limits.effectiveMaxSlots, 1);
  assert.equal(report.slotsAllowed, 1);
  assert.equal(report.plan.starts.length, 1);
  // the concurrency policy was evaluated under the same total ceiling
  assert.equal(report.layers.concurrency.slotsAllowed, 1);
});

test('measuredParallelism caps sharing below the configured policy', () => {
  const report = plan({
    model: qwen({ measuredParallelism: measured('device-b', 2, [1, 2]) }),
    jobs: jobs(['a', 'b', 'c', 'd']),
    slots: slots(4),
    policy: { concurrency: { maxSlots: 4 } },
  });
  assert.equal(report.slotsAllowed, 2);
  assert.equal(report.plan.starts.length, 2);
  assert.equal(report.measuredParallelism.applies, true);
  assert.equal(report.measuredParallelism.maxConcurrent, 2);
  assert.equal(report.limits.measuredMaxConcurrent, 2);
});

test('missing measuredParallelism falls closed to one shared slot', () => {
  const report = plan({
    model: qwen({ measuredParallelism: undefined }),
    jobs: jobs(['a', 'b', 'c']),
    slots: slots(4),
    policy: { concurrency: { maxSlots: 4 } },
  });
  assert.equal(report.slotsAllowed, 1);
  assert.equal(report.plan.starts.length, 1);
  assert.equal(report.measuredParallelism.applies, false);
  assert.equal(report.measuredParallelism.detail, 'not_provided');
});

test('fewer configured slots than slotsAllowed leaves later jobs deferred by the broker', () => {
  const report = plan({
    jobs: jobs(['a', 'b', 'c']),
    slots: [slot('s1')],
    policy: { concurrency: { maxSlots: 4 } },
  });
  assert.equal(report.slotsAllowed, 4);
  assert.equal(report.plan.starts.length, 1);
  assert.equal(report.plan.starts[0].jobId, 'a');
  assert.equal(report.plan.deferred.length, 2);
  assert.equal(report.plan.reasons.deferred.defer_capacity_busy, 2);
  assert.equal(decision(report, 'b').policyOutcome, 'admit');
  assert.equal(decision(report, 'b').brokerOutcome, 'defer');
});

test('missing device fails closed as unknown telemetry', () => {
  const report = plan({ device: undefined, jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(report.blocked, true);
  assert.equal(report.blocker.reasonCode, 'defer_unknown_telemetry');
  assert.equal(report.blocker.detail, 'missing_telemetry:device');
  assert.equal(report.slotsAllowed, 0);
  assert.equal(report.plan.starts.length, 0);
});

test('missing required Device B CI telemetry fails closed', () => {
  const report = plan({ device: deviceB({ ci: undefined }), jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(report.blocked, true);
  assert.equal(report.blocker.reasonCode, 'defer_unknown_telemetry');
  assert.match(report.blocker.detail, /^missing_telemetry:/);
  assert.match(report.blocker.detail, /ci/);
  assert.equal(report.slotsAllowed, 0);
  assert.equal(report.plan.starts.length, 0);
});

test('stale telemetry fails closed', () => {
  const report = plan({
    device: deviceB({ observedAt: NOW - 200_000 }),
    jobs: [job('a')],
    slots: [slot('s1')],
  });
  assert.equal(report.blocked, true);
  assert.equal(report.blocker.reasonCode, 'defer_unknown_telemetry');
  assert.equal(report.blocker.detail, 'telemetry_stale');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(report.telemetry.stale, true);
});

test('missing model memory metadata fails closed as unknown model', () => {
  const report = plan({ model: {}, jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(report.blocked, true);
  assert.equal(report.blocker.reasonCode, 'defer_unknown_model');
  assert.equal(report.blocker.detail, 'model_memory_metadata_unknown');
  assert.equal(report.plan.starts.length, 0);
});

test('missing model qualification fails closed as model quality', () => {
  const report = plan({
    model: qwen({ qualifiedTaskClasses: undefined }),
    jobs: [job('a')],
    slots: [slot('s1')],
  });
  assert.equal(report.blocked, true);
  assert.equal(report.blocker.reasonCode, 'defer_model_quality');
  assert.equal(report.blocker.detail, 'model_qualification_unknown');
  assert.equal(report.plan.starts.length, 0);
});

// ---------------------------------------------------------------------------
// Quality gates, CI / Kiorly, memory floor
// ---------------------------------------------------------------------------

test('codegen is quality-rejected even when a slot would accept it; broker start is suppressed', () => {
  const report = plan({
    jobs: [job('g', { taskClass: 'codegen' })],
    slots: [slot('s1', { qualifiedTaskClasses: ['repo_summary', 'docs_prep', 'codegen'] })],
  });
  const d = decision(report, 'g');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(report.plan.counts.starts, 0);
  assert.equal(d.outcome, 'defer');
  assert.equal(d.reasonCode, 'defer_model_quality');
  assert.equal(d.detail, 'task_class_not_qualified');
  assert.equal(d.policyOutcome, 'defer');
  assert.equal(d.brokerOutcome, 'start');
  assert.equal(d.suppressedBrokerStart, true);
  assert.equal(report.plan.counts.suppressedStarts, 1);
  assert.equal(report.layers.broker.assignments.length, 1); // raw broker would have started it
  assert.equal(report.state.leases.length, 0);
});

test('requiredTier not qualified by model quality tier is rejected even when a slot is high tier', () => {
  const report = plan({
    jobs: [job('hi', { requiredTier: 'standard' })],
    slots: [slot('s1', { qualityTier: 'high' })],
  });
  const d = decision(report, 'hi');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(d.outcome, 'defer');
  assert.equal(d.reasonCode, 'defer_model_quality');
  assert.equal(d.detail, 'quality_tier_not_qualified');
  assert.equal(d.brokerOutcome, 'start');
  assert.equal(d.suppressedBrokerStart, true);
  assert.equal(report.state.leases.length, 0);
});

test('unknown qualityTier string is deferred as model quality and never started', () => {
  const report = plan({
    jobs: [job('a', { qualityTier: 'ultra' })],
    slots: [slot('s1')],
  });
  const d = decision(report, 'a');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(d.outcome, 'defer');
  assert.equal(d.reasonCode, 'defer_model_quality');
  assert.equal(d.detail, 'unknown_quality_tier');
  assert.equal(d.suppressedBrokerStart, true);
});

test('unknown task class is rejected by the broker and never started', () => {
  const report = plan({
    jobs: [job('a', { taskClass: 'quantum_driver' })],
    slots: [slot('s1')],
  });
  const d = decision(report, 'a');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(d.outcome, 'reject');
  assert.equal(d.reasonCode, 'reject_invalid_job');
  assert.equal(d.detail, 'unknown_taskClass');
  assert.equal(d.policyOutcome, 'defer');
});

test('CI running preempts active leases and blocks all starts', () => {
  const base = {
    jobs: [job('a', { priority: 20 }), job('b', { priority: 10 })],
    slots: slots(2),
    policy: { concurrency: { maxSlots: 2 } },
  };
  const first = plan(base);
  assert.equal(first.plan.starts.length, 2);
  const report = plan({
    ...base,
    now: NOW + 1_000,
    device: deviceB({ ci: { running: 1, pending: 0 } }),
    state: first.state,
  });
  assert.equal(report.blocked, true);
  assert.equal(report.blocker.source, 'localModelConcurrencyPolicy');
  assert.equal(report.blocker.reasonCode, 'defer_ci_priority');
  assert.equal(report.blocker.detail, 'ci_running=1;ci_pending=0');
  assert.equal(report.slotsAllowed, 0);
  assert.equal(report.plan.starts.length, 0);
  assert.equal(report.plan.continues.length, 0);
  assert.equal(report.plan.preemptions.length, 2);
  assert.equal(report.plan.renewals.length, 0);
  assert.equal(report.plan.preemptions.every((d) => d.reasonCode === 'defer_ci_priority'), true);
  assert.equal(report.counts.preemptions, 2);
  assert.equal(report.state.leases.length, 0);
  assert.equal(report.state.concurrency.active.length, 0);
  assert.equal(report.layers.broker.assignments.length, 0);
});

test('CI blocker defers queued jobs with the CI reason and no starts', () => {
  const report = plan({
    device: deviceB({ ci: { running: 0, pending: 2 } }),
    jobs: [job('a'), job('b')],
    slots: slots(2),
  });
  assert.equal(report.blocked, true);
  assert.equal(report.plan.starts.length, 0);
  assert.equal(report.plan.deferred.length, 2);
  assert.equal(report.plan.reasons.deferred.defer_ci_priority, 2);
  for (const d of report.plan.deferred) {
    assert.equal(d.outcome, 'defer');
    assert.equal(d.policyReasonCode, 'defer_ci_priority');
    assert.equal(d.brokerOutcome, 'defer');
    assert.equal(d.brokerReasonCode, 'defer_blocked_by_planner');
    assert.equal(d.suppressedBrokerStart, false);
  }
});

test('Kiorly active blocks Device A', () => {
  const report = plan({
    device: deviceA({ kiorly: { active: true, priority: 'normal', loadPerCore: 0 } }),
    model: qwenA(),
    jobs: [job('a', { deviceId: 'device-a' })],
    slots: [slotA('s1')],
  });
  assert.equal(report.blocked, true);
  assert.equal(report.blocker.reasonCode, 'defer_kiorly_priority');
  assert.equal(report.blocker.detail, 'kiorly_active');
  assert.equal(report.slotsAllowed, 0);
  assert.equal(report.plan.starts.length, 0);
});

test('Kiorly high priority and high load both block Device A', () => {
  const priority = plan({
    device: deviceA({ kiorly: { active: false, priority: 'high', loadPerCore: 0 } }),
    model: qwenA(),
    jobs: [job('a', { deviceId: 'device-a' })],
    slots: [slotA('s1')],
  });
  assert.equal(priority.blocker.reasonCode, 'defer_kiorly_priority');
  assert.equal(priority.blocker.detail, 'kiorly_priority_high');
  const load = plan({
    device: deviceA({ kiorly: { active: false, priority: 'normal', loadPerCore: 0.9 } }),
    model: qwenA(),
    jobs: [job('a', { deviceId: 'device-a' })],
    slots: [slotA('s1')],
  });
  assert.equal(load.blocker.reasonCode, 'defer_kiorly_priority');
  assert.equal(load.blocker.detail, 'kiorly_load_high');
  assert.equal(load.plan.starts.length, 0);
});

test('Device A allows one shared slot only when Kiorly is clear', () => {
  const report = plan({
    device: deviceA(),
    model: qwenA(),
    jobs: [
      job('a', { deviceId: 'device-a' }),
      job('b', { deviceId: 'device-a' }),
      job('c', { deviceId: 'device-a' }),
    ],
    slots: [slotA('s1'), slotA('s2'), slotA('s3')],
    policy: { concurrency: { maxSlots: 4 } },
  });
  assert.equal(report.blocked, false);
  assert.equal(report.slotsAllowed, 1);
  assert.equal(report.plan.starts.length, 1);
  assert.equal(report.plan.starts[0].slotId, 's1');
  assert.equal(report.plan.starts[0].jobId, 'a');
});

test('Device B ignores Kiorly telemetry because its profile does not require it', () => {
  const report = plan({
    device: deviceB({ kiorly: { active: true, priority: 'high', loadPerCore: 2 } }),
    jobs: [job('a')],
    slots: [slot('s1')],
  });
  assert.equal(report.blocked, false);
  assert.equal(report.plan.starts.length, 1);
});

test('available memory below the Device B floor blocks', () => {
  const report = plan({
    device: deviceB({ availableMemoryBytes: 3 * GIB }),
    jobs: [job('a')],
    slots: [slot('s1')],
  });
  assert.equal(report.blocked, true);
  assert.equal(report.blocker.reasonCode, 'defer_memory');
  assert.equal(report.blocker.detail, 'below_memory_floor');
  assert.equal(report.slotsAllowed, 0);
  assert.equal(report.plan.starts.length, 0);
});

test('memory fit caps slotsAllowed and defers with defer_memory', () => {
  const report = plan({
    device: deviceB({ availableMemoryBytes: 5 * GIB }),
    jobs: jobs(['a', 'b', 'c']),
    slots: slots(4),
    policy: { concurrency: { maxSlots: 4 } },
  });
  assert.equal(report.memory.maxFitSlots, 2);
  assert.equal(report.slotsAllowed, 2);
  assert.equal(report.plan.starts.length, 2);
  const d = decision(report, 'c');
  assert.equal(d.outcome, 'defer');
  assert.equal(d.reasonCode, 'defer_memory');
  assert.equal(d.detail, 'memory_budget_exhausted');
  assert.equal(report.memory.floorSatisfied, true);
});

test('serious thermal and battery power fail closed', () => {
  const thermal = plan({
    device: deviceB({ thermal: 'serious' }),
    jobs: [job('a')],
    slots: [slot('s1')],
  });
  assert.equal(thermal.blocked, true);
  assert.equal(thermal.blocker.reasonCode, 'defer_thermal');
  assert.equal(thermal.blocker.detail, 'thermal_serious');
  const battery = plan({
    device: deviceB({ power: { onAc: false } }),
    jobs: [job('a')],
    slots: [slot('s1')],
  });
  assert.equal(battery.blocked, true);
  assert.equal(battery.blocker.reasonCode, 'defer_power');
  assert.equal(battery.blocker.detail, 'on_battery_not_allowed');
  assert.equal(thermal.plan.starts.length + battery.plan.starts.length, 0);
});

// ---------------------------------------------------------------------------
// Start assignments, leases, round-trip, renewal and reclaim
// ---------------------------------------------------------------------------

test('one job on one slot creates a deterministic lease with the default ttl', () => {
  const report = plan({ jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(report.plan.starts.length, 1);
  const start = report.plan.starts[0];
  assert.equal(start.jobId, 'a');
  assert.equal(start.slotId, 's1');
  assert.equal(start.leaseId, 'lease:s1:a:1:1');
  assert.equal(start.fencingToken, 1);
  assert.equal(start.attempt, 1);
  assert.equal(start.startedAt, NOW);
  assert.equal(start.expiresAt, NOW + 30_000);
  assert.equal(start.outcome, 'start');
  assert.equal(start.reasonCode, 'start_on_worker_slot');
  assert.equal(start.policyOutcome, 'admit');
  assert.equal(start.brokerOutcome, 'start');
  assert.deepEqual(report.state.leases, [{
    leaseId: 'lease:s1:a:1:1',
    jobId: 'a',
    slotId: 's1',
    fencingToken: 1,
    attempt: 1,
    expiresAt: NOW + 30_000,
  }]);
  assert.equal(report.admissionOrder, undefined);
  assert.deepEqual(report.plan.admissionOrder, ['a']);
});

test('four slots admit four jobs on four distinct slots (one job per slot)', () => {
  const report = plan({
    jobs: jobs(['a', 'b', 'c', 'd']),
    slots: slots(4),
    policy: { concurrency: { maxSlots: 4 } },
  });
  assert.equal(report.plan.starts.length, 4);
  assert.equal(new Set(report.plan.starts.map((s) => s.slotId)).size, 4);
  assert.equal(new Set(report.plan.starts.map((s) => s.jobId)).size, 4);
  assert.equal(new Set(report.plan.starts.map((s) => s.leaseId)).size, 4);
  assert.equal(report.state.leases.length, 4);
  assert.equal(report.slotsUsed, 4);
});

test('attempt count is carried into the next lease attempt', () => {
  const report = plan({
    jobs: [job('a', { attempts: 2, maxAttempts: 5 })],
    slots: [slot('s1')],
  });
  const start = report.plan.starts[0];
  assert.equal(start.attempt, 3);
  assert.equal(start.fencingToken, 1);
  assert.equal(start.leaseId, 'lease:s1:a:3:1');
});

test('attempt ceiling deadletters instead of starting', () => {
  const report = plan({
    jobs: [job('a', { attempts: 3, maxAttempts: 3 })],
    slots: [slot('s1')],
  });
  assert.equal(report.plan.starts.length, 0);
  assert.equal(decision(report, 'a').outcome, 'deadletter');
  assert.equal(decision(report, 'a').reasonCode, 'deadletter_max_attempts');
  assert.equal(report.plan.deadletters.length, 1);
  assert.equal(report.state.leases.length, 0);
});

test('state round-trip continues leases with no second start and keeps tokens', () => {
  const base = {
    jobs: [job('a'), job('b')],
    slots: slots(2),
    policy: { concurrency: { maxSlots: 2 } },
  };
  const first = plan(base);
  assert.equal(first.plan.starts.length, 2);
  const second = plan({ ...base, now: NOW + 1_000, state: first.state });
  assert.equal(second.plan.starts.length, 0);
  assert.equal(second.plan.continues.length, 2);
  assert.equal(second.plan.renewals.length, 0);
  assert.deepEqual(second.state.leases, first.state.leases);
  assert.equal(second.state.concurrency.active.length, 2);
  assert.deepEqual(second.state.broker.fencingTokenByJob, { a: 1, b: 1 });
  assert.equal(second.state.broker.fencingTokenByJob.a, 1);
  for (const d of second.plan.continues) {
    assert.equal(d.reasonCode, 'continue_active_lease');
    assert.equal(d.policyOutcome, 'continue');
    assert.equal(d.brokerOutcome, 'continue');
  }
  const third = plan({ ...base, now: NOW + 2_000, state: second.state });
  assert.equal(third.plan.starts.length, 0);
  assert.equal(third.plan.continues.length, 2);
});

test('tick is deterministic for the same unchanged state and never accumulates', () => {
  const base = {
    jobs: [job('a'), job('b')],
    slots: slots(2),
    policy: { concurrency: { maxSlots: 2 } },
  };
  const freshA = plan(base);
  const freshB = plan(base);
  assert.equal(JSON.stringify(freshA), JSON.stringify(freshB));
  const againA = plan({ ...base, now: NOW + 500, state: freshA.state });
  const againB = plan({ ...base, now: NOW + 500, state: freshA.state });
  assert.equal(JSON.stringify(againA), JSON.stringify(againB));
  assert.equal(againA.plan.starts.length, 0);
  assert.equal(againA.plan.continues.length, 2);
  assert.deepEqual(againA.state.leases, freshA.state.leases);
});

test('explicit leases override state.leases while the fencing watermark stays monotonic', () => {
  const base = { jobs: [job('a')], slots: [slot('s1')] };
  const first = plan(base);
  assert.equal(first.plan.starts[0].fencingToken, 1);
  const second = plan({ ...base, now: NOW + 1, state: first.state, leases: [] });
  assert.equal(second.plan.starts.length, 1);
  assert.equal(second.plan.continues.length, 0);
  assert.equal(second.plan.starts[0].fencingToken, 2);
  assert.equal(second.plan.starts[0].attempt, 1);
  assert.equal(second.plan.starts[0].leaseId, 'lease:s1:a:1:2');
});

test('accepted completion frees the slot for a queued job on the same tick', () => {
  const base = {
    jobs: [job('a'), job('b')],
    slots: [slot('s1')],
    policy: { concurrency: { maxSlots: 1 } },
  };
  const first = plan(base);
  assert.deepEqual(first.plan.starts.map((s) => s.jobId), ['a']);
  const lease = first.plan.starts[0];
  const second = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    events: {
      completions: [{
        jobId: 'a',
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
        attempt: lease.attempt,
        outcome: 'succeeded',
      }],
    },
  });
  assert.deepEqual(second.plan.starts.map((s) => s.jobId), ['b']);
  assert.equal(second.plan.completions.accepted.length, 1);
  assert.equal(second.plan.completions.accepted[0].jobId, 'a');
  assert.equal(decision(second, 'a').outcome, 'completed');
  assert.equal(decision(second, 'a').reasonCode, 'completion_accepted');
  assert.equal(decision(second, 'b').outcome, 'start');
  assert.equal(second.state.leases.length, 1);
  assert.equal(second.state.leases[0].jobId, 'b');
  assert.equal(second.state.broker.completed.length, 1);
});

test('completed job is not restarted on later ticks', () => {
  const base = {
    jobs: [job('a'), job('b')],
    slots: [slot('s1')],
    policy: { concurrency: { maxSlots: 1 } },
  };
  const first = plan(base);
  const lease = first.plan.starts[0];
  const second = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    events: {
      completions: [{
        jobId: 'a',
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
        attempt: lease.attempt,
        outcome: 'succeeded',
      }],
    },
  });
  const third = plan({ ...base, now: NOW + 2_000, state: second.state });
  assert.equal(third.plan.starts.length, 0);
  assert.equal(third.plan.continues.length, 1);
  assert.equal(decision(third, 'a').outcome, 'completed');
  assert.equal(decision(third, 'b').outcome, 'continue');
  assert.equal(third.state.leases.length, 1);
  assert.equal(third.state.leases[0].jobId, 'b');
});

test('valid heartbeat renews a live lease and extends expiry', () => {
  const base = { jobs: [job('a')], slots: [slot('s1')] };
  const first = plan(base);
  const lease = first.plan.starts[0];
  const second = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    events: {
      heartbeats: [{
        leaseId: lease.leaseId,
        jobId: 'a',
        fencingToken: lease.fencingToken,
        attempt: lease.attempt,
        ttlMs: 60_000,
      }],
    },
  });
  assert.equal(second.plan.renewals.length, 1);
  assert.equal(second.plan.renewals[0].jobId, 'a');
  assert.equal(second.plan.renewals[0].expiresAt, NOW + 61_000);
  assert.equal(second.plan.renewals[0].previousExpiresAt, NOW + 30_000);
  assert.equal(second.state.leases[0].expiresAt, NOW + 61_000);
  assert.equal(decision(second, 'a').outcome, 'continue');
  assert.equal(second.plan.starts.length, 0);
});

test('heartbeat ttl beyond maxLeaseTtlMs is rejected with no expiry change', () => {
  const base = { jobs: [job('a')], slots: [slot('s1')] };
  const first = plan(base);
  const lease = first.plan.starts[0];
  const second = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    events: {
      heartbeats: [{
        leaseId: lease.leaseId,
        jobId: 'a',
        fencingToken: lease.fencingToken,
        attempt: lease.attempt,
        ttlMs: 900_000,
      }],
    },
  });
  assert.equal(second.plan.renewals.length, 0);
  assert.equal(second.plan.rejectedRenewals.length, 1);
  assert.equal(second.plan.rejectedRenewals[0].reasonCode, 'renewal_rejected_ttl_out_of_range');
  assert.equal(second.state.leases[0].expiresAt, NOW + 30_000);
});

test('lease expiry at the exact boundary reclaims and retries with next attempt and token', () => {
  const base = { jobs: [job('a', { maxAttempts: 2 })], slots: [slot('s1')] };
  const first = plan(base);
  assert.equal(first.plan.starts[0].leaseId, 'lease:s1:a:1:1');
  const second = plan({ ...base, now: NOW + 30_000, state: first.state });
  assert.equal(second.plan.reclaims.length, 1);
  assert.equal(second.plan.reclaims[0].reasonCode, 'lease_expired_reclaimed');
  assert.equal(second.plan.reclaims[0].cause, 'expired');
  assert.equal(second.plan.retries.length, 1);
  assert.equal(second.plan.retries[0].reasonCode, 'retry_after_lease_expired');
  assert.equal(second.plan.starts.length, 1);
  assert.equal(second.plan.starts[0].attempt, 2);
  assert.equal(second.plan.starts[0].fencingToken, 2);
  assert.equal(second.plan.starts[0].leaseId, 'lease:s1:a:2:2');
  assert.equal(decision(second, 'a').outcome, 'start');
  assert.equal(second.state.leases[0].fencingToken, 2);
});

test('lease expiry at maxAttempts deadletters', () => {
  const base = { jobs: [job('a', { maxAttempts: 1 })], slots: [slot('s1')] };
  const first = plan(base);
  const second = plan({ ...base, now: NOW + 30_000, state: first.state });
  assert.equal(second.plan.reclaims.length, 1);
  assert.equal(second.plan.starts.length, 0);
  assert.equal(second.plan.deadletters.length, 1);
  assert.equal(second.plan.deadletters[0].jobId, 'a');
  assert.equal(decision(second, 'a').outcome, 'deadletter');
  assert.equal(decision(second, 'a').reasonCode, 'deadletter_max_attempts');
  assert.equal(second.state.leases.length, 0);
  assert.deepEqual(second.state.broker.deadletteredJobIds, ['a']);
});

test('stale completion after expiry is rejected and does not mark the job completed', () => {
  const base = { jobs: [job('a')], slots: [slot('s1')] };
  const first = plan(base);
  const lease = first.plan.starts[0];
  const second = plan({
    ...base,
    now: NOW + 30_000,
    state: first.state,
    events: {
      completions: [{
        jobId: 'a',
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
        attempt: lease.attempt,
        outcome: 'succeeded',
      }],
    },
  });
  assert.equal(second.plan.completions.accepted.length, 0);
  assert.equal(second.plan.completions.rejected.length, 1);
  assert.equal(second.plan.completions.rejected[0].reasonCode, 'completion_rejected_stale_fencing');
  assert.equal(second.state.broker.completed.length, 0);
  assert.equal(second.plan.starts.length, 1);
  assert.equal(second.plan.starts[0].attempt, 2);
  assert.equal(second.plan.starts[0].fencingToken, 2);
});

test('failed completion retries the job on the next attempt', () => {
  const base = { jobs: [job('a', { maxAttempts: 4 })], slots: [slot('s1')] };
  const first = plan(base);
  const lease = first.plan.starts[0];
  const second = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    events: {
      completions: [{
        jobId: 'a',
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
        attempt: lease.attempt,
        outcome: 'failed',
      }],
    },
  });
  assert.equal(second.plan.completions.accepted.length, 1);
  assert.equal(second.plan.completions.accepted[0].outcome, 'failed');
  assert.equal(second.plan.retries.length, 1);
  assert.equal(second.plan.retries[0].reasonCode, 'retry_after_failed_attempt');
  assert.equal(second.plan.starts.length, 1);
  assert.equal(second.plan.starts[0].attempt, 2);
  assert.equal(second.plan.starts[0].fencingToken, 2);
  assert.equal(decision(second, 'a').outcome, 'start');
});

test('failed final attempt deadletters', () => {
  const base = { jobs: [job('a', { maxAttempts: 1 })], slots: [slot('s1')] };
  const first = plan(base);
  const lease = first.plan.starts[0];
  const second = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    events: {
      completions: [{
        jobId: 'a',
        leaseId: lease.leaseId,
        fencingToken: lease.fencingToken,
        attempt: lease.attempt,
        outcome: 'failed',
      }],
    },
  });
  assert.equal(second.plan.starts.length, 0);
  assert.equal(second.plan.deadletters.length, 1);
  assert.equal(decision(second, 'a').outcome, 'deadletter');
  assert.equal(second.state.leases.length, 0);
});

test('cancellation revokes a live lease and blocks future attempts', () => {
  const base = { jobs: [job('a')], slots: [slot('s1')] };
  const first = plan(base);
  const second = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    events: { cancellations: ['a'] },
  });
  assert.equal(second.plan.reclaims.length, 1);
  assert.equal(second.plan.reclaims[0].cause, 'cancelled');
  assert.equal(second.plan.reclaims[0].reasonCode, 'lease_cancelled_job');
  assert.equal(decision(second, 'a').outcome, 'cancelled');
  assert.equal(second.state.leases.length, 0);
  assert.deepEqual(second.state.broker.cancelledJobIds, ['a']);
  const third = plan({ ...base, now: NOW + 2_000, state: second.state });
  assert.equal(third.plan.starts.length, 0);
  assert.equal(decision(third, 'a').outcome, 'cancelled');
});

// ---------------------------------------------------------------------------
// Priority/aging, backpressure, slot availability, preemption
// ---------------------------------------------------------------------------

test('higher priority is admitted before lower priority under one slot', () => {
  const report = plan({
    jobs: [job('low', { priority: 10 }), job('high', { priority: 100 })],
    slots: [slot('s1')],
  });
  assert.equal(report.plan.starts.length, 1);
  assert.equal(report.plan.starts[0].jobId, 'high');
  assert.equal(decision(report, 'low').outcome, 'defer');
  assert.equal(report.plan.deferred[0].jobId, 'low');
});

test('aging boost lets an older lower-priority job outrank a newer one in both layers', () => {
  const base = {
    jobs: [
      job('old', { priority: 95, submittedAt: NOW - 120_000 }),
      job('new', { priority: 100, submittedAt: NOW - 1_000 }),
    ],
    slots: [slot('s1')],
  };
  const report = plan(base);
  assert.equal(report.plan.starts.length, 1);
  assert.equal(report.plan.starts[0].jobId, 'old');
  const oldDecision = decision(report, 'old');
  assert.equal(oldDecision.effectivePriority, 115);
  assert.equal(oldDecision.agingBoost, 20);
  assert.equal(oldDecision.waitedMs, 120_000);
  assert.equal(oldDecision.starved, false);
  const brokerOld = report.layers.broker.decisions.find((d) => d.jobId === 'old');
  assert.equal(brokerOld.effectivePriority, 115);
  assert.equal(brokerOld.agingBoost, 20);
  const policyOld = report.layers.concurrency.decisions.find((d) => d.requestId === 'old');
  assert.equal(policyOld.effectivePriority, 115);
});

test('queue depth limits enforce backpressure', () => {
  const report = plan({
    jobs: jobs(['a', 'b', 'c', 'd', 'e', 'f']),
    slots: [slot('s1')],
    policy: {
      concurrency: { maxSlots: 1, maxQueueDepth: 2 },
      broker: { maxQueueDepth: 2 },
    },
  });
  assert.deepEqual(report.plan.starts.map((s) => s.jobId), ['a']);
  assert.equal(report.plan.deferred.length, 5);
  assert.equal(report.plan.reasons.deferred.defer_backpressure, 3);
  assert.equal(report.backpressure.maxQueueDepth, 2);
  assert.equal(report.backpressure.rejected, 3);
  assert.equal(report.layers.broker.backpressure.rejected, 3);
  for (const id of ['d', 'e', 'f']) {
    assert.equal(decision(report, id).reasonCode, 'defer_backpressure');
  }
  assert.equal(decision(report, 'b').reasonCode, 'defer_capacity');
});

test('draining or offline slots are not started', () => {
  const draining = plan({
    jobs: [job('a')],
    slots: [slot('s1', { status: 'draining' })],
  });
  assert.equal(draining.plan.starts.length, 0);
  assert.equal(decision(draining, 'a').outcome, 'defer');
  assert.equal(decision(draining, 'a').reasonCode, 'defer_slot_unavailable');
  assert.equal(decision(draining, 'a').detail, 'all_compatible_slots_unavailable');
  const offline = plan({
    jobs: [job('a')],
    slots: [slot('s1', { status: 'offline' })],
  });
  assert.equal(offline.plan.starts.length, 0);
  assert.equal(decision(offline, 'a').reasonCode, 'defer_slot_unavailable');
});

test('preemption from a tighter maxSlots drops the lowest-priority leases', () => {
  const base = {
    jobs: [job('a', { priority: 20 }), job('b', { priority: 10 })],
    slots: slots(2),
    policy: { concurrency: { maxSlots: 2 } },
  };
  const first = plan(base);
  assert.equal(first.plan.starts.length, 2);
  const report = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    policy: { concurrency: { maxSlots: 1 } },
  });
  assert.equal(report.slotsAllowed, 1);
  assert.deepEqual(report.plan.continues.map((d) => d.jobId), ['a']);
  assert.deepEqual(report.plan.preemptions.map((d) => d.jobId), ['b']);
  assert.equal(report.plan.preemptions[0].reasonCode, 'defer_capacity');
  assert.equal(report.plan.preemptions[0].detail, 'slots_reduced_by_cap');
  assert.equal(report.plan.preemptions[0].recommendation, 'drain_cooperatively_release_slot');
  assert.deepEqual(report.state.leases.map((l) => l.jobId), ['a']);
  assert.equal(report.plan.starts.length, 0);
});

test('preemption from a quality change suppresses that lease renewal and drops its lease', () => {
  const base = {
    jobs: [job('a', { priority: 20 }), job('b', { priority: 10, taskClass: 'docs_prep' })],
    slots: slots(2),
    policy: { concurrency: { maxSlots: 2 } },
  };
  const first = plan(base);
  assert.equal(first.plan.starts.length, 2);
  const report = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    model: qwen({ qualifiedTaskClasses: ['repo_summary'] }),
    events: {
      heartbeats: first.state.leases.map((l) => ({
        leaseId: l.leaseId,
        jobId: l.jobId,
        fencingToken: l.fencingToken,
        attempt: l.attempt,
      })),
    },
  });
  assert.deepEqual(report.plan.continues.map((d) => d.jobId), ['a']);
  assert.deepEqual(report.plan.preemptions.map((d) => d.jobId), ['b']);
  assert.equal(report.plan.preemptions[0].reasonCode, 'defer_model_quality');
  assert.equal(report.plan.preemptions[0].detail, 'task_class_not_qualified');
  assert.deepEqual(report.plan.renewals.map((r) => r.jobId), ['a']);
  assert.equal(report.plan.renewals.some((r) => r.jobId === 'b'), false);
  assert.deepEqual(report.plan.suppressedRenewals.map((r) => r.jobId), ['b']);
  assert.equal(report.plan.suppressedRenewals[0].composedOutcome, 'preempt');
  assert.deepEqual(report.state.leases.map((l) => l.jobId), ['a']);
});

test('deterministic result is invariant to input array order', () => {
  const base = {
    jobs: jobs(['a', 'b', 'c']),
    slots: slots(3),
    policy: { concurrency: { maxSlots: 2 } },
  };
  const forward = plan(base);
  const reversed = plan({
    ...base,
    jobs: [...base.jobs].reverse(),
    slots: [...base.slots].reverse(),
  });
  assert.equal(JSON.stringify(forward), JSON.stringify(reversed));
  assert.deepEqual(forward.plan.starts.map((s) => s.jobId), ['a', 'b']);
});

// ---------------------------------------------------------------------------
// Immutability, static purity, failure modes
// ---------------------------------------------------------------------------

test('report and nested outputs are deeply frozen and inputs are not mutated', () => {
  const input = {
    now: NOW,
    device: deviceB(),
    model: qwen(),
    jobs: [job('a'), job('b')],
    slots: slots(2),
    leases: [],
    policy: { concurrency: { maxSlots: 2 } },
  };
  const before = JSON.stringify(input);
  deepFreezeInputs(input);
  const report = tickLocalModelPool(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.plan), true);
  assert.equal(Object.isFrozen(report.plan.starts[0]), true);
  assert.equal(Object.isFrozen(report.plan.starts), true);
  assert.equal(Object.isFrozen(report.decisions[0]), true);
  assert.equal(Object.isFrozen(report.state), true);
  assert.equal(Object.isFrozen(report.state.leases[0]), true);
  assert.equal(Object.isFrozen(report.state.concurrency.active[0]), true);
  assert.equal(Object.isFrozen(report.layers.concurrency), true);
  assert.equal(Object.isFrozen(report.layers.broker), true);
  assert.equal(Object.isFrozen(report.limitations[0]), true);
  assert.doesNotThrow(() => JSON.stringify(report));
});

test('mutating a frozen plan throws in strict mode', () => {
  const report = plan({ jobs: [job('a')], slots: [slot('s1')] });
  assert.throws(() => { report.plan.starts[0].leaseId = 'tampered'; }, TypeError);
  assert.throws(() => { report.plan.starts.push({}); }, TypeError);
  assert.throws(() => { report.state.leases[0].fencingToken = 99; }, TypeError);
  assert.throws(() => { report.decisions[0].outcome = 'tampered'; }, TypeError);
  assert.throws(() => { report.boundaries.usesNetwork = true; }, TypeError);
});

test('malformed job missing requiredTier is rejected and never started', () => {
  const report = plan({
    jobs: [job('a', { requiredTier: undefined })],
    slots: [slot('s1')],
  });
  const d = decision(report, 'a');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(d.outcome, 'reject');
  assert.equal(d.reasonCode, 'reject_invalid_job');
  assert.equal(d.detail, 'requiredTier_invalid');
});

test('malformed job missing idempotencyKey is rejected and never started', () => {
  const report = plan({
    jobs: [job('a', { idempotencyKey: undefined })],
    slots: [slot('s1')],
  });
  const d = decision(report, 'a');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(d.outcome, 'reject');
  assert.equal(d.reasonCode, 'reject_invalid_job');
  assert.equal(d.detail, 'idempotencyKey_missing_or_invalid');
});

test('job with missing submittedAt is rejected and never started', () => {
  const report = plan({
    jobs: [job('a', { submittedAt: undefined })],
    slots: [slot('s1')],
  });
  const d = decision(report, 'a');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(d.outcome, 'reject');
  assert.equal(d.reasonCode, 'reject_invalid_job');
  assert.equal(d.detail, 'submittedAt_missing_or_invalid');
});

test('duplicate job ids are rejected fail closed', () => {
  const report = plan({
    jobs: [job('a'), job('a', { priority: 99 })],
    slots: [slot('s1')],
  });
  const d = decision(report, 'a');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(d.outcome, 'reject');
  assert.equal(d.reasonCode, 'reject_duplicate_job_id');
  assert.equal(report.counts.inputJobs, 2);
  assert.equal(report.counts.rejected, 1);
});

test('malformed slot rejects all slot availability and blocks', () => {
  const report = plan({
    jobs: [job('a')],
    slots: [{ id: 's1' }],
  });
  assert.equal(report.plan.starts.length, 0);
  assert.equal(report.plan.rejectedSlots.length, 1);
  assert.equal(report.blocked, true);
  assert.equal(report.blockers.some((b) => b.reasonCode === 'defer_no_valid_slot'), true);
  assert.equal(decision(report, 'a').reasonCode, 'defer_no_valid_slot');
});

test('malformed lease is rejected and blocks its job with a lease conflict', () => {
  const base = { jobs: [job('a')], slots: [slot('s1')] };
  const first = plan(base);
  const badLease = { ...first.state.leases[0], expiresAt: 'bad' };
  const second = plan({
    ...base,
    now: NOW + 1_000,
    state: first.state,
    leases: [badLease],
  });
  assert.equal(second.plan.rejectedLeases.length, 1);
  assert.equal(second.plan.rejectedLeases[0].reasonCode, 'lease_rejected');
  assert.match(second.plan.rejectedLeases[0].detail, /expiresAt/);
  assert.equal(second.plan.starts.length, 0);
  const d = decision(second, 'a');
  assert.equal(d.outcome, 'defer');
  assert.equal(d.reasonCode, 'defer_lease_conflict');
});

test('missing slots adds a no-valid-slot blocker instead of starting', () => {
  const report = plan({ jobs: [job('a')], slots: [] });
  assert.equal(report.blocked, true);
  assert.equal(report.blockers.length, 1);
  assert.equal(report.blockers[0].reasonCode, 'defer_no_valid_slot');
  assert.equal(report.plan.starts.length, 0);
  assert.equal(report.slotsAllowed, 2);
});

test('telemetry provenance identifies the caller snapshot and w818 evidence', () => {
  const report = plan({ jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(report.telemetry.callerSupplied, true);
  assert.equal(report.telemetry.source, 'caller_supplied_device_snapshot');
  assert.equal(report.telemetry.evaluatedAt, NOW);
  assert.equal(report.telemetry.observedAt, NOW - 1_000);
  assert.equal(report.telemetry.stale, false);
  assert.ok(report.telemetry.measured.includes('architecture'));
  assert.ok(report.telemetry.measured.includes('ci'));
  assert.ok(report.telemetry.measured.includes('availableMemoryBytes'));
  assert.equal(report.telemetry.evidenceSource, 'reports/evidence/device-b-local-ai-r235/run-evidence.json');
  assert.equal(report.evidence.source, 'reports/evidence/device-b-local-ai-r235/run-evidence.json');
  assert.equal(report.evidence.testedSafeMaxConcurrent, 4);
  assert.equal(report.measuredParallelism.applies, true);
  assert.equal(report.provenance.concurrencyPolicy.reportFormat, LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT);
  assert.equal(report.provenance.concurrencyPolicy.reportVersion, LOCAL_MODEL_CONCURRENCY_REPORT_VERSION);
  assert.equal(report.provenance.concurrencyPolicy.stateVersion, LOCAL_MODEL_CONCURRENCY_STATE_VERSION);
  assert.equal(report.provenance.workerBroker.reportFormat, LOCAL_MODEL_WORKER_BROKER_REPORT_FORMAT);
  assert.equal(report.provenance.workerBroker.reportVersion, LOCAL_MODEL_WORKER_BROKER_REPORT_VERSION);
  assert.equal(report.provenance.workerBroker.stateVersion, LOCAL_MODEL_WORKER_BROKER_STATE_VERSION);
});

test('limitations and claims expose no improvement or side-effect claims', () => {
  const report = plan({ jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(report.limitations.length, LOCAL_MODEL_POOL_LIMITATIONS.length);
  assert.ok(report.limitations.length >= 8);
  const codes = report.limitations.map((l) => l.code);
  assert.ok(codes.includes('outer_device_admission_not_evaluated'));
  assert.ok(codes.includes('no_speedup_or_improvement_claim'));
  assert.ok(codes.includes('cooperative_preemption_only'));
  assert.ok(codes.includes('caller_supplied_telemetry_not_verified'));
  assert.equal(Object.values(report.boundaries).every((value) => value === false), true);
  assert.equal(report.advisoryOnly, true);
  assert.equal(report.claims.measuredSpeedup, null);
  assert.equal(report.claims.speedupClaim, 'not_asserted');
  assert.equal(report.claims.improvementClaim, 'not_asserted');
});

test('planLocalModelPool alias and the requests alias behave like tickLocalModelPool', () => {
  const directInput = {
    now: NOW,
    device: deviceB(),
    model: qwen(),
    jobs: [job('a')],
    slots: [slot('s1')],
  };
  const viaTick = tickLocalModelPool(directInput);
  const viaPlan = planLocalModelPool(directInput);
  assert.equal(JSON.stringify(viaTick), JSON.stringify(viaPlan));
  const viaRequests = tickLocalModelPool({
    now: NOW,
    device: deviceB(),
    model: qwen(),
    requests: [job('a')],
    slots: [slot('s1')],
  });
  assert.equal(JSON.stringify(viaRequests), JSON.stringify(viaTick));
});

test('state contains concurrency, broker and leases and is bound to device/model', () => {
  const report = plan({ jobs: [job('a')], slots: [slot('s1')] });
  assert.equal(report.state.version, LOCAL_MODEL_POOL_STATE_VERSION);
  assert.equal(report.state.updatedAt, NOW);
  assert.equal(report.state.deviceId, 'device-b');
  assert.equal(report.state.modelId, 'qwen2.5:0.5b');
  assert.equal(report.state.concurrency.version, LOCAL_MODEL_CONCURRENCY_STATE_VERSION);
  assert.equal(report.state.broker.version, LOCAL_MODEL_WORKER_BROKER_STATE_VERSION);
  assert.deepEqual(report.state.leases, report.plan.activeLeases);
  assert.equal(report.state.concurrency.active.length, 1);
  assert.equal(report.state.concurrency.active[0].requestId, 'a');
  assert.equal(typeof report.state.concurrency.active[0].admittedAt, 'number');
  assert.equal(report.state.concurrency.active[0].taskClass, 'repo_summary');
  assert.equal(report.state.broker.fencingTokenByJob.a, 1);
});

test('static purity guard: only sibling imports and no ambient I/O, clock or randomness', () => {
  const source = readFileSync(new URL('../src/localModelPoolController.js', import.meta.url), 'utf8');
  const imports = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual([...imports].sort(), ['./localModelConcurrencyPolicy.js', './localModelWorkerBroker.js']);
  const banned = [
    /from\s+['"]node:/,
    /\brequire\s*\(/,
    /\bprocess\./,
    /Date\.now/,
    /new Date\b/,
    /Math\.random/,
    /setTimeout\s*\(/,
    /setInterval\s*\(/,
    /setImmediate\s*\(/,
    /queueMicrotask\s*\(/,
    /\bfetch\s*\(/,
    /XMLHttpRequest/,
    /child_process/,
    /writeFile/,
    /readFile/,
    /createServer\s*\(/,
    /https?\.request/,
    /\bspawn\s*\(/,
    /\bexec\s*\(/,
  ];
  for (const pattern of banned) {
    assert.equal(pattern.test(source), false, `forbidden source pattern ${pattern}`);
  }
  assert.match(source, /export function tickLocalModelPool/);
  assert.match(source, /export function resolveLocalModelPoolPolicy/);
  assert.match(source, /advisoryOnly:\s*true/);
  assert.match(source, /sideEffects:\s*false/);
  assert.match(source, /measuredSpeedup:\s*null/);
  assert.match(source, /const policy = resolveLocalModelPoolPolicy\(input\.policy\);/);
  assert.equal(CRC.ADMISSION_DECISION_MISSING, 'defer_admission_decision_missing');
});

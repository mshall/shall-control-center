// Deterministic tests for the pure shared local-model concurrency planner.
// Task: DEVICE-B-LOCAL-MODEL-CONCURRENCY-POLICY · tree tree-5b69afa374319480
//
// Run on Device B with:
//   /usr/local/bin/node --test packages/shall-product/test/localModelConcurrencyPolicy.test.js
//
// No network, no timers, no randomness, no file writes; every clock value is
// injected. The only file read is this module's own source for the purity guard.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEVICE_B_LOCAL_MODEL_EVIDENCE,
  DEVICE_B_QWEN_0_5B_QUALIFICATION,
  DEVICE_B_TESTED_SAFE_MAX_SLOTS,
  LOCAL_MODEL_CONCURRENCY_COMPOSITION,
  LOCAL_MODEL_CONCURRENCY_POLICY,
  LOCAL_MODEL_CONCURRENCY_QUALITY_TIERS,
  LOCAL_MODEL_CONCURRENCY_REASON_CODES as RC,
  LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT,
  LOCAL_MODEL_CONCURRENCY_TASK_CLASSES,
  LocalModelConcurrencyPolicyError,
  estimateSharedModelMemory,
  planLocalModelConcurrency,
  resolveLocalModelConcurrencyPolicy,
} from '../src/localModelConcurrencyPolicy.js';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const NOW = 1_800_000_000_000;
const WEIGHTS = 397_822_176;
const PER_SLOT_DEFAULT = 2048 * 64 * 1024 + 128 * MIB; // 268,435,456
const FLOOR_B = 4 * GIB;
const FLOOR_A = 2 * GIB;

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

function qwen(overrides = {}) {
  return {
    id: 'qwen2.5:0.5b',
    weightsBytes: WEIGHTS,
    contextTokensPerSlot: 2048,
    measuredParallelism: {
      maxConcurrent: 4,
      testedLevels: [1, 2, 3, 4],
      deviceId: 'device-b',
      modelId: 'qwen2.5:0.5b',
      contextTokensPerSlot: 2048,
    },
    qualifiedTaskClasses: ['repo_summary', 'docs_prep'],
    qualifiedQualityTiers: ['low'],
    ...overrides,
  };
}

function req(id, extra = {}) {
  return { id, taskClass: 'repo_summary', priority: 100, queuedAt: NOW - 1_000, ...extra };
}

function reqs(ids, extra = {}) {
  return ids.map((id) => req(id, extra));
}

function call(overrides = {}) {
  return planLocalModelConcurrency({
    now: NOW,
    device: deviceB(),
    model: qwen(),
    requests: [],
    ...overrides,
  });
}

function decisionsById(report) {
  return new Map(report.decisions.map((d) => [d.requestId, d]));
}

// ---------------------------------------------------------------------------
// Policy shape and evidence-based caps
// ---------------------------------------------------------------------------

test('report format/version and default policy shape are stable', () => {
  const report = call({ requests: reqs(['a', 'b']), policy: { maxSlots: 1 } });
  assert.equal(report.format, LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT);
  assert.equal(report.version, 1);
  assert.equal(report.scope, 'shared_worker_slots_for_one_already_loaded_local_model_instance');
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.version, 1);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.maxSlots, 2);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.hardMaxSlots, 4);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.devicePolicies['device-b'].maxSlots, 4);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.devicePolicies['device-b'].memoryFloorBytes, FLOOR_B);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.devicePolicies['device-b'].requiresCiTelemetry, true);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.devicePolicies['device-b'].dedicatedToVanthor, true);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.devicePolicies['device-a'].maxSlots, 1);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.devicePolicies['device-a'].memoryFloorBytes, FLOOR_A);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.devicePolicies['device-a'].requiresKiorlyTelemetry, true);
  assert.deepEqual(LOCAL_MODEL_CONCURRENCY_COMPOSITION, {
    outerAdmissionPlanner: 'localAIResourceScheduler.planLocalAIAdmission',
    innerPlanner: 'localModelConcurrencyPolicy.planLocalModelConcurrency',
    replacesOuterAdmission: false,
    scope: 'shared_worker_slots_for_one_already_loaded_local_model_instance',
  });
});

test('w818 evidence constants and qualification are encoded from the run evidence', () => {
  assert.equal(DEVICE_B_TESTED_SAFE_MAX_SLOTS, 4);
  assert.deepEqual([...DEVICE_B_LOCAL_MODEL_EVIDENCE.testedLevels], [1, 2, 3, 4]);
  assert.equal(DEVICE_B_LOCAL_MODEL_EVIDENCE.memoryFloorBytes, FLOOR_B);
  assert.equal(DEVICE_B_LOCAL_MODEL_EVIDENCE.minAvailableMemoryBytesObserved, 6071611392);
  assert.equal(DEVICE_B_LOCAL_MODEL_EVIDENCE.baselineAvailableMemoryBytes, 6658605056);
  assert.ok(DEVICE_B_LOCAL_MODEL_EVIDENCE.minAvailableMemoryBytesObserved >= 5.6 * GIB);
  assert.equal(DEVICE_B_LOCAL_MODEL_EVIDENCE.strictQualityPasses, 0);
  assert.equal(DEVICE_B_LOCAL_MODEL_EVIDENCE.strictQualityTotal, 16);

  const q = DEVICE_B_QWEN_0_5B_QUALIFICATION;
  assert.equal(q.modelId, 'qwen2.5:0.5b');
  assert.deepEqual([...q.qualifiedTaskClasses], ['repo_summary', 'docs_prep']);
  assert.equal(q.requiresCallerValidation, true);
  assert.ok(!q.qualifiedTaskClasses.includes('codegen'));
  assert.ok(!q.qualifiedTaskClasses.includes('structured_extraction'));
  assert.ok(!q.qualifiedTaskClasses.includes('tool_driving'));
  assert.equal(DEVICE_B_LOCAL_MODEL_EVIDENCE.source, 'reports/evidence/device-b-local-ai-r235/run-evidence.json');

  assert.ok(LOCAL_MODEL_CONCURRENCY_TASK_CLASSES.includes('repo_summary'));
  assert.deepEqual([...LOCAL_MODEL_CONCURRENCY_QUALITY_TIERS], ['low', 'standard', 'high']);
});

// ---------------------------------------------------------------------------
// N = 1..4 sharing one loaded model under 6 GiB available and a 4 GiB floor
// ---------------------------------------------------------------------------

test('N=1..4 shared slots fit one model under 6 GiB available with a 4 GiB floor', () => {
  const requests = reqs(['r1', 'r2', 'r3', 'r4']);
  for (const n of [1, 2, 3, 4]) {
    const report = call({ requests, policy: { maxSlots: n } });
    assert.equal(report.blocked, false, `n=${n}`);
    assert.equal(report.blocker, null, `n=${n}`);
    assert.equal(report.slotsAllowed, n, `n=${n}`);
    assert.equal(report.slotsUsed, n, `n=${n}`);
    assert.equal(report.slotsFree, 0, `n=${n}`);
    assert.equal(report.memory.maxFitSlots, 6, `n=${n} memory alone allows 6`);
    assert.equal(report.memory.memoryFloorBytes, FLOOR_B);
    assert.equal(report.memory.weightsBytes, WEIGHTS);
    assert.equal(report.memory.perSlotOverheadBytes, PER_SLOT_DEFAULT);
    assert.equal(report.memory.requiredBytes, WEIGHTS + n * PER_SLOT_DEFAULT);
    assert.equal(report.memory.headroomBytes, 6 * GIB - (WEIGHTS + n * PER_SLOT_DEFAULT));
    assert.ok(report.memory.headroomBytes >= FLOOR_B, `n=${n} headroom stays above floor`);
    assert.equal(report.memory.floorSatisfied, true);
    assert.equal(report.counts.admitted, n);
    assert.equal(report.counts.deferred, 4 - n);
    assert.deepEqual(report.admissionOrder, ['r1', 'r2', 'r3', 'r4'].slice(0, n));
    assert.equal(report.decisions.filter((d) => d.outcome === 'admit').length, n);
  }
});

test('conservative default is 2 shared slots even though 4 are measured and fit', () => {
  const report = call({ requests: reqs(['a', 'b', 'c', 'd']) });
  assert.equal(report.slotsAllowed, 2);
  assert.equal(report.slotsUsed, 2);
  assert.equal(report.limits.measuredMaxConcurrent, 4);
  assert.equal(report.limits.effectiveCap, 2);
  assert.equal(report.counts.deferred, 2);
  const deferred = report.decisions.filter((d) => d.outcome === 'defer');
  assert.ok(deferred.every((d) => d.reasonCode === RC.DEFER_CAPACITY));
  assert.ok(deferred.every((d) => d.detail === 'slots_busy_at_cap'));
});

test('policy maxSlots above the evidence cap clamps to 4 on Device B', () => {
  const report = call({ requests: reqs(['a', 'b', 'c', 'd', 'e']), policy: { maxSlots: 12 } });
  assert.equal(report.slotsAllowed, 4);
  assert.equal(report.limits.effectiveCap, 4);
  assert.equal(report.limits.deviceEvidenceMaxSlots, 4);
  assert.equal(report.counts.admitted, 4);
  assert.equal(report.counts.deferred, 1);
});

test('Device B evidence cap of 4 holds even when policy, profile and measurement all claim 8', () => {
  const model = qwen({ measuredParallelism: { maxConcurrent: 8 } });
  const report = call({
    model,
    requests: reqs(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']),
    policy: {
      maxSlots: 8,
      hardMaxSlots: 8,
      devicePolicies: { 'device-b': { maxSlots: 8, hardMaxSlots: 8, evidenceMaxSlots: 8 } },
    },
  });
  assert.equal(report.limits.measuredMaxConcurrent, 8);
  assert.equal(report.slotsAllowed, 4);
  assert.equal(report.counts.admitted, 4);
});

test('an applicable measuredParallelism record caps slots below the policy cap', () => {
  const model = qwen({ measuredParallelism: { maxConcurrent: 2, testedLevels: [1, 2] } });
  const report = call({ model, requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  assert.equal(report.slotsAllowed, 2);
  assert.equal(report.measuredParallelism.applies, true);
  assert.equal(report.measuredParallelism.maxConcurrent, 2);
  assert.equal(report.counts.admitted, 2);
});

test('absent measuredParallelism fails closed to one shared slot', () => {
  const model = qwen({ measuredParallelism: undefined });
  const report = call({ model, requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  assert.equal(report.slotsAllowed, 1);
  assert.equal(report.measuredParallelism.provided, false);
  assert.equal(report.measuredParallelism.detail, 'not_provided');
  assert.equal(report.limits.effectiveCap, 1);
  assert.equal(report.counts.admitted, 1);
});

test('unmeasuredMaxSlots is configurable but still bounded by the other caps', () => {
  const model = qwen({ measuredParallelism: undefined });
  const report = call({ model, requests: reqs(['a', 'b', 'c']), policy: { maxSlots: 4, unmeasuredMaxSlots: 2 } });
  assert.equal(report.slotsAllowed, 2);
  const capped = call({ model, requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 2, unmeasuredMaxSlots: 3 } });
  assert.equal(capped.slotsAllowed, 2);
});

test('a measurement for another device, model or context does not apply (falls back to 1)', () => {
  const wrongDevice = qwen({ measuredParallelism: { maxConcurrent: 4, deviceId: 'device-a' } });
  const r1 = call({ model: wrongDevice, requests: reqs(['a', 'b']), policy: { maxSlots: 4 } });
  assert.equal(r1.slotsAllowed, 1);
  assert.equal(r1.measuredParallelism.applies, false);
  assert.equal(r1.measuredParallelism.detail, 'device_mismatch');

  const wrongModel = qwen({ measuredParallelism: { maxConcurrent: 4, modelId: 'llama3:8b' } });
  const r2 = call({ model: wrongModel, requests: reqs(['a', 'b']), policy: { maxSlots: 4 } });
  assert.equal(r2.slotsAllowed, 1);
  assert.equal(r2.measuredParallelism.detail, 'model_mismatch');

  const wrongContext = qwen({ measuredParallelism: { maxConcurrent: 4, contextTokensPerSlot: 4096 } });
  const r3 = call({ model: wrongContext, requests: reqs(['a', 'b']), policy: { maxSlots: 4 } });
  assert.equal(r3.slotsAllowed, 1);
  assert.equal(r3.measuredParallelism.detail, 'context_mismatch');
});

test('a malformed measuredParallelism record falls back to one slot (fail safe)', () => {
  for (const bad of ['four', { maxConcurrent: 0 }, { maxConcurrent: 1.5 }, { maxConcurrent: -1 }]) {
    const report = call({ model: qwen({ measuredParallelism: bad }), requests: reqs(['a', 'b']), policy: { maxSlots: 4 } });
    assert.equal(report.slotsAllowed, 1, JSON.stringify(bad));
    assert.equal(report.measuredParallelism.applies, false);
  }
});

// ---------------------------------------------------------------------------
// Memory fit: weights once + per-slot KV/work overhead, hard floor
// ---------------------------------------------------------------------------

test('memory pressure reduces slots before the policy cap and reports defer_memory', () => {
  const available = FLOOR_B + WEIGHTS + Math.floor(2.5 * PER_SLOT_DEFAULT);
  const report = call({
    device: deviceB({ availableMemoryBytes: available }),
    requests: reqs(['a', 'b', 'c', 'd']),
    policy: { maxSlots: 4 },
  });
  assert.equal(report.memory.maxFitSlots, 2);
  assert.equal(report.slotsAllowed, 2);
  assert.equal(report.slotsUsed, 2);
  assert.equal(report.limits.effectiveCap, 4);
  const deferred = report.decisions.filter((d) => d.outcome === 'defer');
  assert.equal(deferred.length, 2);
  for (const d of deferred) {
    assert.equal(d.reasonCode, RC.DEFER_MEMORY);
    assert.equal(d.detail, 'memory_budget_exhausted');
    assert.equal(d.recommendation, 'retry_with_more_free_memory');
  }
  assert.equal(report.memory.floorSatisfied, true);
  assert.ok(report.memory.headroomBytes >= FLOOR_B);
});

test('exact floor boundary allows one slot and one byte less fails closed with defer_memory', () => {
  const exact = FLOOR_B + WEIGHTS + PER_SLOT_DEFAULT;
  const fits = call({ device: deviceB({ availableMemoryBytes: exact }), requests: reqs(['a']), policy: { maxSlots: 4 } });
  assert.equal(fits.blocker, null);
  assert.equal(fits.slotsAllowed, 1);
  assert.equal(fits.memory.maxFitSlots, 1);
  assert.equal(fits.memory.requiredBytes, WEIGHTS + PER_SLOT_DEFAULT);
  assert.equal(fits.memory.headroomBytes, FLOOR_B);
  assert.equal(fits.memory.floorSatisfied, true);

  const short = call({ device: deviceB({ availableMemoryBytes: exact - 1 }), requests: reqs(['a']), policy: { maxSlots: 4 } });
  assert.equal(short.blocked, true);
  assert.equal(short.slotsAllowed, 0);
  assert.equal(short.slotsUsed, 0);
  assert.equal(short.blocker.reasonCode, RC.DEFER_MEMORY);
  assert.equal(short.blocker.detail, 'model_exceeds_memory_budget');
  assert.equal(short.decisions[0].outcome, 'defer');
  assert.equal(short.decisions[0].reasonCode, RC.DEFER_MEMORY);
});

test('model bigger than the budget is blocked with defer_memory', () => {
  const report = call({
    device: deviceB({ availableMemoryBytes: 6 * GIB }),
    model: qwen({ weightsBytes: 2 * GIB }),
    requests: reqs(['a']),
    policy: { maxSlots: 4 },
  });
  assert.equal(report.blocked, true);
  assert.equal(report.slotsAllowed, 0);
  assert.equal(report.blocker.reasonCode, RC.DEFER_MEMORY);
  assert.equal(report.blocker.detail, 'model_exceeds_memory_budget');
  assert.equal(report.memory.maxFitSlots, 0);
  assert.deepEqual(report.decisions.map((d) => d.reasonCode), [RC.DEFER_MEMORY]);
});

test('available memory below the floor fails closed with below_memory_floor', () => {
  const report = call({ device: deviceB({ availableMemoryBytes: FLOOR_B - 1 }), requests: reqs(['a']) });
  assert.equal(report.blocker.reasonCode, RC.DEFER_MEMORY);
  assert.equal(report.blocker.detail, 'below_memory_floor');
  assert.equal(report.slotsAllowed, 0);
});

test('caller-supplied perSlotMemoryBytes overrides the KV/work estimate', () => {
  const supplied = 600 * MIB;
  const report = call({
    model: qwen({ perSlotMemoryBytes: supplied }),
    requests: reqs(['a', 'b', 'c', 'd']),
    policy: { maxSlots: 4 },
  });
  assert.equal(report.memory.perSlotOverheadBytes, supplied);
  assert.equal(report.memory.perSlotOverheadSource, 'supplied');
  assert.equal(report.memory.maxFitSlots, 2);
  assert.equal(report.slotsAllowed, 2);
  assert.equal(report.memory.requiredBytes, WEIGHTS + 2 * supplied);
});

test('contextTokensPerSlot scales the per-slot KV estimate and can reduce slots', () => {
  const low = estimateSharedModelMemory(qwen(), LOCAL_MODEL_CONCURRENCY_POLICY);
  const high = estimateSharedModelMemory(qwen({ contextTokensPerSlot: 4096 }), LOCAL_MODEL_CONCURRENCY_POLICY);
  assert.equal(high.perSlotOverheadBytes - low.perSlotOverheadBytes, 2048 * 64 * 1024);
  assert.equal(low.perSlotOverheadSource, 'estimated');
  assert.equal(high.contextTokensPerSlot, 4096);

  const report = call({
    model: qwen({ contextTokensPerSlot: 8192, measuredParallelism: { maxConcurrent: 4 } }),
    requests: reqs(['a', 'b', 'c', 'd']),
    policy: { maxSlots: 4 },
  });
  // 8192 * 64 KiB + 128 MiB = 640 MiB per slot; 6 GiB - 4 GiB - weights leaves 2 slots.
  assert.equal(report.memory.perSlotOverheadBytes, 8192 * 64 * 1024 + 128 * MIB);
  assert.equal(report.memory.maxFitSlots, 2);
  assert.equal(report.slotsAllowed, 2);
});

test('weights are counted once while per-slot overhead is counted per allowed slot', () => {
  const one = call({ requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 1 } });
  const four = call({ requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  assert.equal(one.slotsAllowed, 1);
  assert.equal(four.slotsAllowed, 4);
  assert.equal(four.memory.requiredBytes - one.memory.requiredBytes, 3 * PER_SLOT_DEFAULT);
  assert.equal(one.memory.weightsBytes, WEIGHTS);
  assert.equal(four.memory.weightsBytes, WEIGHTS);
});

test('runtimeOverheadBytes is counted once and does not change per-slot overhead', () => {
  const runtimeOverheadBytes = 100 * MIB;
  const base = call({ requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  const report = call({ model: qwen({ runtimeOverheadBytes }), requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  assert.equal(report.memory.runtimeOverheadBytes, runtimeOverheadBytes);
  assert.equal(report.memory.perSlotOverheadBytes, base.memory.perSlotOverheadBytes);
  assert.equal(report.memory.requiredBytes - base.memory.requiredBytes, runtimeOverheadBytes);
});

test('a policy floor above the device floor raises the required headroom', () => {
  const report = call({
    device: deviceB({ availableMemoryBytes: 6 * GIB }),
    requests: reqs(['a', 'b', 'c', 'd']),
    policy: { maxSlots: 4, memoryFloorBytes: 5 * GIB },
  });
  assert.equal(report.memory.memoryFloorBytes, 5 * GIB);
  assert.equal(report.memory.maxFitSlots, 2); // (6 GiB - 5 GiB - weights) / 256 MiB
  assert.equal(report.slotsAllowed, 2);
  assert.equal(report.memory.floorSatisfied, true);
});

test('missing or invalid model memory metadata fails closed with defer_unknown_model', () => {
  const noWeights = qwen();
  delete noWeights.weightsBytes;
  const r1 = call({ model: noWeights, requests: reqs(['a']) });
  assert.equal(r1.blocked, true);
  assert.equal(r1.blocker.reasonCode, RC.DEFER_UNKNOWN_MODEL);
  assert.equal(r1.slotsAllowed, 0);
  assert.equal(r1.decisions[0].reasonCode, RC.DEFER_UNKNOWN_MODEL);

  const noContext = qwen();
  delete noContext.contextTokensPerSlot;
  const r2 = call({ model: noContext, requests: reqs(['a']) });
  assert.equal(r2.blocker.reasonCode, RC.DEFER_UNKNOWN_MODEL);

  const badSlot = call({ model: qwen({ perSlotMemoryBytes: 'large' }), requests: reqs(['a']) });
  assert.equal(badSlot.blocker.reasonCode, RC.DEFER_UNKNOWN_MODEL);

  const zeroWeights = call({ model: qwen({ weightsBytes: 0 }), requests: reqs(['a']) });
  assert.equal(zeroWeights.blocker.reasonCode, RC.DEFER_UNKNOWN_MODEL);

  assert.equal(estimateSharedModelMemory({}), null);
  assert.equal(estimateSharedModelMemory(null), null);
});

// ---------------------------------------------------------------------------
// CI / Kiorly / thermal / power / CPU telemetry guards
// ---------------------------------------------------------------------------

test('CI running or pending blocks Device B with defer_ci_priority and preempts active work', () => {
  const first = call({ requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  assert.equal(first.slotsUsed, 4);

  for (const ci of [{ running: 1, pending: 0 }, { running: 0, pending: 1 }, { running: 2, pending: 3 }]) {
    const report = call({
      device: deviceB({ ci }),
      requests: reqs(['a', 'b', 'c', 'd']),
      policy: { maxSlots: 4 },
      state: first.state,
      now: NOW + 1_000,
    });
    assert.equal(report.blocked, true);
    assert.equal(report.slotsAllowed, 0);
    assert.equal(report.slotsUsed, 0);
    assert.equal(report.blocker.reasonCode, RC.DEFER_CI);
    assert.equal(report.blocker.recommendation, 'retry_when_ci_idle');
    assert.equal(report.counts.preempted, 4);
    assert.equal(report.counts.continued, 0);
    assert.equal(report.counts.admitted, 0);
    for (const d of report.decisions) {
      assert.equal(d.outcome, 'preempt');
      assert.equal(d.reasonCode, RC.DEFER_CI);
      assert.equal(d.recommendation, 'drain_cooperatively_release_slot');
    }
    assert.equal(report.state.active.length, 0);
    assert.ok(report.blocker.detail.startsWith('ci_running='));
  }
});

test('CI pending defers queued requests with zero slots and never admits', () => {
  const report = call({ device: deviceB({ ci: { running: 0, pending: 1 } }), requests: reqs(['a', 'b', 'c']) });
  assert.equal(report.slotsAllowed, 0);
  assert.equal(report.slotsUsed, 0);
  assert.equal(report.counts.admitted, 0);
  assert.ok(report.decisions.every((d) => d.outcome === 'defer' && d.reasonCode === RC.DEFER_CI));
});

test('CI idle restores capacity; CI missing or malformed fails closed as unknown telemetry', () => {
  const idle = call({ device: deviceB({ ci: { running: 0, pending: 0 } }), requests: reqs(['a', 'b']) });
  assert.equal(idle.blocked, false);
  assert.equal(idle.slotsAllowed, 2);

  const missing = deviceB();
  delete missing.ci;
  const r1 = call({ device: missing, requests: reqs(['a']) });
  assert.equal(r1.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.ok(r1.blocker.detail.includes('ci'));
  assert.equal(r1.slotsAllowed, 0);

  const negative = call({ device: deviceB({ ci: { running: -1, pending: 0 } }), requests: reqs(['a']) });
  assert.equal(negative.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  const badType = call({ device: deviceB({ ci: { running: 0, pending: '0' } }), requests: reqs(['a']) });
  assert.equal(badType.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
});

test('CI priority wins over memory pressure in blocker precedence', () => {
  const report = call({
    device: deviceB({ availableMemoryBytes: FLOOR_B - 1, ci: { running: 1, pending: 0 } }),
    requests: reqs(['a']),
  });
  assert.equal(report.blocker.reasonCode, RC.DEFER_CI);
});

test('Device A is capped at one slot and still admits one when Kiorly is at normal priority', () => {
  const report = call({ device: deviceA(), requests: reqs(['a', 'b', 'c']), policy: { maxSlots: 4 } });
  assert.equal(report.blocked, false);
  assert.equal(report.slotsAllowed, 1);
  assert.equal(report.slotsUsed, 1);
  assert.equal(report.counts.admitted, 1);
  assert.equal(report.limits.dedicatedToVanthor, false);
  assert.equal(report.memory.memoryFloorBytes, FLOOR_A);
});

test('Device A high-priority Kiorly defers all work and preempts active work', () => {
  const first = call({ device: deviceA(), requests: reqs(['a']), policy: { maxSlots: 1 } });
  assert.equal(first.slotsUsed, 1);
  const report = call({
    device: deviceA({ kiorly: { active: false, priority: 'high', loadPerCore: null } }),
    requests: reqs(['a']),
    policy: { maxSlots: 1 },
    state: first.state,
    now: NOW + 1_000,
  });
  assert.equal(report.slotsAllowed, 0);
  assert.equal(report.blocker.reasonCode, RC.DEFER_KIORLY);
  assert.equal(report.blocker.detail, 'kiorly_priority_high');
  assert.equal(report.decisions[0].outcome, 'preempt');
  assert.equal(report.decisions[0].reasonCode, RC.DEFER_KIORLY);
});

test('Device A active Kiorly and high Kiorly load both defer', () => {
  const active = call({ device: deviceA({ kiorly: { active: true, priority: 'normal', loadPerCore: null } }), requests: reqs(['a']) });
  assert.equal(active.blocker.reasonCode, RC.DEFER_KIORLY);
  assert.equal(active.blocker.detail, 'kiorly_active');

  const loaded = call({ device: deviceA({ kiorly: { active: false, priority: 'normal', loadPerCore: 0.8 } }), requests: reqs(['a']) });
  assert.equal(loaded.blocker.reasonCode, RC.DEFER_KIORLY);
  assert.equal(loaded.blocker.detail, 'kiorly_load_high');
});

test('Device A missing Kiorly telemetry fails closed', () => {
  const d = deviceA();
  delete d.kiorly;
  const report = call({ device: d, requests: reqs(['a']) });
  assert.equal(report.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.ok(report.blocker.detail.includes('kiorly'));
  assert.equal(report.slotsAllowed, 0);
});

test('Device A has a 2 GiB floor while Device B keeps the 4 GiB floor for identical memory', () => {
  const available = FLOOR_A + WEIGHTS + PER_SLOT_DEFAULT;
  const a = call({ device: deviceA({ availableMemoryBytes: available }), requests: reqs(['a']), policy: { maxSlots: 2 } });
  assert.equal(a.blocked, false);
  assert.equal(a.slotsAllowed, 1);
  assert.equal(a.memory.memoryFloorBytes, FLOOR_A);
  assert.equal(a.memory.headroomBytes, FLOOR_A);

  const b = call({ device: deviceB({ availableMemoryBytes: available }), requests: reqs(['a']), policy: { maxSlots: 2 } });
  assert.equal(b.blocked, true);
  assert.equal(b.slotsAllowed, 0);
  assert.equal(b.blocker.reasonCode, RC.DEFER_MEMORY);
  assert.equal(b.memory.memoryFloorBytes, FLOOR_B);
});

test('thermal: nominal/fair are allowed, serious/critical fail closed, unknown/missing fail closed', () => {
  for (const state of ['nominal', 'fair']) {
    const report = call({ device: deviceB({ thermal: state }), requests: reqs(['a', 'b']) });
    assert.equal(report.blocked, false, state);
    assert.equal(report.slotsAllowed, 2, state);
  }
  for (const state of ['serious', 'critical']) {
    const report = call({ device: deviceB({ thermal: state }), requests: reqs(['a']) });
    assert.equal(report.blocker.reasonCode, RC.DEFER_THERMAL, state);
    assert.equal(report.slotsAllowed, 0, state);
    assert.equal(report.decisions[0].reasonCode, RC.DEFER_THERMAL, state);
  }
  const unknown = call({ device: deviceB({ thermal: 'unknown' }), requests: reqs(['a']) });
  assert.equal(unknown.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.ok(unknown.blocker.detail.includes('thermal'));

  const missing = deviceB();
  delete missing.thermal;
  assert.equal(call({ device: missing, requests: reqs(['a']) }).blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
});

test('power: AC is required by default, battery is defer_power, unknown power fails closed', () => {
  const onAc = call({ device: deviceB({ power: 'ac' }), requests: reqs(['a', 'b']) });
  assert.equal(onAc.blocked, false);

  const battery = call({ device: deviceB({ power: { onAc: false, batteryPercent: 80 } }), requests: reqs(['a']) });
  assert.equal(battery.blocker.reasonCode, RC.DEFER_POWER);
  assert.equal(battery.blocker.detail, 'on_battery_not_allowed');
  assert.equal(battery.slotsAllowed, 0);

  const unknown = call({ device: deviceB({ power: { onAc: null } }), requests: reqs(['a']) });
  assert.equal(unknown.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.ok(unknown.blocker.detail.includes('powerSource'));

  const missing = deviceB();
  delete missing.power;
  assert.equal(call({ device: missing, requests: reqs(['a']) }).blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
});

test('allowOnBattery=true still enforces the battery percentage threshold', () => {
  const ok = call({
    device: deviceB({ power: { onAc: false, batteryPercent: 50 } }),
    requests: reqs(['a', 'b']),
    policy: { allowOnBattery: true },
  });
  assert.equal(ok.blocked, false);
  assert.equal(ok.slotsAllowed, 2);

  const low = call({
    device: deviceB({ power: { onAc: false, batteryPercent: 10 } }),
    requests: reqs(['a']),
    policy: { allowOnBattery: true },
  });
  assert.equal(low.blocker.reasonCode, RC.DEFER_POWER);
  assert.equal(low.blocker.detail, 'battery_below_25pct');

  const noPercent = call({
    device: deviceB({ power: { onAc: false } }),
    requests: reqs(['a']),
    policy: { allowOnBattery: true },
  });
  assert.equal(noPercent.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.ok(noPercent.blocker.detail.includes('batteryPercent'));
});

test('missing required telemetry fields fail closed individually with defer_unknown_telemetry', () => {
  const cases = [
    ['architecture', 'architecture'],
    ['totalMemoryBytes', 'totalMemoryBytes'],
    ['availableMemoryBytes', 'availableMemoryBytes'],
    ['cpuCount', 'cpuCount'],
    ['loadAverage1m', 'loadAverage1m'],
    ['thermal', 'thermal'],
    ['power', 'powerSource'],
    ['ci', 'ci'],
  ];
  for (const [field, token] of cases) {
    const d = deviceB();
    delete d[field];
    const report = call({ device: d, requests: reqs(['a']) });
    assert.equal(report.blocked, true, field);
    assert.equal(report.slotsAllowed, 0, field);
    assert.equal(report.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY, field);
    assert.ok(report.blocker.detail.startsWith('missing_telemetry:'), field);
    assert.ok(report.blocker.detail.includes(token), `${field} -> ${report.blocker.detail}`);
    assert.equal(report.telemetry.unknown.includes(token), true, field);
  }
});

test('architecture mismatch fails closed as incompatible; alias x86_64 is accepted on Device B', () => {
  const mismatch = call({ device: deviceB({ architecture: 'arm64' }), requests: reqs(['a']) });
  assert.equal(mismatch.blocker.reasonCode, RC.DEFER_INCOMPATIBLE);
  assert.equal(mismatch.blocker.detail, 'architecture_mismatch:arm64');
  assert.equal(mismatch.slotsAllowed, 0);

  const alias = call({ device: deviceB({ architecture: 'x86_64' }), requests: reqs(['a', 'b']) });
  assert.equal(alias.blocked, false);
  assert.equal(alias.telemetry.architecture, 'x64');

  const unknown = call({ device: deviceB({ architecture: 'mips' }), requests: reqs(['a']) });
  assert.equal(unknown.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.ok(unknown.blocker.detail.includes('architecture'));
});

test('telemetry staleness and future timestamps fail closed when observedAt is supplied', () => {
  const stale = call({ device: deviceB({ observedAt: NOW - 120_001 }), requests: reqs(['a']) });
  assert.equal(stale.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.equal(stale.blocker.detail, 'telemetry_stale');
  assert.equal(stale.telemetry.stale, true);

  const future = call({ device: deviceB({ observedAt: NOW + 5_001 }), requests: reqs(['a']) });
  assert.equal(future.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.equal(future.blocker.detail, 'telemetry_from_future');

  const bad = call({ device: deviceB({ observedAt: 'now' }), requests: reqs(['a']) });
  assert.equal(bad.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.equal(bad.blocker.detail, 'telemetry_observedAt_invalid');

  const fresh = call({ device: deviceB({ observedAt: NOW - 1_000 }), requests: reqs(['a']) });
  assert.equal(fresh.blocked, false);

  const omitted = deviceB();
  delete omitted.observedAt;
  const noStamp = call({ device: omitted, requests: reqs(['a', 'b']) });
  assert.equal(noStamp.blocked, false);
});

test('unknown device profile, missing device and missing device id fail closed', () => {
  const unknown = call({
    device: deviceB({ id: 'device-z' }),
    requests: reqs(['a']),
  });
  assert.equal(unknown.blocker.reasonCode, RC.DEFER_DEVICE_NOT_ELIGIBLE);
  assert.ok(unknown.blocker.detail.includes('unknown_device_profile'));
  assert.equal(unknown.slotsAllowed, 0);

  const noDevice = call({ device: undefined, requests: reqs(['a']) });
  assert.equal(noDevice.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.equal(noDevice.blocker.detail, 'missing_telemetry:device');

  const noId = call({ device: deviceB({ id: '' }), requests: reqs(['a']) });
  assert.equal(noId.blocker.reasonCode, RC.DEFER_UNKNOWN_TELEMETRY);
  assert.equal(noId.blocker.detail, 'missing_telemetry:device.id');
});

test('CPU load per core at or above the threshold defers; just below it admits', () => {
  const hot = call({ device: deviceB({ loadAverage1m: 12 }), requests: reqs(['a']) });
  assert.equal(hot.blocker.reasonCode, RC.DEFER_CAPACITY);
  assert.equal(hot.blocker.detail, 'cpu_load_per_core');
  assert.equal(hot.slotsAllowed, 0);

  const edge = call({ device: deviceB({ loadAverage1m: 12 * 1.0 }), requests: reqs(['a']) });
  assert.equal(edge.blocker.reasonCode, RC.DEFER_CAPACITY);

  const busyButBelow = call({ device: deviceB({ loadAverage1m: 11.9 }), requests: reqs(['a', 'b']) });
  assert.equal(busyButBelow.blocked, false);
  assert.equal(busyButBelow.slotsAllowed, 2);

  const thresholdOverride = call({ device: deviceB({ loadAverage1m: 2.4 }), requests: reqs(['a']), policy: { cpuLoadPerCoreDefer: 0.1 } });
  assert.equal(thresholdOverride.blocker.reasonCode, RC.DEFER_CAPACITY);
});

// ---------------------------------------------------------------------------
// Model quality / task class / quality tier
// ---------------------------------------------------------------------------

test('unknown model qualification fails closed with defer_model_quality', () => {
  const missing = qwen();
  delete missing.qualifiedTaskClasses;
  const r1 = call({ model: missing, requests: reqs(['a']) });
  assert.equal(r1.blocked, true);
  assert.equal(r1.blocker.reasonCode, RC.DEFER_MODEL_QUALITY);
  assert.equal(r1.blocker.detail, 'model_qualification_unknown');
  assert.equal(r1.slotsAllowed, 0);
  assert.equal(r1.decisions[0].reasonCode, RC.DEFER_MODEL_QUALITY);

  const invalid = call({ model: qwen({ qualifiedTaskClasses: 'repo_summary' }), requests: reqs(['a']) });
  assert.equal(invalid.blocker.reasonCode, RC.DEFER_MODEL_QUALITY);
  assert.equal(invalid.slotsAllowed, 0);
});

test('qwen2.5:0.5b registry qualification admits only repo_summary and docs_prep', () => {
  const model = qwen({
    qualifiedTaskClasses: [...DEVICE_B_QWEN_0_5B_QUALIFICATION.qualifiedTaskClasses],
    qualifiedQualityTiers: [...DEVICE_B_QWEN_0_5B_QUALIFICATION.qualifiedQualityTiers],
  });
  const allowed = call({
    model,
    requests: [req('summary', { taskClass: 'repo_summary' }), req('docs', { taskClass: 'docs_prep' })],
  });
  assert.equal(allowed.counts.admitted, 2);
  assert.ok(allowed.decisions.every((d) => d.outcome === 'admit' && d.reasonCode === RC.ADMIT));

  const denied = call({
    model,
    requests: [
      req('codegen', { taskClass: 'codegen', priority: 500 }),
      req('extract', { taskClass: 'structured_extraction', priority: 400 }),
      req('tools', { taskClass: 'tool_driving', priority: 300 }),
      req('review', { taskClass: 'review_prep', priority: 200 }),
    ],
  });
  assert.equal(denied.blocked, false);
  assert.equal(denied.slotsAllowed, 2);
  assert.equal(denied.slotsUsed, 0);
  assert.equal(denied.counts.deferred, 4);
  for (const d of denied.decisions) {
    assert.equal(d.outcome, 'defer');
    assert.equal(d.reasonCode, RC.DEFER_MODEL_QUALITY);
    assert.equal(d.detail, 'task_class_not_qualified');
    assert.equal(d.recommendation, 'requires_stronger_model');
  }
});

test('quality-denied requests do not consume a slot that an allowed helper can use', () => {
  const report = call({
    policy: { maxSlots: 1 },
    requests: [
      req('complex', { taskClass: 'codegen', priority: 10_000 }),
      req('helper', { taskClass: 'repo_summary', priority: 1 }),
    ],
  });
  const byId = decisionsById(report);
  assert.equal(byId.get('helper').outcome, 'admit');
  assert.equal(byId.get('complex').outcome, 'defer');
  assert.equal(byId.get('complex').reasonCode, RC.DEFER_MODEL_QUALITY);
  assert.equal(report.slotsUsed, 1);
  assert.deepEqual(report.admissionOrder, ['helper']);
});

test('an empty qualifiedTaskClasses list is a known qualification that denies every class', () => {
  const report = call({ model: qwen({ qualifiedTaskClasses: [] }), requests: reqs(['a', 'b']) });
  assert.equal(report.blocked, false);
  assert.equal(report.slotsAllowed, 2);
  assert.equal(report.slotsUsed, 0);
  assert.ok(report.decisions.every((d) => d.outcome === 'defer' && d.detail === 'task_class_not_qualified'));
});

test('unknown taskClass is rejected with defer_model_quality / unknown_task_class', () => {
  const report = call({ requests: [req('a', { taskClass: 'quantum_optimizer' })] });
  assert.equal(report.decisions[0].outcome, 'defer');
  assert.equal(report.decisions[0].reasonCode, RC.DEFER_MODEL_QUALITY);
  assert.equal(report.decisions[0].detail, 'unknown_task_class');
  assert.equal(report.decisions[0].recommendation, 'requires_stronger_model');
});

test('optional qualityTier must be qualified by the model or it is deferred', () => {
  const low = call({ requests: [req('a', { qualityTier: 'low' })], policy: { maxSlots: 1 } });
  assert.equal(low.decisions[0].outcome, 'admit');

  const high = call({ requests: [req('a', { qualityTier: 'high' })], policy: { maxSlots: 1 } });
  assert.equal(high.decisions[0].outcome, 'defer');
  assert.equal(high.decisions[0].reasonCode, RC.DEFER_MODEL_QUALITY);
  assert.equal(high.decisions[0].detail, 'quality_tier_not_qualified');

  const bogus = call({ requests: [req('a', { qualityTier: 'ultra' })] });
  assert.equal(bogus.decisions[0].detail, 'unknown_quality_tier');

  const noTiers = qwen();
  delete noTiers.qualifiedQualityTiers;
  const unverified = call({ model: noTiers, requests: [req('a', { qualityTier: 'low' })] });
  assert.equal(unverified.decisions[0].outcome, 'defer');
  assert.equal(unverified.decisions[0].detail, 'quality_tier_unverified');

  const noTierField = call({ model: noTiers, requests: [req('a')], policy: { maxSlots: 1 } });
  assert.equal(noTierField.decisions[0].outcome, 'admit');
});

test('an active request whose task class is no longer qualified is preempted with defer_model_quality', () => {
  const first = call({ requests: [req('a', { taskClass: 'repo_summary' })], policy: { maxSlots: 1 } });
  assert.equal(first.slotsUsed, 1);
  const second = call({
    model: qwen({ qualifiedTaskClasses: [] }),
    requests: [req('a', { taskClass: 'repo_summary' })],
    policy: { maxSlots: 1 },
    state: first.state,
    now: NOW + 1_000,
  });
  assert.equal(second.slotsUsed, 0);
  assert.equal(second.decisions[0].outcome, 'preempt');
  assert.equal(second.decisions[0].reasonCode, RC.DEFER_MODEL_QUALITY);
  assert.equal(second.decisions[0].detail, 'task_class_not_qualified');
  assert.equal(second.decisions[0].recommendation, 'drain_cooperatively_release_slot');
});

// ---------------------------------------------------------------------------
// Priority, deterministic aging, tie-breaks and queue backpressure
// ---------------------------------------------------------------------------

test('higher priority is admitted first and queueRank reflects the ranked queue', () => {
  const report = call({
    policy: { maxSlots: 1 },
    requests: [
      req('low', { priority: 100 }),
      req('high', { priority: 300 }),
      req('mid', { priority: 200 }),
    ],
  });
  const byId = decisionsById(report);
  assert.equal(byId.get('high').outcome, 'admit');
  assert.equal(byId.get('high').queueRank, 1);
  assert.equal(byId.get('mid').outcome, 'defer');
  assert.equal(byId.get('mid').queueRank, 2);
  assert.equal(byId.get('mid').waitPosition, 1);
  assert.equal(byId.get('low').queueRank, 3);
  assert.equal(byId.get('low').waitPosition, 2);
  assert.deepEqual(report.admissionOrder, ['high']);
  assert.equal(report.queue.waiting, 2);
  assert.equal(report.queue.saturated, false);
});

test('deterministic aging lets an older low-priority request overtake a fresher higher-priority one', () => {
  const report = call({
    policy: { maxSlots: 1 },
    requests: [
      req('old', { priority: 100, queuedAt: NOW - 5 * 60_000 }),
      req('fresh', { priority: 140, queuedAt: NOW }),
    ],
  });
  const byId = decisionsById(report);
  assert.equal(byId.get('old').outcome, 'admit');
  assert.equal(byId.get('old').waitedMs, 300_000);
  assert.equal(byId.get('old').agingBoost, 50);
  assert.equal(byId.get('old').effectivePriority, 150);
  assert.equal(byId.get('old').starved, true);
  assert.equal(byId.get('fresh').effectivePriority, 140);
  assert.equal(byId.get('fresh').starved, false);
  assert.deepEqual(report.admissionOrder, ['old']);
});

test('aging boost is capped at maxAgingBoost', () => {
  const report = call({
    policy: { maxSlots: 1 },
    requests: [req('ancient', { priority: 100, queuedAt: NOW - 10 * 3_600_000 })],
  });
  const d = report.decisions[0];
  assert.equal(d.agingBoost, 100);
  assert.equal(d.effectivePriority, 200);
  assert.equal(d.starved, true);
  assert.equal(d.outcome, 'admit');
});

test('tie-breaks are deterministic: earlier queuedAt first, then request id', () => {
  const byTime = decisionsById(call({
    policy: { maxSlots: 1 },
    requests: [
      req('later', { priority: 200, queuedAt: NOW - 1_000 }),
      req('earlier', { priority: 200, queuedAt: NOW - 5_000 }),
    ],
  }));
  assert.equal(byTime.get('earlier').outcome, 'admit');
  assert.equal(byTime.get('later').outcome, 'defer');

  const byId = decisionsById(call({
    policy: { maxSlots: 1 },
    requests: [
      req('b', { priority: 200, queuedAt: NOW - 1_000 }),
      req('a', { priority: 200, queuedAt: NOW - 1_000 }),
    ],
  }));
  assert.equal(byId.get('a').outcome, 'admit');
  assert.equal(byId.get('b').outcome, 'defer');
});

test('queue depth backpressure marks requests beyond maxQueueDepth as defer_backpressure', () => {
  const report = call({
    policy: { maxSlots: 1, maxQueueDepth: 2 },
    requests: [
      req('r1', { priority: 5 }),
      req('r2', { priority: 4 }),
      req('r3', { priority: 3 }),
      req('r4', { priority: 2 }),
      req('r5', { priority: 1 }),
    ],
  });
  const byId = decisionsById(report);
  assert.equal(byId.get('r1').outcome, 'admit');
  for (const id of ['r2', 'r3']) {
    assert.equal(byId.get(id).outcome, 'defer');
    assert.equal(byId.get(id).reasonCode, RC.DEFER_CAPACITY);
    assert.equal(byId.get(id).detail, 'slots_busy_at_cap');
  }
  for (const id of ['r4', 'r5']) {
    assert.equal(byId.get(id).outcome, 'defer');
    assert.equal(byId.get(id).reasonCode, RC.DEFER_BACKPRESSURE);
    assert.equal(byId.get(id).detail, 'queue_depth_exceeded');
    assert.equal(byId.get(id).recommendation, 'retry_later');
  }
  assert.equal(byId.get('r4').waitPosition, 3);
  assert.equal(byId.get('r5').waitPosition, 4);
  assert.equal(report.queue.waiting, 4);
  assert.equal(report.queue.acceptedWaiting, 2);
  assert.equal(report.queue.maxQueueDepth, 2);
  assert.equal(report.queue.saturated, true);
  assert.equal(report.queue.backpressureRejected, 2);
  assert.equal(report.queue.oldestWaitMs, 1_000);
  assert.equal(report.counts.deferred, 4);
});

test('maxQueueDepth 0 backpressures every capacity-waiting request', () => {
  const report = call({
    policy: { maxSlots: 1, maxQueueDepth: 0 },
    requests: [req('a', { priority: 2 }), req('b', { priority: 1 })],
  });
  const byId = decisionsById(report);
  assert.equal(byId.get('a').outcome, 'admit');
  assert.equal(byId.get('b').reasonCode, RC.DEFER_BACKPRESSURE);
  assert.equal(report.queue.acceptedWaiting, 0);
  assert.equal(report.queue.saturated, true);
  assert.equal(report.queue.backpressureRejected, 1);
});

test('backpressure counts only slot-waiting requests, not quality or invalid rejections', () => {
  const report = call({
    policy: { maxSlots: 1, maxQueueDepth: 1 },
    requests: [
      req('ok', { priority: 5 }),
      req('wait', { priority: 4 }),
      req('code', { taskClass: 'codegen', priority: 3 }),
      req('bad', { priority: 2, queuedAt: 'later' }),
    ],
  });
  const byId = decisionsById(report);
  assert.equal(byId.get('ok').outcome, 'admit');
  assert.equal(byId.get('wait').reasonCode, RC.DEFER_CAPACITY);
  assert.equal(byId.get('code').reasonCode, RC.DEFER_MODEL_QUALITY);
  assert.equal(byId.get('bad').reasonCode, RC.DEFER_INVALID_REQUEST);
  assert.equal(report.queue.waiting, 1);
  assert.equal(report.queue.backpressureRejected, 0);
  assert.equal(report.queue.saturated, true);
});

test('invalid request fields are rejected deterministically without blocking valid work', () => {
  const report = call({
    requests: [
      req('ok'),
      { id: '', taskClass: 'repo_summary' }, // no id -> ignored
      req('ok', { priority: 999 }), // duplicate -> ignored
      req('badprio', { priority: 'high' }),
      req('badqueued', { queuedAt: 'yesterday' }),
    ],
  });
  const byId = decisionsById(report);
  assert.equal(report.counts.ignoredRequests, 2);
  assert.equal(report.counts.considered, 3);
  assert.equal(byId.get('ok').outcome, 'admit');
  assert.equal(byId.get('badprio').reasonCode, RC.DEFER_INVALID_REQUEST);
  assert.equal(byId.get('badprio').detail, 'priority_not_finite');
  assert.equal(byId.get('badqueued').reasonCode, RC.DEFER_INVALID_REQUEST);
  assert.equal(byId.get('badqueued').detail, 'queuedAt_not_finite');
});

// ---------------------------------------------------------------------------
// State round-trip: continue, preempt on shrink, absent active request
// ---------------------------------------------------------------------------

test('state round-trip continues active slots without re-admitting them', () => {
  const first = call({ requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  const again = call({
    requests: reqs(['a', 'b', 'c', 'd']),
    policy: { maxSlots: 4 },
    state: first.state,
    now: NOW + 1_000,
  });
  assert.equal(again.slotsAllowed, 4);
  assert.equal(again.slotsUsed, 4);
  assert.equal(again.counts.continued, 4);
  assert.equal(again.counts.admitted, 0);
  assert.equal(again.counts.preempted, 0);
  assert.equal(again.admissionOrder.length, 0);
  for (const d of again.decisions) {
    assert.equal(d.outcome, 'continue');
    assert.equal(d.reasonCode, RC.CONTINUE);
    assert.equal(d.recommendation, 'keep_running_in_shared_model_slot');
    assert.equal(first.decisions.find((x) => x.requestId === d.requestId).slot, d.slot);
  }
  assert.equal(again.state.active.length, 4);
  assert.equal(again.state.updatedAt, NOW + 1_000);
});

test('when memory shrinks, active work is preempted down to memoryFitSlots by priority', () => {
  const requests = [
    req('a', { priority: 100 }),
    req('b', { priority: 300 }),
    req('c', { priority: 200 }),
    req('d', { priority: 400 }),
  ];
  const first = call({ requests, policy: { maxSlots: 4 } });
  assert.equal(first.slotsUsed, 4);
  const low = FLOOR_B + WEIGHTS + Math.floor(2.5 * PER_SLOT_DEFAULT);
  const second = call({
    device: deviceB({ availableMemoryBytes: low }),
    requests,
    policy: { maxSlots: 4 },
    state: first.state,
    now: NOW + 1_000,
  });
  assert.equal(second.slotsAllowed, 2);
  assert.equal(second.slotsUsed, 2);
  assert.equal(second.counts.continued, 2);
  assert.equal(second.counts.preempted, 2);
  const byId = decisionsById(second);
  assert.equal(byId.get('d').outcome, 'continue');
  assert.equal(byId.get('b').outcome, 'continue');
  for (const id of ['c', 'a']) {
    assert.equal(byId.get(id).outcome, 'preempt');
    assert.equal(byId.get(id).reasonCode, RC.DEFER_MEMORY);
    assert.equal(byId.get(id).detail, 'memory_budget_reduced_slots');
    assert.equal(byId.get(id).recommendation, 'drain_cooperatively_release_slot');
  }
  assert.equal(second.queue.waiting, 0);
});

test('an active id missing from requests is recommended to yield (request_absent)', () => {
  const first = call({ requests: [req('old')], policy: { maxSlots: 1 } });
  const second = call({
    requests: [req('new')],
    policy: { maxSlots: 1 },
    state: first.state,
    now: NOW + 1_000,
  });
  const byId = decisionsById(second);
  assert.equal(byId.get('old').outcome, 'preempt');
  assert.equal(byId.get('old').reasonCode, RC.DEFER_INVALID_REQUEST);
  assert.equal(byId.get('old').detail, 'request_absent');
  assert.equal(byId.get('new').outcome, 'admit');
  assert.equal(second.slotsUsed, 1);
  assert.equal(second.counts.preempted, 1);
});

test('slots reduced by a lower cap preempt excess active work with defer_capacity', () => {
  const first = call({ requests: reqs(['a', 'b', 'c']), policy: { maxSlots: 3 } });
  assert.equal(first.slotsUsed, 3);
  const second = call({
    requests: reqs(['a', 'b', 'c']),
    policy: { maxSlots: 1 },
    state: first.state,
    now: NOW + 1_000,
  });
  assert.equal(second.slotsAllowed, 1);
  assert.equal(second.slotsUsed, 1);
  assert.equal(second.counts.preempted, 2);
  for (const d of second.decisions.filter((x) => x.outcome === 'preempt')) {
    assert.equal(d.reasonCode, RC.DEFER_CAPACITY);
    assert.equal(d.detail, 'slots_reduced_by_cap');
  }
});

test('active requests keep their slots where possible when slots shrink', () => {
  const first = call({ requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  const byId = decisionsById(first);
  // slot 0 goes to highest priority (d=400? priorities are all 100 -> slot by id 'd'? deterministic admission order is a,b,c,d).
  const cont = call({
    requests: reqs(['a', 'b', 'c', 'd']),
    policy: { maxSlots: 2 },
    state: first.state,
    now: NOW + 1_000,
  });
  assert.equal(cont.slotsAllowed, 2);
  assert.equal(cont.slotsUsed, 2);
  const contById = decisionsById(cont);
  const continued = cont.decisions.filter((d) => d.outcome === 'continue');
  assert.equal(continued.length, 2);
  for (const d of continued) {
    assert.ok(Number.isInteger(d.slot) && d.slot >= 0 && d.slot < 2);
  }
  assert.ok([...contById.values()].every((d) => d.outcome === 'continue' || d.outcome === 'preempt'));
  assert.equal(first.slotsUsed, 4);
  assert.equal(byId.get('a').outcome, 'admit');
});

// ---------------------------------------------------------------------------
// Determinism, immutability, frozen output, side-effect boundaries
// ---------------------------------------------------------------------------

test('same input produces the same report and request order does not matter', () => {
  const requests = [
    req('z', { priority: 10 }),
    req('y', { priority: 300 }),
    req('x', { priority: 200, queuedAt: NOW - 4 * 60_000 }),
    req('w', { priority: 200, queuedAt: NOW - 1_000 }),
  ];
  const a = call({ requests, policy: { maxSlots: 2 } });
  const b = call({ requests, policy: { maxSlots: 2 } });
  assert.deepEqual(a, b);
  const c = call({ requests: [...requests].reverse(), policy: { maxSlots: 2 } });
  assert.equal(JSON.stringify(a), JSON.stringify(c));
});

test('state.active order does not matter on the next tick', () => {
  const first = call({ requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  const normal = call({
    requests: reqs(['a', 'b', 'c', 'd']),
    policy: { maxSlots: 4 },
    state: first.state,
    now: NOW + 1_000,
  });
  const reversedState = { ...first.state, active: [...first.state.active].reverse() };
  const reversed = call({
    requests: reqs(['d', 'c', 'b', 'a']),
    policy: { maxSlots: 4 },
    state: reversedState,
    now: NOW + 1_000,
  });
  assert.equal(JSON.stringify(normal), JSON.stringify(reversed));
});

test('inputs and previous state are not mutated', () => {
  const device = deviceB();
  const model = qwen();
  const requests = [req('a'), req('b', { priority: 300 }), req('c', { taskClass: 'codegen' })];
  const policy = { maxSlots: 2, devicePolicies: { 'device-b': { maxSlots: 3 } } };
  const first = call({ device, model, requests, policy });
  const state = structuredClone(first.state);
  const snapshot = structuredClone({ device, model, requests, policy, state });
  call({ device, model, requests, policy, state, now: NOW + 1_000 });
  assert.deepEqual({ device, model, requests, policy, state }, snapshot);
});

test('the returned report, state and nested structures are deeply frozen', () => {
  const report = call({ requests: reqs(['a', 'b', 'c', 'd']), policy: { maxSlots: 4 } });
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.decisions), true);
  assert.equal(Object.isFrozen(report.decisions[0]), true);
  assert.equal(Object.isFrozen(report.state), true);
  assert.equal(Object.isFrozen(report.state.active), true);
  assert.equal(Object.isFrozen(report.state.active[0]), true);
  assert.equal(Object.isFrozen(report.state.seen), true);
  assert.equal(Object.isFrozen(report.memory), true);
  assert.equal(Object.isFrozen(report.limits), true);
  assert.equal(Object.isFrozen(report.telemetry.measured), true);
  assert.equal(Object.isFrozen(report.decisions[0].queueRank === null ? report.admissionOrder : report.admissionOrder), true);
  assert.equal(Object.isFrozen(LOCAL_MODEL_CONCURRENCY_POLICY), true);
  assert.equal(Object.isFrozen(LOCAL_MODEL_CONCURRENCY_POLICY.devicePolicies), true);
  assert.equal(Object.isFrozen(LOCAL_MODEL_CONCURRENCY_POLICY.devicePolicies['device-b']), true);
  const resolved = resolveLocalModelConcurrencyPolicy({ maxSlots: 3 });
  assert.equal(Object.isFrozen(resolved), true);
  assert.equal(Object.isFrozen(resolved.devicePolicies['device-b'].requiredArchitectures), true);
  assert.equal(resolved.maxSlots, 3);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.maxSlots, 2);
  assert.throws(() => { resolved.maxSlots = 9; }, TypeError);
});

test('side-effect boundaries and no speedup/DSH-subagent/cloud claims are explicit', () => {
  const report = call({ requests: reqs(['a', 'b']), policy: { maxSlots: 2 } });
  assert.equal(report.sideEffects, false);
  assert.equal(report.advisoryOnly, true);
  assert.deepEqual(report.boundaries, {
    spawnsWorkers: false,
    spawnsSubagents: false,
    usesCloud: false,
    killsOrSignalsWorkers: false,
    loadsOrUnloadsModels: false,
    readsClockOrRandomness: false,
    startsTimers: false,
    performsActions: false,
  });
  assert.deepEqual(report.claims, {
    measuredSpeedup: null,
    concurrencySpeedupAssumed: false,
    speedupClaim: 'not_asserted',
  });
  assert.equal('speedup' in report, false);
  assert.equal('speedup' in report.memory, false);
  assert.equal(report.decisions.some((d) => d.recommendation === 'requires_stronger_model' && d.outcome === 'admit'), false);
});

test('invalid clock/input/policy throw typed policy errors rather than running', () => {
  assert.throws(() => planLocalModelConcurrency(null), (err) => err instanceof LocalModelConcurrencyPolicyError && err.code === 'invalid_input');
  assert.throws(() => planLocalModelConcurrency({}), (err) => err.code === 'invalid_clock');
  assert.throws(() => planLocalModelConcurrency({ now: 'now' }), (err) => err.code === 'invalid_clock');
  assert.throws(() => planLocalModelConcurrency({ now: Number.NaN }), (err) => err.code === 'invalid_clock');

  for (const policy of [
    { maxSlots: -1 },
    { maxSlots: 1.5 },
    { hardMaxSlots: '4' },
    { memoryFloorBytes: -1 },
    { agingIntervalMs: 0 },
    { allowOnBattery: 'yes' },
    { devicePolicies: [] },
    { devicePolicies: { 'device-b': { maxSlots: 999 } } },
    { devicePolicies: { 'device-b': { requiredArchitectures: ['mips'] } } },
    'not-an-object',
  ]) {
    assert.throws(
      () => planLocalModelConcurrency({ now: NOW, policy }),
      (err) => err instanceof LocalModelConcurrencyPolicyError && err.code === 'invalid_policy',
      JSON.stringify(policy),
    );
  }
});

// ---------------------------------------------------------------------------
// Generic future devices + policy floors/caps
// ---------------------------------------------------------------------------

test('a declared future device profile can opt into sharing when dedicated to Vanthor', () => {
  const deviceC = {
    id: 'device-c',
    architecture: 'arm64',
    totalMemoryBytes: 32 * GIB,
    availableMemoryBytes: 16 * GIB,
    cpuCount: 8,
    loadAverage1m: 1,
    thermal: 'nominal',
    power: { onAc: true },
    observedAt: NOW - 1_000,
  };
  const model = qwen({ measuredParallelism: { maxConcurrent: 3, testedLevels: [1, 2, 3] } });
  const report = call({
    device: deviceC,
    model,
    requests: reqs(['a', 'b', 'c', 'd']),
    policy: {
      maxSlots: 3,
      memoryFloorBytes: 1 * GIB,
      devicePolicies: {
        'device-c': {
          maxSlots: 3,
          hardMaxSlots: 3,
          memoryFloorBytes: 1 * GIB,
          requiredArchitectures: ['arm64'],
          requiresCiTelemetry: false,
          requiresKiorlyTelemetry: false,
          dedicatedToVanthor: true,
          evidenceMaxSlots: 3,
        },
      },
    },
  });
  assert.equal(report.blocked, false);
  assert.equal(report.slotsAllowed, 3);
  assert.equal(report.counts.admitted, 3);
  assert.equal(report.memory.memoryFloorBytes, 1 * GIB);
});

test('a future device profile that is not dedicated to Vanthor is capped at one slot', () => {
  const deviceC = {
    id: 'device-c',
    architecture: 'arm64',
    totalMemoryBytes: 32 * GIB,
    availableMemoryBytes: 16 * GIB,
    cpuCount: 8,
    loadAverage1m: 1,
    thermal: 'nominal',
    power: { onAc: true },
  };
  const report = call({
    device: deviceC,
    model: qwen({ measuredParallelism: { maxConcurrent: 4 } }),
    requests: reqs(['a', 'b']),
    policy: {
      maxSlots: 4,
      devicePolicies: {
        'device-c': {
          maxSlots: 4,
          requiredArchitectures: ['arm64'],
          requiresCiTelemetry: false,
          requiresKiorlyTelemetry: false,
          dedicatedToVanthor: false,
        },
      },
    },
  });
  assert.equal(report.slotsAllowed, 1);
  assert.equal(report.limits.dedicatedToVanthor, false);
});

test('without a device profile a new device id is ineligible (B/A only by default)', () => {
  const report = call({ device: deviceB({ id: 'device-new' }), requests: reqs(['a']) });
  assert.equal(report.blocker.reasonCode, RC.DEFER_DEVICE_NOT_ELIGIBLE);
  assert.equal(report.slotsAllowed, 0);
});

test('policy.maxSlots is configurable per call; defaults stay untouched', () => {
  const two = call({ requests: reqs(['a', 'b', 'c']), policy: { maxSlots: 2 } });
  const one = call({ requests: reqs(['a', 'b', 'c']), policy: { maxSlots: 1 } });
  assert.equal(two.slotsAllowed, 2);
  assert.equal(one.slotsAllowed, 1);
  assert.equal(LOCAL_MODEL_CONCURRENCY_POLICY.maxSlots, 2);
  assert.equal(resolveLocalModelConcurrencyPolicy().maxSlots, 2);
});

// ---------------------------------------------------------------------------
// Purity static guard
// ---------------------------------------------------------------------------

test('source is import-free, clock-free, random-free, timer-free, network-free and filesystem-free', () => {
  const source = readFileSync(new URL('../src/localModelConcurrencyPolicy.js', import.meta.url), 'utf8');
  assert.equal(/^\s*import\b/m.test(source), false, 'no import statements');
  assert.equal(/^\s*export\s+[^;]*\sfrom\s+['"]/m.test(source), false, 'no re-exports from modules');
  const forbidden = [
    'require(', 'child_process', 'node:fs', 'node:net', 'node:os', 'node:http', 'node:https',
    'fetch(', 'XMLHttpRequest', 'WebSocket', 'Date.now', 'new Date', 'Math.random',
    'setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask', 'process.', 'performance.now',
    'crypto', 'localStorage', "from 'fs'", 'from "fs"',
  ];
  for (const token of forbidden) {
    assert.equal(source.includes(token), false, `must not contain ${token}`);
  }
  assert.equal(source.includes('sideEffects: false'), true, 'report declares sideEffects: false');
  assert.equal(source.includes('advisoryOnly: true'), true, 'report declares advisoryOnly: true');
  assert.ok(source.split('\n').length > 200, 'implementation is present');
  assert.equal(typeof planLocalModelConcurrency, 'function');
  assert.equal(typeof resolveLocalModelConcurrencyPolicy, 'function');
  assert.equal(typeof estimateSharedModelMemory, 'function');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  planLocalAIAdmission,
  estimateModelMemoryRequirement,
  resolveLocalAISchedulerPolicy,
  resolveDevicePolicy,
  summarizeDeviceTelemetry,
  LocalAISchedulerError,
  LOCAL_AI_SCHEDULER_POLICY,
  LOCAL_AI_RECOMMENDED_DEVICE_POLICIES,
  LOCAL_AI_REASON_CODES,
  LOCAL_AI_WORKLOAD_CLASSES,
  LOCAL_AI_SCHEDULER_REPORT_FORMAT,
  LOCAL_AI_SCHEDULER_REPORT_VERSION,
  LOCAL_AI_SCHEDULER_STATE_VERSION,
} from '../src/localAIResourceScheduler.js';

// All timestamps, device facts and workloads below are SYNTHETIC fixtures.
// The small/medium model byte sizes mirror the Device A inventory only to keep
// the memory arithmetic realistic; no live telemetry, clock, network or file
// access happens in the planner or in these tests.
const NOW = 1_800_000_000_000;
const GIB = 1024 ** 3;
const MIN = 60_000;

const SMALL = Object.freeze({ id: 'qwen2.5:0.5b', sizeBytes: 397_821_319, contextTokens: 4096 });
const MEDIUM = Object.freeze({ id: 'qwen2.5-coder:7b', sizeBytes: 4_683_087_561, contextTokens: 4096 });

const FLEET_POLICY = Object.freeze({ devicePolicies: LOCAL_AI_RECOMMENDED_DEVICE_POLICIES });

function deviceA(overrides = {}) {
  return {
    id: 'device-a',
    name: 'Device A — MacBook Pro M5 Pro',
    architecture: 'arm64',
    runtime: { available: true, kind: 'ollama', version: '0.40.25' },
    gpu: { supported: true, backend: 'metal' },
    maxContextTokens: 32768,
    totalMemoryBytes: 64 * GIB,
    availableMemoryBytes: 40 * GIB,
    memoryPressure: 'normal',
    cpuCount: 18,
    loadAverage1m: 2,
    thermal: 'nominal',
    power: { source: 'ac' },
    battery: { percent: 100 },
    kiorly: { active: false, priority: 'normal', loadPerCore: 0.1 },
    loadedModels: [],
    observedAt: NOW,
    ...overrides,
  };
}

function deviceB(overrides = {}) {
  return {
    id: 'device-b',
    name: 'Device B — Intel CI worker',
    architecture: 'x64',
    runtime: { available: true, kind: 'ollama' },
    gpu: { supported: false },
    maxContextTokens: 8192,
    totalMemoryBytes: 16 * GIB,
    availableMemoryBytes: 12 * GIB,
    memoryPressure: 'normal',
    cpuCount: 12,
    loadAverage1m: 1.5,
    thermal: 'nominal',
    power: { source: 'ac' },
    battery: { percent: 100 },
    ci: { pending: 0, running: 0 },
    loadedModels: [],
    observedAt: NOW,
    ...overrides,
  };
}

function workload(overrides = {}) {
  return {
    id: 'w1',
    class: 'background',
    priority: 100,
    allowedDevices: ['device-a'],
    model: SMALL,
    enqueuedAt: NOW,
    ...overrides,
  };
}

function plan(devices, workloads, opts = {}) {
  return planLocalAIAdmission({
    now: opts.now === undefined ? NOW : opts.now,
    devices,
    workloads,
    policy: opts.policy === undefined ? FLEET_POLICY : opts.policy,
    state: opts.state,
  });
}

function decisionFor(report, workloadId) {
  return report.decisions.find((d) => d.workloadId === workloadId);
}

function deviceReport(report, deviceId) {
  return report.devices.find((d) => d.deviceId === deviceId);
}

const SMALL_REQUIRED = estimateModelMemoryRequirement(SMALL);
const MEDIUM_REQUIRED = estimateModelMemoryRequirement(MEDIUM);

test('default policy: one admission slot per device, 2 GiB floor, safe defaults', () => {
  assert.equal(LOCAL_AI_SCHEDULER_POLICY.maxSlotsPerDevice, 1);
  assert.equal(LOCAL_AI_SCHEDULER_POLICY.memoryFloorBytes, 2 * GIB);
  assert.equal(LOCAL_AI_SCHEDULER_POLICY.power.allowOnBattery, false);
  assert.ok(LOCAL_AI_SCHEDULER_POLICY.cooldownMs > 0);
  assert.ok(LOCAL_AI_SCHEDULER_POLICY.sustainMs > 0);
  assert.deepEqual([...LOCAL_AI_WORKLOAD_CLASSES], ['interactive', 'background', 'evaluation']);

  const resolved = resolveLocalAISchedulerPolicy(FLEET_POLICY);
  const a = resolveDevicePolicy('device-a', resolved);
  const b = resolveDevicePolicy('device-b', resolved);
  assert.equal(a.maxSlots, 1);
  assert.equal(a.memoryFloorBytes, 2 * GIB);
  assert.equal(b.maxSlots, 1);
  assert.equal(b.memoryFloorBytes, 4 * GIB);
});

test('reason codes are explicit and cover the required vocabulary', () => {
  const values = Object.values(LOCAL_AI_REASON_CODES);
  for (const required of [
    'admit_device_slot', 'defer_kiorly_priority', 'defer_ci_priority', 'defer_memory',
    'defer_thermal', 'defer_incompatible', 'defer_capacity', 'defer_unknown_telemetry',
  ]) {
    assert.ok(values.includes(required), `missing reason code ${required}`);
  }
  assert.equal(LOCAL_AI_REASON_CODES.UNLOAD_IDLE, 'unload_idle_suggested');
});

test('invalid injected clock is rejected; missing collections produce an empty plan', () => {
  assert.throws(() => planLocalAIAdmission({ devices: [], workloads: [] }),
    (err) => err instanceof LocalAISchedulerError && err.code === 'invalid_clock');
  assert.throws(() => planLocalAIAdmission({ now: Number.NaN }),
    (err) => err instanceof LocalAISchedulerError && err.code === 'invalid_clock');
  const empty = planLocalAIAdmission({ now: NOW });
  assert.deepEqual(empty.decisions, []);
  assert.deepEqual(empty.unloadSuggestions, []);
  assert.deepEqual(empty.devices, []);
  assert.equal(empty.sideEffects, false);
});

test('invalid policy overrides throw invalid_policy (configuration error, not telemetry)', () => {
  assert.throws(() => resolveLocalAISchedulerPolicy({ maxSlotsPerDevice: -1 }),
    (err) => err instanceof LocalAISchedulerError && err.code === 'invalid_policy');
  assert.throws(() => resolveLocalAISchedulerPolicy({ cooldownMs: 'soon' }),
    (err) => err instanceof LocalAISchedulerError && err.code === 'invalid_policy');
  assert.throws(() => resolveLocalAISchedulerPolicy({ defaultClass: 'urgent' }),
    (err) => err instanceof LocalAISchedulerError && err.code === 'invalid_policy');
  assert.throws(() => resolveLocalAISchedulerPolicy({ thermalBlockStates: ['warm'] }),
    (err) => err instanceof LocalAISchedulerError && err.code === 'invalid_policy');
});

test('model memory requirement includes context overhead and runtime headroom', () => {
  // weights * (1 + min(0.25, ctx/131072*0.25)) * 1.1, rounded up (mirrors assessHardwareFit)
  const expected = Math.ceil(SMALL.sizeBytes * (1 + (4096 / 131072) * 0.25) * 1.1);
  assert.equal(SMALL_REQUIRED, expected);
  assert.equal(estimateModelMemoryRequirement({ sizeBytes: SMALL.sizeBytes, contextTokens: 4096 }), expected);
  assert.ok(SMALL_REQUIRED > SMALL.sizeBytes);
  assert.ok(MEDIUM_REQUIRED > MEDIUM.sizeBytes);
  assert.equal(estimateModelMemoryRequirement({ sizeBytes: 0 }), null);
  assert.equal(estimateModelMemoryRequirement({}), null);
});

test('idle Device A admits one small model into slot 0 with reason admit_device_slot', () => {
  const report = plan([deviceA()], [workload()]);
  const d = decisionFor(report, 'w1');
  assert.equal(d.outcome, 'admit');
  assert.equal(d.deviceId, 'device-a');
  assert.equal(d.slot, 0);
  assert.equal(d.reasonCode, LOCAL_AI_REASON_CODES.ADMIT);
  assert.equal(report.admissions.length, 1);
  assert.equal(report.defers.length, 0);
  assert.equal(report.format, LOCAL_AI_SCHEDULER_REPORT_FORMAT);
  assert.equal(report.version, LOCAL_AI_SCHEDULER_REPORT_VERSION);
  assert.equal(report.sideEffects, false);
  const dr = deviceReport(report, 'device-a');
  assert.deepEqual(dr.slots, { total: 1, used: 1, free: 0 });
  assert.equal(dr.condition.blocked, false);
  assert.equal(report.state.version, LOCAL_AI_SCHEDULER_STATE_VERSION);
  assert.equal(report.state.active.length, 1);
  assert.equal(report.state.active[0].workloadId, 'w1');
});

test('idle Device B admits one small model only when CI is idle and the 4 GiB floor is free', () => {
  const w = workload({ allowedDevices: ['device-b'] });

  const ok = plan([deviceB()], [w]);
  assert.equal(decisionFor(ok, 'w1').outcome, 'admit');
  assert.equal(decisionFor(ok, 'w1').deviceId, 'device-b');
  assert.equal(decisionFor(ok, 'w1').slot, 0);

  const exact = plan([deviceB({ availableMemoryBytes: 4 * GIB + SMALL_REQUIRED })], [w]);
  assert.equal(decisionFor(exact, 'w1').outcome, 'admit');

  const oneByteShort = plan([deviceB({ availableMemoryBytes: 4 * GIB + SMALL_REQUIRED - 1 })], [w]);
  const d = decisionFor(oneByteShort, 'w1');
  assert.equal(d.outcome, 'defer');
  assert.equal(d.reasonCode, 'defer_memory');
  assert.equal(d.detail, 'model_exceeds_available_memory');
  assert.equal(oneByteShort.admissions.length, 0);
});

test('Kiorly active defers Device A inference with defer_kiorly_priority and admits nothing', () => {
  const report = plan([deviceA({ kiorly: { active: true, priority: 'normal', loadPerCore: 0.1 } })], [workload()]);
  const d = decisionFor(report, 'w1');
  assert.equal(d.outcome, 'defer');
  assert.equal(d.reasonCode, 'defer_kiorly_priority');
  assert.equal(d.detail, 'kiorly_active');
  assert.equal(report.admissions.length, 0);
  assert.deepEqual(deviceReport(report, 'device-a').slots, { total: 1, used: 0, free: 1 });
  assert.equal(deviceReport(report, 'device-a').condition.reasonCode, 'defer_kiorly_priority');
  assert.equal(report.state.active.length, 0);
});

test('Kiorly high priority, Kiorly load and ambient host load also defer Device A', () => {
  for (const [overrides, detail] of [
    [{ kiorly: { active: false, priority: 'high', loadPerCore: 0.1 } }, 'kiorly_priority_high'],
    [{ kiorly: { active: false, priority: 'normal', loadPerCore: 0.8 } }, 'kiorly_load_high'],
    [{ loadAverage1m: 15 }, 'host_load_high'], // 15/18 = 0.833 >= 0.8
  ]) {
    const d = decisionFor(plan([deviceA(overrides)], [workload()]), 'w1');
    assert.equal(d.outcome, 'defer', JSON.stringify(overrides));
    assert.equal(d.reasonCode, 'defer_kiorly_priority');
    assert.equal(d.detail, detail);
  }
  // 14/18 = 0.778 is below the Kiorly block threshold -> admitted.
  const ok = decisionFor(plan([deviceA({ loadAverage1m: 14 })], [workload()]), 'w1');
  assert.equal(ok.outcome, 'admit');
});

test('CI pending or running defers Device B inference with defer_ci_priority', () => {
  const w = workload({ allowedDevices: ['device-b'] });
  for (const ci of [{ pending: 1, running: 0 }, { pending: 0, running: 1 }, { pending: 3, running: 2 }]) {
    const d = decisionFor(plan([deviceB({ ci })], [w]), 'w1');
    assert.equal(d.outcome, 'defer');
    assert.equal(d.reasonCode, 'defer_ci_priority');
    assert.match(d.detail, /ci_pending=/);
  }
  const idle = decisionFor(plan([deviceB({ ci: { pending: 0, running: 0 } })], [w]), 'w1');
  assert.equal(idle.outcome, 'admit');
});

test('memory pressure, low memory, thermal, power and CPU load each have an explicit defer reason', () => {
  const w = workload();

  for (const memoryPressure of ['warning', 'critical']) {
    const d = decisionFor(plan([deviceA({ memoryPressure })], [w]), 'w1');
    assert.equal(d.reasonCode, 'defer_memory');
    assert.match(d.detail, /memory_pressure_/);
  }
  const belowFloor = decisionFor(plan([deviceA({ availableMemoryBytes: 2 * GIB - 1 })], [w]), 'w1');
  assert.equal(belowFloor.reasonCode, 'defer_memory');
  assert.equal(belowFloor.detail, 'below_memory_floor');

  for (const thermal of ['serious', 'critical']) {
    const d = decisionFor(plan([deviceA({ thermal })], [w]), 'w1');
    assert.equal(d.reasonCode, 'defer_thermal');
    assert.equal(d.detail, `thermal_${thermal}`);
  }
  assert.equal(decisionFor(plan([deviceA({ thermal: 'fair' })], [w]), 'w1').outcome, 'admit');

  const onBattery = decisionFor(plan([deviceA({ power: { source: 'battery' }, battery: { percent: 80 } })], [w]), 'w1');
  assert.equal(onBattery.reasonCode, 'defer_power');
  assert.equal(onBattery.detail, 'on_battery_not_allowed');

  const allowBattery = {
    ...FLEET_POLICY,
    power: { allowOnBattery: true, batteryDeferPercent: 25 },
    devicePolicies: { 'device-a': { allowOnBattery: true, batteryDeferPercent: 25 } },
  };
  const batteryOk = decisionFor(plan([deviceA({ power: { source: 'battery' }, battery: { percent: 80 } })], [w], { policy: allowBattery }), 'w1');
  assert.equal(batteryOk.outcome, 'admit');
  const batteryLow = decisionFor(plan([deviceA({ power: { source: 'battery' }, battery: { percent: 10 } })], [w], { policy: allowBattery }), 'w1');
  assert.equal(batteryLow.reasonCode, 'defer_power');
  assert.match(batteryLow.detail, /battery_below_25pct/);

  // Device B is CI-shared, not Kiorly-shared: saturated host CPU is defer_capacity.
  const hot = decisionFor(plan([deviceB({ loadAverage1m: 12 })], [workload({ allowedDevices: ['device-b'] })]), 'w1');
  assert.equal(hot.reasonCode, 'defer_capacity');
  assert.equal(hot.detail, 'cpu_load_per_core');
});

test('missing, malformed or stale telemetry fails closed with defer_unknown_telemetry', () => {
  const w = workload();
  const cases = [
    [{ thermal: undefined }, 'thermal'],
    [{ availableMemoryBytes: undefined }, 'availableMemoryBytes'],
    [{ memoryPressure: 'unknown' }, 'memoryPressure'],
    [{ cpuCount: 0 }, 'cpuCount'],
    [{ loadAverage1m: -1 }, 'loadAverage1m'],
    [{ power: { source: 'battery' }, battery: undefined }, 'batteryPercent'],
    [{ architecture: undefined }, 'architecture'],
    [{ kiorly: null }, 'kiorly'],
  ];
  for (const [overrides, field] of cases) {
    const d = decisionFor(plan([deviceA(overrides)], [w]), 'w1');
    assert.equal(d.outcome, 'defer', JSON.stringify(overrides));
    assert.equal(d.reasonCode, 'defer_unknown_telemetry', field);
    assert.match(d.detail, new RegExp(`missing_telemetry:.*${field}`));
  }

  // CI telemetry unknown on Device B also fails closed (for inference).
  const noCi = decisionFor(plan([deviceB({ ci: null })], [workload({ allowedDevices: ['device-b'] })]), 'w1');
  assert.equal(noCi.reasonCode, 'defer_unknown_telemetry');
  assert.match(noCi.detail, /ci/);

  // Stale or future-dated telemetry is unknown telemetry too.
  const stale = decisionFor(plan([deviceA({ observedAt: NOW - 10 * MIN })], [workload()]), 'w1');
  assert.equal(stale.reasonCode, 'defer_unknown_telemetry');
  assert.equal(stale.detail, 'telemetry_stale');
  const future = decisionFor(plan([deviceA({ observedAt: NOW + 10 * MIN })], [workload()]), 'w1');
  assert.equal(future.reasonCode, 'defer_unknown_telemetry');
  assert.equal(future.detail, 'telemetry_from_future');
  const invalid = decisionFor(plan([deviceA({ observedAt: 'yesterday' })], [workload()]), 'w1');
  assert.equal(invalid.reasonCode, 'defer_unknown_telemetry');

  // Fresh observedAt at the same instant admits.
  assert.equal(decisionFor(plan([deviceA()], [workload()]), 'w1').outcome, 'admit');
});

test('a policy-declared Kiorly/CI-shared host with no watch telemetry fails closed', () => {
  const a = deviceA();
  delete a.kiorly;
  const policy = { ...FLEET_POLICY, kiorlyDeviceIds: ['device-a'] };
  const dA = decisionFor(plan([a], [workload()], { policy }), 'w1');
  assert.equal(dA.reasonCode, 'defer_unknown_telemetry');
  assert.match(dA.detail, /kiorly/);

  const b = deviceB();
  delete b.ci;
  const policyB = { ...FLEET_POLICY, ciDeviceIds: ['device-b'] };
  const dB = decisionFor(plan([b], [workload({ allowedDevices: ['device-b'] })], { policy: policyB }), 'w1');
  assert.equal(dB.reasonCode, 'defer_unknown_telemetry');
  assert.match(dB.detail, /ci/);
});

test('unknown telemetry on Device A does not block a compatible idle Device B (not CI)', () => {
  const report = plan([deviceA({ thermal: undefined }), deviceB()], [workload({ allowedDevices: ['device-a', 'device-b'] })]);
  const d = decisionFor(report, 'w1');
  assert.equal(d.outcome, 'admit');
  assert.equal(d.deviceId, 'device-b');
  // Device A reports its own unknown field, but CI is untouched: there is no CI decision.
  assert.ok(deviceReport(report, 'device-a').telemetry.unknown.includes('thermal'));
  assert.ok(report.decisions.every((x) => !String(x.workloadId).toLowerCase().includes('ci')));
});

test('hardware/runtime compatibility mismatches fail with defer_incompatible', () => {
  const wB = workload({ allowedDevices: ['device-b'], architectures: ['arm64'] });
  assert.equal(decisionFor(plan([deviceB()], [wB]), 'w1').detail, 'architecture_mismatch:x64');

  const noRuntime = decisionFor(plan([deviceA({ runtime: { available: false } })], [workload()]), 'w1');
  assert.equal(noRuntime.reasonCode, 'defer_incompatible');
  assert.equal(noRuntime.detail, 'runtime_unavailable');

  const runtimeMissing = deviceA();
  delete runtimeMissing.runtime;
  const noRuntimeField = decisionFor(plan([runtimeMissing], [workload()]), 'w1');
  assert.equal(noRuntimeField.reasonCode, 'defer_incompatible');
  assert.equal(noRuntimeField.detail, 'runtime_unavailable');

  const gpuOnB = decisionFor(plan([deviceB(), deviceA()], [workload({ allowedDevices: ['device-b'], requiresGpu: true })]), 'w1');
  assert.equal(gpuOnB.reasonCode, 'defer_incompatible');
  assert.equal(gpuOnB.detail, 'gpu_unavailable');
  const gpuOnA = decisionFor(plan([deviceA()], [workload({ requiresGpu: true })]), 'w1');
  assert.equal(gpuOnA.outcome, 'admit');

  const tooLong = decisionFor(plan([deviceB()], [workload({ allowedDevices: ['device-b'], model: { ...SMALL, contextTokens: 32768 } })]), 'w1');
  assert.equal(tooLong.reasonCode, 'defer_incompatible');
  assert.match(tooLong.detail, /^context_exceeds_limit:/);

  const noLimit = decisionFor(plan([deviceB({ maxContextTokens: undefined })], [workload({ allowedDevices: ['device-b'] })]), 'w1');
  assert.equal(noLimit.reasonCode, 'defer_incompatible');
  assert.equal(noLimit.detail, 'context_limit_unverified');
  // A model-declared limit is also accepted.
  const modelLimit = decisionFor(plan([deviceB({ maxContextTokens: undefined })],
    [workload({ allowedDevices: ['device-b'], model: { ...SMALL, maxContextTokens: 4096 } })]), 'w1');
  assert.equal(modelLimit.outcome, 'admit');

  const noSize = decisionFor(plan([deviceA()], [workload({ model: { contextTokens: 4096 } })]), 'w1');
  assert.equal(noSize.reasonCode, 'defer_incompatible');
  assert.equal(noSize.detail, 'model_size_unknown');
});

test('a model whose requirement plus floor exceeds device RAM is incompatible (not merely deferred)', () => {
  const smallBox = {
    id: 'device-c', architecture: 'arm64', runtime: { available: true, kind: 'ollama' },
    gpu: { supported: false }, maxContextTokens: 8192,
    totalMemoryBytes: 6 * GIB, availableMemoryBytes: 5 * GIB, memoryPressure: 'normal',
    cpuCount: 8, loadAverage1m: 0.2, thermal: 'nominal', power: { source: 'ac' }, battery: { percent: 100 },
    observedAt: NOW,
  };
  const d = decisionFor(plan([smallBox], [workload({ allowedDevices: ['device-c'], model: MEDIUM })]), 'w1');
  assert.equal(d.reasonCode, 'defer_incompatible');
  assert.equal(d.detail, 'model_exceeds_device_memory');
});

test('device memory fit: 7B model is defer_memory on a 6 GiB-free Device B but fits on a quiet host', () => {
  const w = workload({ allowedDevices: ['device-b'], model: MEDIUM });
  assert.ok(MEDIUM_REQUIRED + 4 * GIB > 6 * GIB);
  const d = decisionFor(plan([deviceB({ availableMemoryBytes: 6 * GIB })], [w]), 'w1');
  assert.equal(d.reasonCode, 'defer_memory');
  assert.equal(d.detail, 'model_exceeds_available_memory');
  assert.equal(d.hysteresis, false);

  const fits = decisionFor(plan([deviceB({ availableMemoryBytes: 12 * GIB })], [w]), 'w1');
  assert.equal(fits.outcome, 'admit');
  assert.equal(fits.deviceId, 'device-b');
});

test('hysteresis: blocking is immediate, relaxation needs both cooldown and sustained recovery', () => {
  const policy = { ...FLEET_POLICY, cooldownMs: 1000, sustainMs: 500 };
  const at = (ms) => NOW + ms;

  const t0 = plan([deviceA({ thermal: 'serious' })], [workload()], { now: at(0), policy });
  assert.equal(decisionFor(t0, 'w1').reasonCode, 'defer_thermal');

  const t100 = plan([deviceA({ thermal: 'nominal' })], [workload()], { now: at(100), policy, state: t0.state });
  const d100 = decisionFor(t100, 'w1');
  assert.equal(d100.outcome, 'defer');
  assert.equal(d100.reasonCode, 'defer_thermal');
  assert.equal(d100.hysteresis, true);
  assert.equal(deviceReport(t100, 'device-a').condition.hysteresis, true);

  const t999 = plan([deviceA({ thermal: 'nominal' })], [workload()], { now: at(999), policy, state: t100.state });
  assert.equal(decisionFor(t999, 'w1').outcome, 'defer');
  assert.equal(decisionFor(t999, 'w1').hysteresis, true);

  // cooldown elapsed (1000ms) and recovery sustained since the first good read
  // at t=100 (900ms >= 500ms) -> the block clears and the workload is admitted.
  const t1000 = plan([deviceA({ thermal: 'nominal' })], [workload()], { now: at(1000), policy, state: t999.state });
  assert.equal(decisionFor(t1000, 'w1').outcome, 'admit');
  assert.equal(deviceReport(t1000, 'device-a').condition.blocked, false);
});

test('hysteresis recovery restarts when the blocker returns before clearance', () => {
  const policy = { ...FLEET_POLICY, cooldownMs: 1000, sustainMs: 500 };
  const at = (ms) => NOW + ms;

  const t0 = plan([deviceA({ thermal: 'serious' })], [workload()], { now: at(0), policy });
  const t100 = plan([deviceA({ thermal: 'nominal' })], [workload()], { now: at(100), policy, state: t0.state });
  assert.equal(decisionFor(t100, 'w1').hysteresis, true);

  const t200 = plan([deviceA({ thermal: 'serious' })], [workload()], { now: at(200), policy, state: t100.state });
  assert.equal(decisionFor(t200, 'w1').hysteresis, false);
  assert.equal(decisionFor(t200, 'w1').reasonCode, 'defer_thermal');

  const t300 = plan([deviceA({ thermal: 'nominal' })], [workload()], { now: at(300), policy, state: t200.state });
  assert.equal(decisionFor(t300, 'w1').hysteresis, true);
  assert.equal(decisionFor(t300, 'w1').outcome, 'defer');

  // Last block at 200 -> cooldown until 1200; recovery from 300 -> sustain met at 800.
  const t1199 = plan([deviceA({ thermal: 'nominal' })], [workload()], { now: at(1199), policy, state: t300.state });
  assert.equal(decisionFor(t1199, 'w1').outcome, 'defer');
  const t1200 = plan([deviceA({ thermal: 'nominal' })], [workload()], { now: at(1200), policy, state: t1199.state });
  assert.equal(decisionFor(t1200, 'w1').outcome, 'admit');
});

test('memory-fit deferral also creates a device hysteresis hold on the next tick', () => {
  const policy = { ...FLEET_POLICY, cooldownMs: 1000, sustainMs: 500 };
  const at = (ms) => NOW + ms;
  const b = (availableMemoryBytes) => deviceB({ availableMemoryBytes });
  const w = workload({ allowedDevices: ['device-b'], model: MEDIUM });

  const t0 = plan([b(6 * GIB)], [w], { now: at(0), policy });
  assert.equal(decisionFor(t0, 'w1').reasonCode, 'defer_memory');

  // Memory is now plentiful, but the device-wide memory recovery window holds
  // NEW admissions until cooldown + sustain pass.
  const t500 = plan([b(12 * GIB)], [w], { now: at(500), policy, state: t0.state });
  assert.equal(decisionFor(t500, 'w1').outcome, 'defer');
  assert.equal(decisionFor(t500, 'w1').reasonCode, 'defer_memory');
  assert.equal(decisionFor(t500, 'w1').hysteresis, true);

  const t1100 = plan([b(12 * GIB)], [w], { now: at(1100), policy, state: t500.state });
  assert.equal(decisionFor(t1100, 'w1').outcome, 'admit');
});

test('slot capacity is capped at one by default; a queued sibling waits with defer_capacity', () => {
  const report = plan([deviceB()], [
    workload({ id: 'w1', allowedDevices: ['device-b'], priority: 50 }),
    workload({ id: 'w2', allowedDevices: ['device-b'], priority: 40 }),
  ]);
  assert.equal(report.admissions.length, 1);
  assert.equal(report.admissions[0].workloadId, 'w1');
  const d2 = decisionFor(report, 'w2');
  assert.equal(d2.outcome, 'defer');
  assert.equal(d2.reasonCode, 'defer_capacity');
  assert.equal(d2.detail, 'no_free_slot');
  assert.deepEqual(deviceReport(report, 'device-b').slots, { total: 1, used: 1, free: 0 });
});

test('concurrency is configurable: global cap and per-device override both allow two slots', () => {
  const workloads = [
    workload({ id: 'w1', allowedDevices: ['device-b'], priority: 50 }),
    workload({ id: 'w2', allowedDevices: ['device-b'], priority: 40 }),
  ];

  const globalTwo = plan([deviceB()], workloads, { policy: { maxSlotsPerDevice: 2 } });
  assert.deepEqual(globalTwo.admissions.map((a) => [a.workloadId, a.slot]).sort(), [['w1', 0], ['w2', 1]]);

  const override = { ...FLEET_POLICY, devicePolicies: { 'device-b': { maxSlots: 2, memoryFloorBytes: 4 * GIB } } };
  const two = plan([deviceB()], workloads, { policy: override });
  assert.equal(two.admissions.length, 2);
  assert.deepEqual(two.admissions.map((a) => a.slot).sort(), [0, 1]);
  assert.deepEqual(deviceReport(two, 'device-b').slots, { total: 2, used: 2, free: 0 });

  const cappedAgain = plan([deviceB()], workloads, {
    policy: { ...FLEET_POLICY, devicePolicies: { 'device-b': { maxSlots: 1, memoryFloorBytes: 4 * GIB } } },
  });
  assert.equal(cappedAgain.admissions.length, 1);
  assert.equal(decisionFor(cappedAgain, 'w2').reasonCode, 'defer_capacity');
});

test('explicit priority orders queued work; class defaults order ties', () => {
  const byPriority = plan([deviceB()], [
    workload({ id: 'low', allowedDevices: ['device-b'], priority: 1 }),
    workload({ id: 'high', allowedDevices: ['device-b'], priority: 100 }),
    workload({ id: 'mid', allowedDevices: ['device-b'], priority: 50 }),
  ]);
  assert.equal(byPriority.admissions[0].workloadId, 'high');
  assert.equal(decisionFor(byPriority, 'low').reasonCode, 'defer_capacity');
  assert.equal(decisionFor(byPriority, 'mid').reasonCode, 'defer_capacity');

  const byClass = plan([deviceB()], [
    workload({ id: 'eval', allowedDevices: ['device-b'], class: 'evaluation', priority: undefined }),
    workload({ id: 'bg', allowedDevices: ['device-b'], class: 'background', priority: undefined }),
    workload({ id: 'interactive', allowedDevices: ['device-b'], class: 'interactive', priority: undefined }),
  ]);
  assert.equal(byClass.admissions[0].workloadId, 'interactive');
  assert.equal(byClass.admissions[0].class, 'interactive');
  assert.equal(decisionFor(byClass, 'bg').effectivePriority, 200);
  assert.equal(decisionFor(byClass, 'eval').effectivePriority, 100);
});

test('aging: a long-waiting low-priority workload overtakes a fresher medium-priority one', () => {
  const policy = { ...FLEET_POLICY, agingIntervalMs: 1000, agingBoost: 10, maxAgingBoost: 100, starvationDeadlineMs: 60_000 };
  const aged = workload({ id: 'aged', allowedDevices: ['device-b'], priority: 1, enqueuedAt: NOW - 3000 });
  const fresh = workload({ id: 'fresh', allowedDevices: ['device-b'], priority: 25, enqueuedAt: NOW });

  const report = plan([deviceB()], [aged, fresh], { policy });
  assert.equal(report.admissions[0].workloadId, 'aged');
  assert.equal(report.admissions[0].agingBoost, 30);
  assert.equal(report.admissions[0].effectivePriority, 31);
  assert.equal(decisionFor(report, 'fresh').effectivePriority, 25);

  // Without aging (fresh enqueue time) the higher base priority wins.
  const unaged = plan([deviceB()], [
    workload({ id: 'aged', allowedDevices: ['device-b'], priority: 1, enqueuedAt: NOW }),
    fresh,
  ], { policy });
  assert.equal(unaged.admissions[0].workloadId, 'fresh');
});

test('starvation guard: waiting past the deadline outranks any fresh priority', () => {
  const starved = workload({ id: 'starved', allowedDevices: ['device-b'], priority: 1, enqueuedAt: NOW - 300_000 });
  const freshHigh = workload({ id: 'fresh-high', allowedDevices: ['device-b'], priority: 5000, enqueuedAt: NOW });
  const report = plan([deviceB()], [starved, freshHigh]);
  const d = report.admissions[0];
  assert.equal(d.workloadId, 'starved');
  assert.equal(d.starved, true);
  assert.ok(d.effectivePriority >= 1000);
  assert.equal(decisionFor(report, 'fresh-high').outcome, 'defer');
});

test('no starvation: with fresh higher-priority arrivals every tick, aged work is admitted at the deadline', () => {
  // One slot, a fresh prio-999 competitor arrives every minute, the low-priority
  // workload never leaves the queue. The aging + starvation guard must admit it.
  let state;
  let admittedAtStep = null;
  for (let step = 0; step <= 8 && admittedAtStep === null; step += 1) {
    const now = NOW + step * MIN;
    const report = planLocalAIAdmission({
      now,
      devices: [deviceB({ observedAt: now })],
      workloads: [
        workload({ id: 'patient', allowedDevices: ['device-b'], priority: 1, enqueuedAt: NOW }),
        workload({ id: `competitor-${step}`, allowedDevices: ['device-b'], priority: 999, enqueuedAt: now }),
      ],
      policy: FLEET_POLICY,
      state,
    });
    if (decisionFor(report, 'patient').outcome === 'admit') admittedAtStep = step;
    // Simulate the host finishing the admitted job before the next tick.
    state = { ...report.state, active: [] };
  }
  assert.equal(admittedAtStep, 5, 'patient must be admitted when its 5-minute starvation deadline arrives');
});

test('healthy active workloads continue in place; a queued workload cannot take their slot', () => {
  const first = plan([deviceB()], [workload({ id: 'w1', allowedDevices: ['device-b'], priority: 100 })]);
  assert.equal(decisionFor(first, 'w1').outcome, 'admit');

  const second = plan([deviceB()], [
    workload({ id: 'w1', allowedDevices: ['device-b'], priority: 100 }),
    workload({ id: 'w2', allowedDevices: ['device-b'], priority: 200 }),
  ], { now: NOW + 1000, state: first.state });

  assert.equal(decisionFor(second, 'w1').outcome, 'continue');
  assert.equal(decisionFor(second, 'w1').slot, 0);
  assert.equal(decisionFor(second, 'w1').reasonCode, 'admit_device_slot');
  assert.equal(decisionFor(second, 'w2').outcome, 'defer');
  assert.equal(decisionFor(second, 'w2').reasonCode, 'defer_capacity');
  assert.equal(second.admissions.length, 0);
  assert.equal(second.continues.length, 1);
  assert.equal(second.state.active.length, 1);
  assert.equal(second.state.active[0].admittedAt, NOW);
});

test('Kiorly activity preempts eligible running Vanthor work by recommendation only', () => {
  const first = plan([deviceA()], [workload({ id: 'w-bg', class: 'background' })]);
  assert.equal(decisionFor(first, 'w-bg').outcome, 'admit');

  const kiorlyBusy = deviceA({ kiorly: { active: true, priority: 'normal', loadPerCore: 0.1 } });
  const second = plan([kiorlyBusy], [workload({ id: 'w-bg', class: 'background' })], { now: NOW + 1000, state: first.state });
  const d = decisionFor(second, 'w-bg');
  assert.equal(d.outcome, 'preempt');
  assert.equal(d.reasonCode, 'defer_kiorly_priority');
  assert.equal(d.preemptible, true);
  assert.equal(d.recommendation, 'drain_at_checkpoint');
  assert.equal(second.preemptions.length, 1);
  assert.equal(second.state.active.length, 0);

  const interactiveFirst = plan([deviceA()], [workload({ id: 'w-int', class: 'interactive' })]);
  const interactiveSecond = plan([kiorlyBusy], [workload({ id: 'w-int', class: 'interactive' })], { now: NOW + 1000, state: interactiveFirst.state });
  const dInt = decisionFor(interactiveSecond, 'w-int');
  assert.equal(dInt.outcome, 'preempt');
  assert.equal(dInt.preemptible, false);
  assert.equal(dInt.recommendation, 'owner_decision');
});

test('CI arrival preempts running Device B inference; new inference is not admitted while CI is queued', () => {
  const w = workload({ id: 'w-bg', allowedDevices: ['device-b'], class: 'background' });
  const first = plan([deviceB()], [w]);
  assert.equal(decisionFor(first, 'w-bg').outcome, 'admit');

  const busy = deviceB({ ci: { pending: 2, running: 0 } });
  const second = plan([busy], [w], { now: NOW + 1000, state: first.state });
  const d = decisionFor(second, 'w-bg');
  assert.equal(d.outcome, 'preempt');
  assert.equal(d.reasonCode, 'defer_ci_priority');
  assert.equal(d.preemptible, true);
  assert.equal(second.admissions.length, 0);
  assert.equal(deviceReport(second, 'device-b').slots.used, 0);
});

test('a blocked Device A falls back to idle Device B; device order and affinity are respected', () => {
  const dual = workload({ allowedDevices: undefined });
  delete dual.allowedDevices; // undefined -> all compatible devices
  const fallback = plan([deviceA({ kiorly: { active: true, priority: 'normal', loadPerCore: 0.1 } }), deviceB()], [dual]);
  assert.equal(decisionFor(fallback, 'w1').outcome, 'admit');
  assert.equal(decisionFor(fallback, 'w1').deviceId, 'device-b');

  const pref = plan([deviceA(), deviceB()], [dual], { policy: { ...FLEET_POLICY, devicePriority: ['device-b', 'device-a'] } });
  assert.equal(decisionFor(pref, 'w1').deviceId, 'device-b');
  assert.equal(decisionFor(pref, 'w1').slot, 0);

  const affinity = plan([deviceA(), deviceB()], [workload({ allowedDevices: ['device-b'] })]);
  assert.equal(decisionFor(affinity, 'w1').deviceId, 'device-b');

  const noCandidate = decisionFor(plan([deviceA()], [workload({ allowedDevices: ['device-missing'] })]), 'w1');
  assert.equal(noCandidate.reasonCode, 'defer_incompatible');
  assert.equal(noCandidate.detail, 'no_candidate_device');
  assert.deepEqual(noCandidate.candidateReasons, []);
});

test('multi-device candidates report every reason and keep a deterministic primary reason', () => {
  const report = plan([
    deviceA({ kiorly: { active: true, priority: 'normal', loadPerCore: 0.1 } }),
    deviceB({ ci: { pending: 1, running: 0 } }),
  ], [workload({ allowedDevices: ['device-a', 'device-b'] })]);
  const d = decisionFor(report, 'w1');
  assert.equal(d.outcome, 'defer');
  assert.equal(d.reasonCode, 'defer_kiorly_priority'); // first candidate in device order
  assert.deepEqual(d.candidateReasons.map((c) => [c.deviceId, c.reasonCode]), [
    ['device-a', 'defer_kiorly_priority'],
    ['device-b', 'defer_ci_priority'],
  ]);
});

test('unload suggestions only cover long-idle Vanthor-owned models and are never executed', () => {
  const loadedModels = [
    { id: 'shall-idle', owner: 'shall', idleSince: NOW - 11 * MIN },
    { id: 'shall-fresh', owner: 'shall', idleSince: NOW - 1 * MIN },
    { id: 'kiorly-model', owner: 'kiorly', idleSince: NOW - 60 * MIN },
    { id: 'other-model', owner: 'other', idleSince: NOW - 60 * MIN },
    { id: 'shall-no-idle', owner: 'shall' },
    { id: '', owner: 'shall', idleSince: NOW - 60 * MIN },
    null,
    'garbage',
  ];
  const report = plan([deviceA({ loadedModels })], []);
  assert.equal(report.unloadSuggestions.length, 1);
  const s = report.unloadSuggestions[0];
  assert.equal(s.kind, 'unload_idle');
  assert.equal(s.deviceId, 'device-a');
  assert.equal(s.modelId, 'shall-idle');
  assert.equal(s.owner, 'shall');
  assert.equal(s.suggestion, true);
  assert.equal(s.executed, false);
  assert.equal(s.reasonCode, 'unload_idle_suggested');
  assert.equal(report.sideEffects, false);
  assert.ok(!report.unloadSuggestions.some((x) => x.modelId === 'kiorly-model'));
});

test('telemetry summary explains measured versus unknown fields', () => {
  const full = summarizeDeviceTelemetry(deviceA(), { now: NOW });
  assert.deepEqual(full.unknown, []);
  for (const field of ['architecture', 'totalMemoryBytes', 'availableMemoryBytes', 'memoryPressure', 'cpuCount', 'loadAverage1m', 'thermal', 'powerSource', 'kiorly']) {
    assert.ok(full.measured.includes(field), `expected %s measured`, field);
  }
  assert.equal(full.stale, false);
  assert.equal(full.observedAt, NOW);

  const partial = summarizeDeviceTelemetry(deviceA({ thermal: undefined }), { now: NOW });
  assert.deepEqual(partial.unknown, ['thermal']);
  assert.ok(!partial.measured.includes('thermal'));

  const stale = summarizeDeviceTelemetry(deviceA({ observedAt: NOW - 10 * MIN }), { now: NOW });
  assert.equal(stale.stale, true);
  assert.equal(stale.staleDetail, 'telemetry_stale');

  // Device B, CI-shared, measures 'ci' instead of 'kiorly'.
  const b = summarizeDeviceTelemetry(deviceB(), { now: NOW });
  assert.deepEqual(b.unknown, []);
  assert.ok(b.measured.includes('ci'));
  assert.ok(!b.measured.includes('kiorly'));
});

test('planner is deterministic, JSON-serialisable and state round-trips through JSON', () => {
  const devices = [deviceA(), deviceB()];
  const workloads = [
    workload({ id: 'w1', allowedDevices: ['device-a', 'device-b'], priority: 5 }),
    workload({ id: 'w2', allowedDevices: ['device-a', 'device-b'], priority: 7, class: 'interactive' }),
  ];
  const r1 = plan(devices, workloads);
  const r2 = plan(devices, workloads);
  assert.equal(JSON.stringify(r1), JSON.stringify(r2));

  const roundTripped = plan(devices, workloads, { now: NOW + 1, state: JSON.parse(JSON.stringify(r1.state)) });
  assert.ok(roundTripped.decisions.some((d) => d.outcome === 'continue'));
  assert.deepEqual(JSON.parse(JSON.stringify(r1.state)), r1.state);
});

test('planner never mutates inputs, never kills, and makes no I/O calls (source contract)', () => {
  const devices = deepFreeze([deviceA(), deviceB()]);
  const workloads = deepFreeze([workload({ id: 'w1' }), workload({ id: 'w2', allowedDevices: ['device-b'] })]);
  const state = deepFreeze(plan([deviceA()], [workload({ id: 'w1' })]).state); // make w1 active on A

  const before = JSON.stringify({ devices, workloads, state });
  const report = planLocalAIAdmission({
    now: NOW + 1000, devices, workloads, state, policy: deepFreeze({ ...FLEET_POLICY }),
  });
  const after = JSON.stringify({ devices, workloads, state });
  assert.equal(before, after);
  assert.equal(report.sideEffects, false);
  assert.ok(report.decisions.every((d) => ['admit', 'defer', 'continue', 'preempt'].includes(d.outcome)));

  const source = readFileSync(new URL('../src/localAIResourceScheduler.js', import.meta.url), 'utf8');
  // Strip comments so the prose about *not* using these primitives is not matched.
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  // No module imports at all (no node:fs/net/child_process/timers).
  assert.equal(/^\s*import\s/m.test(code), false, 'module must not import anything');
  assert.equal(/require\s*\(/.test(code), false, 'module must not require anything');
  // No side-effect primitives: signals, spawning, network, timers, clock reads, randomness.
  for (const forbidden of ['child_process', 'process.kill', 'execSync', 'spawnSync', 'fetch(', 'XMLHttpRequest',
    'setTimeout', 'setInterval', 'Date.now', 'new Date', 'Math.random', 'performance.now']) {
    assert.equal(code.includes(forbidden), false, `source must not contain ${forbidden}`);
  }
  assert.equal(/\bkill\b/.test(code), false, 'no kill primitive in code');
});

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

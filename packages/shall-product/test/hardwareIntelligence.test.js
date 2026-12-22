// V7 C2 — Hardware Intelligence: deterministic evaluator tests.
// Every snapshot below is synthetic. No OS calls, real host probe, network or
// clock read is used: time is always injected.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateHardwareIntelligence,
  runHardwareIntelligenceCycle,
  assertHardwareIntelligenceState,
  parseHardwareIntelligenceState,
  estimateJobMemoryBytes,
  classifyHardwareJob,
  HardwareIntelligenceError,
  HARDWARE_PROFILES,
  HARDWARE_PROFILE_IDS,
  HARDWARE_PROFILE_LABELS,
  HARDWARE_INTELLIGENCE_THRESHOLDS,
  HARDWARE_INTELLIGENCE_LIMITS,
  HARDWARE_INTELLIGENCE_POLICY,
  HARDWARE_JOB_MEMORY_ESTIMATES,
  HARDWARE_JOB_KINDS,
  HARDWARE_METRICS,
  HARDWARE_REQUIRED_METRICS,
  HARDWARE_OPTIONAL_METRICS,
  HARDWARE_INTELLIGENCE_REPORT_FORMAT,
  HARDWARE_INTELLIGENCE_REPORT_VERSION,
  HARDWARE_INTELLIGENCE_STATE_FORMAT,
  HARDWARE_INTELLIGENCE_STATE_VERSION,
} from '../src/hardwareIntelligence.js';

const NOW = '2026-12-22T10:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const SECOND = 1000;
const MIN = 60 * SECOND;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

const at = (deltaMs) => new Date(NOW_MS + deltaMs).toISOString();

function snapshot(overrides = {}) {
  return {
    host: { model: 'SyntheticHost,1', cpuModel: 'Synthetic CPU', os: 'TestOS', architecture: 'arm64' },
    cpu: { count: 8, loadAverage1m: 1 },
    memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'normal' },
    swap: { usedBytes: 0, totalBytes: 0 },
    thermal: 'nominal',
    disk: { freeBytes: 500 * GIB, totalBytes: 1000 * GIB },
    power: { onAc: true, lowPowerMode: false },
    battery: { present: true, percent: 80, charging: false },
    loadedModels: [],
    activeBuilds: [],
    ...overrides,
  };
}

const onBattery = (percent, extra = {}) => snapshot({
  power: { onAc: false, lowPowerMode: false, ...(extra.power || {}) },
  battery: { present: true, percent, charging: false, ...(extra.battery || {}) },
  ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== 'power' && key !== 'battery')),
});

function roundTrip(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function expectErrorCode(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof HardwareIntelligenceError, `expected HardwareIntelligenceError, got ${error}`);
    assert.equal(error.name, 'HardwareIntelligenceError');
    assert.equal(error.code, code);
    return true;
  });
}

function admissionMap(report) {
  return Object.fromEntries(report.builds.admission.map((entry) => [entry.id, entry]));
}

function codesOf(report) {
  return new Set(report.reasonCodes);
}

const EXPECTED_HEALTHY = {
  eco: { maxConcurrency: 1, cpuShare: 0.25, maxLoadedModels: 1 },
  balanced: { maxConcurrency: 2, cpuShare: 0.5, maxLoadedModels: 2 },
  performance: { maxConcurrency: 4, cpuShare: 0.75, maxLoadedModels: 4 },
};

// --- metadata / profiles ------------------------------------------------------

test('metadata: exports, three profiles, policy guarantees and report/state formats', () => {
  assert.equal(HARDWARE_INTELLIGENCE_REPORT_FORMAT, 'shall-hardware-intelligence-report');
  assert.equal(HARDWARE_INTELLIGENCE_REPORT_VERSION, 1);
  assert.equal(HARDWARE_INTELLIGENCE_STATE_FORMAT, 'shall-hardware-intelligence-state');
  assert.equal(HARDWARE_INTELLIGENCE_STATE_VERSION, 1);
  assert.deepEqual(HARDWARE_PROFILE_IDS, ['eco', 'balanced', 'performance']);
  assert.deepEqual(HARDWARE_PROFILE_LABELS, { eco: 'Eco', balanced: 'Balanced', performance: 'Performance' });
  assert.deepEqual(HARDWARE_METRICS, [
    'cpu', 'load', 'memory', 'memoryPressure', 'swap', 'thermal', 'disk',
    'power', 'battery', 'gpu', 'modelResidency', 'activeBuilds',
  ]);
  assert.deepEqual(HARDWARE_REQUIRED_METRICS, [
    'cpu', 'load', 'memory', 'memoryPressure', 'swap', 'thermal', 'disk',
    'power', 'battery', 'activeBuilds',
  ]);
  assert.deepEqual(HARDWARE_OPTIONAL_METRICS, ['gpu', 'modelResidency']);
  for (const id of HARDWARE_PROFILE_IDS) {
    assert.ok(Object.isFrozen(HARDWARE_PROFILES[id]));
    assert.equal(HARDWARE_PROFILES[id].id, id);
  }
  assert.equal(HARDWARE_INTELLIGENCE_POLICY.advisoryOnly, true);
  assert.equal(HARDWARE_INTELLIGENCE_POLICY.neverOverridesThermalControls, true);
  assert.equal(HARDWARE_INTELLIGENCE_POLICY.neverShiftsWorkloadsToCloud, true);
  assert.equal(HARDWARE_INTELLIGENCE_POLICY.cloudFallback, 'disabled');
  assert.equal(HARDWARE_INTELLIGENCE_POLICY.onlyReleasesIdleManagedModels, true);
  assert.equal(HARDWARE_INTELLIGENCE_POLICY.missingFactsFailSafe, true);
  assert.ok(Object.isFrozen(HARDWARE_INTELLIGENCE_POLICY));
  assert.ok(Object.isFrozen(HARDWARE_INTELLIGENCE_THRESHOLDS));
  assert.ok(Object.isFrozen(HARDWARE_INTELLIGENCE_LIMITS));
  assert.ok(Object.isFrozen(HARDWARE_JOB_MEMORY_ESTIMATES));
  assert.ok(HARDWARE_JOB_KINDS.includes('engine-build') && HARDWARE_JOB_KINDS.includes('model-load'));
  // profiles scale: Eco < Balanced < Performance
  assert.ok(HARDWARE_PROFILES.eco.maxConcurrency < HARDWARE_PROFILES.balanced.maxConcurrency);
  assert.ok(HARDWARE_PROFILES.balanced.maxConcurrency < HARDWARE_PROFILES.performance.maxConcurrency);
  assert.ok(HARDWARE_PROFILES.eco.cpuShare < HARDWARE_PROFILES.balanced.cpuShare);
  assert.ok(HARDWARE_PROFILES.balanced.cpuShare < HARDWARE_PROFILES.performance.cpuShare);
  assert.equal(HARDWARE_PROFILES.eco.lightOnlyOnBattery, true);
  assert.equal(HARDWARE_PROFILES.balanced.lightOnlyOnBattery, false);
});

test('healthy snapshots: each profile produces its distinct caps with no throttle', () => {
  for (const profile of HARDWARE_PROFILE_IDS) {
    const report = evaluateHardwareIntelligence(snapshot(), { now: NOW, profile });
    assert.deepEqual(report.limits, {
      ...EXPECTED_HEALTHY[profile],
      profileMaxConcurrency: EXPECTED_HEALTHY[profile].maxConcurrency,
      profileCpuShare: EXPECTED_HEALTHY[profile].cpuShare,
      profileMaxLoadedModels: EXPECTED_HEALTHY[profile].maxLoadedModels,
    });
    assert.equal(report.factsComplete, true);
    assert.equal(report.failSafe.active, false);
    assert.deepEqual(report.missingRequiredMetrics, []);
    assert.deepEqual(report.unknownMetrics, []);
    assert.deepEqual(report.unavailableMetrics, ['gpu']);
    assert.equal(report.availability.gpu, 'unavailable');
    assert.equal(report.host.gpu, null);
    for (const metric of ['cpu', 'load', 'memory', 'memoryPressure', 'swap', 'thermal', 'disk', 'power', 'battery', 'modelResidency', 'activeBuilds']) {
      assert.equal(report.availability[metric], 'available', `${profile}/${metric}`);
    }
    assert.deepEqual(report.reasonCodes, []);
    assert.deepEqual(report.explanations, []);
    assert.equal(report.pressureLevel, 'nominal');
    assert.equal(report.transition.type, 'initial');
    assert.equal(report.concurrency.max, EXPECTED_HEALTHY[profile].maxConcurrency);
    assert.equal(report.concurrency.active, 0);
    assert.equal(report.concurrency.availableSlots, EXPECTED_HEALTHY[profile].maxConcurrency);
    assert.equal(report.format, HARDWARE_INTELLIGENCE_REPORT_FORMAT);
    assert.equal(report.version, HARDWARE_INTELLIGENCE_REPORT_VERSION);
    assert.equal(report.evaluatedAt, NOW);
    assert.equal(report.profile.requested, profile);
    assert.equal(report.profile.effective, profile);
    assert.equal(report.profile.autoAdjusted, false);
    assert.equal(report.state.format, HARDWARE_INTELLIGENCE_STATE_FORMAT);
    assert.equal(report.host.identity.model, 'SyntheticHost,1');
    assert.equal(report.policy.neverOverridesThermalControls, true);
  }
});

test('defaults to balanced and accepts profile aliases', () => {
  const defaulted = evaluateHardwareIntelligence(snapshot(), { now: NOW });
  assert.equal(defaulted.profile.requested, 'balanced');
  assert.equal(defaulted.limits.maxConcurrency, 2);
  assert.equal(evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'Eco' }).profile.requested, 'eco');
  assert.equal(evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: ' Balanced ' }).profile.requested, 'balanced');
  assert.equal(evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'PERFORMANCE' }).profile.requested, 'performance');
  assert.equal(evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'battery_saver' }).profile.requested, 'eco');
  // no explicit profile on the second call inherits the previous state's profile
  const first = evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'eco' });
  const inherited = evaluateHardwareIntelligence(snapshot(), { now: at(1000), state: first.state });
  assert.equal(inherited.profile.requested, 'eco');
});

test('GPU is reported when exposed; identity is passed through and never hard-coded', () => {
  const report = evaluateHardwareIntelligence(snapshot({
    host: { model: 'Arbitrary-Model,9', cpuModel: 'Arbitrary CPU', os: 'ArbitraryOS', architecture: 'x64' },
    gpu: { name: 'Synthetic GPU', cores: 40, memoryBytes: 16 * GIB },
  }), { now: NOW, profile: 'balanced' });
  assert.equal(report.availability.gpu, 'available');
  assert.deepEqual(report.host.gpu, { name: 'Synthetic GPU', cores: 40, memoryBytes: 16 * GIB });
  assert.ok(!report.unavailableMetrics.includes('gpu'));
  assert.equal(report.factsComplete, true);
  assert.deepEqual(report.host.identity, { model: 'Arbitrary-Model,9', cpuModel: 'Arbitrary CPU', os: 'ArbitraryOS', architecture: 'x64' });
  // two arbitrary identities with the same facts produce the same limits
  const other = evaluateHardwareIntelligence(snapshot({ host: { model: 'Completely-Different' } }), { now: NOW, profile: 'balanced' });
  assert.deepEqual(other.limits, report.limits);
  // a missing host block reports null identity, never a guessed model
  const anonymous = evaluateHardwareIntelligence(snapshot({ host: undefined }), { now: NOW, profile: 'balanced' });
  assert.deepEqual(anonymous.host.identity, { model: null, cpuModel: null, os: null, architecture: null });
});

test('no hard-coded hardware: a 16 GiB host gets headroom-derived limits, not a 64 GiB assumption', () => {
  const small = evaluateHardwareIntelligence(snapshot({
    host: { model: 'Small-Host' },
    memory: { totalBytes: 16 * GIB, freeBytes: 12 * GIB, pressure: 'normal' },
  }), { now: NOW, profile: 'performance' });
  // reserve = max(4 GiB, 15% of 16 GiB = 2.4 GiB) + 1.5 GiB = 5.5 GiB
  // available = 12 - 5.5 = 6.5 GiB, per-job estimate 4 GiB -> floor = 1
  assert.equal(small.limits.maxConcurrency, 1);
  assert.ok(small.reasonCodes.includes('memory-headroom'));
  assert.equal(small.memory.memoryConcurrencyCap, 1);
  const big = evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'performance' });
  assert.equal(big.limits.maxConcurrency, 4);
  assert.equal(big.memory.memoryConcurrencyCap, 7);
});

// --- power / thermal / CPU / memory thresholds --------------------------------

test('Eco defers heavy work on battery while still admitting light work; balanced/performance only cap', () => {
  const queued = [
    { id: 'build-1', kind: 'build', state: 'queued', estimatedMemoryBytes: 1 * GIB },
    { id: 'light-1', kind: 'light', state: 'queued', estimatedMemoryBytes: 256 * MIB },
  ];
  const eco = evaluateHardwareIntelligence(onBattery(80, { activeBuilds: queued }), { now: NOW, profile: 'eco' });
  assert.equal(eco.limits.maxConcurrency, 1);
  assert.equal(eco.limits.cpuShare, 0.25);
  assert.ok(eco.reasonCodes.includes('on-battery'));
  assert.ok(eco.reasonCodes.includes('eco-battery-preservation'));
  assert.ok(eco.builds.holdHeavyReasons.some((entry) => entry.code === 'eco-battery-preservation'));
  const ecoAdmission = admissionMap(eco);
  assert.equal(ecoAdmission['build-1'].decision, 'defer');
  assert.ok(ecoAdmission['build-1'].reasonCodes.includes('eco-battery-preservation'));
  assert.equal(ecoAdmission['light-1'].decision, 'start');
  assert.ok(!ecoAdmission['light-1'].reasonCodes.includes('eco-battery-preservation'));

  const balanced = evaluateHardwareIntelligence(onBattery(80, { activeBuilds: queued }), { now: NOW, profile: 'balanced' });
  assert.equal(balanced.limits.maxConcurrency, 2);
  assert.equal(balanced.limits.cpuShare, 0.5);
  assert.ok(balanced.reasonCodes.includes('on-battery'));
  assert.ok(!balanced.reasonCodes.includes('eco-battery-preservation'));
  assert.equal(admissionMap(balanced)['build-1'].decision, 'start');

  const perf = evaluateHardwareIntelligence(onBattery(80), { now: NOW, profile: 'performance' });
  assert.equal(perf.limits.maxConcurrency, 2); // onBatteryMaxConcurrency
  assert.equal(perf.limits.cpuShare, 0.5);
  assert.ok(perf.reasonCodes.includes('on-battery'));
});

test('low battery (<=20%) caps concurrency at 1 and defers heavy work; AC charging is exempt', () => {
  const low = evaluateHardwareIntelligence(onBattery(20, {
    activeBuilds: [{ id: 'build-1', kind: 'build', state: 'queued', estimatedMemoryBytes: 1 * GIB }],
  }), { now: NOW, profile: 'balanced' });
  assert.equal(low.limits.maxConcurrency, 1);
  assert.ok(low.reasonCodes.includes('low-battery'));
  assert.equal(admissionMap(low)['build-1'].decision, 'defer');
  assert.ok(admissionMap(low)['build-1'].reasonCodes.includes('low-battery'));

  const justAbove = evaluateHardwareIntelligence(onBattery(21), { now: NOW, profile: 'balanced' });
  assert.ok(!justAbove.reasonCodes.includes('low-battery'));
  assert.equal(justAbove.limits.maxConcurrency, 2);

  const chargingAc = evaluateHardwareIntelligence(snapshot({
    power: { onAc: true, lowPowerMode: false },
    battery: { present: true, percent: 10, charging: true },
  }), { now: NOW, profile: 'balanced' });
  assert.ok(!chargingAc.reasonCodes.includes('low-battery'));
  assert.equal(chargingAc.limits.maxConcurrency, 2);

  const desktop = evaluateHardwareIntelligence(snapshot({ battery: { present: false } }), { now: NOW, profile: 'balanced' });
  assert.equal(desktop.availability.battery, 'available');
  assert.equal(desktop.limits.maxConcurrency, 2);
  assert.ok(!desktop.reasonCodes.includes('low-battery'));
  assert.equal(desktop.host.battery.percent, null);
});

test('low power mode caps concurrency and CPU share', () => {
  const report = evaluateHardwareIntelligence(snapshot({ power: { onAc: true, lowPowerMode: true } }), { now: NOW, profile: 'performance' });
  assert.equal(report.limits.maxConcurrency, 1);
  assert.equal(report.limits.cpuShare, 0.25);
  assert.ok(report.reasonCodes.includes('low-power-mode'));
  const explanation = report.explanations.find((entry) => entry.code === 'low-power-mode');
  assert.ok(explanation);
  assert.match(explanation.message, /Low Power Mode/);
});

test('thermal thresholds: fair halves, serious/critical cap at 1 and set the model budget to 0', () => {
  const fair = evaluateHardwareIntelligence(snapshot({ thermal: 'fair' }), { now: NOW, profile: 'performance' });
  assert.equal(fair.limits.maxConcurrency, 2);
  assert.equal(fair.limits.maxLoadedModels, 4);
  assert.ok(fair.reasonCodes.includes('thermal-fair'));

  const serious = evaluateHardwareIntelligence(snapshot({ thermal: 'serious' }), { now: NOW, profile: 'performance' });
  assert.equal(serious.limits.maxConcurrency, 1);
  assert.equal(serious.limits.maxLoadedModels, 0);
  assert.ok(serious.reasonCodes.includes('thermal-serious'));
  assert.match(serious.explanations.find((e) => e.code === 'thermal-serious').message, /never overridden/);

  const critical = evaluateHardwareIntelligence(snapshot({ thermal: 'critical' }), { now: NOW, profile: 'balanced' });
  assert.equal(critical.limits.maxConcurrency, 1);
  assert.equal(critical.limits.maxLoadedModels, 0);
  assert.ok(critical.reasonCodes.includes('thermal-critical'));
  assert.equal(critical.pressureLevel, 'critical');

  const eco = evaluateHardwareIntelligence(snapshot({ thermal: 'fair' }), { now: NOW, profile: 'eco' });
  assert.equal(eco.limits.maxConcurrency, 1); // floor(1/2) stays 1, never below 1 except headroom/fail-safe
});

test('CPU load per-core thresholds exact boundaries and custom threshold override', () => {
  const caution = evaluateHardwareIntelligence(snapshot({ cpu: { count: 10, loadAverage1m: 9 } }), { now: NOW, profile: 'performance' });
  assert.equal(caution.limits.maxConcurrency, 2);
  assert.ok(caution.reasonCodes.includes('cpu-load-caution'));
  assert.equal(caution.host.cpu.loadPerCore, 0.9);

  const belowCaution = evaluateHardwareIntelligence(snapshot({ cpu: { count: 10, loadAverage1m: 8.99 } }), { now: NOW, profile: 'performance' });
  assert.equal(belowCaution.limits.maxConcurrency, 4);
  assert.ok(!belowCaution.reasonCodes.includes('cpu-load-caution'));

  const critical = evaluateHardwareIntelligence(snapshot({ cpu: { count: 10, loadAverage1m: 15 } }), { now: NOW, profile: 'performance' });
  assert.equal(critical.limits.maxConcurrency, 1);
  assert.ok(critical.reasonCodes.includes('cpu-load-critical'));

  const belowCritical = evaluateHardwareIntelligence(snapshot({ cpu: { count: 10, loadAverage1m: 14.99 } }), { now: NOW, profile: 'performance' });
  assert.equal(belowCritical.limits.maxConcurrency, 2); // caution, not critical
  assert.ok(belowCritical.reasonCodes.includes('cpu-load-caution'));
  assert.ok(!belowCritical.reasonCodes.includes('cpu-load-critical'));

  const custom = evaluateHardwareIntelligence(snapshot({ cpu: { count: 10, loadAverage1m: 6 } }), {
    now: NOW,
    profile: 'balanced',
    thresholds: { cpuLoadPerCoreCaution: 0.5 },
  });
  assert.ok(custom.reasonCodes.includes('cpu-load-caution'));
  assert.equal(custom.limits.maxConcurrency, 1);
  assert.equal(custom.thresholds.cpuLoadPerCoreCaution, 0.5);
});

test('memory pressure warning halves and critical caps concurrency, setting model budget 0', () => {
  const warning = evaluateHardwareIntelligence(snapshot({ memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'warning' } }), { now: NOW, profile: 'balanced' });
  assert.equal(warning.limits.maxConcurrency, 1);
  assert.equal(warning.limits.maxLoadedModels, 2);
  assert.ok(warning.reasonCodes.includes('memory-pressure-warning'));
  assert.equal(warning.pressureLevel, 'caution');

  const critical = evaluateHardwareIntelligence(snapshot({ memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'critical' } }), { now: NOW, profile: 'balanced' });
  assert.equal(critical.limits.maxConcurrency, 1);
  assert.equal(critical.limits.maxLoadedModels, 0);
  assert.ok(critical.reasonCodes.includes('memory-pressure-critical'));
  assert.equal(critical.pressureLevel, 'critical');

  const warningPerf = evaluateHardwareIntelligence(snapshot({ memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'warning' } }), { now: NOW, profile: 'performance' });
  assert.equal(warningPerf.limits.maxConcurrency, 2);
});

test('memory free-percent thresholds use strict boundaries', () => {
  const caution = evaluateHardwareIntelligence(snapshot({ memory: { totalBytes: 100 * GIB, freeBytes: 19 * GIB, pressure: 'normal' } }), { now: NOW, profile: 'balanced' });
  assert.equal(caution.limits.maxConcurrency, 1);
  assert.ok(caution.reasonCodes.includes('memory-free-caution'));
  assert.ok(!caution.reasonCodes.includes('memory-free-critical'));
  assert.equal(caution.host.memory.freePercent, 19);

  const atCautionBoundary = evaluateHardwareIntelligence(snapshot({ memory: { totalBytes: 100 * GIB, freeBytes: 20 * GIB, pressure: 'normal' } }), { now: NOW, profile: 'balanced' });
  assert.ok(!atCautionBoundary.reasonCodes.includes('memory-free-caution'));
  // No free-percent throttle, but after the 16.5 GiB OS/UI reserve only 3.5 GiB
  // of headroom remains, so the memory-headroom cap still binds (floor(3.5/2) = 1).
  assert.ok(atCautionBoundary.reasonCodes.includes('memory-headroom'));
  assert.equal(atCautionBoundary.limits.maxConcurrency, 1);

  const critical = evaluateHardwareIntelligence(snapshot({ memory: { totalBytes: 100 * GIB, freeBytes: 9 * GIB, pressure: 'normal' } }), { now: NOW, profile: 'balanced' });
  // At <10% free the OS/UI reserve (16.5 GiB here) is already unreachable, so
  // the headroom cap reduces concurrency to 0 after the critical cap of 1.
  assert.equal(critical.limits.maxConcurrency, 0);
  assert.ok(critical.reasonCodes.includes('memory-headroom'));
  assert.equal(critical.limits.maxLoadedModels, 0);
  assert.ok(critical.reasonCodes.includes('memory-free-critical'));

  const atCriticalBoundary = evaluateHardwareIntelligence(snapshot({ memory: { totalBytes: 100 * GIB, freeBytes: 10 * GIB, pressure: 'normal' } }), { now: NOW, profile: 'balanced' });
  assert.ok(atCriticalBoundary.reasonCodes.includes('memory-free-caution'));
  assert.ok(!atCriticalBoundary.reasonCodes.includes('memory-free-critical'));
  assert.equal(atCriticalBoundary.limits.maxLoadedModels, 2);

  const overridden = evaluateHardwareIntelligence(snapshot({ memory: { totalBytes: 100 * GIB, freeBytes: 25 * GIB, pressure: 'normal' } }), {
    now: NOW,
    profile: 'balanced',
    thresholds: { memoryFreeCautionPercent: 30 },
  });
  assert.ok(overridden.reasonCodes.includes('memory-free-caution'));
});

test('swap usage threshold caps concurrency at 1', () => {
  const high = evaluateHardwareIntelligence(snapshot({ swap: { usedBytes: 90 * GIB, totalBytes: 100 * GIB } }), { now: NOW, profile: 'performance' });
  assert.equal(high.limits.maxConcurrency, 1);
  assert.ok(high.reasonCodes.includes('swap-used-high'));
  assert.equal(high.host.swap.usedPercent, 90);

  const okay = evaluateHardwareIntelligence(snapshot({ swap: { usedBytes: 80 * GIB, totalBytes: 100 * GIB } }), { now: NOW, profile: 'performance' });
  assert.equal(okay.limits.maxConcurrency, 4);
  assert.ok(!okay.reasonCodes.includes('swap-used-high'));

  const zeroTotal = evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'balanced' });
  assert.equal(zeroTotal.host.swap.usedPercent, 0);
  assert.equal(zeroTotal.availability.swap, 'available');
});

// --- memory reserve / per-job estimate / admission ----------------------------

test('memory headroom: OS/UI reserve and per-job estimate lower performance concurrency before exhaustion', () => {
  const report = evaluateHardwareIntelligence(snapshot({
    memory: { totalBytes: 64 * GIB, freeBytes: 20 * GIB, pressure: 'normal' },
  }), { now: NOW, profile: 'performance' });
  const expectedOs = Math.max(
    HARDWARE_INTELLIGENCE_THRESHOLDS.osReserveMinBytes,
    Math.ceil(64 * GIB * HARDWARE_INTELLIGENCE_THRESHOLDS.osReserveRatio),
  );
  assert.equal(report.memory.osReserveBytes, expectedOs);
  assert.equal(report.memory.uiReserveBytes, HARDWARE_INTELLIGENCE_THRESHOLDS.uiReserveBytes);
  assert.equal(report.memory.reserveBytes, expectedOs + HARDWARE_INTELLIGENCE_THRESHOLDS.uiReserveBytes);
  assert.equal(report.memory.availableForNewJobsBytes, 20 * GIB - report.memory.reserveBytes);
  assert.equal(report.memory.perJobEstimateBytes, HARDWARE_PROFILES.performance.defaultJobMemoryBytes);
  assert.equal(report.memory.memoryConcurrencyCap, 2);
  assert.equal(report.limits.maxConcurrency, 2);
  assert.ok(report.reasonCodes.includes('memory-headroom'));
  assert.match(report.explanations.find((e) => e.code === 'memory-headroom').message, /per-job estimate/);

  // balanced's per-job estimate (2 GiB) gives a cap of 4, above its profile cap
  // of 2, so memory is not the binding constraint there.
  const balanced = evaluateHardwareIntelligence(snapshot({
    memory: { totalBytes: 64 * GIB, freeBytes: 20 * GIB, pressure: 'normal' },
  }), { now: NOW, profile: 'balanced' });
  assert.equal(balanced.memory.memoryConcurrencyCap, 4);
  assert.equal(balanced.limits.maxConcurrency, 2);
  assert.ok(!balanced.reasonCodes.includes('memory-headroom'));

  // no headroom left: concurrency drops to 0 with an explanation
  const exhausted = evaluateHardwareIntelligence(snapshot({
    memory: { totalBytes: 64 * GIB, freeBytes: 10 * GIB, pressure: 'normal' },
  }), { now: NOW, profile: 'balanced' });
  assert.equal(exhausted.memory.availableForNewJobsBytes, 0);
  assert.equal(exhausted.memory.memoryConcurrencyCap, 0);
  assert.equal(exhausted.limits.maxConcurrency, 0);
  assert.ok(exhausted.reasonCodes.includes('memory-headroom'));
});

test('running-job growth reserve lowers headroom and can lower concurrency below 1', () => {
  const report = evaluateHardwareIntelligence(snapshot({
    memory: { totalBytes: 64 * GIB, freeBytes: 20 * GIB, pressure: 'normal' },
    activeBuilds: [{ id: 'run', kind: 'light', state: 'running', estimatedMemoryBytes: 8 * GIB, memoryBytes: 2 * GIB }],
  }), { now: NOW, profile: 'performance' });
  assert.equal(report.memory.runningJobEstimateBytes, 8 * GIB);
  assert.equal(report.memory.runningGrowthReserveBytes, 6 * GIB);
  assert.equal(
    report.memory.availableForNewJobsBytes,
    Math.max(0, 20 * GIB - report.memory.reserveBytes - 6 * GIB),
  );
  assert.equal(report.memory.memoryConcurrencyCap, 0);
  assert.equal(report.limits.maxConcurrency, 0);
  assert.ok(report.reasonCodes.includes('memory-headroom'));
  assert.equal(report.concurrency.active, 1);
  assert.equal(report.concurrency.availableSlots, 0);
});

test('memory admission defers a job that does not fit while a smaller queue entry still starts', () => {
  const report = evaluateHardwareIntelligence(snapshot({
    memory: { totalBytes: 64 * GIB, freeBytes: 20 * GIB, pressure: 'normal' },
    activeBuilds: [
      { id: 'big', kind: 'light', state: 'queued', estimatedMemoryBytes: 10 * GIB },
      { id: 'small', kind: 'light', state: 'queued', estimatedMemoryBytes: 1 * GIB },
      { id: 'small-2', kind: 'light', state: 'queued', estimatedMemoryBytes: 1 * GIB },
      { id: 'small-3', kind: 'light', state: 'queued', estimatedMemoryBytes: 1 * GIB },
    ],
  }), { now: NOW, profile: 'performance' });
  assert.equal(report.limits.maxConcurrency, 2);
  const admission = admissionMap(report);
  assert.equal(admission.big.decision, 'defer');
  assert.deepEqual(admission.big.reasonCodes, ['insufficient-memory-headroom']);
  assert.equal(admission.small.decision, 'start');
  assert.equal(admission['small-2'].decision, 'start');
  assert.equal(admission['small-3'].decision, 'defer');
  assert.ok(admission['small-3'].reasonCodes.includes('concurrency-cap'));
  assert.match(admission.big.explanation, /Estimated memory/);
  assert.match(admission.small.explanation, /^Start:/);
  assert.deepEqual(report.builds.admittedJobIds, ['small', 'small-2']);
  assert.equal(report.concurrency.queuedAdmitted, 2);
  assert.equal(report.concurrency.queuedDeferred, 2);
});

// --- missing / unknown / optional metrics --------------------------------------

test('missing required facts fail safe: concurrency 0, no admissions and no model releases', () => {
  const cases = [
    ['cpu', snapshot({ cpu: undefined })],
    ['load', snapshot({ cpu: { count: 8 } })],
    ['memory', snapshot({ memory: undefined })],
    ['memoryPressure', snapshot({ memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB } })],
    ['swap', snapshot({ swap: undefined })],
    ['thermal', snapshot({ thermal: undefined })],
    ['disk', snapshot({ disk: undefined })],
    ['power', snapshot({ power: undefined })],
    ['battery', snapshot({ battery: undefined })],
    ['activeBuilds', snapshot({ activeBuilds: undefined })],
  ];
  for (const [metric, snap] of cases) {
    const report = evaluateHardwareIntelligence(snap, { now: NOW, profile: 'balanced' });
    assert.equal(report.factsComplete, false, metric);
    assert.equal(report.failSafe.active, true, metric);
    assert.ok(report.missingRequiredMetrics.includes(metric), `${metric}: ${report.missingRequiredMetrics}`);
    assert.equal(report.limits.maxConcurrency, 0, metric);
    assert.ok(report.reasonCodes.includes('facts-incomplete'), metric);
    assert.ok(report.explanations.some((e) => e.code === 'facts-incomplete'), metric);
    assert.equal(report.pressureLevel, 'critical', metric);
  }

  const loaded = [
    { id: 'm-1', owner: 'shall', managed: true, idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-2', owner: 'shall', managed: true, idle: true, idleMs: 80 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-3', owner: 'shall', managed: true, idle: true, idleMs: 70 * MIN, bytes: 4 * GIB, state: 'loaded' },
  ];
  const blocked = evaluateHardwareIntelligence(snapshot({
    thermal: undefined,
    loadedModels: loaded,
    activeBuilds: [{ id: 'light-1', kind: 'light', state: 'queued', estimatedMemoryBytes: 256 * MIB }],
  }), { now: NOW, profile: 'balanced' });
  assert.equal(blocked.failSafe.active, true);
  assert.deepEqual(blocked.models.releaseIdleModelIds, []);
  assert.ok(blocked.models.blockedReasons.includes('facts-incomplete'));
  assert.equal(admissionMap(blocked)['light-1'].decision, 'defer');
  assert.deepEqual(admissionMap(blocked)['light-1'].reasonCodes, ['facts-incomplete']);
  assert.ok(blocked.explanations.some((e) => e.code === 'model-release-skipped'));
});

test('malformed required facts become unknown and fail safe', () => {
  const cases = [
    ['thermal', { thermal: 'hot' }],
    ['memory', { memory: { totalBytes: 64 * GIB, freeBytes: -1, pressure: 'normal' } }],
    ['load', { cpu: { count: 8, loadAverage1m: Number.NaN } }],
    ['cpu', { cpu: { count: 0, loadAverage1m: 1 } }],
    ['swap', { swap: { usedBytes: 10 * GIB, totalBytes: 5 * GIB } }],
    ['disk', { disk: { freeBytes: 600 * GIB, totalBytes: 500 * GIB } }],
    ['memoryPressure', { memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'panicking' } }],
    ['power', { power: { onAc: true, lowPowerMode: 'yes' } }],
    ['battery', { battery: { present: true } }],
    ['activeBuilds', { activeBuilds: 'not-an-array' }],
  ];
  for (const [metric, override] of cases) {
    const report = evaluateHardwareIntelligence(snapshot(override), { now: NOW, profile: 'balanced' });
    assert.equal(report.availability[metric], 'unknown', metric);
    assert.ok(report.unknownMetrics.includes(metric), `${metric}: ${report.unknownMetrics}`);
    assert.equal(report.failSafe.active, true, metric);
    assert.equal(report.limits.maxConcurrency, 0, metric);
  }
  // incomplete memory (free without total) is unknown, never guessed
  const partial = evaluateHardwareIntelligence(snapshot({ memory: { freeBytes: 40 * GIB } }), { now: NOW, profile: 'balanced' });
  assert.equal(partial.availability.memory, 'unknown');
  assert.equal(partial.failSafe.active, true);
});

test('optional metrics: unavailable GPU is informational; unavailable residency blocks only model work', () => {
  const report = evaluateHardwareIntelligence(snapshot({
    loadedModels: undefined,
    activeBuilds: [
      { id: 'load-m', kind: 'model-load', state: 'queued', modelId: 'm1', estimatedMemoryBytes: 1 * GIB },
      { id: 'light-1', kind: 'light', state: 'queued', estimatedMemoryBytes: 1 * GIB },
    ],
  }), { now: NOW, profile: 'balanced' });
  assert.equal(report.availability.modelResidency, 'unavailable');
  assert.ok(report.unavailableMetrics.includes('modelResidency'));
  assert.equal(report.factsComplete, true);
  assert.equal(report.failSafe.active, false);
  assert.equal(report.limits.maxConcurrency, 2);
  const admission = admissionMap(report);
  assert.equal(admission['load-m'].decision, 'defer');
  assert.ok(admission['load-m'].reasonCodes.includes('model-residency-unknown'));
  assert.equal(admission['light-1'].decision, 'start');
  assert.ok(report.models.blockedReasons.includes('model-residency-unavailable'));
  assert.ok(report.reasonCodes.includes('model-residency-unavailable'));
  assert.ok(report.explanations.some((e) => e.code === 'model-release-skipped'));

  const unknown = evaluateHardwareIntelligence(snapshot({ loadedModels: 'nope' }), { now: NOW, profile: 'balanced' });
  assert.equal(unknown.availability.modelResidency, 'unknown');
  assert.ok(unknown.unknownMetrics.includes('modelResidency'));
  assert.equal(unknown.failSafe.active, false); // optional metric: no global fail-safe
  assert.ok(unknown.models.blockedReasons.includes('model-residency-unknown'));
});

// --- serialization / disk reserve ---------------------------------------------

test('large engine builds and model loads are serialized; other heavy builds are not', () => {
  const active = [
    { id: 'b1', kind: 'engine-build', state: 'running' },
    { id: 'b2', kind: 'engine-build', state: 'queued' },
    { id: 'm1', kind: 'model-load', state: 'queued', modelId: 'model-a', estimatedMemoryBytes: 1 * GIB },
    { id: 'l1', kind: 'light', state: 'queued', estimatedMemoryBytes: 0.5 * GIB },
  ];
  const report = evaluateHardwareIntelligence(snapshot({ activeBuilds: active }), { now: NOW, profile: 'balanced' });
  assert.equal(report.builds.serializeLargeJobs, true);
  assert.equal(report.builds.maxLargeJobs, 1);
  assert.deepEqual(report.builds.activeLargeJobIds, ['b1']);
  assert.equal(report.builds.activeLarge, true);
  const admission = admissionMap(report);
  assert.equal(admission.b2.decision, 'defer');
  assert.ok(admission.b2.reasonCodes.includes('serialize-large-job'));
  assert.equal(admission.m1.decision, 'defer');
  assert.ok(admission.m1.reasonCodes.includes('serialize-large-job'));
  assert.equal(admission.l1.decision, 'start');
  assert.deepEqual(report.builds.admittedJobIds, ['l1']);
  assert.equal(report.concurrency.active, 1);
  assert.equal(report.concurrency.availableSlots, 1);

  // no large job active: only the first large job starts; the rest wait
  const queue = [
    { id: 'e1', kind: 'engine-build', state: 'queued' },
    { id: 'e2', kind: 'engine-build', state: 'queued' },
    { id: 'm1', kind: 'model-load', state: 'queued', modelId: 'model-a' },
    { id: 'l1', kind: 'light', state: 'queued' },
  ];
  const first = evaluateHardwareIntelligence(snapshot({ activeBuilds: queue }), { now: NOW, profile: 'balanced' });
  const firstMap = admissionMap(first);
  assert.equal(firstMap.e1.decision, 'start');
  assert.equal(firstMap.e2.decision, 'defer');
  assert.ok(firstMap.e2.reasonCodes.includes('serialize-large-job'));
  assert.equal(firstMap.m1.decision, 'defer');
  assert.ok(firstMap.m1.reasonCodes.includes('serialize-large-job'));
  assert.equal(firstMap.l1.decision, 'start');
  assert.deepEqual(first.builds.admittedJobIds, ['e1', 'l1']);

  // a non-large heavy "build" may run beside an active engine build
  const beside = evaluateHardwareIntelligence(snapshot({
    activeBuilds: [
      { id: 'eng', kind: 'engine-build', state: 'running' },
      { id: 'build-1', kind: 'build', state: 'queued' },
    ],
  }), { now: NOW, profile: 'balanced' });
  assert.equal(admissionMap(beside)['build-1'].decision, 'start');
  assert.ok(!admissionMap(beside)['build-1'].reasonCodes.includes('serialize-large-job'));
});

test('declared large jobs serialize; an active loading model-load blocks queued engine builds', () => {
  const report = evaluateHardwareIntelligence(snapshot({
    activeBuilds: [
      { id: 'run', kind: 'other', large: true, state: 'running' },
      { id: 'queued', kind: 'other', large: true, state: 'queued' },
    ],
  }), { now: NOW, profile: 'balanced' });
  assert.equal(admissionMap(report).queued.decision, 'defer');
  assert.ok(admissionMap(report).queued.reasonCodes.includes('serialize-large-job'));

  const loading = evaluateHardwareIntelligence(snapshot({
    activeBuilds: [
      { id: 'm-load', kind: 'model-load', state: 'loading', modelId: 'model-a' },
      { id: 'eng', kind: 'engine-build', state: 'queued' },
    ],
  }), { now: NOW, profile: 'balanced' });
  assert.deepEqual(loading.builds.activeLargeJobIds, ['m-load']);
  assert.equal(admissionMap(loading).eng.decision, 'defer');
  assert.ok(admissionMap(loading).eng.reasonCodes.includes('serialize-large-job'));
});

test('disk reserve: disk-heavy jobs stop at the reserve while light work continues', () => {
  const atReserve = evaluateHardwareIntelligence(snapshot({
    disk: { freeBytes: 50 * GIB, totalBytes: 1000 * GIB },
    activeBuilds: [
      { id: 'eng', kind: 'engine-build', state: 'queued' },
      { id: 'light', kind: 'light', state: 'queued' },
    ],
  }), { now: NOW, profile: 'balanced' });
  assert.equal(atReserve.disk.reserveBytes, 50 * GIB); // 5% of 1000 GiB > 10 GiB floor
  assert.equal(atReserve.disk.blocked, true);
  assert.equal(atReserve.disk.headroomBytes, 0);
  assert.ok(atReserve.reasonCodes.includes('disk-reserve'));
  assert.equal(atReserve.limits.maxConcurrency, 2); // disk does not lower general concurrency
  const admission = admissionMap(atReserve);
  assert.equal(admission.eng.decision, 'defer');
  assert.ok(admission.eng.reasonCodes.includes('disk-reserve'));
  assert.equal(admission.light.decision, 'start');

  const belowReserve = evaluateHardwareIntelligence(snapshot({
    disk: { freeBytes: 20 * GIB, totalBytes: 1000 * GIB },
    activeBuilds: [{ id: 'eng', kind: 'engine-build', state: 'queued' }],
  }), { now: NOW, profile: 'balanced' });
  assert.ok(belowReserve.disk.headroomBytes < 0);
  assert.equal(belowReserve.disk.blocked, true);

  const above = evaluateHardwareIntelligence(snapshot({
    disk: { freeBytes: 60 * GIB, totalBytes: 1000 * GIB },
    activeBuilds: [{ id: 'eng', kind: 'engine-build', state: 'queued' }],
  }), { now: NOW, profile: 'balanced' });
  assert.equal(above.disk.headroomBytes, 10 * GIB);
  assert.equal(above.disk.blocked, false);
  assert.equal(admissionMap(above).eng.decision, 'start');
  assert.ok(!above.reasonCodes.includes('disk-reserve'));
});

test('disk reserve: oversized disk job defers, snapshot reserve and thresholds are honored', () => {
  const report = evaluateHardwareIntelligence(snapshot({
    disk: { freeBytes: 80 * GIB, totalBytes: 1000 * GIB }, // headroom 30 GiB above the 50 GiB reserve
    activeBuilds: [
      { id: 'big-disk', kind: 'build', state: 'queued', diskBytes: 40 * GIB },
      { id: 'small-disk', kind: 'build', state: 'queued', diskBytes: 1 * GIB },
    ],
  }), { now: NOW, profile: 'balanced' });
  assert.equal(report.disk.headroomBytes, 30 * GIB);
  const admission = admissionMap(report);
  assert.equal(admission['big-disk'].decision, 'defer');
  assert.ok(admission['big-disk'].reasonCodes.includes('insufficient-disk-headroom'));
  assert.equal(admission['big-disk'].diskEstimateBytes, 40 * GIB);
  assert.equal(admission['small-disk'].decision, 'start');

  const snapshotReserve = evaluateHardwareIntelligence(snapshot({
    disk: { freeBytes: 60 * GIB, totalBytes: 1000 * GIB, reserveBytes: 70 * GIB },
    activeBuilds: [{ id: 'eng', kind: 'engine-build', state: 'queued' }],
  }), { now: NOW, profile: 'balanced' });
  assert.equal(snapshotReserve.disk.reserveBytes, 70 * GIB);
  assert.equal(snapshotReserve.disk.blocked, true);
  assert.equal(admissionMap(snapshotReserve).eng.decision, 'defer');
  assert.ok(admissionMap(snapshotReserve).eng.reasonCodes.includes('disk-reserve'));

  const overridden = evaluateHardwareIntelligence(snapshot({
    disk: { freeBytes: 80 * GIB, totalBytes: 1000 * GIB },
    activeBuilds: [{ id: 'eng', kind: 'engine-build', state: 'queued' }],
  }), { now: NOW, profile: 'balanced', thresholds: { diskReserveBytes: 100 * GIB, diskReservePercent: 0 } });
  assert.equal(overridden.disk.reserveBytes, 100 * GIB);
  assert.equal(overridden.disk.blocked, true);
  assert.equal(admissionMap(overridden).eng.decision, 'defer');
});

// --- model residency / release / cooldown -------------------------------------

test('model release: only idle managed models, oldest first, only enough to meet the budget', () => {
  const loaded = [
    { id: 'm-old', owner: 'shall', managed: true, idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-new', owner: 'shall', managed: true, idle: true, idleMs: 35 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-busy', owner: 'shall', managed: true, idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, busy: true, state: 'loaded' },
    { id: 'm-foreign', owner: 'other', idle: true, idleMs: 120 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-pinned', owner: 'shall', managed: true, idle: true, idleMs: 120 * MIN, bytes: 4 * GIB, pinned: true, state: 'loaded' },
  ];
  const report = evaluateHardwareIntelligence(snapshot({ loadedModels: loaded }), { now: NOW, profile: 'balanced' });
  assert.equal(report.models.budget, 2);
  assert.equal(report.models.loadedCount, 5);
  assert.equal(report.models.idleManagedCount, 2);
  assert.deepEqual(report.models.releaseIdleModelIds, ['m-old', 'm-new']);
  assert.deepEqual(report.models.releases.map((r) => r.id), ['m-old', 'm-new']);
  assert.ok(report.models.releases.every((r) => r.reasonCodes[0] === 'model-budget-exceeded'));
  assert.ok(report.reasonCodes.includes('model-release'));
  assert.ok(!report.models.releaseIdleModelIds.includes('m-busy'));
  assert.ok(!report.models.releaseIdleModelIds.includes('m-foreign'));
  assert.ok(!report.models.releaseIdleModelIds.includes('m-pinned'));
  assert.equal(report.models.budgetUnmet, true);
  assert.equal(report.models.remainingExcess, 1); // 3 excess - 2 releases = 1 that cannot be released
  assert.ok(report.explanations.some((e) => e.code === 'model-budget-unmet'));
  assert.equal(report.models.releaseIdleModelIds.length, 2);

  // loaded 3, budget 2 -> exactly one (oldest) is released
  const one = evaluateHardwareIntelligence(snapshot({ loadedModels: loaded.slice(0, 3) }), { now: NOW, profile: 'balanced' });
  assert.equal(one.models.loadedCount, 3);
  assert.deepEqual(one.models.releaseIdleModelIds, ['m-old']);
  assert.equal(one.models.remainingExcess, 0);
  assert.ok(!one.explanations.some((e) => e.code === 'model-budget-unmet'));
});

test('model release: non-idle, busy, pinned, foreign and still-loading models are never released', () => {
  const loaded = [
    { id: 'm-not-idle', owner: 'shall', managed: true, idle: false, idleMs: 999 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-idlems-below', owner: 'shall', managed: true, idle: null, idleMs: 5 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-loading', owner: 'shall', managed: true, idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, state: 'loading' },
    { id: 'm-unloading', owner: 'shall', managed: true, idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, state: 'unloading' },
    { id: 'm-busy', owner: 'shall', managed: true, idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, busy: true, state: 'loaded' },
    { id: 'm-pinned', owner: 'shall', managed: true, idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, pinned: true, state: 'loaded' },
    { id: 'm-foreign', owner: 'other', idle: true, idleMs: 120 * MIN, bytes: 4 * GIB, state: 'loaded' },
  ];
  const report = evaluateHardwareIntelligence(snapshot({ loadedModels: loaded }), { now: NOW, profile: 'eco' });
  assert.equal(report.models.budget, 1);
  assert.deepEqual(report.models.releaseIdleModelIds, []);
  assert.equal(report.models.budgetUnmet, true);
  assert.equal(report.models.remainingExcess, 6);
  assert.ok(report.explanations.some((e) => e.code === 'model-budget-unmet'));

  // idle: null with idleMs at/above the profile threshold is proven idle
  const proven = evaluateHardwareIntelligence(snapshot({
    loadedModels: [
      { id: 'm-a', owner: 'shall', managed: true, idle: null, idleMs: 30 * MIN, bytes: 4 * GIB, state: 'loaded' },
      { id: 'm-b', owner: 'shall', managed: true, idle: null, idleMs: 31 * MIN, bytes: 4 * GIB, state: 'loaded' },
    ],
  }), { now: NOW, profile: 'eco' });
  assert.deepEqual(proven.models.releaseIdleModelIds, ['m-b']);
});

test('model release: thermal serious sets budget 0 and releases all releasable idle managed models', () => {
  const loaded = [
    { id: 'm-1', owner: 'shall', managed: true, idle: true, idleMs: 10 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-2', owner: 'shall', managed: true, idle: true, idleMs: 20 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-3', owner: 'shall', managed: true, idle: true, idleMs: 30 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-foreign', owner: 'other', idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, state: 'loaded' },
  ];
  const report = evaluateHardwareIntelligence(snapshot({ thermal: 'serious', loadedModels: loaded }), { now: NOW, profile: 'balanced' });
  assert.equal(report.models.budget, 0);
  assert.deepEqual(report.models.releaseIdleModelIds, ['m-3', 'm-2', 'm-1']); // oldest idle first
  assert.ok(!report.models.releaseIdleModelIds.includes('m-foreign'));
  assert.equal(report.models.remainingExcess, 1);
  assert.ok(report.reasonCodes.includes('thermal-serious'));
  assert.ok(report.reasonCodes.includes('model-release'));
});

test('idle model release callback fires once per release event; cooldown blocks reload cycling', () => {
  const models = [
    { id: 'm-a', owner: 'shall', managed: true, idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-b', owner: 'shall', managed: true, idle: true, idleMs: 40 * MIN, bytes: 4 * GIB, state: 'loaded' },
    { id: 'm-x', owner: 'other', idle: true, idleMs: 200 * MIN, bytes: 4 * GIB, state: 'loaded' },
  ];
  const calls = [];
  const first = runHardwareIntelligenceCycle(snapshot({ loadedModels: models }), {
    now: NOW,
    profile: 'balanced',
    releaseIdleModel: (id) => calls.push(id),
  });
  assert.deepEqual(first.report.models.releaseIdleModelIds, ['m-a']); // balanced budget 2, loaded 3 -> oldest idle
  assert.deepEqual(first.releasedModelIds, ['m-a']);
  assert.deepEqual(calls, ['m-a']);
  assert.equal(first.state.modelLifecycle['m-a'].awaitingUnload, true);
  assert.equal(first.state.modelLifecycle['m-a'].releaseCount, 1);

  // same snapshot, 1s later: the unload has not been observed yet -> no new callback
  const second = runHardwareIntelligenceCycle(snapshot({ loadedModels: models }), {
    now: at(1000),
    profile: 'balanced',
    state: first.state,
    releaseIdleModel: (id) => calls.push(id),
  });
  assert.deepEqual(second.report.models.releaseIdleModelIds, []);
  assert.deepEqual(second.report.models.pendingReleaseIds, ['m-a']);
  assert.equal(second.report.models.remainingExcess, 0); // the pending release counts toward excess
  assert.deepEqual(calls, ['m-a']);

  // unload observed: the pending flag clears; a reload request is blocked for the cooldown
  const unloaded = snapshot({
    loadedModels: models.filter((model) => model.id !== 'm-a'),
    activeBuilds: [{ id: 'load-a', kind: 'model-load', state: 'queued', modelId: 'm-a', estimatedMemoryBytes: 1 * GIB }],
  });
  const duringCooldown = evaluateHardwareIntelligence(unloaded, { now: at(60 * SECOND), profile: 'balanced', state: second.state });
  assert.equal(duringCooldown.state.modelLifecycle['m-a'].awaitingUnload, false);
  const blockedLoad = admissionMap(duringCooldown)['load-a'];
  assert.equal(blockedLoad.decision, 'defer');
  assert.ok(blockedLoad.reasonCodes.includes('model-reload-cooldown'));
  assert.match(blockedLoad.explanation, /prevent load\/unload cycling/);

  // after the 5 minute cooldown the reload is admitted and the load start is recorded
  const afterCooldown = evaluateHardwareIntelligence(unloaded, { now: at(5 * MIN), profile: 'balanced', state: duringCooldown.state });
  assert.equal(admissionMap(afterCooldown)['load-a'].decision, 'start');
  assert.equal(afterCooldown.state.modelLifecycle['m-a'].lastLoadStartedAt, at(5 * MIN));
});

test('minimum residency after an admitted model load prevents immediate unload churn', () => {
  const seeded = evaluateHardwareIntelligence(snapshot({
    activeBuilds: [{ id: 'load-x', kind: 'model-load', state: 'queued', modelId: 'm-x', estimatedMemoryBytes: 1 * GIB }],
  }), { now: NOW, profile: 'eco' });
  assert.equal(seeded.builds.admission[0].decision, 'start');
  assert.equal(seeded.state.modelLifecycle['m-x'].lastLoadStartedAt, NOW);

  const loadedX = snapshot({
    loadedModels: [
      { id: 'm-x', owner: 'shall', managed: true, idle: true, idleMs: 30 * MIN, bytes: 4 * GIB, state: 'loaded' },
      { id: 'm-y', owner: 'shall', managed: true, idle: true, idleMs: 30 * MIN, bytes: 4 * GIB, state: 'loaded' },
    ],
  });
  const early = evaluateHardwareIntelligence(loadedX, { now: at(30 * SECOND), profile: 'eco', state: seeded.state });
  assert.ok(!early.models.releaseIdleModelIds.includes('m-x')); // min residency 2 minutes
  assert.deepEqual(early.models.releaseIdleModelIds, ['m-y']);

  const later = evaluateHardwareIntelligence(loadedX, { now: at(2 * MIN), profile: 'eco', state: seeded.state });
  assert.deepEqual(later.models.releaseIdleModelIds, ['m-x']);
});

// --- recovery hysteresis / explanations ---------------------------------------

test('recovery hysteresis: improvement must be sustained for recoverySustainMs and honor cooldownMs', () => {
  const warn = snapshot({ memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'warning' } });
  const r0 = evaluateHardwareIntelligence(warn, { now: NOW, profile: 'balanced' });
  assert.equal(r0.limits.maxConcurrency, 1);
  assert.equal(r0.transition.type, 'initial');
  assert.equal(r0.state.lastThrottleAt, NOW);

  const r1 = evaluateHardwareIntelligence(snapshot(), { now: at(10 * SECOND), profile: 'balanced', state: r0.state });
  assert.equal(r1.transition.type, 'pending-recovery');
  assert.equal(r1.limits.maxConcurrency, 1);
  assert.equal(r1.transition.eligibleAt, at(130 * SECOND)); // 10s + 120s sustain (cooldown ends at 60s)
  assert.ok(r1.reasonCodes.includes('recovery-pending'));
  assert.ok(r1.explanations.some((e) => e.code === 'recovery-pending'));

  const r2 = evaluateHardwareIntelligence(snapshot(), { now: at(129 * SECOND), profile: 'balanced', state: r1.state });
  assert.equal(r2.transition.type, 'pending-recovery');
  assert.equal(r2.limits.maxConcurrency, 1);
  assert.equal(r2.transition.eligibleAt, at(130 * SECOND));
  assert.equal(r2.state.pendingRelax.since, at(10 * SECOND));

  const r3 = evaluateHardwareIntelligence(snapshot(), { now: at(130 * SECOND), profile: 'balanced', state: r2.state });
  assert.equal(r3.transition.type, 'recovery');
  assert.equal(r3.limits.maxConcurrency, 2);
  assert.equal(r3.state.pendingRelax, null);
  assert.ok(r3.reasonCodes.includes('recovery-applied'));
  const relaxed = r3.explanations.find((e) => e.code === 'limits-relaxed');
  assert.ok(relaxed);
  assert.equal(relaxed.kind, 'recovery');
  assert.match(relaxed.message, /concurrency 1/);
  assert.match(relaxed.message, /concurrency 2/);
  assert.ok(r3.explanations.some((e) => e.code === 'memory-pressure-warning-relieved' && e.kind === 'recovery'));
  assert.equal(r3.pressureLevel, 'nominal');

  const after = evaluateHardwareIntelligence(snapshot(), { now: at(131 * SECOND), profile: 'balanced', state: r3.state });
  assert.equal(after.transition.type, 'none');
  assert.equal(after.limits.maxConcurrency, 2);
});

test('flapping observations reset the pending recovery window', () => {
  const warn = snapshot({ memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'warning' } });
  const r0 = evaluateHardwareIntelligence(warn, { now: NOW, profile: 'balanced' });
  const r1 = evaluateHardwareIntelligence(snapshot(), { now: at(10 * SECOND), profile: 'balanced', state: r0.state });
  assert.equal(r1.transition.type, 'pending-recovery');

  const r2 = evaluateHardwareIntelligence(warn, { now: at(20 * SECOND), profile: 'balanced', state: r1.state });
  assert.equal(r2.transition.type, 'none');
  assert.equal(r2.limits.maxConcurrency, 1);
  assert.equal(r2.state.pendingRelax, null);

  const r3 = evaluateHardwareIntelligence(snapshot(), { now: at(30 * SECOND), profile: 'balanced', state: r2.state });
  assert.equal(r3.transition.type, 'pending-recovery');
  assert.equal(r3.transition.eligibleAt, at(150 * SECOND)); // restarts from 30s

  const r4 = evaluateHardwareIntelligence(snapshot(), { now: at(149 * SECOND), profile: 'balanced', state: r3.state });
  assert.equal(r4.transition.type, 'pending-recovery');
  const r5 = evaluateHardwareIntelligence(snapshot(), { now: at(150 * SECOND), profile: 'balanced', state: r4.state });
  assert.equal(r5.transition.type, 'recovery');
  assert.equal(r5.limits.maxConcurrency, 2);
});

test('tightening applies immediately even while a relaxation is pending', () => {
  const warn = snapshot({ memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'warning' } });
  const r0 = evaluateHardwareIntelligence(warn, { now: NOW, profile: 'balanced' });
  const pending = evaluateHardwareIntelligence(snapshot(), { now: at(10 * SECOND), profile: 'balanced', state: r0.state });
  assert.equal(pending.transition.type, 'pending-recovery');

  const tightened = evaluateHardwareIntelligence(snapshot({ thermal: 'critical' }), { now: at(20 * SECOND), profile: 'balanced', state: pending.state });
  assert.equal(tightened.transition.type, 'tighten');
  assert.equal(tightened.transition.changed, true);
  assert.equal(tightened.limits.maxConcurrency, 1);
  assert.equal(tightened.limits.maxLoadedModels, 0);
  assert.equal(tightened.state.pendingRelax, null);
  assert.ok(tightened.reasonCodes.includes('thermal-critical'));
  assert.ok(tightened.explanations.some((e) => e.code === 'limits-tightened'));
  assert.equal(tightened.state.lastThrottleAt, at(20 * SECOND));
});

test('profile change applies the new target immediately and resets pending recovery', () => {
  const warn = snapshot({ memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'warning' } });
  const r0 = evaluateHardwareIntelligence(warn, { now: NOW, profile: 'balanced' });
  const pending = evaluateHardwareIntelligence(snapshot(), { now: at(10 * SECOND), profile: 'balanced', state: r0.state });
  assert.equal(pending.transition.type, 'pending-recovery');

  const perf = evaluateHardwareIntelligence(snapshot(), { now: at(20 * SECOND), profile: 'performance', state: pending.state });
  assert.equal(perf.transition.type, 'profile-change');
  assert.equal(perf.limits.maxConcurrency, 4);
  assert.equal(perf.limits.cpuShare, 0.75);
  assert.equal(perf.limits.maxLoadedModels, 4);
  assert.equal(perf.state.pendingRelax, null);
  assert.equal(perf.state.requestedProfile, 'performance');
  assert.ok(perf.explanations.some((e) => e.code === 'profile-changed'));

  const eco = evaluateHardwareIntelligence(snapshot(), { now: at(30 * SECOND), profile: 'eco', state: perf.state });
  assert.equal(eco.transition.type, 'profile-change');
  assert.equal(eco.limits.maxConcurrency, 1);
  assert.equal(eco.limits.cpuShare, 0.25);
  assert.equal(eco.limits.maxLoadedModels, 1);
  assert.equal(eco.transition.direction, 'mixed');
});

test('every throttle and recovery is explained with code, kind, severity and observed numbers', () => {
  const warn = evaluateHardwareIntelligence(snapshot({
    memory: { totalBytes: 64 * GIB, freeBytes: 40 * GIB, pressure: 'warning' },
  }), { now: NOW, profile: 'balanced' });
  const pressure = warn.explanations.find((entry) => entry.code === 'memory-pressure-warning');
  assert.ok(pressure);
  assert.equal(pressure.kind, 'throttle');
  assert.equal(pressure.severity, 'caution');
  assert.match(pressure.message, /warning/);
  assert.match(pressure.message, /halved/);

  const serious = evaluateHardwareIntelligence(snapshot({ thermal: 'serious' }), { now: NOW, profile: 'balanced' });
  const thermal = serious.explanations.find((entry) => entry.code === 'thermal-serious');
  assert.equal(thermal.severity, 'warning');
  assert.match(thermal.message, /serious/);
  assert.match(thermal.message, /never overridden/);

  const headroom = evaluateHardwareIntelligence(snapshot({
    memory: { totalBytes: 64 * GIB, freeBytes: 20 * GIB, pressure: 'normal' },
  }), { now: NOW, profile: 'performance' });
  const mem = headroom.explanations.find((entry) => entry.code === 'memory-headroom');
  assert.ok(mem);
  assert.match(mem.message, /GiB/);
  assert.match(mem.message, /capped at 2/);

  for (const report of [warn, serious, headroom]) {
    for (const entry of report.explanations) {
      assert.equal(typeof entry.code, 'string');
      assert.equal(typeof entry.kind, 'string');
      assert.ok(['info', 'caution', 'warning', 'critical'].includes(entry.severity));
      assert.equal(typeof entry.message, 'string');
      assert.ok(entry.message.length > 0);
    }
  }

  const admitted = evaluateHardwareIntelligence(snapshot({
    activeBuilds: [{ id: 'light-1', kind: 'light', state: 'queued', estimatedMemoryBytes: 256 * MIB }],
  }), { now: NOW, profile: 'balanced' });
  assert.match(admitted.builds.admission[0].explanation, /^Start:/);
  assert.equal(admitted.builds.admission[0].decision, 'start');
});

// --- helpers / state / robustness ---------------------------------------------

test('estimateJobMemoryBytes precedence and classifyHardwareJob classification', () => {
  assert.deepEqual(estimateJobMemoryBytes({ kind: 'engine-build' }), {
    bytes: HARDWARE_JOB_MEMORY_ESTIMATES['engine-build'],
    source: 'kind-default',
  });
  assert.deepEqual(estimateJobMemoryBytes({ kind: 'light', estimatedMemoryBytes: 12345 }), { bytes: 12345, source: 'declared' });
  assert.deepEqual(estimateJobMemoryBytes({ kind: 'model-load', modelBytes: 3 * GIB }), { bytes: 3 * GIB, source: 'model-bytes' });
  assert.deepEqual(estimateJobMemoryBytes({ kind: 'model-load' }), {
    bytes: HARDWARE_INTELLIGENCE_THRESHOLDS.largeJobMemoryBytes,
    source: 'kind-default',
  });
  assert.equal(estimateJobMemoryBytes({ kind: 'unknown-kind' }, { profile: 'eco' }).bytes, HARDWARE_PROFILES.eco.defaultJobMemoryBytes);
  assert.equal(estimateJobMemoryBytes({ kind: 'unknown-kind' }, { profile: 'eco' }).source, 'profile-default');
  assert.equal(
    estimateJobMemoryBytes({ kind: 'model-load' }, { thresholds: { largeJobMemoryBytes: 2 * GIB } }).bytes,
    2 * GIB,
  );

  const engine = classifyHardwareJob({ id: 'e', kind: 'engine-build' });
  assert.equal(engine.large, true);
  assert.equal(engine.heavy, true);
  assert.equal(engine.diskHeavy, true);
  const build = classifyHardwareJob({ id: 'b', kind: 'build' });
  assert.equal(build.large, false);
  assert.equal(build.heavy, true);
  assert.equal(build.diskHeavy, true);
  const light = classifyHardwareJob({ id: 'l', kind: 'light' });
  assert.equal(light.large, false);
  assert.equal(light.heavy, false);
  assert.equal(light.diskHeavy, false);
  assert.equal(classifyHardwareJob({ id: 'o', kind: 'other', large: true }).large, true);
  assert.equal(classifyHardwareJob({ id: 'd', kind: 'download' }).diskHeavy, true);
  const bigOther = classifyHardwareJob({ id: 'big', kind: 'other', estimatedMemoryBytes: 7 * GIB });
  assert.equal(bigOther.large, true);
  assert.equal(bigOther.heavy, true);
  expectErrorCode(() => classifyHardwareJob({ kind: 'light' }), 'hardware-intelligence/invalid-job');
  expectErrorCode(() => estimateJobMemoryBytes(null), 'hardware-intelligence/invalid-job');
  expectErrorCode(() => estimateJobMemoryBytes({ kind: 'light' }, { profile: 'turbo' }), 'hardware-intelligence/invalid-profile');
});

test('state validation round-trips, rejects tampering and continues an evaluation', () => {
  const report = evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'balanced' });
  const state = roundTrip(report.state);
  assert.equal(assertHardwareIntelligenceState(state), true);
  assert.deepEqual(parseHardwareIntelligenceState(JSON.stringify(state)), state);

  const again = evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'balanced', state });
  assert.equal(again.transition.type, 'none');
  assert.equal(again.limits.maxConcurrency, report.limits.maxConcurrency);
  assert.deepEqual(again.reasonCodes, []);

  expectErrorCode(() => assertHardwareIntelligenceState({ ...state, version: 2 }), 'hardware-intelligence/invalid-state');
  expectErrorCode(() => assertHardwareIntelligenceState({ ...state, format: 'wrong' }), 'hardware-intelligence/invalid-state');
  expectErrorCode(() => assertHardwareIntelligenceState({ ...state, requestedProfile: 'turbo' }), 'hardware-intelligence/invalid-state');
  expectErrorCode(() => assertHardwareIntelligenceState({ ...state, limits: { ...state.limits, maxConcurrency: -1 } }), 'hardware-intelligence/invalid-state');
  expectErrorCode(() => assertHardwareIntelligenceState({ ...state, lastThrottleAt: 'nope' }), 'hardware-intelligence/invalid-state');
  expectErrorCode(() => assertHardwareIntelligenceState({ ...state, pendingRelax: { limits: state.limits, since: 'nope' } }), 'hardware-intelligence/invalid-state');
  expectErrorCode(() => assertHardwareIntelligenceState({ ...state, modelLifecycle: [] }), 'hardware-intelligence/invalid-state');
  expectErrorCode(() => parseHardwareIntelligenceState('{'), 'hardware-intelligence/invalid-state');
  expectErrorCode(() => parseHardwareIntelligenceState({}), 'hardware-intelligence/invalid-state');
  expectErrorCode(
    () => evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'balanced', state: { ...state, format: 'x' } }),
    'hardware-intelligence/invalid-state',
  );
});

test('invalid inputs and thresholds throw structured errors by code', () => {
  expectErrorCode(() => evaluateHardwareIntelligence(null), 'hardware-intelligence/invalid-input');
  expectErrorCode(() => evaluateHardwareIntelligence([], {}), 'hardware-intelligence/invalid-input');
  expectErrorCode(() => evaluateHardwareIntelligence(snapshot(), null), 'hardware-intelligence/invalid-input');
  expectErrorCode(() => evaluateHardwareIntelligence(snapshot(), { now: 'not-a-date' }), 'hardware-intelligence/invalid-input');
  expectErrorCode(() => evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'turbo' }), 'hardware-intelligence/invalid-profile');
  expectErrorCode(
    () => evaluateHardwareIntelligence(snapshot(), { now: NOW, thresholds: { unknownKey: 1 } }),
    'hardware-intelligence/invalid-thresholds',
  );
  expectErrorCode(
    () => evaluateHardwareIntelligence(snapshot(), { now: NOW, thresholds: { memoryFreeCautionPercent: 200 } }),
    'hardware-intelligence/invalid-thresholds',
  );
  expectErrorCode(
    () => evaluateHardwareIntelligence(snapshot(), { now: NOW, thresholds: { memoryFreeCriticalPercent: 30, memoryFreeCautionPercent: 20 } }),
    'hardware-intelligence/invalid-thresholds',
  );
  expectErrorCode(
    () => evaluateHardwareIntelligence(snapshot(), { now: NOW, thresholds: { cpuLoadPerCoreCritical: 0.1, cpuLoadPerCoreCaution: 0.9 } }),
    'hardware-intelligence/invalid-thresholds',
  );
  expectErrorCode(
    () => evaluateHardwareIntelligence(snapshot(), { now: NOW, thresholds: { recoverySustainMs: 1.5 } }),
    'hardware-intelligence/invalid-thresholds',
  );
  expectErrorCode(
    () => evaluateHardwareIntelligence(snapshot(), { now: NOW, thresholds: { onBatteryMaxConcurrency: 0 } }),
    'hardware-intelligence/invalid-thresholds',
  );
  expectErrorCode(
    () => runHardwareIntelligenceCycle(snapshot(), { now: NOW, releaseIdleModel: 'nope' }),
    'hardware-intelligence/invalid-input',
  );
  // zero-valued cooldowns/sustain and zero thresholds are allowed
  const zero = evaluateHardwareIntelligence(snapshot(), { now: NOW, thresholds: { cooldownMs: 0, recoverySustainMs: 0, uiReserveBytes: 0 } });
  assert.equal(zero.factsComplete, true);
});

test('inputs are not mutated and the same inputs always produce the same report', () => {
  const snap = deepFreeze(snapshot({
    memory: { totalBytes: 64 * GIB, freeBytes: 20 * GIB, pressure: 'warning' },
    activeBuilds: [
      { id: 'e1', kind: 'engine-build', state: 'queued' },
      { id: 'l1', kind: 'light', state: 'queued', estimatedMemoryBytes: 256 * MIB },
    ],
    loadedModels: [
      { id: 'm-1', owner: 'shall', managed: true, idle: true, idleMs: 90 * MIN, bytes: 4 * GIB, state: 'loaded' },
      { id: 'm-2', owner: 'shall', managed: true, idle: true, idleMs: 80 * MIN, bytes: 4 * GIB, state: 'loaded' },
      { id: 'm-3', owner: 'shall', managed: true, idle: true, idleMs: 70 * MIN, bytes: 4 * GIB, state: 'loaded' },
    ],
  }));
  const options = deepFreeze({ now: NOW, profile: 'performance', thresholds: { cooldownMs: 1000 } });
  const before = JSON.stringify(snap);
  const first = evaluateHardwareIntelligence(snap, options);
  const second = evaluateHardwareIntelligence(snap, options);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(snap), before);

  const frozenState = deepFreeze(JSON.parse(JSON.stringify(first.state)));
  // A healthy snapshot is a genuine improvement over the warning snapshot, so
  // the relaxation is pending rather than applied immediately.
  const third = evaluateHardwareIntelligence(snapshot(), { now: at(1000), profile: 'performance', state: frozenState });
  assert.ok(third);
  assert.equal(third.transition.type, 'pending-recovery');
});

test('flat alias snapshot fields normalise like the nested contract', () => {
  const flat = {
    cpuCount: 8,
    loadAverage1m: 1,
    totalMemoryBytes: 64 * GIB,
    freeMemoryBytes: 40 * GIB,
    memoryPressure: 'normal',
    swapUsedBytes: 0,
    swapTotalBytes: 0,
    thermal: 'nominal',
    diskFreeBytes: 500 * GIB,
    diskTotalBytes: 1000 * GIB,
    power: { onAc: true, lowPowerMode: false },
    battery: { present: true, percent: 80, charging: false },
    loadedModels: [],
    activeBuilds: [],
  };
  const aliased = evaluateHardwareIntelligence(flat, { now: NOW, profile: 'balanced' });
  const nested = evaluateHardwareIntelligence(snapshot(), { now: NOW, profile: 'balanced' });
  assert.equal(aliased.factsComplete, true);
  assert.deepEqual(aliased.availability, nested.availability);
  assert.equal(aliased.limits.maxConcurrency, nested.limits.maxConcurrency);
  assert.equal(aliased.host.cpu.cores, 8);
  assert.equal(aliased.host.memory.totalBytes, 64 * GIB);
  assert.equal(aliased.host.disk.freeBytes, 500 * GIB);
  assert.equal(aliased.host.swap.totalBytes, 0);

  // a flat load.perCore value is multiplied by the CPU count
  const perCore = evaluateHardwareIntelligence({
    ...flat,
    loadAverage1m: undefined,
    load: { perCore: 0.5 },
  }, { now: NOW, profile: 'balanced' });
  assert.equal(perCore.host.cpu.loadAverage1m, 4);
});

test('advisory policy: no thermal override and no cloud shift are represented in every report', () => {
  const report = evaluateHardwareIntelligence(snapshot({ thermal: 'critical', memory: { totalBytes: 64 * GIB, freeBytes: 20 * GIB, pressure: 'critical' } }), { now: NOW, profile: 'performance' });
  assert.equal(report.policy.neverOverridesThermalControls, true);
  assert.equal(report.policy.neverShiftsWorkloadsToCloud, true);
  assert.equal(report.policy.cloudFallback, 'disabled');
  assert.equal(report.policy.advisoryOnly, true);
  assert.equal(report.policy.neverKillsProcesses, true);
  assert.equal(report.policy.neverMutatesSystemSettings, true);
  assert.equal(report.profile.autoAdjusted, false); // never silently switches profile
  assert.equal(report.profile.requested, 'performance');
  assert.equal(report.profile.effective, 'performance');
  // every limit decision is a plain serialisable report; no executable action
  assert.equal(JSON.stringify(report).includes('function'), false);
  assert.deepEqual(roundTrip(JSON.parse(JSON.stringify(report))).limits, report.limits);
});

test('module source is self-contained and pure (no imports, timers, randomness or network)', async () => {
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../src/hardwareIntelligence.js', import.meta.url), 'utf8');
  assert.equal(/^\s*import\s/m.test(source), false);
  assert.equal(/\brequire\s*\(/.test(source), false);
  for (const needle of ['node:fs', 'node:child_process', 'node:net', 'node:http', 'Math.random', 'setTimeout', 'setInterval', 'fetch(']) {
    assert.equal(source.includes(needle), false, `unexpected impure API: ${needle}`);
  }
});

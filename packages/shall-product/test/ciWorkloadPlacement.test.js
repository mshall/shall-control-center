// Tests for the pure CI workload placement planner (DEVICE-B-CI-PLACEMENT).
// Deterministic: every timestamp is a literal, no clock/random/fs/network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CI_WORKLOAD_PLACEMENT_POLICY_VERSION,
  CI_WORKLOAD_PLACEMENT_REPORT_SCHEMA,
  CI_WORKLOAD_PLACEMENT_REPORT_VERSION,
  CI_WORKLOAD_PLACEMENT_REASONS,
  CI_WORKLOAD_PLACEMENT_POLICY,
  CIWorkloadPlacementError,
  resolveCIWorkloadPlacementPolicy,
  planCIWorkloadPlacement,
} from '../src/ciWorkloadPlacement.js';

const NOW = '2026-12-26T01:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const minutesAgo = (minutes) => new Date(NOW_MS - minutes * 60_000).toISOString();

const A_ID = 'device-a-m5';
const B_ID = 'device-b-intel';

function deviceA(overrides = {}) {
  return {
    id: A_ID,
    arch: 'arm64',
    os: 'macos',
    runtimes: { node: '24.15.0', python: '3.12.0' },
    toolchains: { git: '2.45.0', cmake: '3.29.0' },
    cpuCores: 12,
    load: 1.2,
    availableMemoryBytes: 24 * GIB,
    freeDiskBytes: 200 * GIB,
    thermal: 'nominal',
    power: { onAc: true, batteryPercent: 100 },
    memoryPressure: 'nominal',
    ci: { running: 0, pending: 0 },
    kiorly: { active: false, foreground: false, priority: 'normal', reservation: false },
    network: { stability: 'stable' },
    gpu: true,
    nativeFrameworks: ['metal', 'xcode'],
    ...overrides,
  };
}

function deviceB(overrides = {}) {
  return {
    id: B_ID,
    arch: 'x86_64',
    os: 'macos',
    runtimes: { node: '24.15.0', python: '3.11.0' },
    toolchains: { git: '2.45.0', cmake: '3.29.0' },
    cpuCores: 6,
    load: 0.4,
    availableMemoryBytes: 12 * GIB,
    freeDiskBytes: 120 * GIB,
    thermal: 'nominal',
    power: { onAc: true, batteryPercent: 100 },
    memoryPressure: 'nominal',
    ci: { running: 0, pending: 0 },
    network: { stability: 'stable' },
    gpu: false,
    nativeFrameworks: ['intel-oneapi'],
    ...overrides,
  };
}

function workload(overrides = {}) {
  return {
    id: 'w-arm-unit',
    taskId: 'task-1',
    kind: 'unit',
    requiredArchitectures: ['arm64'],
    os: ['macos'],
    runtimes: { node: '>=24' },
    toolchains: { git: '>=2.40' },
    estimatedCpuSec: 300,
    estimatedMemoryBytes: 2 * GIB,
    estimatedDiskBytes: 4 * GIB,
    priority: 50,
    resumable: false,
    needsGpu: false,
    nativeFrameworks: [],
    projectId: 'vanthor',
    createdAt: NOW,
    ...overrides,
  };
}

const universal = ['universal'];

function plan(options) {
  return planCIWorkloadPlacement({ now: NOW, ...options });
}

function byId(report) {
  return Object.fromEntries(report.decisions.map((decision) => [decision.workloadId, decision]));
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function blockerCodes(decision) {
  return decision.consideredDevices.flatMap((entry) => entry.blockers.map((b) => b.code));
}

// ---------------------------------------------------------------------------
// Kiorly priority on the shared Device A
// ---------------------------------------------------------------------------

test('Kiorly active defers an arm64-only Vanthor CI job on shared Device A', () => {
  const report = plan({
    devices: [deviceA({ kiorly: { active: true } })],
    workloads: [workload()],
  });
  assert.equal(report.decisions.length, 1);
  const decision = report.decisions[0];
  assert.equal(decision.decision, 'deferred');
  assert.equal(decision.reasonCode, CI_WORKLOAD_PLACEMENT_REASONS.DEFER_KIORLY_PRIORITY);
  assert.equal(decision.deviceId, null);
  assert.ok(blockerCodes(decision).includes('defer_kiorly_priority'));
});

test('Kiorly active leaves Device B placement allowed for a universal unit job', () => {
  const report = plan({
    devices: [deviceA({ kiorly: { active: true } }), deviceB()],
    workloads: [workload({ requiredArchitectures: universal })],
  });
  const decision = report.decisions[0];
  assert.equal(decision.decision, 'placed');
  assert.equal(decision.deviceId, B_ID);
  assert.equal(decision.reasonCode, 'placed');
});

test('Kiorly foreground, high priority, reservation, host load and memory pressure all defer on A', () => {
  const variants = [
    { kiorly: { foreground: true } },
    { kiorly: { priority: 'high' } },
    { kiorly: { reservation: true } },
    { kiorly: { reservedMemoryBytes: 2 * GIB } },
    { load: 10 }, // 10 / 12 = 0.83 > kiorly.loadPerCoreDefer 0.75
    { memoryPressure: 'warning' },
  ];
  for (const variant of variants) {
    const report = plan({ devices: [deviceA(variant)], workloads: [workload()] });
    const decision = report.decisions[0];
    assert.equal(decision.decision, 'deferred', JSON.stringify(variant));
    assert.equal(decision.reasonCode, 'defer_kiorly_priority', JSON.stringify(variant));
  }
});

test('architecture-pinned A work is admitted while Kiorly is busy only with explicit policy opt-in', () => {
  const busyA = deviceA({ kiorly: { active: true } });
  const strict = plan({ devices: [busyA], workloads: [workload()] });
  assert.equal(strict.decisions[0].decision, 'deferred');

  const relaxed = plan({
    devices: [busyA],
    workloads: [workload()],
    policy: { kiorly: { allowArchitecturePinnedWhileBusy: true } },
  });
  assert.equal(relaxed.decisions[0].decision, 'placed');
  assert.equal(relaxed.decisions[0].deviceId, A_ID);
});

// ---------------------------------------------------------------------------
// Device B network / offline rules
// ---------------------------------------------------------------------------

test('Device B offline defers an x86_64-only workload (explicit online=false)', () => {
  const report = plan({
    devices: [deviceB({ online: false })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  const decision = report.decisions[0];
  assert.equal(decision.decision, 'deferred');
  assert.equal(decision.reasonCode, 'defer_device_offline');
});

test('Device B offline defers an x86_64-only workload (network stability=offline)', () => {
  const report = plan({
    devices: [deviceB({ network: { stability: 'offline' } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_device_offline');
});

test('Device B with unstable network defers a non-resumable workload', () => {
  const report = plan({
    devices: [deviceB({ network: { stability: 'unstable' } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], resumable: false })],
  });
  const decision = report.decisions[0];
  assert.equal(decision.decision, 'deferred');
  assert.equal(decision.reasonCode, 'defer_network_unreliable');
});

test('Device B with unknown network telemetry defers a non-resumable workload', () => {
  const report = plan({
    devices: [deviceB({ network: undefined })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], resumable: false })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_network_unreliable');
});

test('Device B with unstable network still accepts a resumable workload', () => {
  const report = plan({
    devices: [deviceB({ network: { stability: 'unstable' } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], resumable: true })],
  });
  assert.equal(report.decisions[0].decision, 'placed');
  assert.equal(report.decisions[0].deviceId, B_ID);
});

test('checkpointable is accepted as resumable for the unstable-network gate', () => {
  const report = plan({
    devices: [deviceB({ network: { stability: 'unstable' } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], resumable: false, checkpointable: true })],
  });
  assert.equal(report.decisions[0].decision, 'placed');
});

test('Device B network gate also defers a non-resumable architectural fallback job that only B can run', () => {
  // allowedDeviceIds pins this universal job to B; unstable network still blocks it.
  const report = plan({
    devices: [deviceA(), deviceB({ network: { stability: 'unknown' } })],
    workloads: [workload({ requiredArchitectures: universal, resumable: false, allowedDeviceIds: [B_ID] })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_network_unreliable');
});

test('missing network telemetry does not gate the non-dedicated shared Device A by default', () => {
  const a = deviceA();
  delete a.network;
  const report = plan({ devices: [a], workloads: [workload({ resumable: false })] });
  assert.equal(report.decisions[0].decision, 'placed');
  assert.equal(report.decisions[0].deviceId, A_ID);
});

test('policy.network.gateAllDevices extends the resumable-only gate to Device A', () => {
  const a = deviceA();
  delete a.network;
  const report = plan({
    devices: [a],
    workloads: [workload({ resumable: false })],
    policy: { network: { gateAllDevices: true } },
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_network_unreliable');
});

// ---------------------------------------------------------------------------
// Architecture eligibility and device preference
// ---------------------------------------------------------------------------

test('architecture mismatch defers when only the opposite-architecture device exists', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [workload({ requiredArchitectures: ['arm64'] })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_architecture_mismatch');
});

test('universal requirement is eligible on both architectures and falls back to A when B is offline', () => {
  const report = plan({
    devices: [deviceA(), deviceB({ online: false })],
    workloads: [workload({ requiredArchitectures: universal, kind: 'unit' })],
  });
  const decision = report.decisions[0];
  assert.equal(decision.decision, 'placed');
  assert.equal(decision.deviceId, A_ID);
  assert.equal(decision.preferredDevice, false);
  // B was the preferred tier, but its offline blocker is reported for explainability.
  const bEval = decision.consideredDevices.find((entry) => entry.deviceId === B_ID);
  assert.equal(bEval.eligible, false);
  assert.ok(bEval.blockers.some((b) => b.code === 'defer_device_offline'));
});

test('x86_64-only unit job lands on Device B by default', () => {
  const report = plan({
    devices: [deviceA(), deviceB()],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  assert.equal(report.decisions[0].decision, 'placed');
  assert.equal(report.decisions[0].deviceId, B_ID);
});

test('unit, static-analysis, docs and intel-build kinds prefer dedicated Device B over idle A', () => {
  for (const kind of ['unit', 'static-analysis', 'docs', 'intel-build']) {
    const report = plan({
      devices: [deviceA(), deviceB()],
      workloads: [workload({ requiredArchitectures: universal, kind })],
    });
    assert.equal(report.decisions[0].decision, 'placed', kind);
    assert.equal(report.decisions[0].deviceId, B_ID, kind);
    assert.equal(report.decisions[0].preferredDevice, true, kind);
  }
});

test('nativeIntel and x86_64-preferred kinds flag prefers Device B; heavy-build prefers idle Device A', () => {
  const heavy = plan({
    devices: [deviceA(), deviceB()],
    workloads: [workload({ requiredArchitectures: universal, kind: 'heavy-build' })],
  });
  assert.equal(heavy.decisions[0].deviceId, A_ID);
  assert.equal(heavy.decisions[0].preferredDevice, true);

  const nativeIntel = plan({
    devices: [deviceA(), deviceB()],
    workloads: [workload({ requiredArchitectures: universal, kind: 'custom', nativeIntel: true })],
  });
  assert.equal(nativeIntel.decisions[0].deviceId, B_ID);
});

test('capacity spillover: a universal unit job falls back to idle Device A when Device B is full', () => {
  const report = plan({
    devices: [deviceA(), deviceB()],
    workloads: [
      workload({ id: 'w-first', requiredArchitectures: universal, kind: 'unit', fingerprint: 'fp-first' }),
      workload({ id: 'w-second', requiredArchitectures: universal, kind: 'unit', fingerprint: 'fp-second' }),
    ],
  });
  assert.equal(report.decisions.length, 2);
  const decision = byId(report);
  assert.equal(decision['w-first'].decision, 'placed');
  assert.equal(decision['w-first'].deviceId, B_ID);
  assert.equal(decision['w-second'].decision, 'placed');
  assert.equal(decision['w-second'].deviceId, A_ID);
  assert.equal(decision['w-second'].preferredDevice, false);
});

test('allowedDeviceIds restricts eligibility to the named device', () => {
  const report = plan({
    devices: [deviceA(), deviceB()],
    workloads: [workload({ requiredArchitectures: universal, allowedDeviceIds: [A_ID] })],
  });
  assert.equal(report.decisions[0].decision, 'placed');
  assert.equal(report.decisions[0].deviceId, A_ID);

  const ghost = plan({
    devices: [deviceA(), deviceB()],
    workloads: [workload({ requiredArchitectures: universal, allowedDeviceIds: ['device-ghost'] })],
  });
  assert.equal(ghost.decisions[0].decision, 'deferred');
  assert.equal(ghost.decisions[0].reasonCode, 'defer_device_not_allowed');
});

test('device dedicatedProjects excludes workloads of another project', () => {
  const dedicatedB = deviceB({ dedicatedProjects: ['vanthor'] });
  const allowed = plan({
    devices: [deviceB({ ...dedicatedB })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], projectId: 'vanthor' })],
  });
  assert.equal(allowed.decisions[0].decision, 'placed');

  const excluded = plan({
    devices: [deviceB({ ...dedicatedB })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], projectId: 'other-project' })],
  });
  assert.equal(excluded.decisions[0].decision, 'deferred');
  assert.equal(excluded.decisions[0].reasonCode, 'defer_project_dedication');
});

// ---------------------------------------------------------------------------
// Toolchain / runtime / capability requirements (fail closed)
// ---------------------------------------------------------------------------

test('missing runtime defers', () => {
  const report = plan({
    devices: [deviceA()],
    workloads: [workload({ runtimes: { node: '>=24', pulumi: '>=1' } })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_runtime_missing');
});

test('runtime version below requirement defers', () => {
  const report = plan({
    devices: [deviceA()],
    workloads: [workload({ runtimes: { node: '>=25' } })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_runtime_version');
});

test('missing toolchain defers', () => {
  const report = plan({
    devices: [deviceA()],
    workloads: [workload({ toolchains: { cargo: '>=1.70' } })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_toolchain_missing');
});

test('toolchain version mismatch defers', () => {
  const report = plan({
    devices: [deviceA()],
    workloads: [workload({ toolchains: { cmake: '>=3.30' } })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_toolchain_version');
});

test('GPU requirement fails closed unless the device proves a GPU', () => {
  const blocked = plan({
    devices: [deviceB()],
    workloads: [workload({ requiredArchitectures: ['x86_64'], needsGpu: true })],
  });
  assert.equal(blocked.decisions[0].decision, 'deferred');
  assert.equal(blocked.decisions[0].reasonCode, 'defer_gpu_unsupported');

  const proven = plan({
    devices: [deviceB({ gpu: true })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], needsGpu: true })],
  });
  assert.equal(proven.decisions[0].decision, 'placed');
});

test('native framework requirement fails closed unless the device proves the framework', () => {
  const blocked = plan({
    devices: [deviceB()],
    workloads: [workload({ requiredArchitectures: ['x86_64'], nativeFrameworks: ['metal'] })],
  });
  assert.equal(blocked.decisions[0].decision, 'deferred');
  assert.equal(blocked.decisions[0].reasonCode, 'defer_native_framework_unsupported');

  const proven = plan({
    devices: [deviceB({ nativeFrameworks: ['metal'] })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], nativeFrameworks: ['metal'] })],
  });
  assert.equal(proven.decisions[0].decision, 'placed');

  const flagBlocked = plan({
    devices: [deviceB({ nativeFrameworks: [] })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], needsNativeFramework: true })],
  });
  assert.equal(flagBlocked.decisions[0].decision, 'deferred');
  assert.equal(flagBlocked.decisions[0].reasonCode, 'defer_native_framework_unsupported');
});

test('OS requirement mismatch defers', () => {
  const report = plan({
    devices: [deviceB({ os: 'linux' })],
    workloads: [workload({ requiredArchitectures: ['x86_64'], os: ['macos'] })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_os_mismatch');
});

// ---------------------------------------------------------------------------
// Resource / thermal / power / CI capacity limits
// ---------------------------------------------------------------------------

test('low available memory defers', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [workload({ requiredArchitectures: ['x86_64'], estimatedMemoryBytes: 11.9 * GIB })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_insufficient_memory');
});

test('the memory floor makes an almost-exact memory fit insufficient', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [workload({ requiredArchitectures: ['x86_64'], estimatedMemoryBytes: 12 * GIB - 256 * MIB })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_insufficient_memory');
});

test('low free disk defers', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [workload({ requiredArchitectures: ['x86_64'], estimatedDiskBytes: 120 * GIB - 512 * MIB })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_insufficient_disk');
});

test('thermal serious or critical state defers; fair is allowed', () => {
  for (const thermal of ['serious', 'critical']) {
    const report = plan({
      devices: [deviceB({ thermal })],
      workloads: [workload({ requiredArchitectures: ['x86_64'] })],
    });
    assert.equal(report.decisions[0].decision, 'deferred', thermal);
    assert.equal(report.decisions[0].reasonCode, 'defer_thermal_pressure', thermal);
  }
  const fair = plan({
    devices: [deviceB({ thermal: 'fair' })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  assert.equal(fair.decisions[0].decision, 'placed');
});

test('battery power defers; AC power is allowed; allowOnBattery respects the battery floor', () => {
  const onBattery = plan({
    devices: [deviceB({ power: { onAc: false, batteryPercent: 80 } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  assert.equal(onBattery.decisions[0].decision, 'deferred');
  assert.equal(onBattery.decisions[0].reasonCode, 'defer_power_constraint');

  const onAc = plan({
    devices: [deviceB({ power: { onAc: true, batteryPercent: 100 } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  assert.equal(onAc.decisions[0].decision, 'placed');

  const batteryAllowed = plan({
    devices: [deviceB({ power: { onAc: false, batteryPercent: 80 } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
    policy: { power: { allowOnBattery: true, minBatteryPercent: 30 } },
  });
  assert.equal(batteryAllowed.decisions[0].decision, 'placed');

  const batteryTooLow = plan({
    devices: [deviceB({ power: { onAc: false, batteryPercent: 10 } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
    policy: { power: { allowOnBattery: true, minBatteryPercent: 30 } },
  });
  assert.equal(batteryTooLow.decisions[0].decision, 'deferred');
  assert.equal(batteryTooLow.decisions[0].reasonCode, 'defer_power_constraint');
});

test('CI capacity blocks when the running job count fills the device', () => {
  const report = plan({
    devices: [deviceB({ ci: { running: 1, pending: 0 } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_ci_capacity');
});

test('pending CI work consumes capacity (no overcommit)', () => {
  const report = plan({
    devices: [deviceB({ ci: { running: 0, pending: 1 } })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_ci_capacity');
});

test('Device A default concurrency is 2; policy deviceOverrides can raise it to 3', () => {
  const jobs = ['w-1', 'w-2', 'w-3'].map((id) => workload({ id, fingerprint: `fp-${id}`, priority: 50 }));
  const base = plan({ devices: [deviceA()], workloads: jobs });
  assert.equal(base.summary.placedCount, 2);
  assert.equal(base.summary.deferredCount, 1);
  assert.equal(base.decisions[2].reasonCode, 'defer_ci_capacity');

  const raised = plan({
    devices: [deviceA()],
    workloads: jobs,
    policy: { deviceOverrides: { [A_ID]: { maxConcurrent: 3 } } },
  });
  assert.equal(raised.summary.placedCount, 3);
  assert.equal(raised.summary.deferredCount, 0);
});

test('Device B default concurrency is 1 and a second x86_64 job defers on capacity', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [
      workload({ id: 'w-b1', requiredArchitectures: ['x86_64'], fingerprint: 'fp-b1' }),
      workload({ id: 'w-b2', requiredArchitectures: ['x86_64'], fingerprint: 'fp-b2' }),
    ],
  });
  const decision = byId(report);
  assert.equal(decision['w-b1'].decision, 'placed');
  assert.equal(decision['w-b2'].decision, 'deferred');
  assert.equal(decision['w-b2'].reasonCode, 'defer_ci_capacity');
});

test('high CPU load per core on a dedicated device defers', () => {
  const report = plan({
    devices: [deviceB({ load: 5.6 })], // 5.6 / 6 = 0.93 > 0.9
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_high_cpu_load');
});

// ---------------------------------------------------------------------------
// Priority and ageing / starvation avoidance
// ---------------------------------------------------------------------------

test('priority ordering places the higher-priority x86_64 job first when capacity is scarce', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [
      workload({ id: 'w-low', requiredArchitectures: ['x86_64'], priority: 40 }),
      workload({ id: 'w-high', requiredArchitectures: ['x86_64'], priority: 90 }),
    ],
  });
  assert.equal(report.decisions[0].workloadId, 'w-high');
  assert.equal(report.decisions[0].decision, 'placed');
  assert.equal(report.decisions[1].workloadId, 'w-low');
  assert.equal(report.decisions[1].decision, 'deferred');
  assert.equal(report.decisions[1].reasonCode, 'defer_ci_capacity');
});

test('ageing boost lets an older low-priority job overtake a newer higher-priority job', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [
      workload({ id: 'w-old', requiredArchitectures: ['x86_64'], priority: 40, createdAt: minutesAgo(3) }),
      workload({ id: 'w-new', requiredArchitectures: ['x86_64'], priority: 60, createdAt: NOW }),
    ],
  });
  const decision = byId(report);
  assert.equal(decision['w-old'].agingBoost, 30);
  assert.equal(decision['w-old'].effectivePriority, 70);
  assert.equal(decision['w-old'].decision, 'placed');
  assert.equal(decision['w-new'].decision, 'deferred');
});

test('starvation deadline adds starvationBoost and flags the aged workload as starved', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [
      workload({ id: 'w-starving', requiredArchitectures: ['x86_64'], priority: 10, createdAt: minutesAgo(6) }),
      workload({ id: 'w-fresh', requiredArchitectures: ['x86_64'], priority: 100, createdAt: NOW }),
    ],
  });
  const decision = byId(report);
  assert.equal(decision['w-starving'].starved, true);
  assert.equal(decision['w-starving'].starvationBoost, 1000);
  assert.equal(decision['w-starving'].effectivePriority, 1070);
  assert.equal(decision['w-starving'].decision, 'placed');
  assert.equal(decision['w-fresh'].decision, 'deferred');
  assert.equal(report.summary.starvedCount, 1);
});

test('ageing boost before the starvation deadline does not overtake a much higher priority job', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [
      workload({ id: 'w-waiting', requiredArchitectures: ['x86_64'], priority: 10, createdAt: minutesAgo(4) }),
      workload({ id: 'w-urgent', requiredArchitectures: ['x86_64'], priority: 100, createdAt: NOW }),
    ],
  });
  const decision = byId(report);
  assert.equal(decision['w-waiting'].starved, false);
  assert.equal(decision['w-waiting'].agingBoost, 40);
  assert.equal(decision['w-urgent'].decision, 'placed');
});

// ---------------------------------------------------------------------------
// Dedupe (fingerprint: commit + config + suite)
// ---------------------------------------------------------------------------

test('dedupe defers a fingerprint already running (state.running)', () => {
  const report = plan({
    devices: [deviceA(), deviceB()],
    workloads: [workload({ requiredArchitectures: universal, fingerprint: 'fp-wide' })],
    state: { running: ['fp-wide'] },
  });
  const decision = report.decisions[0];
  assert.equal(decision.decision, 'deferred');
  assert.equal(decision.reasonCode, 'defer_duplicate_running');
  assert.equal(decision.duplicateOf.status, 'running');
  assert.equal(decision.duplicateOf.fingerprint, 'fp-wide');
});

test('dedupe defers a fingerprint already completed (state.completed and device probes)', () => {
  const fromState = plan({
    devices: [deviceA(), deviceB()],
    workloads: [workload({ requiredArchitectures: universal, fingerprint: 'fp-done' })],
    state: { completed: [{ fingerprint: 'fp-done' }] },
  });
  assert.equal(fromState.decisions[0].reasonCode, 'defer_duplicate_completed');

  const fromDevice = plan({
    devices: [deviceA(), deviceB({ ci: { running: 0, pending: 0, completedFingerprints: ['fp-done'] } })],
    workloads: [workload({ requiredArchitectures: universal, fingerprint: 'fp-done' })],
  });
  assert.equal(fromDevice.decisions[0].reasonCode, 'defer_duplicate_completed');
});

test('dedupe within the same plan defers the second equivalent workload', () => {
  const report = plan({
    devices: [deviceA(), deviceB()],
    workloads: [
      workload({ id: 'w-a', requiredArchitectures: universal, kind: 'unit', fingerprint: 'fp-same' }),
      workload({ id: 'w-b', requiredArchitectures: universal, kind: 'unit', fingerprint: 'fp-same' }),
    ],
  });
  assert.equal(report.decisions.length, 2);
  assert.equal(report.decisions[0].workloadId, 'w-a');
  assert.equal(report.decisions[0].decision, 'placed');
  const second = report.decisions[1];
  assert.equal(second.decision, 'deferred');
  assert.equal(second.reasonCode, 'defer_duplicate_in_plan');
  assert.equal(second.duplicateOf.workloadId, 'w-a');
});

test('allowDuplicate/force bypasses dedupe', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [workload({ requiredArchitectures: ['x86_64'], fingerprint: 'fp-wide', allowDuplicate: true })],
    state: { running: ['fp-wide'] },
  });
  assert.equal(report.decisions[0].decision, 'placed');
});

test('dedupe.completed can be disabled by policy', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [workload({ requiredArchitectures: ['x86_64'], fingerprint: 'fp-done' })],
    state: { completed: ['fp-done'] },
    policy: { dedupe: { completed: false } },
  });
  assert.equal(report.decisions[0].decision, 'placed');
});

test('fingerprint is derived from commit + configDigest + suite when not explicit', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [workload({
      id: 'w-derived',
      requiredArchitectures: ['x86_64'],
      commit: 'abc123',
      configDigest: 'cfg1',
      suite: 'unit-suite',
    })],
    state: { running: ['commit:abc123|config:cfg1|suite:unit-suite'] },
  });
  const decision = report.decisions[0];
  assert.equal(decision.fingerprint, 'commit:abc123|config:cfg1|suite:unit-suite');
  assert.equal(decision.decision, 'deferred');
  assert.equal(decision.reasonCode, 'defer_duplicate_running');
});

// ---------------------------------------------------------------------------
// Unknown telemetry fails closed
// ---------------------------------------------------------------------------

test('unknown device telemetry fails closed (missing memory, thermal, load, power, ci, pressure)', () => {
  const mutations = {
    'missing availableMemoryBytes': (d) => { delete d.availableMemoryBytes; },
    'missing thermal': (d) => { delete d.thermal; },
    'missing load': (d) => { delete d.load; },
    'missing power/AC state': (d) => { delete d.power; },
    'missing ci.running': (d) => { delete d.ci.running; },
    'missing ci block': (d) => { delete d.ci; },
    'unrecognised memoryPressure': (d) => { d.memoryPressure = 'weird'; },
    'missing cpuCores': (d) => { delete d.cpuCores; },
  };
  for (const [name, mutate] of Object.entries(mutations)) {
    const device = deviceB();
    mutate(device);
    const report = plan({
      devices: [device],
      workloads: [workload({ requiredArchitectures: ['x86_64'] })],
    });
    const decision = report.decisions[0];
    assert.equal(decision.decision, 'deferred', name);
    assert.equal(decision.reasonCode, 'defer_unknown_telemetry', name);
  }
});

test('unknown workload estimates fail closed (missing or negative cpuSec/memoryBytes/diskBytes)', () => {
  const builds = [
    () => { const w = workload({ requiredArchitectures: ['x86_64'] }); delete w.estimatedCpuSec; return w; },
    () => { const w = workload({ requiredArchitectures: ['x86_64'] }); delete w.estimatedMemoryBytes; return w; },
    () => { const w = workload({ requiredArchitectures: ['x86_64'] }); delete w.estimatedDiskBytes; return w; },
    () => workload({ requiredArchitectures: ['x86_64'], estimatedMemoryBytes: -1 }),
  ];
  for (const build of builds) {
    const report = plan({ devices: [deviceB()], workloads: [build()] });
    assert.equal(report.decisions[0].decision, 'deferred');
    assert.equal(report.decisions[0].reasonCode, 'defer_unknown_telemetry');
  }
});

test('explicit estimateClass unknown fails closed even when numeric estimates are present', () => {
  const report = plan({
    devices: [deviceB()],
    workloads: [workload({ requiredArchitectures: ['x86_64'], estimateClass: 'unknown' })],
  });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_unknown_telemetry');
});

test('missing or unrecognised device architecture fails closed', () => {
  const noArch = deviceB();
  delete noArch.arch;
  const first = plan({ devices: [noArch], workloads: [workload({ requiredArchitectures: ['x86_64'] })] });
  assert.equal(first.decisions[0].decision, 'deferred');
  assert.equal(first.decisions[0].reasonCode, 'defer_unknown_telemetry');

  const oddArch = plan({
    devices: [deviceB({ arch: 'riscv64' })],
    workloads: [workload({ requiredArchitectures: ['x86_64'] })],
  });
  assert.equal(oddArch.decisions[0].decision, 'deferred');
});

// ---------------------------------------------------------------------------
// Purity, determinism, report shape
// ---------------------------------------------------------------------------

test('inputs are not mutated and the report is deterministic and deeply frozen', () => {
  const input = deepFreeze({
    now: NOW,
    devices: [
      deviceA({ kiorly: { active: true } }),
      deviceB(),
    ],
    workloads: [
      workload({ id: 'w-one', requiredArchitectures: universal, fingerprint: 'fp-one' }),
      workload({ id: 'w-two', requiredArchitectures: ['x86_64'], fingerprint: 'fp-two', createdAt: minutesAgo(2) }),
    ],
  });
  const before = JSON.stringify(input);
  const first = planCIWorkloadPlacement(input);
  const second = planCIWorkloadPlacement(input);
  assert.equal(JSON.stringify(input), before);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(Object.isFrozen(first), true);
  assert.equal(Object.isFrozen(first.decisions[0]), true);
  assert.equal(first.sideEffects, false);
});

test('shuffling device and workload array order does not change the report', () => {
  const devices = [deviceA(), deviceB()];
  const workloads = [
    workload({ id: 'w-one', requiredArchitectures: universal, fingerprint: 'fp-one', priority: 60 }),
    workload({ id: 'w-two', requiredArchitectures: ['x86_64'], fingerprint: 'fp-two', priority: 50 }),
    workload({ id: 'w-three', requiredArchitectures: ['arm64'], fingerprint: 'fp-three', priority: 50 }),
  ];
  const forward = plan({ devices, workloads });
  const reversed = plan({ devices: [...devices].reverse(), workloads: [...workloads].reverse() });
  assert.equal(JSON.stringify(forward), JSON.stringify(reversed));
});

test('now is injected: changing now changes waitingMs and ageing, invalid now is rejected', () => {
  const w = workload({ requiredArchitectures: ['x86_64'], createdAt: minutesAgo(2) });
  const first = plan({ devices: [deviceB()], workloads: [w] });
  const later = planCIWorkloadPlacement({
    now: new Date(NOW_MS + 60_000),
    devices: [deviceB()],
    workloads: [w],
  });
  assert.equal(first.decisions[0].waitingMs, 120_000);
  assert.equal(later.decisions[0].waitingMs, 180_000);
  assert.equal(first.decisions[0].agingBoost, 20);
  assert.equal(later.decisions[0].agingBoost, 30);

  assert.throws(
    () => planCIWorkloadPlacement({ devices: [], workloads: [] }),
    (error) => error instanceof CIWorkloadPlacementError && error.code === 'invalid_now',
  );
  assert.throws(
    () => planCIWorkloadPlacement({ now: 'not-a-date', devices: [], workloads: [] }),
    (error) => error.code === 'invalid_now',
  );
});

test('invalid policy is rejected by resolveCIWorkloadPlacementPolicy and by the planner', () => {
  assert.throws(
    () => resolveCIWorkloadPlacementPolicy({ defaultMaxConcurrent: -1 }),
    (error) => error.code === 'invalid_policy',
  );
  assert.throws(
    () => resolveCIWorkloadPlacementPolicy({ kiorly: { loadPerCoreDefer: 0 } }),
    (error) => error.code === 'invalid_policy',
  );
  assert.throws(
    () => plan({ devices: [], workloads: [], policy: { thermalBlockStates: ['lava'] } }),
    (error) => error.code === 'invalid_policy',
  );
  assert.equal(resolveCIWorkloadPlacementPolicy(undefined), CI_WORKLOAD_PLACEMENT_POLICY);
});

test('duplicate workload ids and duplicate device ids are rejected', () => {
  assert.throws(
    () => plan({ devices: [deviceA()], workloads: [workload(), workload()] }),
    (error) => error.code === 'duplicate_workload_id',
  );
  assert.throws(
    () => plan({ devices: [deviceA(), deviceA()], workloads: [workload()] }),
    (error) => error.code === 'duplicate_device_id',
  );
});

test('empty inputs yield a valid empty report carrying schema, version and sideEffects:false', () => {
  const report = plan({ workloads: [], devices: [] });
  assert.equal(report.schema, CI_WORKLOAD_PLACEMENT_REPORT_SCHEMA);
  assert.equal(report.version, CI_WORKLOAD_PLACEMENT_REPORT_VERSION);
  assert.equal(report.policyVersion, CI_WORKLOAD_PLACEMENT_POLICY_VERSION);
  assert.equal(report.generatedAt, NOW);
  assert.equal(report.sideEffects, false);
  assert.deepEqual(report.decisions, []);
  assert.equal(report.summary.workloadCount, 0);
  assert.equal(report.summary.placedCount, 0);
  assert.equal(report.summary.deferredCount, 0);
});

test('report summary counts and per-device assignments are consistent with the decisions', () => {
  const report = plan({
    devices: [deviceA({ kiorly: { active: true } }), deviceB()],
    workloads: [
      workload({ id: 'w-unit', requiredArchitectures: universal, kind: 'unit', fingerprint: 'fp-unit', priority: 100 }),
      workload({ id: 'w-arm', requiredArchitectures: ['arm64'], kind: 'build', fingerprint: 'fp-arm', priority: 90 }),
      workload({ id: 'w-dup', requiredArchitectures: ['x86_64'], kind: 'unit', fingerprint: 'fp-unit', priority: 80 }),
      workload({ id: 'w-x86', requiredArchitectures: ['x86_64'], kind: 'docs', fingerprint: 'fp-x86', priority: 70 }),
    ],
  });
  const placed = report.decisions.filter((d) => d.decision === 'placed');
  const deferred = report.decisions.filter((d) => d.decision === 'deferred');
  assert.equal(report.summary.placedCount, placed.length);
  assert.equal(report.summary.deferredCount, deferred.length);
  assert.equal(report.summary.workloadCount, report.decisions.length);
  assert.equal(Object.values(report.summary.deferredByReason).reduce((a, b) => a + b, 0), deferred.length);
  assert.equal(report.summary.placedByDevice.reduce((a, b) => a + b.count, 0), placed.length);

  for (const device of report.devices) {
    const assignedFromDecisions = placed.filter((d) => d.deviceId === device.deviceId).map((d) => d.workloadId).sort();
    assert.deepEqual([...device.assignedWorkloadIds].sort(), assignedFromDecisions);
    assert.equal(device.placedCount, assignedFromDecisions.length);
  }
  // w-arm is deferred by the Kiorly guard (A busy, arch pinned to A), w-dup is a duplicate.
  const decision = byId(report);
  assert.equal(decision['w-arm'].reasonCode, 'defer_kiorly_priority');
  assert.equal(decision['w-dup'].reasonCode, 'defer_duplicate_in_plan');
  assert.equal(decision['w-unit'].decision, 'placed');
  assert.equal(decision['w-unit'].deviceId, B_ID);
  assert.equal(decision['w-x86'].decision, 'deferred');
  // B is full; A cannot run an x86_64-only job (architecture mismatch).
  assert.equal(decision['w-x86'].reasonCode, 'defer_ci_capacity');
  const aEval = decision['w-x86'].consideredDevices.find((entry) => entry.deviceId === A_ID);
  assert.ok(aEval.blockers.some((b) => b.code === 'defer_architecture_mismatch'));
});

test('report never recommends killing or signalling Kiorly or any running work', () => {
  const report = plan({
    devices: [deviceA({ kiorly: { active: true, foreground: true } }), deviceB()],
    workloads: [
      workload({ id: 'w-unit', requiredArchitectures: universal, kind: 'unit', fingerprint: 'fp-k1' }),
      workload({ id: 'w-arm', requiredArchitectures: ['arm64'], fingerprint: 'fp-k2' }),
    ],
  });
  assert.equal(report.sideEffects, false);
  for (const decision of report.decisions) {
    assert.ok(decision.decision === 'placed' || decision.decision === 'deferred');
  }
  assert.equal(/kill|terminate|preempt|signal|shutdown/i.test(JSON.stringify(report)), false);
  for (const device of report.devices) {
    assert.equal(device.kiorly.active || device.kiorly.foreground, device.deviceId === A_ID);
  }
});

test('no devices supplied: every workload is deferred with defer_no_eligible_device', () => {
  const report = plan({ devices: [], workloads: [workload()] });
  assert.equal(report.decisions[0].decision, 'deferred');
  assert.equal(report.decisions[0].reasonCode, 'defer_no_eligible_device');
});

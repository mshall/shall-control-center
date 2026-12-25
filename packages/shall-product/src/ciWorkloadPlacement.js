// Deterministic architecture-aware local CI workload placement planner (PURE, unwired).
//
// Task: DEVICE-B-CI-PLACEMENT · tree tree-5b69afa374319480
// Founder Git/CI addendum: real ongoing Device B work, architecture-aware,
// explainable local CI placement.
//
// What this module does
// ---------------------
// planCIWorkloadPlacement({ now, workloads, devices, policy, state }) turns
// caller-supplied CI requirements and live device telemetry into a
// deterministic placement report:
//   - every workload becomes exactly one decision: `placed` (on one device)
//     or `deferred` (with an explicit reason code), or
//   - a duplicate workload is deferred with a duplicate reason code.
//
// This is a CI PLACEMENT planner. It is not the local-AI admission scheduler
// (localAIResourceScheduler.js) and imports nothing from it: no shared state,
// no shared policy object. It never starts, stops, kills, preempts or signals
// anything. `sideEffects` is always false and running work is never touched.
//
// Policy defaults (see CI_WORKLOAD_PLACEMENT_POLICY)
// --------------------------------------------------
//   - Kiorly keeps highest priority on its shared device (device-a-m5):
//     while Kiorly is active / foreground / high priority / holds a
//     reservation, or the shared host is under high load or memory pressure,
//     NEW Vanthor CI is deferred from that device. Nothing is terminated.
//     Policy `kiorly.allowArchitecturePinnedWhileBusy` (default false) can
//     admit a workload that can only ever run on that device's architecture.
//   - Device B (`device-b-intel`, Vanthor-dedicated) is preferred for
//     x86_64 / native-Intel / unit / build / static-analysis / docs kinds
//     (policy.dedicatedPreferredKinds). Other kinds try the Kiorly-shared
//     device first when it is safe. A dedicated device never competes with
//     Kiorly inference.
//   - Device B on an unstable or unknown network may only receive
//     resumable/checkpointable workloads. A non-resumable heavy job may fall
//     back to the Kiorly-shared device when architecture and Kiorly allow it.
//   - Required architecture / OS / runtime / toolchain / GPU / native
//     framework capability must be PROVEN by the device probe. Missing or
//     unparseable telemetry fails closed (defer_unknown_telemetry).
//   - Available memory/disk, thermal state, AC power, CPU load per core and
//     per-device CI concurrency all gate placement. Any unknown required
//     telemetry blocks the device for that decision.
//   - Priority + ageing: effectivePriority = priority + agingBoost where
//     agingBoost grows with waiting time; a starvation deadline adds
//     starvationBoost and marks the workload `starved`.
//   - Duplicate CI work (same fingerprint: explicit `fingerprint`, else
//     derived from commit + config digest + suite) already running or
//     completed, or already claimed earlier in this same plan, is deferred.
//
// Purity / determinism contract
// -----------------------------
//   - ZERO imports: no fs, child_process, net, timers, randomness, clock.
//   - `now` is injected (Date, ISO string or epoch ms) and is required.
//   - inputs are never mutated (caller objects may be deeply frozen);
//     the returned report is deeply frozen;
//   - the report contains no Date instances, only ISO strings / numbers;
//   - identical inputs always produce a byte-identical JSON report, no
//     matter the input array order (ranking and device order are total).
//   - `sideEffects: false` is always present.
//
// Canonical input (aliases accepted where noted; see normalizeWorkload /
// normalizeDevice below):
//
//   now: Date | string | number, required.
//
//   workloads: [{
//     id, taskId, kind: 'unit' | 'build' | 'static-analysis' | 'docs' |
//        'native-intel' | 'intel-build' | 'heavy-build' | ... ,
//     requiredArchitectures: ['arm64'] | ['x86_64'] | ['universal'],
//     requirements: { os?: ['macos'], runtimes?: { node: '>=24' },
//        toolchains?: { git: '>=2.40' } },
//     estimatedCpuSec, estimatedMemoryBytes, estimatedDiskBytes,
//     estimateClass?: 'measured' | 'estimated' | 'unknown',
//     priority: number (higher first), resumable?: boolean,
//     checkpointable?: boolean, needsGpu?: boolean,
//     nativeFrameworks?: string[], needsNativeFramework?: boolean,
//     createdAt?: Date | string | number, projectId?: string,
//     allowedDeviceIds?: string[], fingerprint?: string,
//     commit?: string, configDigest?: string, suite?: string,
//     allowDuplicate?: boolean, nativeIntel?: boolean
//   }]
//   (flat aliases: requiredArchitecture, os, runtimes, toolchains,
//    estimatedMemoryBytes / memoryBytes, estimatedDiskBytes / diskBytes,
//    estimatedCpuSec / cpuSec, checkpointable, needsGpu, nativeFrameworks,
//    commitSha, configHash, suiteId, ...)
//
//   devices: [{
//     id, arch: 'arm64' | 'x86_64', os: 'macos' | 'linux' | ...,
//     runtimes: { node: '24.15.0', ... }, toolchains: { git: '2.45.0' },
//     cpuCores, load (1-min load average, in cores), availableMemoryBytes,
//     freeDiskBytes, thermal: 'nominal' | 'fair' | 'serious' | 'critical',
//     power: { onAc: boolean, batteryPercent?: number } | onAc: boolean,
//     memoryPressure?: 'nominal' | 'warning' | 'critical',
//     ci: { running: number, pending: number,
//            runningFingerprints?: string[], completedFingerprints?: string[] },
//     kiorly?: { active?, foreground?, priority?, reservation?,
//                 reservedMemoryBytes? },
//     dedicatedProjects?: string[],
//     network?: { stability: 'stable' | 'degraded' | 'unstable' |
//                             'unknown' | 'offline' },
//     gpu?: boolean | { available: boolean },
//     nativeFrameworks?: string[], online?: boolean, reachable?: boolean
//   }]
//
//   state (optional): { running: [fingerprint | {fingerprint}],
//                       completed: [fingerprint | {fingerprint}] }
//
//   policy (optional partial override passed to
//   resolveCIWorkloadPlacementPolicy), e.g.
//     { deviceOverrides: { 'device-a-m5': { maxConcurrent: 2 },
//                          'device-b-intel': { maxConcurrent: 1 } },
//       kiorly: { allowArchitecturePinnedWhileBusy: true } }
//
// Reason codes: CI_PLACEMENT_REASON_CODES (strings are stable API).
// The primary reason for a deferred workload is chosen deterministically:
// blockers on structurally-compatible devices win over compatibility
// blockers; each class has a fixed precedence order below.

export const CI_WORKLOAD_PLACEMENT_POLICY_VERSION = 1;
export const CI_WORKLOAD_PLACEMENT_REPORT_SCHEMA = 'shall-ci-workload-placement-plan';
export const CI_WORKLOAD_PLACEMENT_REPORT_VERSION = 1;

export const CI_WORKLOAD_PLACEMENT_REASONS = Object.freeze({
  PLACED: 'placed',
  DEFER_UNKNOWN_TELEMETRY: 'defer_unknown_telemetry',
  DEFER_DUPLICATE_RUNNING: 'defer_duplicate_running',
  DEFER_DUPLICATE_COMPLETED: 'defer_duplicate_completed',
  DEFER_DUPLICATE_IN_PLAN: 'defer_duplicate_in_plan',
  DEFER_DEVICE_NOT_ALLOWED: 'defer_device_not_allowed',
  DEFER_PROJECT_DEDICATION: 'defer_project_dedication',
  DEFER_ARCHITECTURE_MISMATCH: 'defer_architecture_mismatch',
  DEFER_OS_MISMATCH: 'defer_os_mismatch',
  DEFER_RUNTIME_MISSING: 'defer_runtime_missing',
  DEFER_RUNTIME_VERSION: 'defer_runtime_version',
  DEFER_TOOLCHAIN_MISSING: 'defer_toolchain_missing',
  DEFER_TOOLCHAIN_VERSION: 'defer_toolchain_version',
  DEFER_GPU_UNSUPPORTED: 'defer_gpu_unsupported',
  DEFER_NATIVE_FRAMEWORK_UNSUPPORTED: 'defer_native_framework_unsupported',
  DEFER_DEVICE_OFFLINE: 'defer_device_offline',
  DEFER_NETWORK_UNRELIABLE: 'defer_network_unreliable',
  DEFER_KIORLY_PRIORITY: 'defer_kiorly_priority',
  DEFER_THERMAL_PRESSURE: 'defer_thermal_pressure',
  DEFER_POWER_CONSTRAINT: 'defer_power_constraint',
  DEFER_INSUFFICIENT_MEMORY: 'defer_insufficient_memory',
  DEFER_INSUFFICIENT_DISK: 'defer_insufficient_disk',
  DEFER_HIGH_CPU_LOAD: 'defer_high_cpu_load',
  DEFER_CI_CAPACITY: 'defer_ci_capacity',
  DEFER_NO_ELIGIBLE_DEVICE: 'defer_no_eligible_device',
});

// Alias (short name used in docs and by callers).
export const CI_PLACEMENT_REASON_CODES = CI_WORKLOAD_PLACEMENT_REASONS;

export const CI_WORKLOAD_ARCHITECTURES = Object.freeze(['arm64', 'x86_64']);

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

const THERMAL_STATES = Object.freeze(['nominal', 'fair', 'serious', 'critical']);
const MEMORY_PRESSURE_STATES = Object.freeze(['nominal', 'warning', 'critical']);
const NETWORK_STABILITY_STATES = Object.freeze(['stable', 'degraded', 'unstable', 'unknown', 'offline']);

const R = CI_WORKLOAD_PLACEMENT_REASONS;

// Dynamic (resource / contention) blockers: a device whose ONLY blockers are
// in this set is structurally compatible and only temporarily unavailable.
const DYNAMIC_REASON_ORDER = Object.freeze([
  R.DEFER_UNKNOWN_TELEMETRY,
  R.DEFER_KIORLY_PRIORITY,
  R.DEFER_DEVICE_OFFLINE,
  R.DEFER_NETWORK_UNRELIABLE,
  R.DEFER_THERMAL_PRESSURE,
  R.DEFER_POWER_CONSTRAINT,
  R.DEFER_INSUFFICIENT_MEMORY,
  R.DEFER_INSUFFICIENT_DISK,
  R.DEFER_HIGH_CPU_LOAD,
  R.DEFER_CI_CAPACITY,
]);

const STRUCTURAL_REASON_ORDER = Object.freeze([
  R.DEFER_DEVICE_NOT_ALLOWED,
  R.DEFER_PROJECT_DEDICATION,
  R.DEFER_ARCHITECTURE_MISMATCH,
  R.DEFER_OS_MISMATCH,
  R.DEFER_RUNTIME_MISSING,
  R.DEFER_RUNTIME_VERSION,
  R.DEFER_TOOLCHAIN_MISSING,
  R.DEFER_TOOLCHAIN_VERSION,
  R.DEFER_GPU_UNSUPPORTED,
  R.DEFER_NATIVE_FRAMEWORK_UNSUPPORTED,
  R.DEFER_UNKNOWN_TELEMETRY,
]);

const DYNAMIC_REASON_SET = new Set(DYNAMIC_REASON_ORDER);

export const CI_WORKLOAD_PLACEMENT_POLICY = Object.freeze({
  version: CI_WORKLOAD_PLACEMENT_POLICY_VERSION,
  defaultMaxConcurrent: 1,
  deviceOverrides: Object.freeze({
    'device-a-m5': Object.freeze({ maxConcurrent: 2, kiorlyShared: true }),
    'device-b-intel': Object.freeze({ maxConcurrent: 1, dedicatedVanthor: true, kiorlyShared: false }),
  }),
  kiorlySharedDeviceIds: Object.freeze(['device-a-m5', 'device-a']),
  dedicatedVanthorDeviceIds: Object.freeze(['device-b-intel', 'device-b']),
  dedicatedPreferredKinds: Object.freeze([
    'unit', 'build', 'static-analysis', 'docs', 'native-intel', 'intel-build',
  ]),
  kiorly: Object.freeze({
    deferOnActive: true,
    deferOnForeground: true,
    highPriorities: Object.freeze(['high', 'critical']),
    deferOnReservation: true,
    loadPerCoreDefer: 0.75,
    memoryPressureStates: Object.freeze(['warning', 'critical']),
    allowArchitecturePinnedWhileBusy: false,
  }),
  thermalBlockStates: Object.freeze(['serious', 'critical']),
  memoryPressureBlockStates: Object.freeze(['warning', 'critical']),
  power: Object.freeze({ allowOnBattery: false, minBatteryPercent: 30 }),
  memoryFloorBytes: 512 * MIB,
  diskFloorBytes: 1 * GIB,
  cpuLoadPerCoreDefer: 0.9,
  network: Object.freeze({ requireResumableWhenNotStable: true, gateAllDevices: false }),
  dedupe: Object.freeze({ running: true, completed: true, inPlan: true }),
  aging: Object.freeze({
    intervalMs: 60_000,
    boost: 10,
    maxBoost: 100,
    starvationDeadlineMs: 300_000,
    starvationBoost: 1_000,
  }),
  defaultPriority: 50,
});

export const CI_WORKLOAD_PLACEMENT_DEFAULT_POLICY = CI_WORKLOAD_PLACEMENT_POLICY;

export class CIWorkloadPlacementError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CIWorkloadPlacementError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function finiteNumberOrNull(...values) {
  for (const value of values) if (isFiniteNumber(value)) return value;
  return null;
}

function nonNegativeNumberOrNull(...values) {
  for (const value of values) if (isFiniteNumber(value) && value >= 0) return value;
  return null;
}

function positiveNumberOrNull(...values) {
  for (const value of values) if (isFiniteNumber(value) && value > 0) return value;
  return null;
}

function invariant(condition, code, message) {
  if (!condition) throw new CIWorkloadPlacementError(code, message);
}

function compareStrings(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function deepFreeze(value) {
  if (value === null || typeof value !== 'object') return value;
  if (!Object.isFrozen(value)) Object.freeze(value);
  for (const key of Object.keys(value)) deepFreeze(value[key]);
  return value;
}

function blocker(code, detail) {
  return { code, detail };
}

function normalizeArchToken(raw) {
  const s = String(raw).trim().toLowerCase();
  if (s === 'arm64' || s === 'aarch64' || s === 'arm64e') return 'arm64';
  if (s === 'x86_64' || s === 'x64' || s === 'amd64' || s === 'x86-64') return 'x86_64';
  if (s === 'universal' || s === 'any' || s === 'all') return 'universal';
  return s;
}

function normalizeOs(raw) {
  const s = String(raw).trim().toLowerCase();
  if (s === 'darwin' || s === 'mac' || s === 'osx' || s === 'macosx' || s === 'mac os x') return 'macos';
  if (s === 'win32' || s === 'windows' || s === 'windows_nt' || s === 'win') return 'windows';
  return s;
}

/** Normalize a tool/runtime probe or requirement map to { lowercaseName: version|true }. */
function normalizeToolMap(value) {
  const out = {};
  if (Array.isArray(value)) {
    for (const entry of value) {
      if (typeof entry === 'string' && entry.trim()) {
        const at = entry.indexOf('@');
        if (at > 0) {
          const version = entry.slice(at + 1).trim();
          out[entry.slice(0, at).trim().toLowerCase()] = version || true;
        } else {
          out[entry.trim().toLowerCase()] = true;
        }
      } else if (isRecord(entry) && typeof entry.name === 'string' && entry.name.trim()) {
        const name = entry.name.trim().toLowerCase();
        out[name] = entry.version !== undefined && entry.version !== null ? String(entry.version) : true;
      }
    }
  } else if (isRecord(value)) {
    for (const [key, raw] of Object.entries(value)) {
      const name = key.trim().toLowerCase();
      if (!name) continue;
      if (raw === true || raw === null || raw === undefined) out[name] = true;
      else if (isRecord(raw)) out[name] = raw.version !== undefined && raw.version !== null ? String(raw.version) : true;
      else out[name] = String(raw);
    }
  }
  return out;
}

function normalizeNameSet(value) {
  const set = new Set();
  if (Array.isArray(value)) {
    for (const item of value) if (typeof item === 'string' && item.trim()) set.add(item.trim().toLowerCase());
  } else if (isRecord(value)) {
    for (const [key, enabled] of Object.entries(value)) if (enabled) set.add(key.trim().toLowerCase());
  }
  return set;
}

function parseVersionTuple(value) {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(/^v?(\d+(?:\.\d+)*)/);
  if (!match) return null;
  return match[1].split('.').map((part) => Number(part));
}

function compareVersionTuples(a, b) {
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    const left = i < a.length ? a[i] : 0;
    const right = i < b.length ? b[i] : 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  return 0;
}

/**
 * Does `have` satisfy requirement `req`?
 *   req === true / '' / '*' / 'any'  -> presence is enough
 *   '>=24', '<26', '=24.15.0', '24.15.0' (bare means '>=')
 * Returns true / false, or null when the comparison is not provable (unknown).
 */
function versionSatisfies(have, req) {
  if (req === true || req === null || req === undefined) return true;
  const text = String(req).trim();
  if (text === '' || text === '*' || text.toLowerCase() === 'any') return true;
  const match = text.match(/^(>=|<=|>|<|==|=)?\s*v?(.+)$/);
  if (!match) return null;
  const op = match[1] || '>=';
  const requiredTuple = parseVersionTuple(match[2]);
  const haveTuple = parseVersionTuple(typeof have === 'string' ? have : '');
  if (!requiredTuple || !haveTuple) return null;
  const cmp = compareVersionTuples(haveTuple, requiredTuple);
  switch (op) {
    case '>=': return cmp >= 0;
    case '>': return cmp > 0;
    case '<=': return cmp <= 0;
    case '<': return cmp < 0;
    case '=':
    case '==': return cmp === 0;
    default: return null;
  }
}

function normalizeTimeValue(value) {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim()) {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function normalizeNow(now) {
  const ms = normalizeTimeValue(now);
  if (ms === null) {
    throw new CIWorkloadPlacementError(
      'invalid_now',
      'now must be explicitly supplied as a Date, an ISO-8601 string or epoch milliseconds',
    );
  }
  return ms;
}

// ---------------------------------------------------------------------------
// Policy resolution (invalid policy is a caller bug -> throws)
// ---------------------------------------------------------------------------

function assertBoolean(value, name) {
  invariant(typeof value === 'boolean', 'invalid_policy', `policy.${name} must be a boolean`);
}

function assertNonNegative(value, name) {
  invariant(isFiniteNumber(value) && value >= 0, 'invalid_policy', `policy.${name} must be a finite number >= 0`);
}

function assertPositive(value, name) {
  invariant(isFiniteNumber(value) && value > 0, 'invalid_policy', `policy.${name} must be a finite number > 0`);
}

function assertStringArray(value, name) {
  invariant(Array.isArray(value) && value.every((item) => typeof item === 'string'), 'invalid_policy', `policy.${name} must be an array of strings`);
}

/**
 * Deep-merge caller policy overrides onto CI_WORKLOAD_PLACEMENT_POLICY and
 * validate every value this planner reads. Returns a deeply frozen policy.
 * Unknown keys are ignored. Invalid policy throws CIWorkloadPlacementError
 * with code 'invalid_policy'.
 */
export function resolveCIWorkloadPlacementPolicy(overrides) {
  const base = CI_WORKLOAD_PLACEMENT_POLICY;
  if (overrides === undefined || overrides === null) return base;
  invariant(isRecord(overrides), 'invalid_policy', 'policy must be a plain object');

  const p = { version: base.version };

  p.defaultMaxConcurrent = overrides.defaultMaxConcurrent ?? base.defaultMaxConcurrent;
  invariant(Number.isInteger(p.defaultMaxConcurrent) && p.defaultMaxConcurrent >= 0 && p.defaultMaxConcurrent <= 64,
    'invalid_policy', 'policy.defaultMaxConcurrent must be an integer in 0..64');

  p.memoryFloorBytes = overrides.memoryFloorBytes ?? base.memoryFloorBytes;
  assertNonNegative(p.memoryFloorBytes, 'memoryFloorBytes');
  p.diskFloorBytes = overrides.diskFloorBytes ?? base.diskFloorBytes;
  assertNonNegative(p.diskFloorBytes, 'diskFloorBytes');
  p.cpuLoadPerCoreDefer = overrides.cpuLoadPerCoreDefer ?? base.cpuLoadPerCoreDefer;
  assertPositive(p.cpuLoadPerCoreDefer, 'cpuLoadPerCoreDefer');
  p.defaultPriority = overrides.defaultPriority ?? base.defaultPriority;
  invariant(isFiniteNumber(p.defaultPriority), 'invalid_policy', 'policy.defaultPriority must be a finite number');

  for (const key of ['kiorlySharedDeviceIds', 'dedicatedVanthorDeviceIds']) {
    const value = overrides[key] ?? base[key];
    assertStringArray(value, key);
    p[key] = [...value];
  }

  {
    const value = overrides.dedicatedPreferredKinds ?? base.dedicatedPreferredKinds;
    assertStringArray(value, 'dedicatedPreferredKinds');
    p.dedicatedPreferredKinds = value.map((kind) => kind.trim().toLowerCase()).filter(Boolean);
  }

  {
    const raw = overrides.kiorly;
    invariant(raw === undefined || isRecord(raw), 'invalid_policy', 'policy.kiorly must be an object');
    const merged = { ...base.kiorly, ...(raw ?? {}) };
    for (const key of ['deferOnActive', 'deferOnForeground', 'deferOnReservation', 'allowArchitecturePinnedWhileBusy']) {
      assertBoolean(merged[key], `kiorly.${key}`);
    }
    assertStringArray(merged.highPriorities, 'kiorly.highPriorities');
    assertPositive(merged.loadPerCoreDefer, 'kiorly.loadPerCoreDefer');
    assertStringArray(merged.memoryPressureStates, 'kiorly.memoryPressureStates');
    for (const state of merged.memoryPressureStates) {
      invariant(MEMORY_PRESSURE_STATES.includes(state), 'invalid_policy', `policy.kiorly.memoryPressureStates contains unknown state ${state}`);
    }
    merged.highPriorities = merged.highPriorities.map((x) => x.toLowerCase());
    p.kiorly = merged;
  }

  for (const key of ['thermalBlockStates', 'memoryPressureBlockStates']) {
    const value = overrides[key] ?? base[key];
    assertStringArray(value, key);
    p[key] = [...value];
  }
  for (const state of p.thermalBlockStates) {
    invariant(THERMAL_STATES.includes(state), 'invalid_policy', `policy.thermalBlockStates contains unknown state ${state}`);
  }
  for (const state of p.memoryPressureBlockStates) {
    invariant(MEMORY_PRESSURE_STATES.includes(state), 'invalid_policy', `policy.memoryPressureBlockStates contains unknown state ${state}`);
  }

  {
    const raw = overrides.power;
    invariant(raw === undefined || isRecord(raw), 'invalid_policy', 'policy.power must be an object');
    const merged = { ...base.power, ...(raw ?? {}) };
    assertBoolean(merged.allowOnBattery, 'power.allowOnBattery');
    invariant(isFiniteNumber(merged.minBatteryPercent) && merged.minBatteryPercent >= 0 && merged.minBatteryPercent <= 100,
      'invalid_policy', 'policy.power.minBatteryPercent must be in 0..100');
    p.power = merged;
  }

  {
    const raw = overrides.network;
    invariant(raw === undefined || isRecord(raw), 'invalid_policy', 'policy.network must be an object');
    const merged = { ...base.network, ...(raw ?? {}) };
    assertBoolean(merged.requireResumableWhenNotStable, 'network.requireResumableWhenNotStable');
    assertBoolean(merged.gateAllDevices, 'network.gateAllDevices');
    p.network = merged;
  }

  {
    const raw = overrides.dedupe;
    invariant(raw === undefined || isRecord(raw), 'invalid_policy', 'policy.dedupe must be an object');
    const merged = { ...base.dedupe, ...(raw ?? {}) };
    for (const key of ['running', 'completed', 'inPlan']) assertBoolean(merged[key], `dedupe.${key}`);
    p.dedupe = merged;
  }

  {
    const raw = overrides.aging;
    invariant(raw === undefined || isRecord(raw), 'invalid_policy', 'policy.aging must be an object');
    const merged = { ...base.aging, ...(raw ?? {}) };
    assertPositive(merged.intervalMs, 'aging.intervalMs');
    assertNonNegative(merged.boost, 'aging.boost');
    assertNonNegative(merged.maxBoost, 'aging.maxBoost');
    assertPositive(merged.starvationDeadlineMs, 'aging.starvationDeadlineMs');
    assertNonNegative(merged.starvationBoost, 'aging.starvationBoost');
    p.aging = merged;
  }

  {
    const baseOverrides = {};
    for (const [id, entry] of Object.entries(base.deviceOverrides)) baseOverrides[id] = { ...entry };
    if (overrides.deviceOverrides !== undefined) {
      invariant(isRecord(overrides.deviceOverrides), 'invalid_policy', 'policy.deviceOverrides must be an object');
      for (const [id, entry] of Object.entries(overrides.deviceOverrides)) {
        invariant(isRecord(entry), 'invalid_policy', `policy.deviceOverrides.${id} must be an object`);
        const next = { ...(baseOverrides[id] ?? {}) };
        if (entry.maxConcurrent !== undefined) {
          invariant(Number.isInteger(entry.maxConcurrent) && entry.maxConcurrent >= 0 && entry.maxConcurrent <= 64,
            'invalid_policy', `policy.deviceOverrides.${id}.maxConcurrent must be an integer in 0..64`);
          next.maxConcurrent = entry.maxConcurrent;
        }
        if (entry.kiorlyShared !== undefined) {
          invariant(typeof entry.kiorlyShared === 'boolean', 'invalid_policy', `policy.deviceOverrides.${id}.kiorlyShared must be a boolean`);
          next.kiorlyShared = entry.kiorlyShared;
        }
        if (entry.dedicatedVanthor !== undefined) {
          invariant(typeof entry.dedicatedVanthor === 'boolean', 'invalid_policy', `policy.deviceOverrides.${id}.dedicatedVanthor must be a boolean`);
          next.dedicatedVanthor = entry.dedicatedVanthor;
        }
        baseOverrides[id] = next;
      }
    }
    p.deviceOverrides = baseOverrides;
  }

  return deepFreeze(p);
}

// ---------------------------------------------------------------------------
// Workload normalization
// ---------------------------------------------------------------------------

function firstDefined(...values) {
  for (const value of values) if (value !== undefined) return value;
  return undefined;
}

function normalizeWorkload(raw, index, policy, nowMs) {
  invariant(isRecord(raw), 'invalid_workload', `workload[${index}] must be an object`);
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : null;
  invariant(id !== null, 'invalid_workload', `workload[${index}].id must be a non-empty string`);
  const requirements = isRecord(raw.requirements) ? raw.requirements : {};

  const archRaw = firstDefined(
    raw.requiredArchitectures, raw.requiredArchitecture, raw.requiredArch, raw.architectures,
    requirements.architectures, requirements.architecture, requirements.arch,
  );
  let architectures = null;
  if (typeof archRaw === 'string' || Array.isArray(archRaw)) {
    const list = typeof archRaw === 'string' ? [archRaw] : archRaw;
    const set = new Set();
    for (const item of list) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const token = normalizeArchToken(item);
      if (token === 'universal') {
        set.add('arm64');
        set.add('x86_64');
      } else {
        set.add(token);
      }
    }
    if (set.size > 0) architectures = [...set].sort();
  }

  const osRaw = firstDefined(raw.requiredOs, raw.requiredOperatingSystems, raw.operatingSystems, requirements.os, raw.os);
  let os = [];
  if (typeof osRaw === 'string' || Array.isArray(osRaw)) {
    const list = typeof osRaw === 'string' ? [osRaw] : osRaw;
    os = [...new Set(list.filter((item) => typeof item === 'string' && item.trim()).map(normalizeOs))];
  }

  const runtimes = normalizeToolMap(firstDefined(raw.requiredRuntimes, requirements.runtimes, raw.runtimes));
  const toolchains = normalizeToolMap(firstDefined(raw.requiredToolchains, requirements.toolchains, raw.toolchains));

  const needsGpu = raw.needsGpu === true || requirements.needsGpu === true || requirements.gpu === true || raw.gpu === true;
  const nativeFrameworksRaw = firstDefined(
    raw.nativeFrameworks, raw.requiredNativeFrameworks, requirements.nativeFrameworks,
    raw.nativeFramework, requirements.nativeFramework,
  );
  const nativeFrameworks = [...normalizeNameSet(nativeFrameworksRaw)].sort();
  const requiresNativeFramework = raw.needsNativeFramework === true || requirements.needsNativeFramework === true;

  const estimatedCpuSec = nonNegativeNumberOrNull(raw.estimatedCpuSec, raw.cpuSec, requirements.cpuSec, requirements.cpuSeconds);
  const estimatedMemoryBytes = nonNegativeNumberOrNull(
    raw.estimatedMemoryBytes, raw.memoryBytes, requirements.memoryBytes, requirements.memory,
  );
  const estimatedDiskBytes = nonNegativeNumberOrNull(raw.estimatedDiskBytes, raw.diskBytes, requirements.diskBytes, requirements.disk);

  const estimateClassRaw = firstDefined(raw.estimateClass, raw.estimateBasis, raw.estimateSource, requirements.estimateClass);
  const estimateClass = typeof estimateClassRaw === 'string' ? estimateClassRaw.trim().toLowerCase() : null;
  const estimateUnknown = estimateClass === 'unknown';

  let priority = raw.priority;
  if (!isFiniteNumber(priority)) priority = policy.defaultPriority;

  const resumable = raw.resumable === true || raw.checkpointable === true || raw.isResumable === true
    || raw.canResume === true || raw.supportsCheckpoint === true || raw.resume === true;

  const createdAtRaw = firstDefined(
    raw.createdAt, raw.created_at, raw.submittedAt, raw.enqueuedAt, raw.queuedAt, raw.waitingSince,
  );
  let createdAtMs = nowMs;
  let ageKnown = true;
  if (createdAtRaw !== undefined && createdAtRaw !== null) {
    const parsed = normalizeTimeValue(createdAtRaw);
    if (parsed === null) ageKnown = false;
    else createdAtMs = parsed;
  }

  let fingerprint = typeof raw.fingerprint === 'string' && raw.fingerprint.trim() ? raw.fingerprint.trim() : null;
  if (fingerprint === null) {
    const commit = firstDefined(raw.commit, raw.commitSha, raw.sha);
    const configDigest = firstDefined(raw.configDigest, raw.configHash, raw.config);
    const suite = firstDefined(raw.suite, raw.suiteId, raw.testSuite);
    if (typeof commit === 'string' && commit.trim()
      && typeof configDigest === 'string' && configDigest.trim()
      && typeof suite === 'string' && suite.trim()) {
      fingerprint = `commit:${commit.trim()}|config:${configDigest.trim()}|suite:${suite.trim()}`;
    }
  }

  const kindRaw = firstDefined(raw.kind, raw.workloadKind, raw.ciKind);
  const kind = typeof kindRaw === 'string' && kindRaw.trim() ? kindRaw.trim().toLowerCase() : 'other';
  const projectRaw = firstDefined(raw.projectId, raw.project);
  const projectId = typeof projectRaw === 'string' && projectRaw.trim() ? projectRaw.trim() : null;

  let allowedDeviceIds = [];
  const allowedRaw = firstDefined(raw.allowedDeviceIds, raw.allowedDevices, raw.deviceIds);
  if (Array.isArray(allowedRaw)) allowedDeviceIds = allowedRaw.filter((x) => typeof x === 'string');

  const taskId = typeof raw.taskId === 'string' && raw.taskId.trim() ? raw.taskId : null;

  return {
    id,
    taskId,
    kind,
    projectId,
    architectures,
    os,
    runtimes,
    toolchains,
    needsGpu,
    nativeFrameworks,
    requiresNativeFramework,
    estimatedCpuSec,
    estimatedMemoryBytes,
    estimatedDiskBytes,
    estimateClass,
    estimateUnknown,
    priority,
    resumable,
    createdAtMs,
    ageKnown,
    fingerprint,
    allowDuplicate: raw.allowDuplicate === true || raw.force === true,
    nativeIntel: raw.nativeIntel === true || raw.intelNative === true,
    allowedDeviceIds,
  };
}

// ---------------------------------------------------------------------------
// Device normalization + telemetry base blockers
// ---------------------------------------------------------------------------

function thermalState(raw) {
  if (typeof raw.thermal === 'string') return raw.thermal.trim().toLowerCase() || null;
  if (isRecord(raw.thermal) && typeof raw.thermal.state === 'string') return raw.thermal.state.trim().toLowerCase() || null;
  if (typeof raw.thermalState === 'string') return raw.thermalState.trim().toLowerCase() || null;
  return null;
}

function networkStabilityOf(raw) {
  let value = null;
  if (typeof raw.network === 'string') value = raw.network;
  else if (isRecord(raw.network) && typeof raw.network.stability === 'string') value = raw.network.stability;
  else if (typeof raw.networkStability === 'string') value = raw.networkStability;
  if (value === null) return 'unknown';
  const normalized = value.trim().toLowerCase();
  return NETWORK_STABILITY_STATES.includes(normalized) ? normalized : 'unknown';
}

function memoryPressureOf(raw) {
  let value = null;
  if (typeof raw.memoryPressure === 'string') value = raw.memoryPressure;
  else if (isRecord(raw.memory) && typeof raw.memory.pressure === 'string') value = raw.memory.pressure;
  if (value === null) return 'nominal';
  const normalized = value.trim().toLowerCase();
  return MEMORY_PRESSURE_STATES.includes(normalized) ? normalized : null;
}

function normalizeDevice(raw, index, policy) {
  invariant(isRecord(raw), 'invalid_device', `device[${index}] must be an object`);
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id : null;
  invariant(id !== null, 'invalid_device', `device[${index}].id must be a non-empty string`);

  const archRaw = firstDefined(raw.arch, raw.architecture);
  const archToken = typeof archRaw === 'string' ? normalizeArchToken(archRaw) : null;
  const arch = archToken === 'arm64' || archToken === 'x86_64' ? archToken : null;

  const osRaw = firstDefined(raw.os, raw.platform, raw.operatingSystem);
  const os = typeof osRaw === 'string' ? normalizeOs(osRaw) : '';

  const cpuCores = positiveNumberOrNull(raw.cpuCores, raw.cores, raw.cpu?.cores);
  const load = nonNegativeNumberOrNull(raw.load, raw.load1, raw.loadAvg1, raw.cpu?.load);
  const loadPerCore = cpuCores !== null && load !== null ? load / cpuCores : null;
  const availableMemoryBytes = nonNegativeNumberOrNull(
    raw.availableMemoryBytes, raw.freeMemoryBytes, raw.memory?.availableBytes,
  );
  const freeDiskBytes = nonNegativeNumberOrNull(raw.freeDiskBytes, raw.availableDiskBytes, raw.disk?.freeBytes);
  const thermal = thermalState(raw);
  const memoryPressure = memoryPressureOf(raw);
  const networkStability = networkStabilityOf(raw);

  const powerObj = isRecord(raw.power) ? raw.power : {};
  let onAc = null;
  if (typeof powerObj.onAc === 'boolean') onAc = powerObj.onAc;
  else if (typeof raw.onAc === 'boolean') onAc = raw.onAc;
  else if (typeof raw.acPower === 'boolean') onAc = raw.acPower;
  else if (powerObj.source === 'ac' || powerObj.source === 'battery') onAc = powerObj.source === 'ac';
  else if (typeof raw.powerSource === 'string') onAc = raw.powerSource === 'ac' || raw.powerSource === 'AC';
  else if (raw.power === true) onAc = true;
  else if (raw.power === false) onAc = false;
  const batteryPercent = nonNegativeNumberOrNull(powerObj.batteryPercent, raw.batteryPercent, raw.battery?.percent);

  const ci = isRecord(raw.ci) ? raw.ci : {};
  const runningRaw = firstDefined(ci.running, raw.ciRunning);
  const pendingRaw = firstDefined(ci.pending, raw.ciPending);
  const running = Number.isInteger(runningRaw) && runningRaw >= 0 ? runningRaw : null;
  const pending = Number.isInteger(pendingRaw) && pendingRaw >= 0 ? pendingRaw : null;

  const kiorlyObj = isRecord(raw.kiorly) ? raw.kiorly : {};
  const reservedMemoryBytes = nonNegativeNumberOrNull(kiorlyObj.reservedMemoryBytes, kiorlyObj.reservedBytes) ?? 0;
  const kiorly = {
    active: kiorlyObj.active === true || raw.kiorlyActive === true,
    foreground: kiorlyObj.foreground === true,
    priority: typeof kiorlyObj.priority === 'string' && kiorlyObj.priority.trim()
      ? kiorlyObj.priority.trim().toLowerCase()
      : 'normal',
    reservation: kiorlyObj.reservation === true || kiorlyObj.reserved === true || reservedMemoryBytes > 0,
    reservedMemoryBytes,
  };

  const override = isRecord(policy.deviceOverrides) && isRecord(policy.deviceOverrides[id])
    ? policy.deviceOverrides[id]
    : {};
  const kiorlyShared = typeof override.kiorlyShared === 'boolean'
    ? override.kiorlyShared
    : (raw.kiorlyShared === true || raw.sharedWithKiorly === true || policy.kiorlySharedDeviceIds.includes(id));
  const dedicatedVanthor = typeof override.dedicatedVanthor === 'boolean'
    ? override.dedicatedVanthor
    : (raw.dedicatedVanthor === true || raw.dedicated === 'vanthor' || raw.role === 'vanthor-dedicated'
      || policy.dedicatedVanthorDeviceIds.includes(id));
  const maxConcurrent = Number.isInteger(override.maxConcurrent) && override.maxConcurrent >= 0
    ? override.maxConcurrent
    : policy.defaultMaxConcurrent;

  const runtimes = normalizeToolMap(firstDefined(raw.runtimes, raw.runtimeProbe, raw.probes?.runtimes));
  const toolchains = normalizeToolMap(firstDefined(raw.toolchains, raw.toolchainProbe, raw.probes?.toolchains));
  const nativeFrameworks = normalizeNameSet(firstDefined(raw.nativeFrameworks, raw.capabilities?.nativeFrameworks));
  const gpuAvailable = raw.gpu === true
    || (isRecord(raw.gpu) && raw.gpu.available === true)
    || raw.gpuAvailable === true
    || (isRecord(raw.capabilities) && raw.capabilities.gpu === true);

  const dedicatedProjects = new Set();
  if (Array.isArray(raw.dedicatedProjects)) {
    for (const item of raw.dedicatedProjects) if (typeof item === 'string' && item.trim()) dedicatedProjects.add(item.trim());
  }

  const explicitlyOffline = raw.online === false || raw.reachable === false || networkStability === 'offline';

  // --- base telemetry blockers (apply to every workload on this device) ---
  const unknown = [];
  if (arch === null) unknown.push(`device architecture is missing or unrecognised (${String(archRaw)})`);
  if (cpuCores === null) unknown.push('cpuCores is missing or not a positive number');
  if (load === null) unknown.push('load is missing or not a non-negative number');
  if (availableMemoryBytes === null) unknown.push('availableMemoryBytes is missing or not a non-negative number');
  if (freeDiskBytes === null) unknown.push('freeDiskBytes is missing or not a non-negative number');
  if (thermal === null) unknown.push('thermal state is missing or unrecognised');
  if (onAc === null) unknown.push('power/AC state is missing');
  if (memoryPressure === null) unknown.push('memoryPressure state is unrecognised');
  if (running === null) unknown.push('ci.running is missing or not a non-negative integer');
  if (pending === null) unknown.push('ci.pending is missing or not a non-negative integer');

  const baseBlockers = unknown.map((detail) => blocker(R.DEFER_UNKNOWN_TELEMETRY, detail));

  if (thermal !== null && policy.thermalBlockStates.includes(thermal)) {
    baseBlockers.push(blocker(R.DEFER_THERMAL_PRESSURE, `thermal state is ${thermal}`));
  }
  if (onAc === false) {
    const batteryTooLow = batteryPercent !== null && batteryPercent < policy.power.minBatteryPercent;
    if (!policy.power.allowOnBattery || batteryTooLow) {
      baseBlockers.push(blocker(
        R.DEFER_POWER_CONSTRAINT,
        batteryPercent === null
          ? 'device is on battery and policy requires AC power'
          : `device is on battery at ${batteryPercent}% (policy requires AC or >= ${policy.power.minBatteryPercent}%)`,
      ));
    }
  }
  if (memoryPressure !== null && memoryPressure !== 'nominal' && policy.memoryPressureBlockStates.includes(memoryPressure)) {
    baseBlockers.push(blocker(R.DEFER_INSUFFICIENT_MEMORY, `memory pressure is ${memoryPressure}`));
  }
  if (loadPerCore !== null && loadPerCore > policy.cpuLoadPerCoreDefer) {
    baseBlockers.push(blocker(
      R.DEFER_HIGH_CPU_LOAD,
      `load per core ${loadPerCore.toFixed(2)} exceeds ${policy.cpuLoadPerCoreDefer}`,
    ));
  }
  if (explicitlyOffline) {
    baseBlockers.push(blocker(R.DEFER_DEVICE_OFFLINE, 'device is offline / unreachable'));
  }

  const role = kiorlyShared ? 'kiorly-shared' : (dedicatedVanthor ? 'vanthor-dedicated' : 'generic');
  const committedBefore = running !== null && pending !== null ? running + pending : null;

  return {
    id,
    arch,
    os,
    role,
    kiorlyShared,
    dedicatedVanthor,
    maxConcurrent,
    cpuCores,
    load,
    loadPerCore,
    availableMemoryBytes,
    freeDiskBytes,
    thermal,
    memoryPressure,
    onAc,
    batteryPercent,
    networkStability,
    runtimes,
    toolchains,
    nativeFrameworks,
    gpuAvailable,
    dedicatedProjects,
    kiorly,
    runningBefore: running,
    pendingBefore: pending,
    baseBlockers,
    // mutable planning state (internal only, never exposed by reference)
    slotsRemaining: committedBefore === null ? 0 : Math.max(0, maxConcurrent - committedBefore),
    memoryRemainingBytes: availableMemoryBytes,
    diskRemainingBytes: freeDiskBytes,
    assignedWorkloadIds: [],
    assignedCpuSec: 0,
  };
}

// ---------------------------------------------------------------------------
// Eligibility evaluation
// ---------------------------------------------------------------------------

function evaluateWorkloadOnDevice(w, d, policy) {
  const blockers = d.baseBlockers.slice();
  const add = (code, detail) => blockers.push(blocker(code, detail));

  if (w.allowedDeviceIds.length > 0 && !w.allowedDeviceIds.includes(d.id)) {
    add(R.DEFER_DEVICE_NOT_ALLOWED, `workload.allowedDeviceIds does not include ${d.id}`);
  }
  if (d.dedicatedProjects.size > 0 && w.projectId !== null && !d.dedicatedProjects.has(w.projectId)) {
    add(R.DEFER_PROJECT_DEDICATION, `device is dedicated to ${[...d.dedicatedProjects].sort().join(', ')}; workload project is ${w.projectId}`);
  }

  if (w.architectures === null) {
    add(R.DEFER_UNKNOWN_TELEMETRY, 'workload architecture requirement is missing or unrecognised');
  } else if (d.arch !== null && !w.architectures.includes(d.arch)) {
    add(R.DEFER_ARCHITECTURE_MISMATCH, `requires ${w.architectures.join('|')} but device architecture is ${d.arch}`);
  }

  if (w.os.length > 0) {
    if (!d.os) add(R.DEFER_UNKNOWN_TELEMETRY, `device OS probe is missing but workload requires ${w.os.join('|')}`);
    else if (!w.os.includes(d.os)) add(R.DEFER_OS_MISMATCH, `requires OS ${w.os.join('|')} but device runs ${d.os}`);
  }

  for (const name of Object.keys(w.runtimes).sort()) {
    const required = w.runtimes[name];
    const have = d.runtimes[name];
    if (have === undefined) {
      add(R.DEFER_RUNTIME_MISSING, `runtime ${name} is not present in the device probe`);
      continue;
    }
    if (required === true) continue;
    if (have === true) {
      add(R.DEFER_UNKNOWN_TELEMETRY, `runtime ${name} version is unknown on ${d.id} (requires ${required})`);
      continue;
    }
    const satisfied = versionSatisfies(have, required);
    if (satisfied === null) add(R.DEFER_UNKNOWN_TELEMETRY, `runtime ${name} version ${have} cannot be compared with ${required}`);
    else if (!satisfied) add(R.DEFER_RUNTIME_VERSION, `runtime ${name} ${have} does not satisfy ${required}`);
  }

  for (const name of Object.keys(w.toolchains).sort()) {
    const required = w.toolchains[name];
    const have = d.toolchains[name];
    if (have === undefined) {
      add(R.DEFER_TOOLCHAIN_MISSING, `toolchain ${name} is not present in the device probe`);
      continue;
    }
    if (required === true) continue;
    if (have === true) {
      add(R.DEFER_UNKNOWN_TELEMETRY, `toolchain ${name} version is unknown on ${d.id} (requires ${required})`);
      continue;
    }
    const satisfied = versionSatisfies(have, required);
    if (satisfied === null) add(R.DEFER_UNKNOWN_TELEMETRY, `toolchain ${name} version ${have} cannot be compared with ${required}`);
    else if (!satisfied) add(R.DEFER_TOOLCHAIN_VERSION, `toolchain ${name} ${have} does not satisfy ${required}`);
  }

  if (w.needsGpu && !d.gpuAvailable) {
    add(R.DEFER_GPU_UNSUPPORTED, 'workload needs a GPU but device has no proven GPU capability');
  }
  if (w.requiresNativeFramework && d.nativeFrameworks.size === 0) {
    add(R.DEFER_NATIVE_FRAMEWORK_UNSUPPORTED, 'workload needs a native framework but device declares none');
  }
  for (const framework of w.nativeFrameworks) {
    if (!d.nativeFrameworks.has(framework)) {
      add(R.DEFER_NATIVE_FRAMEWORK_UNSUPPORTED, `native framework ${framework} is not proven on ${d.id}`);
    }
  }

  if (w.estimateUnknown) add(R.DEFER_UNKNOWN_TELEMETRY, 'workload estimateClass is explicitly unknown');
  if (w.estimatedCpuSec === null) add(R.DEFER_UNKNOWN_TELEMETRY, 'workload estimatedCpuSec is missing or invalid');
  if (w.estimatedMemoryBytes === null) {
    add(R.DEFER_UNKNOWN_TELEMETRY, 'workload estimatedMemoryBytes is missing or invalid');
  } else if (d.memoryRemainingBytes !== null
    && w.estimatedMemoryBytes + policy.memoryFloorBytes > d.memoryRemainingBytes) {
    add(R.DEFER_INSUFFICIENT_MEMORY, `needs ${w.estimatedMemoryBytes} bytes + ${policy.memoryFloorBytes} floor, ${d.memoryRemainingBytes} remains on ${d.id}`);
  }
  if (w.estimatedDiskBytes === null) {
    add(R.DEFER_UNKNOWN_TELEMETRY, 'workload estimatedDiskBytes is missing or invalid');
  } else if (d.diskRemainingBytes !== null
    && w.estimatedDiskBytes + policy.diskFloorBytes > d.diskRemainingBytes) {
    add(R.DEFER_INSUFFICIENT_DISK, `needs ${w.estimatedDiskBytes} bytes + ${policy.diskFloorBytes} floor, ${d.diskRemainingBytes} remains on ${d.id}`);
  }

  if (d.kiorlyShared) {
    const triggers = [];
    if (policy.kiorly.deferOnActive && d.kiorly.active) triggers.push('Kiorly is active');
    if (policy.kiorly.deferOnForeground && d.kiorly.foreground) triggers.push('Kiorly is foreground');
    if (policy.kiorly.highPriorities.includes(d.kiorly.priority)) {
      triggers.push(`Kiorly priority is ${d.kiorly.priority}`);
    }
    if (policy.kiorly.deferOnReservation && d.kiorly.reservation) triggers.push('Kiorly holds a reservation');
    if (d.loadPerCore !== null && d.loadPerCore > policy.kiorly.loadPerCoreDefer) {
      triggers.push(`shared host load per core ${d.loadPerCore.toFixed(2)}`);
    }
    if (d.memoryPressure !== null && policy.kiorly.memoryPressureStates.includes(d.memoryPressure)) {
      triggers.push(`host memory pressure is ${d.memoryPressure}`);
    }
    const architecturePinned = w.architectures !== null && w.architectures.length === 1 && w.architectures[0] === d.arch;
    const allowedByPinnedPolicy = architecturePinned && policy.kiorly.allowArchitecturePinnedWhileBusy;
    if (triggers.length > 0 && !allowedByPinnedPolicy) {
      add(
        R.DEFER_KIORLY_PRIORITY,
        `Kiorly keeps priority on this shared host (${triggers.join('; ')}); new Vanthor CI waits and running work is left untouched`,
      );
    }
  }

  if (policy.network.requireResumableWhenNotStable
    && (d.dedicatedVanthor || policy.network.gateAllDevices)
    && d.networkStability !== 'stable'
    && !w.resumable) {
    add(
      R.DEFER_NETWORK_UNRELIABLE,
      `network is ${d.networkStability}; only resumable/checkpointable workloads may be assigned to this device`,
    );
  }

  if (d.slotsRemaining <= 0) {
    add(
      R.DEFER_CI_CAPACITY,
      `no CI slot available on ${d.id} (capacity ${d.maxConcurrent}, running ${d.runningBefore}, pending ${d.pendingBefore}, assigned in this plan ${d.assignedWorkloadIds.length})`,
    );
  }

  return blockers;
}

// ---------------------------------------------------------------------------
// Preference + primary reason
// ---------------------------------------------------------------------------

function prefersDedicatedDevice(w, policy) {
  if (w.nativeIntel) return true;
  return policy.dedicatedPreferredKinds.includes(w.kind);
}

function orderDevicesForWorkload(w, devices, policy) {
  const wantsDedicated = prefersDedicatedDevice(w, policy);
  const tier = (d) => {
    if (wantsDedicated) return d.dedicatedVanthor ? 0 : 1;
    return d.kiorlyShared ? 0 : 1;
  };
  return devices
    .map((device) => ({ device, tier: tier(device) }))
    .sort((a, b) => a.tier - b.tier || compareStrings(a.device.id, b.device.id))
    .map((entry) => ({ device: entry.device, preferred: entry.tier === 0 }));
}

function pickPrimaryBlocker(evaluations) {
  if (evaluations.length === 0) {
    return blocker(R.DEFER_NO_ELIGIBLE_DEVICE, 'no devices were supplied to evaluate');
  }
  const dynamicOnly = evaluations.filter(
    (e) => e.blockers.length > 0 && e.blockers.every((b) => DYNAMIC_REASON_SET.has(b.code)),
  );
  const pool = dynamicOnly.length > 0 ? dynamicOnly : evaluations;
  const order = dynamicOnly.length > 0 ? DYNAMIC_REASON_ORDER : STRUCTURAL_REASON_ORDER;

  let best = null;
  for (const evaluation of pool) {
    for (const candidate of evaluation.blockers) {
      const index = order.indexOf(candidate.code);
      const rank = index === -1 ? order.length : index;
      if (best === null || rank < best.rank) best = { rank, code: candidate.code, detail: candidate.detail };
    }
  }
  if (best === null) {
    return blocker(R.DEFER_NO_ELIGIBLE_DEVICE, 'all devices reported eligible but none could be selected');
  }
  return blocker(best.code, best.detail);
}

function describeConsideredDevices(evaluations) {
  return evaluations.map((e) => ({
    deviceId: e.device.id,
    preferred: e.preferred,
    eligible: e.blockers.length === 0,
    blockers: e.blockers.map((b) => ({ code: b.code, detail: b.detail })),
  }));
}

// ---------------------------------------------------------------------------
// Fingerprint sets for dedupe
// ---------------------------------------------------------------------------

function addFingerprints(target, value) {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (value.trim()) target.add(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) addFingerprints(target, item);
    return;
  }
  if (value instanceof Set) {
    for (const item of value) addFingerprints(target, item);
    return;
  }
  if (isRecord(value) && typeof value.fingerprint === 'string' && value.fingerprint.trim()) {
    target.add(value.fingerprint.trim());
  }
}

function collectFingerprintSets(input, devices) {
  const running = new Set();
  const completed = new Set();
  const state = isRecord(input.state) ? input.state : {};

  addFingerprints(running, state.running);
  addFingerprints(running, state.runningFingerprints);
  addFingerprints(running, input.runningFingerprints);
  addFingerprints(completed, state.completed);
  addFingerprints(completed, state.completedFingerprints);
  addFingerprints(completed, input.completedFingerprints);

  for (const device of devices) {
    const ci = device.ci ?? {};
    addFingerprints(running, ci.runningFingerprints);
    addFingerprints(completed, ci.completedFingerprints);
    addFingerprints(running, device.runningFingerprints);
    addFingerprints(completed, device.completedFingerprints);
  }
  // Running wins over completed if the same fingerprint appears in both sets.
  for (const fingerprint of running) completed.delete(fingerprint);
  return { running, completed };
}

// ---------------------------------------------------------------------------
// Main planner
// ---------------------------------------------------------------------------

/**
 * planCIWorkloadPlacement({ now, workloads, devices, policy, state }) -> report
 *
 * Pure, deterministic. Throws CIWorkloadPlacementError for caller programming
 * errors (missing/invalid `now`, malformed workloads/devices, duplicate ids,
 * invalid policy). Telemetry gaps never throw: they become deferrals.
 */
export function planCIWorkloadPlacement(input = {}) {
  invariant(isRecord(input), 'invalid_input', 'planCIWorkloadPlacement expects an object');
  const nowMs = normalizeNow(input.now);

  const policy = input.policy === undefined || input.policy === null
    ? CI_WORKLOAD_PLACEMENT_POLICY
    : resolveCIWorkloadPlacementPolicy(input.policy);

  const rawWorkloads = input.workloads ?? [];
  const rawDevices = input.devices ?? [];
  invariant(Array.isArray(rawWorkloads), 'invalid_input', 'workloads must be an array');
  invariant(Array.isArray(rawDevices), 'invalid_input', 'devices must be an array');

  const devices = rawDevices.map((raw, index) => normalizeDevice(raw, index, policy));
  const deviceIds = new Set();
  for (const device of devices) {
    invariant(!deviceIds.has(device.id), 'duplicate_device_id', `duplicate device id: ${device.id}`);
    deviceIds.add(device.id);
  }

  const workloads = rawWorkloads.map((raw, index) => normalizeWorkload(raw, index, policy, nowMs));
  const workloadIds = new Set();
  for (const w of workloads) {
    invariant(!workloadIds.has(w.id), 'duplicate_workload_id', `duplicate workload id: ${w.id}`);
    workloadIds.add(w.id);
  }

  const fingerprints = collectFingerprintSets(input, rawDevices);

  // Precompute ageing from the injected clock, then rank totally.
  const ranked = workloads.map((w) => {
    const waitingMs = Math.max(0, nowMs - w.createdAtMs);
    const steps = Math.floor(waitingMs / policy.aging.intervalMs);
    const agingBoost = Math.min(policy.aging.maxBoost, steps * policy.aging.boost);
    const starved = waitingMs >= policy.aging.starvationDeadlineMs;
    const starvationBoost = starved ? policy.aging.starvationBoost : 0;
    return {
      workload: w,
      waitingMs,
      agingBoost,
      starved,
      starvationBoost,
      effectivePriority: w.priority + agingBoost + starvationBoost,
    };
  }).sort((a, b) => (
    b.effectivePriority - a.effectivePriority
    || b.workload.priority - a.workload.priority
    || a.workload.createdAtMs - b.workload.createdAtMs
    || compareStrings(a.workload.id, b.workload.id)
  ));

  const decisions = [];
  const claimedFingerprints = new Map(); // fingerprint -> workloadId of earlier ranked workload

  for (const entry of ranked) {
    const w = entry.workload;
    const rank = decisions.length + 1;
    const estimate = {
      cpuSec: w.estimatedCpuSec,
      memoryBytes: w.estimatedMemoryBytes,
      diskBytes: w.estimatedDiskBytes,
    };

    // Dedupe: explicit fingerprint, or derived commit+config+suite.
    if (w.fingerprint !== null && !w.allowDuplicate) {
      let dedupeCode = null;
      let duplicateStatus = null;
      let duplicateOfWorkloadId = null;
      if (policy.dedupe.running && fingerprints.running.has(w.fingerprint)) {
        dedupeCode = R.DEFER_DUPLICATE_RUNNING;
        duplicateStatus = 'running';
      } else if (policy.dedupe.completed && fingerprints.completed.has(w.fingerprint)) {
        dedupeCode = R.DEFER_DUPLICATE_COMPLETED;
        duplicateStatus = 'completed';
      } else if (policy.dedupe.inPlan && claimedFingerprints.has(w.fingerprint)) {
        dedupeCode = R.DEFER_DUPLICATE_IN_PLAN;
        duplicateStatus = 'in_plan';
        duplicateOfWorkloadId = claimedFingerprints.get(w.fingerprint);
      }
      if (dedupeCode !== null) {
        decisions.push(deepFreeze({
          rank,
          workloadId: w.id,
          taskId: w.taskId,
          kind: w.kind,
          decision: 'deferred',
          deviceId: null,
          reasonCode: dedupeCode,
          explanation: duplicateStatus === 'in_plan'
            ? `Deferred (${dedupeCode}): an equivalent workload (${duplicateOfWorkloadId}) was already processed earlier in this plan for fingerprint ${w.fingerprint}.`
            : `Deferred (${dedupeCode}): fingerprint ${w.fingerprint} is already ${duplicateStatus}.`,
          duplicateOf: {
            fingerprint: w.fingerprint,
            status: duplicateStatus,
            workloadId: duplicateOfWorkloadId,
          },
          priority: w.priority,
          effectivePriority: entry.effectivePriority,
          agingBoost: entry.agingBoost,
          starvationBoost: entry.starvationBoost,
          waitingMs: entry.waitingMs,
          starved: entry.starved,
          resumable: w.resumable,
          fingerprint: w.fingerprint,
          estimateClass: w.estimateClass,
          estimate,
          consideredDevices: [],
          loadEstimate: null,
        }));
        continue;
      }
    }
    if (w.fingerprint !== null && !claimedFingerprints.has(w.fingerprint)) {
      claimedFingerprints.set(w.fingerprint, w.id);
    }

    const ordered = orderDevicesForWorkload(w, devices, policy);
    const evaluations = ordered.map(({ device, preferred }) => ({
      device,
      preferred,
      blockers: evaluateWorkloadOnDevice(w, device, policy),
    }));
    const consideredDevices = describeConsideredDevices(evaluations);
    const chosen = evaluations.find((e) => e.blockers.length === 0);

    if (chosen !== undefined) {
      const device = chosen.device;
      device.slotsRemaining -= 1;
      device.assignedWorkloadIds.push(w.id);
      device.assignedCpuSec += w.estimatedCpuSec ?? 0;
      if (device.memoryRemainingBytes !== null && w.estimatedMemoryBytes !== null) {
        device.memoryRemainingBytes -= w.estimatedMemoryBytes;
      }
      if (device.diskRemainingBytes !== null && w.estimatedDiskBytes !== null) {
        device.diskRemainingBytes -= w.estimatedDiskBytes;
      }

      decisions.push(deepFreeze({
        rank,
        workloadId: w.id,
        taskId: w.taskId,
        kind: w.kind,
        decision: 'placed',
        deviceId: device.id,
        reasonCode: R.PLACED,
        explanation: `Placed on ${device.id} (${device.arch}, ${device.role}${chosen.preferred ? ', preferred' : ''}): all eligibility and capacity checks passed.`,
        preferredDevice: chosen.preferred,
        priority: w.priority,
        effectivePriority: entry.effectivePriority,
        agingBoost: entry.agingBoost,
        starvationBoost: entry.starvationBoost,
        waitingMs: entry.waitingMs,
        starved: entry.starved,
        resumable: w.resumable,
        fingerprint: w.fingerprint,
        estimateClass: w.estimateClass,
        estimate,
        consideredDevices,
        loadEstimate: {
          cpuSec: w.estimatedCpuSec,
          memoryBytes: w.estimatedMemoryBytes,
          diskBytes: w.estimatedDiskBytes,
          deviceLoadPerCore: device.loadPerCore,
          deviceSlotsRemainingAfter: device.slotsRemaining,
          deviceMemoryAvailableAfterBytes: device.memoryRemainingBytes,
          deviceDiskFreeAfterBytes: device.diskRemainingBytes,
          deviceAssignedAfter: device.assignedWorkloadIds.length,
        },
      }));
      continue;
    }

    const primary = pickPrimaryBlocker(evaluations);
    const summary = evaluations.length === 0
      ? 'no devices were supplied'
      : evaluations.map((e) => `${e.device.id}: ${e.blockers.length === 0 ? 'eligible' : e.blockers.map((b) => b.code).join('+')}`).join('; ');
    decisions.push(deepFreeze({
      rank,
      workloadId: w.id,
      taskId: w.taskId,
      kind: w.kind,
      decision: 'deferred',
      deviceId: null,
      reasonCode: primary.code,
      explanation: `Deferred (${primary.code}): ${primary.detail}. Evaluated devices -> ${summary}.`,
      priority: w.priority,
      effectivePriority: entry.effectivePriority,
      agingBoost: entry.agingBoost,
      starvationBoost: entry.starvationBoost,
      waitingMs: entry.waitingMs,
      starved: entry.starved,
      resumable: w.resumable,
      fingerprint: w.fingerprint,
      estimateClass: w.estimateClass,
      estimate,
      consideredDevices,
      loadEstimate: null,
    }));
  }

  // --- summary + device roll-up, all in deterministic order -----------------
  const placedCount = decisions.filter((d) => d.decision === 'placed').length;
  const deferredCount = decisions.length - placedCount;
  const deferredByReason = {};
  for (const decision of decisions) {
    if (decision.decision !== 'deferred') continue;
    deferredByReason[decision.reasonCode] = (deferredByReason[decision.reasonCode] ?? 0) + 1;
  }
  const sortedDeferredByReason = {};
  for (const key of Object.keys(deferredByReason).sort()) sortedDeferredByReason[key] = deferredByReason[key];

  const sortedDevices = [...devices].sort((a, b) => compareStrings(a.id, b.id));
  const placedByDevice = sortedDevices.map((device) => ({
    deviceId: device.id,
    count: device.assignedWorkloadIds.length,
  }));

  const deviceReports = sortedDevices.map((device) => ({
    deviceId: device.id,
    arch: device.arch,
    os: device.os || null,
    role: device.role,
    kiorlyShared: device.kiorlyShared,
    dedicatedVanthor: device.dedicatedVanthor,
    maxConcurrent: device.maxConcurrent,
    runningBefore: device.runningBefore,
    pendingBefore: device.pendingBefore,
    placedCount: device.assignedWorkloadIds.length,
    committedAfter: device.runningBefore !== null && device.pendingBefore !== null
      ? device.runningBefore + device.pendingBefore + device.assignedWorkloadIds.length
      : null,
    slotsAvailableBefore: device.runningBefore !== null && device.pendingBefore !== null
      ? Math.max(0, device.maxConcurrent - device.runningBefore - device.pendingBefore)
      : null,
    slotsAvailableAfter: device.slotsRemaining,
    availableMemoryBytesBefore: device.availableMemoryBytes,
    availableMemoryBytesAfter: device.memoryRemainingBytes,
    freeDiskBytesBefore: device.freeDiskBytes,
    freeDiskBytesAfter: device.diskRemainingBytes,
    assignedWorkloadIds: [...device.assignedWorkloadIds],
    assignedCpuSec: device.assignedCpuSec,
    loadPerCore: device.loadPerCore,
    thermal: device.thermal,
    onAc: device.onAc,
    networkStability: device.networkStability,
    kiorly: { ...device.kiorly },
    baseBlockers: device.baseBlockers.map((b) => ({ code: b.code, detail: b.detail })),
  }));

  const report = {
    schema: CI_WORKLOAD_PLACEMENT_REPORT_SCHEMA,
    version: CI_WORKLOAD_PLACEMENT_REPORT_VERSION,
    policyVersion: policy.version,
    generatedAt: new Date(nowMs).toISOString(),
    sideEffects: false,
    summary: {
      workloadCount: workloads.length,
      placedCount,
      deferredCount,
      starvedCount: decisions.filter((d) => d.starved).length,
      deferredStarvedCount: decisions.filter((d) => d.starved && d.decision === 'deferred').length,
      placedByDevice,
      deferredByReason: sortedDeferredByReason,
    },
    decisions,
    devices: deviceReports,
  };

  return deepFreeze(report);
}

export default planCIWorkloadPlacement;

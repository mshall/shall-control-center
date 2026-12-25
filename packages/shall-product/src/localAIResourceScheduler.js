// Adaptive local-AI resource scheduler — PURE ADMISSION PLANNER (unwired).
//
// Task: ADAPTIVE-AI-RESOURCE-SCHEDULING (P0) · tree tree-5b69afa374319480
// Directive: UNIFIED DISTRIBUTED INTELLIGENCE (founder follow-up items 8–9)
//
// What this module does
// ---------------------
// planLocalAIAdmission({ now, devices, workloads, policy, state }) turns
// caller-supplied telemetry into a deterministic plan:
//   - admit / continue / preempt / defer each local inference workload on one
//     device, with an explicit reason code (LOCAL_AI_REASON_CODES), or
//   - suggest (never perform) unloading an idle *Vanthor-owned* model.
//
// Device A is Kiorly-shared: when the supplied Kiorly watch says Kiorly is
// active / high priority / the host is busy, no new Vanthor inference is
// admitted and already-running eligible Vanthor workloads yield ("preempt" is
// a recommendation to the owning runtime — it is never a kill).
// Device B is CI-shared: queued or running CI always wins; inference is only
// admitted when the CI queue is empty and the memory floor (default 2 GiB,
// recommended 4 GiB for Device B) is free on top of the model's footprint.
//
// What this module is NOT (by construction)
// -----------------------------------------
//   - ZERO imports: no fs, child_process, net, timers, randomness or clock
//     reads. `now` is injected; every timestamp is caller data.
//   - no process signalling / killing / loading / unloading / remote call.
//     A "preempt" outcome and an "unload_idle" suggestion are advice for the
//     owning host runtime to apply co-operatively. Kiorly is only observed via
//     the supplied `kiorly` watch telemetry; no suggestion is ever produced for
//     a model whose owner is not 'shall'.
//   - missing / unknown / stale telemetry blocks inference (fail closed); it
//     never holds back CI jobs, because CI is not a workload this planner
//     schedules — CI only ever appears as a reason to defer inference.
//
// Hysteresis
// ----------
// Blocking applies immediately. Relaxing a block requires BOTH
//   - policy.cooldownMs elapsed since the last observation of the block, and
//   - policy.sustainMs of continuously admissible telemetry,
// tracked per (device, reasonCode) in the returned `state`. The same state
// also carries the currently active workload slots so the next tick can emit
// `continue` / `preempt` instead of re-admitting blindly.

export const LOCAL_AI_SCHEDULER_POLICY_VERSION = 1;
export const LOCAL_AI_SCHEDULER_REPORT_FORMAT = 'shall-local-ai-resource-plan';
export const LOCAL_AI_SCHEDULER_REPORT_VERSION = 1;
export const LOCAL_AI_SCHEDULER_STATE_VERSION = 1;

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

export const LOCAL_AI_WORKLOAD_CLASSES = Object.freeze(['interactive', 'background', 'evaluation']);

/**
 * Explicit reason codes. Every decision carries exactly one `reasonCode`.
 *  - admit_device_slot        admitted/continuing on the given device and slot
 *  - defer_kiorly_priority    Kiorly-shared host is busy / guarded (never kill)
 *  - defer_ci_priority        CI queue not empty (CI always first)
 *  - defer_memory             memory pressure / below floor / model will not fit
 *  - defer_thermal            thermal state serious or critical
 *  - defer_power              on battery (default) or battery below threshold
 *  - defer_incompatible       arch/runtime/GPU/context/model-size mismatch
 *  - defer_capacity           no free slot, or CPU load per core too high
 *  - defer_unknown_telemetry  missing/invalid/stale telemetry — fail closed
 *  - unload_idle_suggested    suggestion only: an idle Vanthor-owned model
 *  - release_slot             recorded on a preempted active workload
 */
export const LOCAL_AI_REASON_CODES = Object.freeze({
  ADMIT: 'admit_device_slot',
  DEFER_KIORLY: 'defer_kiorly_priority',
  DEFER_CI: 'defer_ci_priority',
  DEFER_MEMORY: 'defer_memory',
  DEFER_THERMAL: 'defer_thermal',
  DEFER_INCOMPATIBLE: 'defer_incompatible',
  DEFER_CAPACITY: 'defer_capacity',
  DEFER_POWER: 'defer_power',
  DEFER_UNKNOWN_TELEMETRY: 'defer_unknown_telemetry',
  UNLOAD_IDLE: 'unload_idle_suggested',
});

const RC = LOCAL_AI_REASON_CODES;

export class LocalAISchedulerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LocalAISchedulerError';
    this.code = code;
  }
}

const THERMAL_STATES = Object.freeze(['nominal', 'fair', 'serious', 'critical']);
const MEMORY_PRESSURE_STATES = Object.freeze(['normal', 'warning', 'critical']);

/**
 * Default policy. One admission slot per device (0/1), a 2 GiB free-memory
 * floor, AC-only, strict fail-closed telemetry, and hysteretic re-admission.
 * Device-specific configuration goes in `devicePolicies` (keyed by device id);
 * see LOCAL_AI_RECOMMENDED_DEVICE_POLICIES for the A/B fleet values.
 */
export const LOCAL_AI_SCHEDULER_POLICY = Object.freeze({
  version: LOCAL_AI_SCHEDULER_POLICY_VERSION,
  maxSlotsPerDevice: 1,
  memoryFloorBytes: 2 * GIB,
  devicePolicies: Object.freeze({}),
  devicePriority: Object.freeze([]),
  kiorlyDeviceIds: Object.freeze([]),
  ciDeviceIds: Object.freeze([]),
  kiorly: Object.freeze({
    blockPriorities: Object.freeze(['high']),
    loadPerCoreBlock: 0.8,
  }),
  thermalBlockStates: Object.freeze(['serious', 'critical']),
  memoryPressureBlockStates: Object.freeze(['warning', 'critical']),
  power: Object.freeze({ allowOnBattery: false, batteryDeferPercent: 25 }),
  cpuLoadPerCoreDefer: 1.0,
  cooldownMs: 60_000,
  sustainMs: 30_000,
  telemetryMaxAgeMs: 120_000,
  clockSkewToleranceMs: 5_000,
  agingIntervalMs: 60_000,
  agingBoost: 10,
  maxAgingBoost: 100,
  starvationDeadlineMs: 300_000,
  starvationBoost: 1_000,
  unloadIdleAfterMs: 10 * 60_000,
  classBasePriority: Object.freeze({ interactive: 300, background: 200, evaluation: 100 }),
  classRank: Object.freeze({ interactive: 3, background: 2, evaluation: 1 }),
  preemptibleClasses: Object.freeze(['background', 'evaluation']),
  defaultClass: 'background',
  defaultContextTokens: 4_096,
  contextWindowTokens: 131_072,
  maxContextOverhead: 0.25,
  runtimeOverheadFactor: 1.1,
});

/**
 * Recommended per-device values for the two inventoried hosts:
 *   - device-a: Apple M5 Pro, 64 GiB unified memory, shared with Kiorly; 1 slot
 *   - device-b: Intel i7-9750H, 16 GiB, shared with CI; 1 slot, 4 GiB floor
 * Pass as `policy: { devicePolicies: LOCAL_AI_RECOMMENDED_DEVICE_POLICIES }`.
 */
export const LOCAL_AI_RECOMMENDED_DEVICE_POLICIES = Object.freeze({
  'device-a': Object.freeze({ maxSlots: 1, memoryFloorBytes: 2 * GIB, allowOnBattery: false }),
  'device-b': Object.freeze({ maxSlots: 1, memoryFloorBytes: 4 * GIB, allowOnBattery: false }),
});

const POLICY_NUMBERS = Object.freeze([
  'maxSlotsPerDevice', 'memoryFloorBytes', 'cpuLoadPerCoreDefer', 'cooldownMs', 'sustainMs',
  'telemetryMaxAgeMs', 'clockSkewToleranceMs', 'agingIntervalMs', 'agingBoost', 'maxAgingBoost',
  'starvationDeadlineMs', 'starvationBoost', 'unloadIdleAfterMs', 'defaultContextTokens',
  'contextWindowTokens', 'maxContextOverhead', 'runtimeOverheadFactor',
]);

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}
function isNonNegativeFinite(value) {
  return isFiniteNumber(value) && value >= 0;
}
function isPositiveFinite(value) {
  return isFiniteNumber(value) && value > 0;
}
function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}
function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

function invariant(condition, code, message) {
  if (!condition) throw new LocalAISchedulerError(code, message);
}

/**
 * Deep-merge caller policy overrides onto LOCAL_AI_SCHEDULER_POLICY and
 * validate ranges. Invalid policy is a programming error and throws
 * LocalAISchedulerError('invalid_policy'); telemetry problems never throw —
 * they fail closed inside the plan.
 */
export function resolveLocalAISchedulerPolicy(overrides) {
  const base = LOCAL_AI_SCHEDULER_POLICY;
  if (overrides === undefined || overrides === null) return base;
  invariant(isRecord(overrides), 'invalid_policy', 'policy must be a plain object');

  const merged = { ...base };
  for (const key of POLICY_NUMBERS) {
    if (overrides[key] !== undefined) merged[key] = overrides[key];
  }
  for (const section of ['kiorly', 'power', 'classBasePriority', 'classRank']) {
    merged[section] = { ...base[section], ...(isRecord(overrides[section]) ? overrides[section] : {}) };
  }
  merged.devicePolicies = { ...base.devicePolicies, ...(isRecord(overrides.devicePolicies) ? overrides.devicePolicies : {}) };
  for (const key of ['devicePriority', 'kiorlyDeviceIds', 'ciDeviceIds', 'thermalBlockStates', 'memoryPressureBlockStates', 'preemptibleClasses']) {
    if (Array.isArray(overrides[key])) merged[key] = [...overrides[key]];
  }
  if (overrides.defaultClass !== undefined) merged.defaultClass = overrides.defaultClass;

  invariant(Number.isInteger(merged.maxSlotsPerDevice) && merged.maxSlotsPerDevice >= 0 && merged.maxSlotsPerDevice <= 64,
    'invalid_policy', 'maxSlotsPerDevice must be an integer in 0..64');
  for (const key of ['memoryFloorBytes', 'cooldownMs', 'sustainMs', 'telemetryMaxAgeMs', 'clockSkewToleranceMs',
    'agingIntervalMs', 'agingBoost', 'maxAgingBoost', 'starvationDeadlineMs', 'starvationBoost', 'unloadIdleAfterMs']) {
    invariant(isNonNegativeFinite(merged[key]), 'invalid_policy', `${key} must be a finite number >= 0`);
  }
  invariant(merged.starvationDeadlineMs > 0, 'invalid_policy', 'starvationDeadlineMs must be > 0');
  invariant(isPositiveFinite(merged.cpuLoadPerCoreDefer), 'invalid_policy', 'cpuLoadPerCoreDefer must be > 0');
  invariant(isPositiveFinite(merged.contextWindowTokens), 'invalid_policy', 'contextWindowTokens must be > 0');
  invariant(isPositiveInteger(merged.defaultContextTokens), 'invalid_policy', 'defaultContextTokens must be a positive integer');
  invariant(isNonNegativeFinite(merged.maxContextOverhead) && merged.maxContextOverhead <= 1, 'invalid_policy', 'maxContextOverhead must be in 0..1');
  invariant(isPositiveFinite(merged.runtimeOverheadFactor) && merged.runtimeOverheadFactor >= 1, 'invalid_policy', 'runtimeOverheadFactor must be >= 1');
  invariant(isPositiveFinite(merged.kiorly.loadPerCoreBlock), 'invalid_policy', 'kiorly.loadPerCoreBlock must be > 0');
  invariant(isNonNegativeFinite(merged.power.batteryDeferPercent) && merged.power.batteryDeferPercent <= 100,
    'invalid_policy', 'power.batteryDeferPercent must be in 0..100');
  invariant(typeof merged.power.allowOnBattery === 'boolean', 'invalid_policy', 'power.allowOnBattery must be a boolean');
  invariant(Array.isArray(merged.kiorly.blockPriorities), 'invalid_policy', 'kiorly.blockPriorities must be an array');

  invariant(LOCAL_AI_WORKLOAD_CLASSES.includes(merged.defaultClass), 'invalid_policy', 'defaultClass is not a workload class');
  for (const cls of LOCAL_AI_WORKLOAD_CLASSES) {
    invariant(isFiniteNumber(merged.classBasePriority[cls]), 'invalid_policy', `classBasePriority.${cls} must be finite`);
    invariant(isFiniteNumber(merged.classRank[cls]), 'invalid_policy', `classRank.${cls} must be finite`);
  }
  for (const cls of merged.preemptibleClasses) {
    invariant(LOCAL_AI_WORKLOAD_CLASSES.includes(cls), 'invalid_policy', `preemptibleClasses contains unknown class ${cls}`);
  }
  for (const state of merged.thermalBlockStates) {
    invariant(THERMAL_STATES.includes(state), 'invalid_policy', `thermalBlockStates contains unknown state ${state}`);
  }
  for (const state of merged.memoryPressureBlockStates) {
    invariant(MEMORY_PRESSURE_STATES.includes(state), 'invalid_policy', `memoryPressureBlockStates contains unknown state ${state}`);
  }
  return merged;
}

/**
 * Estimated memory a workload needs beyond the weights: mirrors the existing
 * `assessHardwareFit` rule of thumb in packages/shall-inference (weights *
 * (1 + context overhead) * 1.1 runtime overhead). `sizeBytes` alone is never
 * treated as the requirement. Returns null when sizeBytes is unknown.
 */
export function estimateModelMemoryRequirement(model = {}, policy = LOCAL_AI_SCHEDULER_POLICY) {
  const p = policy && isFiniteNumber(policy.contextWindowTokens) ? policy : LOCAL_AI_SCHEDULER_POLICY;
  if (!isRecord(model) || !isPositiveFinite(model.sizeBytes)) return null;
  const contextTokens = isFiniteNumber(model.contextTokens) && model.contextTokens > 0
    ? model.contextTokens
    : p.defaultContextTokens;
  const overhead = Math.min(p.maxContextOverhead, (contextTokens / p.contextWindowTokens) * p.maxContextOverhead);
  return Math.ceil(model.sizeBytes * (1 + overhead) * p.runtimeOverheadFactor);
}

/** Per-device resolved limits (defaults ← policy.devicePolicies[deviceId]). */
export function resolveDevicePolicy(deviceId, policy = LOCAL_AI_SCHEDULER_POLICY) {
  const p = policy && isRecord(policy) ? policy : LOCAL_AI_SCHEDULER_POLICY;
  const override = isRecord(p.devicePolicies) && isRecord(p.devicePolicies[deviceId]) ? p.devicePolicies[deviceId] : {};
  const maxSlots = Number.isInteger(override.maxSlots) && override.maxSlots >= 0
    ? Math.min(override.maxSlots, 64)
    : p.maxSlotsPerDevice;
  return {
    deviceId,
    maxSlots,
    memoryFloorBytes: isNonNegativeFinite(override.memoryFloorBytes) ? override.memoryFloorBytes : p.memoryFloorBytes,
    allowOnBattery: typeof override.allowOnBattery === 'boolean' ? override.allowOnBattery : p.power.allowOnBattery,
    batteryDeferPercent: isNonNegativeFinite(override.batteryDeferPercent) && override.batteryDeferPercent <= 100
      ? override.batteryDeferPercent
      : p.power.batteryDeferPercent,
    cpuLoadPerCoreDefer: isPositiveFinite(override.cpuLoadPerCoreDefer) ? override.cpuLoadPerCoreDefer : p.cpuLoadPerCoreDefer,
  };
}

function readTelemetry(device, now, policy) {
  const d = isRecord(device) ? device : {};
  const id = d.id;
  const kiorlyShared = isRecord(d.kiorly) || d.kiorly === null || (Array.isArray(policy.kiorlyDeviceIds) && policy.kiorlyDeviceIds.includes(id));
  const ciShared = isRecord(d.ci) || d.ci === null || (Array.isArray(policy.ciDeviceIds) && policy.ciDeviceIds.includes(id));

  const measured = [];
  const unknown = [];
  const mark = (name, ok) => {
    if (ok) measured.push(name);
    else unknown.push(name);
    return ok;
  };

  const architecture = typeof d.architecture === 'string' && d.architecture.trim() !== ''
    ? d.architecture.trim().toLowerCase()
    : null;
  mark('architecture', architecture !== null);

  let runtimeObj = isRecord(d.runtime) ? d.runtime : null;
  const runtimeAvailable = runtimeObj ? runtimeObj.available === true : d.runtimeAvailable === true;
  const runtimeKind = runtimeObj && typeof runtimeObj.kind === 'string' ? runtimeObj.kind : null;
  const gpuSupported = isRecord(d.gpu) && typeof d.gpu.supported === 'boolean' ? d.gpu.supported : null;
  const maxContextTokens = isPositiveInteger(d.maxContextTokens) ? d.maxContextTokens : null;

  const totalMemoryBytes = isPositiveFinite(d.totalMemoryBytes) ? d.totalMemoryBytes : null;
  mark('totalMemoryBytes', totalMemoryBytes !== null);
  const availableMemoryBytes = isNonNegativeFinite(d.availableMemoryBytes) ? d.availableMemoryBytes : null;
  mark('availableMemoryBytes', availableMemoryBytes !== null);

  const pressureRaw = isRecord(d.memoryPressure)
    ? (d.memoryPressure.level !== undefined ? d.memoryPressure.level : d.memoryPressure.pressure)
    : d.memoryPressure;
  const memoryPressure = typeof pressureRaw === 'string' && MEMORY_PRESSURE_STATES.includes(pressureRaw)
    ? pressureRaw
    : null;
  mark('memoryPressure', memoryPressure !== null);

  const cpuCount = isPositiveInteger(d.cpuCount)
    ? d.cpuCount
    : (isRecord(d.cpu) && isPositiveInteger(d.cpu.count) ? d.cpu.count : null);
  mark('cpuCount', cpuCount !== null);
  const loadAverage1m = isNonNegativeFinite(d.loadAverage1m)
    ? d.loadAverage1m
    : (isRecord(d.cpu) && isNonNegativeFinite(d.cpu.loadAverage1m) ? d.cpu.loadAverage1m : null);
  mark('loadAverage1m', loadAverage1m !== null);

  const thermalRaw = isRecord(d.thermal) ? d.thermal.state : d.thermal;
  const thermal = typeof thermalRaw === 'string' && THERMAL_STATES.includes(thermalRaw) ? thermalRaw : null;
  mark('thermal', thermal !== null);

  let powerSource = null;
  if (typeof d.power === 'string') {
    if (d.power === 'ac' || d.power === 'battery') powerSource = d.power;
  } else if (isRecord(d.power)) {
    if (d.power.source === 'ac' || d.power.source === 'battery') powerSource = d.power.source;
    else if (d.power.onAc === true) powerSource = 'ac';
    else if (d.power.onAc === false) powerSource = 'battery';
  }
  mark('powerSource', powerSource !== null);

  let batteryPercent = null;
  const batteryObj = isRecord(d.battery) ? d.battery : null;
  if (batteryObj && isFiniteNumber(batteryObj.percent) && batteryObj.percent >= 0 && batteryObj.percent <= 100) batteryPercent = batteryObj.percent;
  else if (isRecord(d.power) && isFiniteNumber(d.power.batteryPercent) && d.power.batteryPercent >= 0 && d.power.batteryPercent <= 100) batteryPercent = d.power.batteryPercent;
  else if (isFiniteNumber(d.batteryPercent) && d.batteryPercent >= 0 && d.batteryPercent <= 100) batteryPercent = d.batteryPercent;
  if (powerSource === 'battery') mark('batteryPercent', batteryPercent !== null);

  let kiorly = null;
  if (kiorlyShared) {
    const k = isRecord(d.kiorly) ? d.kiorly : null;
    const activeOk = k !== null && typeof k.active === 'boolean';
    if (activeOk) {
      kiorly = {
        active: k.active,
        priority: typeof k.priority === 'string' ? k.priority : 'normal',
        loadPerCore: isNonNegativeFinite(k.loadPerCore) ? k.loadPerCore : null,
      };
      mark('kiorly', true);
    } else {
      mark('kiorly', false);
    }
  }

  let ci = null;
  if (ciShared) {
    const c = isRecord(d.ci) ? d.ci : null;
    const ciOk = c !== null && isNonNegativeInteger(c.pending) && isNonNegativeInteger(c.running);
    if (ciOk) ci = { pending: c.pending, running: c.running };
    mark('ci', ciOk);
  }

  let observedAt = null;
  let stale = false;
  let staleDetail = null;
  if (d.observedAt !== undefined && d.observedAt !== null) {
    if (isFiniteNumber(d.observedAt)) {
      observedAt = d.observedAt;
      if (now - observedAt > policy.telemetryMaxAgeMs) {
        stale = true;
        staleDetail = 'telemetry_stale';
      } else if (observedAt - now > policy.clockSkewToleranceMs) {
        stale = true;
        staleDetail = 'telemetry_from_future';
      }
    } else {
      stale = true;
      staleDetail = 'telemetry_observedAt_invalid';
    }
  }

  return {
    shared: { kiorly: kiorlyShared, ci: ciShared },
    architecture,
    runtimeAvailable,
    runtimeKind,
    gpuSupported,
    maxContextTokens,
    totalMemoryBytes,
    availableMemoryBytes,
    memoryPressure,
    cpuCount,
    loadAverage1m,
    thermal,
    powerSource,
    batteryPercent,
    kiorly,
    ci,
    observedAt,
    stale,
    staleDetail,
    measured,
    unknown,
  };
}

/**
 * Explain which telemetry fields are measured (supplied, valid) versus unknown
 * (missing, invalid) for a device descriptor. Optional: `{ now, policy }`.
 */
export function summarizeDeviceTelemetry(device, options = {}) {
  const policy = resolveLocalAISchedulerPolicy(options.policy);
  const now = isFiniteNumber(options.now) ? options.now : 0;
  const tele = readTelemetry(device, now, policy);
  return {
    measured: tele.measured,
    unknown: tele.unknown,
    stale: isFiniteNumber(options.now) ? tele.stale : false,
    staleDetail: isFiniteNumber(options.now) ? tele.staleDetail : null,
    observedAt: tele.observedAt,
  };
}

function evaluateCurrentBlocker(tele, policy, dpol) {
  if (tele.unknown.length > 0) {
    return { reasonCode: RC.DEFER_UNKNOWN_TELEMETRY, detail: `missing_telemetry:${tele.unknown.join(',')}` };
  }
  if (tele.stale) {
    return { reasonCode: RC.DEFER_UNKNOWN_TELEMETRY, detail: tele.staleDetail || 'telemetry_stale' };
  }

  if (tele.shared.kiorly) {
    const k = tele.kiorly;
    if (k.active) return { reasonCode: RC.DEFER_KIORLY, detail: 'kiorly_active' };
    if (policy.kiorly.blockPriorities.includes(k.priority)) {
      return { reasonCode: RC.DEFER_KIORLY, detail: 'kiorly_priority_high' };
    }
    if (k.loadPerCore !== null && k.loadPerCore >= policy.kiorly.loadPerCoreBlock) {
      return { reasonCode: RC.DEFER_KIORLY, detail: 'kiorly_load_high' };
    }
    const loadPerCore = tele.loadAverage1m / tele.cpuCount;
    if (loadPerCore >= policy.kiorly.loadPerCoreBlock) {
      return { reasonCode: RC.DEFER_KIORLY, detail: 'host_load_high' };
    }
  }

  if (tele.shared.ci) {
    if (tele.ci.pending > 0 || tele.ci.running > 0) {
      return { reasonCode: RC.DEFER_CI, detail: `ci_pending=${tele.ci.pending};ci_running=${tele.ci.running}` };
    }
  }

  if (policy.thermalBlockStates.includes(tele.thermal)) {
    return { reasonCode: RC.DEFER_THERMAL, detail: `thermal_${tele.thermal}` };
  }

  if (policy.memoryPressureBlockStates.includes(tele.memoryPressure)) {
    return { reasonCode: RC.DEFER_MEMORY, detail: `memory_pressure_${tele.memoryPressure}` };
  }
  if (tele.availableMemoryBytes < dpol.memoryFloorBytes) {
    return { reasonCode: RC.DEFER_MEMORY, detail: 'below_memory_floor' };
  }

  if (tele.powerSource === 'battery') {
    if (!dpol.allowOnBattery) return { reasonCode: RC.DEFER_POWER, detail: 'on_battery_not_allowed' };
    if (tele.batteryPercent !== null && tele.batteryPercent <= dpol.batteryDeferPercent) {
      return { reasonCode: RC.DEFER_POWER, detail: `battery_below_${dpol.batteryDeferPercent}pct` };
    }
  }

  if (tele.loadAverage1m / tele.cpuCount >= dpol.cpuLoadPerCoreDefer) {
    return { reasonCode: RC.DEFER_CAPACITY, detail: 'cpu_load_per_core' };
  }

  return null;
}

function compatibilityBlocker(wl, ctx) {
  if (!wl) return null;
  const tele = ctx.tele;

  if (wl.architectures && wl.architectures.length > 0 && tele.architecture !== null
      && !wl.architectures.includes(tele.architecture)) {
    return { reasonCode: RC.DEFER_INCOMPATIBLE, detail: `architecture_mismatch:${tele.architecture}` };
  }
  if (!tele.runtimeAvailable) {
    return { reasonCode: RC.DEFER_INCOMPATIBLE, detail: 'runtime_unavailable' };
  }
  if (wl.runtimeKind && tele.runtimeKind && wl.runtimeKind !== tele.runtimeKind) {
    return { reasonCode: RC.DEFER_INCOMPATIBLE, detail: `runtime_kind_mismatch:${tele.runtimeKind}` };
  }
  if (wl.requiresGpu && tele.gpuSupported !== true) {
    return { reasonCode: RC.DEFER_INCOMPATIBLE, detail: 'gpu_unavailable' };
  }
  if (!wl.sizeBytes) {
    return { reasonCode: RC.DEFER_INCOMPATIBLE, detail: 'model_size_unknown' };
  }
  const contextLimit = tele.maxContextTokens !== null ? tele.maxContextTokens : wl.modelMaxContextTokens;
  if (contextLimit === null) {
    return { reasonCode: RC.DEFER_INCOMPATIBLE, detail: 'context_limit_unverified' };
  }
  if (wl.contextTokens > contextLimit) {
    return { reasonCode: RC.DEFER_INCOMPATIBLE, detail: `context_exceeds_limit:${wl.contextTokens}>${contextLimit}` };
  }
  if (tele.totalMemoryBytes !== null && wl.requiredMemoryBytes !== null
      && wl.requiredMemoryBytes + ctx.dpol.memoryFloorBytes > tele.totalMemoryBytes) {
    return { reasonCode: RC.DEFER_INCOMPATIBLE, detail: 'model_exceeds_device_memory' };
  }
  return null;
}

function memoryFitBlocker(wl, ctx) {
  if (!wl || wl.requiredMemoryBytes === null) return null;
  if (wl.requiredMemoryBytes + ctx.dpol.memoryFloorBytes > ctx.tele.availableMemoryBytes) {
    return 'model_exceeds_available_memory';
  }
  return null;
}

function normalizeState(state) {
  const out = { devices: {}, active: [], seen: {} };
  if (!isRecord(state)) return out;

  if (isRecord(state.devices)) {
    for (const [id, value] of Object.entries(state.devices)) {
      if (!isRecord(value)) continue;
      const blocks = {};
      if (isRecord(value.blocks)) {
        for (const [rc, b] of Object.entries(value.blocks)) {
          if (isRecord(b) && isFiniteNumber(b.lastAt)) {
            blocks[rc] = {
              lastAt: b.lastAt,
              recoveringSince: isFiniteNumber(b.recoveringSince) ? b.recoveringSince : null,
              detail: typeof b.detail === 'string' ? b.detail : null,
            };
          }
        }
      }
      out.devices[id] = { blocks };
    }
  }

  if (Array.isArray(state.active)) {
    const seen = new Set();
    for (const a of state.active) {
      if (!isRecord(a)) continue;
      if (typeof a.workloadId !== 'string' || a.workloadId === '' || typeof a.deviceId !== 'string') continue;
      if (seen.has(a.workloadId)) continue;
      seen.add(a.workloadId);
      out.active.push({
        workloadId: a.workloadId,
        deviceId: a.deviceId,
        slot: isNonNegativeInteger(a.slot) ? a.slot : 0,
        class: LOCAL_AI_WORKLOAD_CLASSES.includes(a.class) ? a.class : null,
        admittedAt: isFiniteNumber(a.admittedAt) ? a.admittedAt : null,
      });
    }
  }

  if (isRecord(state.seen)) {
    for (const [id, value] of Object.entries(state.seen)) {
      if (isRecord(value) && isFiniteNumber(value.firstSeenAt)) out.seen[id] = { firstSeenAt: value.firstSeenAt };
    }
  }
  return out;
}

function prepareWorkload(raw, index, now, prev, policy) {
  const w = isRecord(raw) ? raw : {};
  const id = typeof w.id === 'string' && w.id !== '' ? w.id : `workload-${index}`;
  const workloadClass = LOCAL_AI_WORKLOAD_CLASSES.includes(w.class) ? w.class : policy.defaultClass;
  const basePriority = isFiniteNumber(w.priority) ? w.priority : policy.classBasePriority[workloadClass];
  const priorSeen = isRecord(prev.seen[id]) ? prev.seen[id].firstSeenAt : null;
  const firstSeenAt = isFiniteNumber(priorSeen) ? priorSeen : (isFiniteNumber(w.enqueuedAt) ? w.enqueuedAt : now);
  const waitedMs = Math.max(0, now - firstSeenAt);
  const ageSteps = policy.agingIntervalMs > 0 ? Math.floor(waitedMs / policy.agingIntervalMs) : 0;
  const aging = Math.min(policy.maxAgingBoost, ageSteps * policy.agingBoost);
  const starved = waitedMs >= policy.starvationDeadlineMs;
  const effectivePriority = basePriority + aging + (starved ? policy.starvationBoost : 0);

  const model = isRecord(w.model) ? w.model : null;
  const contextTokens = isFiniteNumber(model && model.contextTokens) && model.contextTokens > 0
    ? model.contextTokens
    : policy.defaultContextTokens;
  const sizeBytes = isPositiveFinite(model && model.sizeBytes) ? model.sizeBytes : null;

  let architectures = null;
  if (Array.isArray(w.architectures) && w.architectures.length > 0) {
    architectures = w.architectures.filter((a) => typeof a === 'string').map((a) => a.toLowerCase());
    if (architectures.length === 0) architectures = null;
  } else if (typeof w.architecture === 'string' && w.architecture !== '') {
    architectures = [w.architecture.toLowerCase()];
  }

  let allowedDevices = null;
  if (Array.isArray(w.allowedDevices) && w.allowedDevices.length > 0) {
    allowedDevices = w.allowedDevices.filter((x) => typeof x === 'string');
    if (allowedDevices.length === 0) allowedDevices = null;
  }

  return {
    id,
    index,
    class: workloadClass,
    classRank: policy.classRank[workloadClass],
    basePriority,
    effectivePriority,
    aging,
    starved,
    waitedMs,
    firstSeenAt,
    sizeBytes,
    contextTokens,
    requiredMemoryBytes: estimateModelMemoryRequirement({ sizeBytes, contextTokens }, policy),
    modelMaxContextTokens: isPositiveInteger(model && model.maxContextTokens) ? model.maxContextTokens : null,
    architectures,
    allowedDevices,
    requiresGpu: w.requiresGpu === true,
    runtimeKind: typeof w.runtimeKind === 'string' ? w.runtimeKind : null,
  };
}

function compareWorkloads(a, b) {
  if (a.starved !== b.starved) return a.starved ? -1 : 1;
  if (b.effectivePriority !== a.effectivePriority) return b.effectivePriority - a.effectivePriority;
  if (b.basePriority !== a.basePriority) return b.basePriority - a.basePriority;
  if (b.classRank !== a.classRank) return b.classRank - a.classRank;
  if (a.firstSeenAt !== b.firstSeenAt) return a.firstSeenAt - b.firstSeenAt;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return a.index - b.index;
}

function nextFreeSlot(ctx) {
  for (let i = 0; i < ctx.slotsTotal; i += 1) {
    if (!ctx.occupied.has(i)) return i;
  }
  return null;
}

function unloadSuggestions(devices, now, policy) {
  const out = [];
  for (const device of devices) {
    if (!Array.isArray(device.loadedModels)) continue;
    for (const m of device.loadedModels) {
      if (!isRecord(m)) continue;
      // Only Vanthor-owned models may ever be suggested. Kiorly-owned and
      // unidentified models are out of scope by policy.
      if (m.owner !== 'shall') continue;
      const modelId = typeof m.id === 'string' && m.id !== '' ? m.id : (typeof m.modelId === 'string' ? m.modelId : null);
      if (!modelId) continue;
      if (!isFiniteNumber(m.idleSince)) continue;
      const idleMs = now - m.idleSince;
      if (idleMs < policy.unloadIdleAfterMs) continue;
      out.push({
        kind: 'unload_idle',
        suggestion: true,
        executed: false,
        deviceId: device.id,
        modelId,
        owner: 'shall',
        idleSince: m.idleSince,
        idleMs,
        reasonCode: RC.UNLOAD_IDLE,
        action: 'host_may_release_owned_idle_model',
      });
    }
  }
  return out;
}

/**
 * Pure admission planner.
 *
 * @param {object} input
 * @param {number} input.now                 injected clock (epoch ms, finite)
 * @param {Array}  [input.devices]           device descriptors (+ telemetry)
 * @param {Array}  [input.workloads]         queued + active local inference workloads
 * @param {object} [input.policy]            overrides for LOCAL_AI_SCHEDULER_POLICY
 * @param {object} [input.state]             previous report.state (hysteresis + active slots)
 * @returns {object} plan report (JSON-serialisable); `state` feeds the next call
 */
export function planLocalAIAdmission(input = {}) {
  invariant(isRecord(input), 'invalid_input', 'planLocalAIAdmission expects an object');
  const now = input.now;
  invariant(isFiniteNumber(now), 'invalid_clock', 'now must be a finite epoch-millisecond number (injected clock)');

  const policy = resolveLocalAISchedulerPolicy(input.policy);
  const prev = normalizeState(input.state);

  const deviceInput = Array.isArray(input.devices) ? input.devices : [];
  const devices = [];
  const byId = new Map();
  for (const d of deviceInput) {
    if (!isRecord(d) || typeof d.id !== 'string' || d.id === '' || byId.has(d.id)) continue;
    byId.set(d.id, d);
    devices.push(d);
  }

  const orderedDevices = [...devices];
  const priorityList = Array.isArray(policy.devicePriority) ? policy.devicePriority : [];
  if (priorityList.length > 0) {
    const rank = new Map(priorityList.map((id, i) => [id, i]));
    orderedDevices.sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id) : priorityList.length;
      const rb = rank.has(b.id) ? rank.get(b.id) : priorityList.length;
      if (ra !== rb) return ra - rb;
      return devices.indexOf(a) - devices.indexOf(b);
    });
  }
  const orderedIds = orderedDevices.map((d) => d.id);

  // ---- Phase A: evaluate each device's current condition + hysteresis ----
  const ctxs = new Map();
  for (const device of orderedDevices) {
    const tele = readTelemetry(device, now, policy);
    const dpol = resolveDevicePolicy(device.id, policy);
    const currentBlocker = evaluateCurrentBlocker(tele, policy, dpol);

    const blocks = {};
    for (const [rc, b] of Object.entries(prev.devices[device.id]?.blocks ?? {})) {
      blocks[rc] = { lastAt: b.lastAt, recoveringSince: b.recoveringSince, detail: b.detail };
    }
    if (currentBlocker) {
      blocks[currentBlocker.reasonCode] = {
        lastAt: now,
        recoveringSince: null,
        detail: currentBlocker.detail ?? null,
      };
    }

    let hold = null;
    for (const rc of Object.keys(blocks)) {
      if (currentBlocker && rc === currentBlocker.reasonCode) continue;
      const b = blocks[rc];
      if (b.recoveringSince === null || b.recoveringSince === undefined) b.recoveringSince = now;
      const cooling = now - b.lastAt < policy.cooldownMs;
      const sustaining = now - b.recoveringSince < policy.sustainMs;
      if (cooling || sustaining) {
        if (hold === null) hold = { reasonCode: rc, detail: b.detail ?? null, hysteresis: true };
      } else {
        delete blocks[rc];
      }
    }

    const admitBlock = currentBlocker
      ? { reasonCode: currentBlocker.reasonCode, detail: currentBlocker.detail ?? null, hysteresis: false }
      : (hold ? { ...hold } : null);

    ctxs.set(device.id, {
      device,
      id: device.id,
      tele,
      dpol,
      currentBlocker,
      hold,
      admitBlock,
      blocks,
      slotsTotal: dpol.maxSlots,
      occupied: new Set(),
    });
  }

  // ---- Prepare workloads ----
  const preparedAll = [];
  const preparedById = new Map();
  const workloadInput = Array.isArray(input.workloads) ? input.workloads : [];
  workloadInput.forEach((raw, index) => {
    const wl = prepareWorkload(raw, index, now, prev, policy);
    if (preparedById.has(wl.id)) return; // ignore duplicate ids deterministically
    preparedById.set(wl.id, wl);
    preparedAll.push(wl);
  });

  const decisions = [];
  const nextActive = [];
  const activeIds = new Set(prev.active.map((a) => a.workloadId));

  // ---- Phase B: continue or preempt workloads that already held a slot ----
  for (const entry of prev.active) {
    const wl = preparedById.get(entry.workloadId) || null;
    const workloadClass = wl ? wl.class : (entry.class || policy.defaultClass);
    const ctx = ctxs.get(entry.deviceId);
    let outcome = 'continue';
    let reasonCode = RC.ADMIT;
    let detail = null;
    let slot = entry.slot;

    const preempt = (rc, det) => { outcome = 'preempt'; reasonCode = rc; detail = det ?? null; };

    if (!ctx) {
      preempt(RC.DEFER_INCOMPATIBLE, 'device_absent');
    } else if (ctx.currentBlocker) {
      preempt(ctx.currentBlocker.reasonCode, ctx.currentBlocker.detail);
    } else {
      const compat = compatibilityBlocker(wl, ctx);
      if (compat) {
        preempt(compat.reasonCode, compat.detail);
      } else {
        const memDetail = memoryFitBlocker(wl, ctx);
        if (memDetail) {
          preempt(RC.DEFER_MEMORY, memDetail);
          ctx.blocks[RC.DEFER_MEMORY] = { lastAt: now, recoveringSince: null, detail: memDetail };
        } else if (!isNonNegativeInteger(slot) || slot >= ctx.slotsTotal || ctx.occupied.has(slot)) {
          const free = nextFreeSlot(ctx);
          if (free === null) preempt(RC.DEFER_CAPACITY, 'no_free_slot');
          else slot = free;
        }
      }
    }

    if (outcome === 'continue') {
      ctx.occupied.add(slot);
      nextActive.push({
        workloadId: entry.workloadId,
        deviceId: entry.deviceId,
        slot,
        class: workloadClass,
        admittedAt: entry.admittedAt !== null ? entry.admittedAt : now,
      });
      decisions.push({
        workloadId: entry.workloadId,
        outcome: 'continue',
        deviceId: entry.deviceId,
        slot,
        class: workloadClass,
        reasonCode,
        detail,
        preemptible: policy.preemptibleClasses.includes(workloadClass),
      });
    } else {
      const preemptible = policy.preemptibleClasses.includes(workloadClass);
      decisions.push({
        workloadId: entry.workloadId,
        outcome: 'preempt',
        deviceId: entry.deviceId,
        slot: null,
        class: workloadClass,
        reasonCode,
        detail,
        preemptible,
        recommendation: preemptible ? 'drain_at_checkpoint' : 'owner_decision',
      });
    }
  }

  // ---- Phase C: rank queued workloads and fill free slots ----
  const queued = preparedAll.filter((wl) => !activeIds.has(wl.id)).sort(compareWorkloads);

  for (const wl of queued) {
    const requested = wl.allowedDevices && wl.allowedDevices.length > 0 ? wl.allowedDevices : orderedIds;
    const candidateIds = [...new Set(requested)].filter((id) => ctxs.has(id));
    const candidateReasons = [];
    let admitted = false;

    for (const deviceId of candidateIds) {
      const ctx = ctxs.get(deviceId);
      const compat = compatibilityBlocker(wl, ctx);
      if (compat) {
        candidateReasons.push({ deviceId, reasonCode: compat.reasonCode, detail: compat.detail, hysteresis: false });
        continue;
      }
      if (ctx.admitBlock) {
        candidateReasons.push({ deviceId, ...ctx.admitBlock });
        continue;
      }
      const memDetail = memoryFitBlocker(wl, ctx);
      if (memDetail) {
        ctx.blocks[RC.DEFER_MEMORY] = { lastAt: now, recoveringSince: null, detail: memDetail };
        candidateReasons.push({ deviceId, reasonCode: RC.DEFER_MEMORY, detail: memDetail, hysteresis: false });
        continue;
      }
      const free = nextFreeSlot(ctx);
      if (free === null) {
        candidateReasons.push({ deviceId, reasonCode: RC.DEFER_CAPACITY, detail: 'no_free_slot', hysteresis: false });
        continue;
      }
      ctx.occupied.add(free);
      nextActive.push({ workloadId: wl.id, deviceId, slot: free, class: wl.class, admittedAt: now });
      decisions.push({
        workloadId: wl.id,
        outcome: 'admit',
        deviceId,
        slot: free,
        class: wl.class,
        basePriority: wl.basePriority,
        effectivePriority: wl.effectivePriority,
        waitedMs: wl.waitedMs,
        agingBoost: wl.aging,
        starved: wl.starved,
        reasonCode: RC.ADMIT,
        detail: null,
      });
      admitted = true;
      break;
    }

    if (!admitted) {
      const primary = candidateReasons.length > 0
        ? candidateReasons[0]
        : { deviceId: null, reasonCode: RC.DEFER_INCOMPATIBLE, detail: 'no_candidate_device', hysteresis: false };
      decisions.push({
        workloadId: wl.id,
        outcome: 'defer',
        deviceId: null,
        slot: null,
        class: wl.class,
        basePriority: wl.basePriority,
        effectivePriority: wl.effectivePriority,
        waitedMs: wl.waitedMs,
        agingBoost: wl.aging,
        starved: wl.starved,
        reasonCode: primary.reasonCode,
        detail: primary.detail ?? null,
        hysteresis: primary.hysteresis === true,
        candidateReasons,
      });
    }
  }

  // ---- Device reports ----
  const deviceReports = orderedDevices.map((device) => {
    const ctx = ctxs.get(device.id);
    const used = ctx.occupied.size;
    return {
      deviceId: device.id,
      name: typeof device.name === 'string' ? device.name : (typeof device.label === 'string' ? device.label : device.id),
      slots: { total: ctx.slotsTotal, used, free: ctx.slotsTotal - used },
      condition: ctx.admitBlock
        ? { blocked: true, reasonCode: ctx.admitBlock.reasonCode, detail: ctx.admitBlock.detail, hysteresis: ctx.admitBlock.hysteresis === true }
        : { blocked: false, reasonCode: null, detail: null, hysteresis: false },
      currentBlocker: ctx.currentBlocker
        ? { reasonCode: ctx.currentBlocker.reasonCode, detail: ctx.currentBlocker.detail ?? null }
        : null,
      hysteresisHold: ctx.hold ? { reasonCode: ctx.hold.reasonCode, detail: ctx.hold.detail ?? null } : null,
      telemetry: {
        measured: [...ctx.tele.measured],
        unknown: [...ctx.tele.unknown],
        stale: ctx.tele.stale,
        observedAt: ctx.tele.observedAt,
      },
      capabilities: {
        architecture: ctx.tele.architecture,
        runtimeAvailable: ctx.tele.runtimeAvailable,
        runtimeKind: ctx.tele.runtimeKind,
        gpuSupported: ctx.tele.gpuSupported,
        maxContextTokens: ctx.tele.maxContextTokens,
        totalMemoryBytes: ctx.tele.totalMemoryBytes,
      },
      limits: {
        maxSlots: ctx.dpol.maxSlots,
        memoryFloorBytes: ctx.dpol.memoryFloorBytes,
        allowOnBattery: ctx.dpol.allowOnBattery,
        batteryDeferPercent: ctx.dpol.batteryDeferPercent,
        cpuLoadPerCoreDefer: ctx.dpol.cpuLoadPerCoreDefer,
      },
    };
  });

  // ---- Next state: blocks (incl. memory-fit blocks added above), active, seen ----
  const nextState = {
    version: LOCAL_AI_SCHEDULER_STATE_VERSION,
    updatedAt: now,
    devices: {},
    active: nextActive,
    seen: {},
  };
  for (const [id, ctx] of ctxs) nextState.devices[id] = { blocks: ctx.blocks };
  for (const [id, value] of Object.entries(prev.devices)) {
    if (!nextState.devices[id]) nextState.devices[id] = { blocks: value.blocks };
  }
  for (const wl of preparedAll) nextState.seen[wl.id] = { firstSeenAt: wl.firstSeenAt };
  for (const a of nextActive) {
    if (!nextState.seen[a.workloadId] && prev.seen[a.workloadId]) nextState.seen[a.workloadId] = prev.seen[a.workloadId];
  }

  const suggestions = unloadSuggestions(orderedDevices, now, policy);

  return {
    format: LOCAL_AI_SCHEDULER_REPORT_FORMAT,
    version: LOCAL_AI_SCHEDULER_REPORT_VERSION,
    now,
    policy: {
      version: policy.version,
      maxSlotsPerDevice: policy.maxSlotsPerDevice,
      memoryFloorBytes: policy.memoryFloorBytes,
      cooldownMs: policy.cooldownMs,
      sustainMs: policy.sustainMs,
      telemetryMaxAgeMs: policy.telemetryMaxAgeMs,
      agingIntervalMs: policy.agingIntervalMs,
      agingBoost: policy.agingBoost,
      maxAgingBoost: policy.maxAgingBoost,
      starvationDeadlineMs: policy.starvationDeadlineMs,
      unloadIdleAfterMs: policy.unloadIdleAfterMs,
    },
    devices: deviceReports,
    decisions,
    admissions: decisions.filter((d) => d.outcome === 'admit'),
    continues: decisions.filter((d) => d.outcome === 'continue'),
    preemptions: decisions.filter((d) => d.outcome === 'preempt'),
    defers: decisions.filter((d) => d.outcome === 'defer'),
    unloadSuggestions: suggestions,
    state: nextState,
    sideEffects: false,
  };
}

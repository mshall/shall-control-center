// Shared local-model worker concurrency policy — PURE PLANNER (unwired).
//
// Task: DEVICE-B-LOCAL-MODEL-CONCURRENCY-POLICY · tree tree-5b69afa374319480
//
// What this module does
// ---------------------
// planLocalModelConcurrency({ now, device, model, requests, policy, state })
// answers one narrow question:
//
//   "One local model instance is already loaded on a device. How many worker
//    slots may share it right now, which requests continue, which are admitted,
//    which are deferred, and which already-running requests should be asked to
//    yield — and why?"
//
// It is the inner sharing layer underneath the existing per-device admission
// planner in localAIResourceScheduler.js (planLocalAIAdmission). It does NOT
// replace or duplicate that plan: the outer scheduler decides whether a device
// may run local inference at all; this module decides how many callers may
// share ONE already-loaded model instance on that device. Callers should still
// run planLocalAIAdmission first.
//
// Evidence and defaults (Device B, Intel macOS i7-9750H, 12 logical cores,
// 16 GiB RAM, qwen2.5:0.5b, num_ctx 2048):
//   - w818 / DEVICE-B-LOCAL-AI-CONCURRENCY measured N=1,2,3,4 on ONE loaded
//     qwen2.5:0.5b (16/16 requests HTTP 200, four slots decoding at once,
//     /api/ps stayed at one model, available memory never below
//     6,071,611,392 bytes ≈ 5.65 GiB, baseline 6.20 GiB, configured floor
//     4 GiB). Highest level TESTED SAFE: N=4. No level above 4 was tested.
//   - Default configured ceiling is 2 shared slots. A caller may raise
//     policy.maxSlots up to the evidence-tested cap 4 for Device B, but only
//     when a measured-parallelism record applies and the memory fit allows it.
//   - Memory is counted as: weights once + runtime overhead once
//     + (KV/work overhead per slot * slots). Per-slot overhead is caller
//     supplied when available; otherwise it is a conservative policy estimate
//     (contextTokensPerSlot * kvBytesPerTokenPerSlot +
//     workerOverheadBytesPerSlot), never a measurement.
//   - Quality is NOT inferred here. The caller must pass
//     model.qualifiedTaskClasses from its model registry. For the measured
//     qwen2.5:0.5b fixture the registry helper
//     DEVICE_B_QWEN_0_5B_QUALIFICATION lists only low-risk helper classes
//     (repo_summary, docs_prep) because the w818 strict oracle was 0/16: it is
//     NOT qualified for codegen, structured extraction or tool driving.
//     Unknown or missing qualification fails closed.
//   - CI running/pending always wins on Device B (slotsAllowed 0; active work
//     is asked to yield). On shared Device A, Kiorly high priority / active or
//     high Kiorly load defers. Unknown telemetry, unknown thermal/power state,
//     serious/critical thermal, battery power (by default), and CPU load per
//     core at/above the configured threshold fail closed.
//   - Multi-slot sharing is only allowed on device profiles declared
//     dedicatedToVanthor (Device B). Device A is capped at one slot and is
//     guarded by the Kiorly telemetry. A device without a profile is ineligible.
//   - Throughput/speedup is never inferred. Only the caller-supplied
//     measuredParallelism record is used, and only as a cap. No claim about
//     DSH subagents or cloud workers is made: this plan is about plain local
//     worker slots sharing one loaded model instance.
//
// What this module is NOT (by construction)
// -----------------------------------------
//   - ZERO imports: no fs, net, os, subprocesses, clock reads, randomness,
//     timers or environment reads. `now` is explicit caller input (epoch ms).
//   - Advisory only: decisions are recommendations for the owning runtime.
//     Nothing here kills, pauses, loads, unloads or signals a worker/model.
//   - No DSH subagent spawning and no cloud anything.
//   - Pure and deterministic: same input → same frozen report. Input objects
//     and state are not mutated. Request order does not change the result.
//   - Hysteresis is intentionally absent; every call evaluates the supplied
//     snapshot. Configure the caller's polling/backoff if needed.
//
// `state` round-trip
// ------------------
// Pass the previous report.state back as input.state. It records the active
// requests (id + slot + admittedAt) and firstSeenAt for aging. An active id
// that is missing from `requests` is recommended to yield (request_absent).
// `state` is tied to the device/model passed in the previous call; callers
// should start fresh state when either changes.
//
// Reason codes are in LOCAL_MODEL_CONCURRENCY_REASON_CODES. Every decision has
// one reasonCode, a detail string or null, and an advisory recommendation.

export const LOCAL_MODEL_CONCURRENCY_POLICY_VERSION = 1;
export const LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT = 'shall-local-model-concurrency-plan';
export const LOCAL_MODEL_CONCURRENCY_REPORT_VERSION = 1;
export const LOCAL_MODEL_CONCURRENCY_STATE_VERSION = 1;

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const KIB = 1024;

/**
 * Task classes a local-model request may declare. The model registry decides
 * which of these a given model is qualified for, via
 * model.qualifiedTaskClasses. Unknown classes fail closed.
 */
export const LOCAL_MODEL_CONCURRENCY_TASK_CLASSES = Object.freeze([
  'repo_summary',
  'docs_prep',
  'review_prep',
  'structured_extraction',
  'codegen',
  'tool_driving',
]);

/** Optional per-request quality labels a registry may qualify. */
export const LOCAL_MODEL_CONCURRENCY_QUALITY_TIERS = Object.freeze(['low', 'standard', 'high']);

/** Thermal states accepted as valid telemetry. */
export const LOCAL_MODEL_CONCURRENCY_THERMAL_STATES = Object.freeze(['nominal', 'fair', 'serious', 'critical']);

/**
 * Explicit reason codes. Defer and preempt decisions use the same vocabulary;
 * `outcome` says whether a running request should yield or a queued one waits.
 */
export const LOCAL_MODEL_CONCURRENCY_REASON_CODES = Object.freeze({
  ADMIT: 'admit_shared_model_slot',
  CONTINUE: 'continue_shared_model_slot',
  DEFER_CI: 'defer_ci_priority',
  DEFER_KIORLY: 'defer_kiorly_priority',
  DEFER_MEMORY: 'defer_memory',
  DEFER_THERMAL: 'defer_thermal',
  DEFER_POWER: 'defer_power',
  DEFER_CAPACITY: 'defer_capacity',
  DEFER_BACKPRESSURE: 'defer_backpressure',
  DEFER_UNKNOWN_TELEMETRY: 'defer_unknown_telemetry',
  DEFER_DEVICE_NOT_ELIGIBLE: 'defer_device_not_eligible',
  DEFER_INCOMPATIBLE: 'defer_incompatible',
  DEFER_UNKNOWN_MODEL: 'defer_unknown_model',
  DEFER_MODEL_QUALITY: 'defer_model_quality',
  DEFER_INVALID_REQUEST: 'defer_invalid_request',
});

const RC = LOCAL_MODEL_CONCURRENCY_REASON_CODES;

/**
 * Evidence constants read from
 * reports/evidence/device-b-local-ai-r235/run-evidence.json (w818, tree
 * tree-5b69afa374319480). These are inputs to the policy, not claims of
 * current hardware state. 6071611392 bytes is the minimum available-memory
 * sample across all 55 snapshots of the N=1..4 run (baseline 6658605056).
 */
export const DEVICE_B_LOCAL_MODEL_EVIDENCE = Object.freeze({
  source: 'reports/evidence/device-b-local-ai-r235/run-evidence.json',
  task: 'DEVICE-B-LOCAL-AI-CONCURRENCY',
  modelId: 'qwen2.5:0.5b',
  weightsBytes: 397822176,
  contextTokensPerSlot: 2048,
  testedLevels: Object.freeze([1, 2, 3, 4]),
  maxTestedConcurrent: 4,
  memoryFloorBytes: 4 * GIB,
  minAvailableMemoryBytesObserved: 6071611392,
  baselineAvailableMemoryBytes: 6658605056,
  loadedModelBytes: 577304001,
  strictQualityPasses: 0,
  strictQualityTotal: 16,
  qualityVerdict: 'PARTIAL_NOT_QUALIFIED_FOR_STRICT_ORACLE',
});

/** Highest concurrency level actually tested on Device B: 4. Not a promise. */
export const DEVICE_B_TESTED_SAFE_MAX_SLOTS = DEVICE_B_LOCAL_MODEL_EVIDENCE.maxTestedConcurrent;

/**
 * Model-registry qualification for the w818 fixture. Pass its
 * qualifiedTaskClasses through explicitly (model.qualifiedTaskClasses); this
 * module never auto-applies a qualification by model name. The strict oracle
 * was 0/16, so only low-risk helper drafts are listed and caller validation is
 * required. Codegen, structured extraction and tool driving are intentionally
 * absent → the planner defers them with defer_model_quality.
 */
export const DEVICE_B_QWEN_0_5B_QUALIFICATION = Object.freeze({
  modelId: DEVICE_B_LOCAL_MODEL_EVIDENCE.modelId,
  qualifiedTaskClasses: Object.freeze(['repo_summary', 'docs_prep']),
  qualifiedQualityTiers: Object.freeze(['low']),
  requiresCallerValidation: true,
  strictQualityPasses: 0,
  strictQualityTotal: 16,
  evidenceSource: DEVICE_B_LOCAL_MODEL_EVIDENCE.source,
  note: 'PARTIAL / NOT_QUALIFIED under the strict oracle: low-risk helper drafts only, with caller validation; not complex codegen, structured extraction or tool driving.',
});

/** Declares the relationship to the existing per-device admission planner. */
export const LOCAL_MODEL_CONCURRENCY_COMPOSITION = Object.freeze({
  outerAdmissionPlanner: 'localAIResourceScheduler.planLocalAIAdmission',
  innerPlanner: 'localModelConcurrencyPolicy.planLocalModelConcurrency',
  replacesOuterAdmission: false,
  scope: 'shared_worker_slots_for_one_already_loaded_local_model_instance',
});

export class LocalModelConcurrencyPolicyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'LocalModelConcurrencyPolicyError';
    this.code = code;
  }
}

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
function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
function deepFreeze(value, seen = new Set()) {
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return value;
  seen.add(value);
  for (const key of Object.keys(value)) deepFreeze(value[key], seen);
  return Object.freeze(value);
}
function invalidPolicy(message) {
  throw new LocalModelConcurrencyPolicyError('invalid_policy', message);
}

const DEFAULT_DEVICE_PROFILE = Object.freeze({
  maxSlots: 64,
  hardMaxSlots: 64,
  memoryFloorBytes: 0,
  requiredArchitectures: Object.freeze([]),
  requiresCiTelemetry: false,
  requiresKiorlyTelemetry: false,
  dedicatedToVanthor: false,
  evidenceMaxSlots: null,
});

/**
 * Default policy. Notes:
 *  - maxSlots (2) is the configured per-device worker-slot ceiling; Device B's
 *    profile allows up to the evidence cap 4 only when a caller raises this.
 *  - hardMaxSlots (4) mirrors the highest tested Device B level. Device B is
 *    additionally pinned to DEVICE_B_TESTED_SAFE_MAX_SLOTS regardless of
 *    overrides.
 *  - unmeasuredMaxSlots (1): without an applicable measuredParallelism record
 *    the planner never shares the model with more than one worker.
 *  - memoryFloorBytes (2 GiB) combines with the device profile floor via max():
 *    Device B's profile floor is 4 GiB, Device A's is 2 GiB.
 *  - allowOnBattery is false: battery/unknown power fails closed.
 *  - aging mirrors the existing scheduler's deterministic queue aging.
 */
export const LOCAL_MODEL_CONCURRENCY_POLICY = deepFreeze({
  version: LOCAL_MODEL_CONCURRENCY_POLICY_VERSION,
  maxSlots: 2,
  hardMaxSlots: 4,
  unmeasuredMaxSlots: 1,
  memoryFloorBytes: 2 * GIB,
  kvBytesPerTokenPerSlot: 64 * KIB,
  workerOverheadBytesPerSlot: 128 * MIB,
  runtimeOverheadBytes: 0,
  cpuLoadPerCoreDefer: 1.0,
  telemetryMaxAgeMs: 120_000,
  clockSkewToleranceMs: 5_000,
  agingIntervalMs: 60_000,
  agingBoost: 10,
  maxAgingBoost: 100,
  starvationDeadlineMs: 300_000,
  maxQueueDepth: 16,
  allowOnBattery: false,
  batteryDeferPercent: 25,
  kiorlyLoadPerCoreBlock: 0.8,
  kiorlyBlockPriorities: Object.freeze(['high']),
  thermalBlockStates: Object.freeze(['serious', 'critical']),
  defaultPriority: 100,
  devicePolicies: {
    'device-b': Object.freeze({
      maxSlots: 4,
      hardMaxSlots: 4,
      memoryFloorBytes: 4 * GIB,
      requiredArchitectures: Object.freeze(['x64']),
      requiresCiTelemetry: true,
      requiresKiorlyTelemetry: false,
      dedicatedToVanthor: true,
      evidenceMaxSlots: 4,
    }),
    'device-a': Object.freeze({
      maxSlots: 1,
      hardMaxSlots: 1,
      memoryFloorBytes: 2 * GIB,
      requiredArchitectures: Object.freeze(['arm64']),
      requiresCiTelemetry: false,
      requiresKiorlyTelemetry: true,
      dedicatedToVanthor: false,
      evidenceMaxSlots: null,
    }),
  },
});

const NUMERIC_POLICY_KEYS = Object.freeze([
  'maxSlots', 'hardMaxSlots', 'unmeasuredMaxSlots', 'memoryFloorBytes',
  'kvBytesPerTokenPerSlot', 'workerOverheadBytesPerSlot', 'runtimeOverheadBytes',
  'cpuLoadPerCoreDefer', 'telemetryMaxAgeMs', 'clockSkewToleranceMs',
  'agingIntervalMs', 'agingBoost', 'maxAgingBoost', 'starvationDeadlineMs',
  'maxQueueDepth', 'batteryDeferPercent', 'kiorlyLoadPerCoreBlock', 'defaultPriority',
]);

function mergeDeviceProfile(base, override, id) {
  if (!isRecord(override)) invalidPolicy(`devicePolicies.${id} must be a plain object`);
  const out = {
    maxSlots: base.maxSlots,
    hardMaxSlots: base.hardMaxSlots,
    memoryFloorBytes: base.memoryFloorBytes,
    requiredArchitectures: [...(Array.isArray(base.requiredArchitectures) ? base.requiredArchitectures : [])],
    requiresCiTelemetry: base.requiresCiTelemetry === true,
    requiresKiorlyTelemetry: base.requiresKiorlyTelemetry === true,
    dedicatedToVanthor: base.dedicatedToVanthor === true,
    evidenceMaxSlots: base.evidenceMaxSlots === null || base.evidenceMaxSlots === undefined ? null : base.evidenceMaxSlots,
  };
  for (const key of ['maxSlots', 'hardMaxSlots']) {
    if (override[key] !== undefined) out[key] = override[key];
  }
  if (override.memoryFloorBytes !== undefined) out.memoryFloorBytes = override.memoryFloorBytes;
  for (const key of ['requiresCiTelemetry', 'requiresKiorlyTelemetry', 'dedicatedToVanthor']) {
    if (override[key] !== undefined) out[key] = override[key];
  }
  if (override.evidenceMaxSlots !== undefined) out.evidenceMaxSlots = override.evidenceMaxSlots;
  if (override.requiredArchitectures !== undefined) {
    if (!Array.isArray(override.requiredArchitectures)) invalidPolicy(`devicePolicies.${id}.requiredArchitectures must be an array`);
    out.requiredArchitectures = override.requiredArchitectures.map((a) => {
      const normalized = normalizeArch(a);
      if (normalized === null) invalidPolicy(`devicePolicies.${id}.requiredArchitectures contains an unknown architecture`);
      return normalized;
    });
  }
  for (const key of ['maxSlots', 'hardMaxSlots']) {
    if (!Number.isInteger(out[key]) || out[key] < 0 || out[key] > 64) invalidPolicy(`devicePolicies.${id}.${key} must be an integer in 0..64`);
  }
  if (!isNonNegativeFinite(out.memoryFloorBytes)) invalidPolicy(`devicePolicies.${id}.memoryFloorBytes must be a finite number >= 0`);
  for (const key of ['requiresCiTelemetry', 'requiresKiorlyTelemetry', 'dedicatedToVanthor']) {
    if (typeof out[key] !== 'boolean') invalidPolicy(`devicePolicies.${id}.${key} must be a boolean`);
  }
  if (out.evidenceMaxSlots !== null && (!Number.isInteger(out.evidenceMaxSlots) || out.evidenceMaxSlots < 1 || out.evidenceMaxSlots > 64)) {
    invalidPolicy(`devicePolicies.${id}.evidenceMaxSlots must be null or an integer in 1..64`);
  }
  return out;
}

/**
 * Merge caller policy overrides onto LOCAL_MODEL_CONCURRENCY_POLICY. Invalid
 * policy is a programming error and throws LocalModelConcurrencyPolicyError
 * ('invalid_policy'); telemetry problems never throw — they fail closed inside
 * the plan. Returns a deeply frozen policy object.
 */
export function resolveLocalModelConcurrencyPolicy(overrides) {
  const base = LOCAL_MODEL_CONCURRENCY_POLICY;
  if (overrides === undefined || overrides === null) return base;
  if (!isRecord(overrides)) invalidPolicy('policy must be a plain object');

  const merged = { ...base };
  for (const key of NUMERIC_POLICY_KEYS) {
    if (overrides[key] !== undefined) {
      if (!isFiniteNumber(overrides[key])) invalidPolicy(`${key} must be a finite number`);
      merged[key] = overrides[key];
    }
  }
  if (overrides.allowOnBattery !== undefined) {
    if (typeof overrides.allowOnBattery !== 'boolean') invalidPolicy('allowOnBattery must be a boolean');
    merged.allowOnBattery = overrides.allowOnBattery;
  }
  if (overrides.thermalBlockStates !== undefined) {
    if (!Array.isArray(overrides.thermalBlockStates)) invalidPolicy('thermalBlockStates must be an array');
    merged.thermalBlockStates = overrides.thermalBlockStates.map((state) => {
      if (typeof state !== 'string' || !LOCAL_MODEL_CONCURRENCY_THERMAL_STATES.includes(state)) invalidPolicy('thermalBlockStates contains an unknown state');
      return state;
    });
  }
  if (overrides.kiorlyBlockPriorities !== undefined) {
    if (!Array.isArray(overrides.kiorlyBlockPriorities)) invalidPolicy('kiorlyBlockPriorities must be an array');
    merged.kiorlyBlockPriorities = overrides.kiorlyBlockPriorities.map((p) => {
      if (typeof p !== 'string' || p.trim() === '') invalidPolicy('kiorlyBlockPriorities must contain non-empty strings');
      return p.trim().toLowerCase();
    });
  }

  if (!Number.isInteger(merged.maxSlots) || merged.maxSlots < 0 || merged.maxSlots > 64) invalidPolicy('maxSlots must be an integer in 0..64');
  if (!Number.isInteger(merged.hardMaxSlots) || merged.hardMaxSlots < 0 || merged.hardMaxSlots > 64) invalidPolicy('hardMaxSlots must be an integer in 0..64');
  if (!Number.isInteger(merged.unmeasuredMaxSlots) || merged.unmeasuredMaxSlots < 0 || merged.unmeasuredMaxSlots > 64) invalidPolicy('unmeasuredMaxSlots must be an integer in 0..64');
  for (const key of ['memoryFloorBytes', 'runtimeOverheadBytes', 'workerOverheadBytesPerSlot', 'telemetryMaxAgeMs', 'clockSkewToleranceMs', 'agingBoost', 'maxAgingBoost', 'starvationDeadlineMs']) {
    if (!isNonNegativeFinite(merged[key])) invalidPolicy(`${key} must be a finite number >= 0`);
  }
  for (const key of ['kvBytesPerTokenPerSlot', 'cpuLoadPerCoreDefer', 'agingIntervalMs', 'kiorlyLoadPerCoreBlock']) {
    if (!isPositiveFinite(merged[key])) invalidPolicy(`${key} must be a finite number > 0`);
  }
  if (!Number.isInteger(merged.maxQueueDepth) || merged.maxQueueDepth < 0) invalidPolicy('maxQueueDepth must be an integer >= 0');
  if (!isFiniteNumber(merged.batteryDeferPercent) || merged.batteryDeferPercent < 0 || merged.batteryDeferPercent > 100) invalidPolicy('batteryDeferPercent must be in 0..100');
  if (!isFiniteNumber(merged.defaultPriority)) invalidPolicy('defaultPriority must be finite');

  const resolvedDevices = {};
  for (const [id, profile] of Object.entries(base.devicePolicies)) resolvedDevices[id] = { ...profile, requiredArchitectures: [...profile.requiredArchitectures] };
  if (overrides.devicePolicies !== undefined) {
    if (!isRecord(overrides.devicePolicies)) invalidPolicy('devicePolicies must be a plain object');
    for (const [id, override] of Object.entries(overrides.devicePolicies)) {
      if (typeof id !== 'string' || id.trim() === '') invalidPolicy('devicePolicies keys must be device ids');
      const template = resolvedDevices[id] ?? DEFAULT_DEVICE_PROFILE;
      const profile = mergeDeviceProfile(template, override, id);
      if (id === 'device-b') {
        // The evidence-tested cap is fixed; an override can only tighten it.
        profile.evidenceMaxSlots = Math.min(profile.evidenceMaxSlots === null ? DEVICE_B_TESTED_SAFE_MAX_SLOTS : profile.evidenceMaxSlots, DEVICE_B_TESTED_SAFE_MAX_SLOTS);
      }
      resolvedDevices[id] = profile;
    }
  }
  merged.devicePolicies = resolvedDevices;
  for (const key of ['thermalBlockStates', 'kiorlyBlockPriorities']) merged[key] = [...merged[key]];
  return deepFreeze(merged);
}

function normalizeArch(value) {
  if (typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === 'x64' || v === 'x86_64' || v === 'amd64') return 'x64';
  if (v === 'arm64' || v === 'aarch64') return 'arm64';
  if (v === 'x86' || v === 'ia32') return 'x86';
  if (v === 'arm') return 'arm';
  return null;
}

/**
 * Estimate the memory a shared loaded model needs. `weightsBytes` is counted
 * once; per-slot KV/work overhead is either caller-supplied
 * (`perSlotMemoryBytes`, preferred: measured or vendor estimate) or derived as
 * `contextTokensPerSlot * kvBytesPerTokenPerSlot + workerOverheadBytesPerSlot`.
 * Returns null when required metadata is missing or invalid (fail closed).
 */
export function estimateSharedModelMemory(model, policy = LOCAL_MODEL_CONCURRENCY_POLICY) {
  const p = isRecord(policy) ? policy : LOCAL_MODEL_CONCURRENCY_POLICY;
  if (!isRecord(model)) return null;
  if (!isPositiveFinite(model.weightsBytes)) return null;
  if (!isPositiveInteger(model.contextTokensPerSlot)) return null;
  if (model.perSlotMemoryBytes !== undefined && !isPositiveFinite(model.perSlotMemoryBytes)) return null;
  if (model.kvBytesPerTokenPerSlot !== undefined && !isPositiveFinite(model.kvBytesPerTokenPerSlot)) return null;
  if (model.workerOverheadBytesPerSlot !== undefined && !isNonNegativeFinite(model.workerOverheadBytesPerSlot)) return null;
  if (model.runtimeOverheadBytes !== undefined && !isNonNegativeFinite(model.runtimeOverheadBytes)) return null;

  const kvPerToken = model.kvBytesPerTokenPerSlot !== undefined ? model.kvBytesPerTokenPerSlot : p.kvBytesPerTokenPerSlot;
  const workOverhead = model.workerOverheadBytesPerSlot !== undefined ? model.workerOverheadBytesPerSlot : p.workerOverheadBytesPerSlot;
  let perSlotOverheadBytes;
  let perSlotOverheadSource;
  if (model.perSlotMemoryBytes !== undefined) {
    perSlotOverheadBytes = Math.ceil(model.perSlotMemoryBytes);
    perSlotOverheadSource = 'supplied';
  } else {
    perSlotOverheadBytes = Math.ceil(model.contextTokensPerSlot * kvPerToken + workOverhead);
    perSlotOverheadSource = 'estimated';
  }
  const weightsBytes = Math.ceil(model.weightsBytes);
  const runtimeOverheadBytes = model.runtimeOverheadBytes !== undefined ? Math.ceil(model.runtimeOverheadBytes) : p.runtimeOverheadBytes;
  if (!isPositiveFinite(perSlotOverheadBytes) || !Number.isFinite(weightsBytes) || !Number.isFinite(runtimeOverheadBytes)) return null;
  return {
    weightsBytes,
    runtimeOverheadBytes,
    contextTokensPerSlot: model.contextTokensPerSlot,
    kvBytesPerTokenPerSlot: kvPerToken,
    workerOverheadBytesPerSlot: workOverhead,
    perSlotOverheadBytes,
    perSlotOverheadSource,
    requiredForOneSlotBytes: weightsBytes + runtimeOverheadBytes + perSlotOverheadBytes,
  };
}

function emptyTelemetry() {
  return {
    architecture: null,
    architectureMismatch: null,
    totalMemoryBytes: null,
    availableMemoryBytes: null,
    cpuCount: null,
    loadAverage1m: null,
    thermal: null,
    powerSource: null,
    batteryPercent: null,
    ci: null,
    kiorly: null,
    observedAt: null,
    stale: false,
    staleDetail: null,
    measured: [],
    unknown: [],
  };
}

function readDeviceTelemetry(device, profile, now, policy) {
  const out = emptyTelemetry();
  const measured = out.measured;
  const unknown = out.unknown;
  const mark = (name, ok) => {
    if (ok) measured.push(name);
    else unknown.push(name);
    return ok;
  };

  const arch = normalizeArch(device.architecture !== undefined ? device.architecture : device.arch);
  mark('architecture', arch !== null);
  out.architecture = arch;
  if (arch !== null && Array.isArray(profile.requiredArchitectures) && profile.requiredArchitectures.length > 0) {
    if (!profile.requiredArchitectures.includes(arch)) out.architectureMismatch = `architecture_mismatch:${arch}`;
  }

  const total = isPositiveFinite(device.totalMemoryBytes) ? device.totalMemoryBytes : null;
  mark('totalMemoryBytes', total !== null);
  out.totalMemoryBytes = total;
  let available = null;
  if (isNonNegativeFinite(device.availableMemoryBytes)) {
    available = total !== null && device.availableMemoryBytes > total ? null : device.availableMemoryBytes;
  }
  mark('availableMemoryBytes', available !== null);
  out.availableMemoryBytes = available;

  let cpuCount = null;
  if (isPositiveInteger(device.cpuCount)) cpuCount = device.cpuCount;
  else if (isRecord(device.cpu) && isPositiveInteger(device.cpu.count)) cpuCount = device.cpu.count;
  else if (isRecord(device.cpu) && isPositiveInteger(device.cpu.cores)) cpuCount = device.cpu.cores;
  mark('cpuCount', cpuCount !== null);
  out.cpuCount = cpuCount;

  let loadAverage1m = null;
  if (isNonNegativeFinite(device.loadAverage1m)) loadAverage1m = device.loadAverage1m;
  else if (isRecord(device.cpu) && isNonNegativeFinite(device.cpu.loadAverage1m)) loadAverage1m = device.cpu.loadAverage1m;
  else if (Array.isArray(device.loadAverage) && isNonNegativeFinite(device.loadAverage[0])) loadAverage1m = device.loadAverage[0];
  mark('loadAverage1m', loadAverage1m !== null);
  out.loadAverage1m = loadAverage1m;

  const thermalRaw = isRecord(device.thermal) ? device.thermal.state : device.thermal;
  const thermal = typeof thermalRaw === 'string' && LOCAL_MODEL_CONCURRENCY_THERMAL_STATES.includes(thermalRaw.trim().toLowerCase())
    ? thermalRaw.trim().toLowerCase()
    : null;
  mark('thermal', thermal !== null);
  out.thermal = thermal;

  let powerSource = null;
  if (typeof device.power === 'string') {
    if (device.power === 'ac' || device.power === 'battery') powerSource = device.power;
  } else if (isRecord(device.power)) {
    if (device.power.source === 'ac' || device.power.source === 'battery') powerSource = device.power.source;
    else if (device.power.onAc === true) powerSource = 'ac';
    else if (device.power.onAc === false) powerSource = 'battery';
  }
  mark('powerSource', powerSource !== null);
  out.powerSource = powerSource;

  let batteryPercent = null;
  if (isFiniteNumber(device.batteryPercent) && device.batteryPercent >= 0 && device.batteryPercent <= 100) batteryPercent = device.batteryPercent;
  else if (isRecord(device.power) && isFiniteNumber(device.power.batteryPercent) && device.power.batteryPercent >= 0 && device.power.batteryPercent <= 100) batteryPercent = device.power.batteryPercent;
  else if (isRecord(device.battery) && isFiniteNumber(device.battery.percent) && device.battery.percent >= 0 && device.battery.percent <= 100) batteryPercent = device.battery.percent;
  out.batteryPercent = batteryPercent;
  if (powerSource === 'battery' && policy.allowOnBattery === true) mark('batteryPercent', batteryPercent !== null);

  if (profile.requiresCiTelemetry === true) {
    const c = isRecord(device.ci) ? device.ci : null;
    if (c !== null && isNonNegativeInteger(c.pending) && isNonNegativeInteger(c.running)) {
      out.ci = { pending: c.pending, running: c.running };
      measured.push('ci');
    } else {
      unknown.push('ci');
    }
  }

  if (profile.requiresKiorlyTelemetry === true) {
    const k = isRecord(device.kiorly) ? device.kiorly : null;
    if (k !== null && typeof k.active === 'boolean') {
      out.kiorly = {
        active: k.active,
        priority: typeof k.priority === 'string' && k.priority.trim() !== '' ? k.priority.trim().toLowerCase() : 'normal',
        loadPerCore: isNonNegativeFinite(k.loadPerCore) ? k.loadPerCore : null,
      };
      measured.push('kiorly');
    } else {
      unknown.push('kiorly');
    }
  }

  if (device.observedAt !== undefined && device.observedAt !== null) {
    if (isFiniteNumber(device.observedAt)) {
      out.observedAt = device.observedAt;
      if (now - device.observedAt > policy.telemetryMaxAgeMs) {
        out.stale = true;
        out.staleDetail = 'telemetry_stale';
      } else if (device.observedAt - now > policy.clockSkewToleranceMs) {
        out.stale = true;
        out.staleDetail = 'telemetry_from_future';
      }
    } else {
      out.stale = true;
      out.staleDetail = 'telemetry_observedAt_invalid';
    }
  }

  return out;
}

const RECOMMENDATION_BY_REASON = Object.freeze({
  [RC.DEFER_CI]: 'retry_when_ci_idle',
  [RC.DEFER_KIORLY]: 'retry_when_kiorly_yields',
  [RC.DEFER_MEMORY]: 'retry_with_more_free_memory',
  [RC.DEFER_THERMAL]: 'retry_when_thermal_nominal',
  [RC.DEFER_POWER]: 'retry_on_ac_power',
  [RC.DEFER_CAPACITY]: 'retry_when_capacity_available',
  [RC.DEFER_BACKPRESSURE]: 'retry_later',
  [RC.DEFER_UNKNOWN_TELEMETRY]: 'retry_with_fresh_telemetry',
  [RC.DEFER_DEVICE_NOT_ELIGIBLE]: 'use_eligible_device',
  [RC.DEFER_INCOMPATIBLE]: 'use_compatible_device',
  [RC.DEFER_UNKNOWN_MODEL]: 'supply_model_memory_metadata',
  [RC.DEFER_MODEL_QUALITY]: 'requires_stronger_model',
  [RC.DEFER_INVALID_REQUEST]: 'fix_request',
});

function makeBlocker(reasonCode, detail) {
  return { reasonCode, detail, recommendation: RECOMMENDATION_BY_REASON[reasonCode] ?? 'retry_when_clear' };
}

function evaluateDeviceBlocker(tele, policy, profile) {
  if (tele.unknown.length > 0) {
    return makeBlocker(RC.DEFER_UNKNOWN_TELEMETRY, `missing_telemetry:${tele.unknown.join(',')}`);
  }
  if (tele.stale) return makeBlocker(RC.DEFER_UNKNOWN_TELEMETRY, tele.staleDetail ?? 'telemetry_stale');
  if (tele.architectureMismatch !== null) return makeBlocker(RC.DEFER_INCOMPATIBLE, tele.architectureMismatch);

  if (tele.kiorly !== null) {
    if (tele.kiorly.active === true) return makeBlocker(RC.DEFER_KIORLY, 'kiorly_active');
    if (policy.kiorlyBlockPriorities.includes(tele.kiorly.priority)) return makeBlocker(RC.DEFER_KIORLY, 'kiorly_priority_high');
    if (tele.kiorly.loadPerCore !== null && tele.kiorly.loadPerCore >= policy.kiorlyLoadPerCoreBlock) return makeBlocker(RC.DEFER_KIORLY, 'kiorly_load_high');
  }

  if (tele.ci !== null && (tele.ci.pending > 0 || tele.ci.running > 0)) {
    return makeBlocker(RC.DEFER_CI, `ci_running=${tele.ci.running};ci_pending=${tele.ci.pending}`);
  }

  if (tele.thermal !== null && policy.thermalBlockStates.includes(tele.thermal)) {
    return makeBlocker(RC.DEFER_THERMAL, `thermal_${tele.thermal}`);
  }

  if (tele.powerSource === 'battery') {
    if (policy.allowOnBattery !== true) return makeBlocker(RC.DEFER_POWER, 'on_battery_not_allowed');
    if (tele.batteryPercent === null) return makeBlocker(RC.DEFER_UNKNOWN_TELEMETRY, 'missing_telemetry:batteryPercent');
    if (tele.batteryPercent <= policy.batteryDeferPercent) return makeBlocker(RC.DEFER_POWER, `battery_below_${policy.batteryDeferPercent}pct`);
  }

  if (tele.cpuCount !== null && tele.loadAverage1m !== null && tele.loadAverage1m / tele.cpuCount >= policy.cpuLoadPerCoreDefer) {
    return makeBlocker(RC.DEFER_CAPACITY, 'cpu_load_per_core');
  }
  return null;
}

function readMeasuredParallelism(model, deviceId, modelId, contextTokensPerSlot, policy) {
  const fallback = policy.unmeasuredMaxSlots;
  const mp = model.measuredParallelism;
  if (mp === undefined || mp === null) {
    return { provided: false, applies: false, maxConcurrent: null, testedLevels: null, effectiveMax: fallback, detail: 'not_provided' };
  }
  let maxConcurrent = null;
  let testedLevels = null;
  let mismatch = null;
  if (isPositiveInteger(mp)) {
    maxConcurrent = mp;
  } else if (isRecord(mp)) {
    if (Array.isArray(mp.testedLevels) && mp.testedLevels.length > 0 && mp.testedLevels.every(isPositiveInteger)) {
      testedLevels = mp.testedLevels.slice();
    }
    if (isPositiveInteger(mp.maxConcurrent)) maxConcurrent = mp.maxConcurrent;
    else if (testedLevels !== null) maxConcurrent = Math.max(...testedLevels);
    if (maxConcurrent !== null && testedLevels !== null) maxConcurrent = Math.min(maxConcurrent, Math.max(...testedLevels));
    if (typeof mp.deviceId === 'string' && mp.deviceId !== deviceId) mismatch = 'device_mismatch';
    else if (typeof mp.modelId === 'string' && mp.modelId !== modelId) mismatch = 'model_mismatch';
    else if (isPositiveInteger(mp.contextTokensPerSlot) && contextTokensPerSlot !== null && mp.contextTokensPerSlot !== contextTokensPerSlot) mismatch = 'context_mismatch';
  } else {
    return { provided: true, applies: false, maxConcurrent: null, testedLevels: null, effectiveMax: fallback, detail: 'measurement_invalid' };
  }
  if (maxConcurrent === null || mismatch !== null) {
    return {
      provided: true,
      applies: false,
      maxConcurrent: null,
      testedLevels,
      effectiveMax: fallback,
      detail: mismatch ?? 'measurement_invalid',
    };
  }
  return { provided: true, applies: true, maxConcurrent, testedLevels, effectiveMax: maxConcurrent, detail: null };
}

function readModelInfo(model, deviceId, policy) {
  const m = isRecord(model) ? model : {};
  const modelId = typeof m.id === 'string' && m.id.trim() !== '' ? m.id.trim() : null;
  const memoryEstimate = estimateSharedModelMemory(m, policy);
  const contextTokensPerSlot = isPositiveInteger(m.contextTokensPerSlot) ? m.contextTokensPerSlot : null;
  let memoryError = null;
  if (memoryEstimate === null) memoryError = 'model_memory_metadata_unknown';
  let qualityBlock = null;
  let qualifiedTaskClasses = null;
  if (Array.isArray(m.qualifiedTaskClasses) && m.qualifiedTaskClasses.every((v) => typeof v === 'string' && v !== '')) {
    qualifiedTaskClasses = m.qualifiedTaskClasses.slice();
  } else {
    qualityBlock = 'model_qualification_unknown';
  }
  let qualifiedQualityTiers = null;
  if (m.qualifiedQualityTiers !== undefined) {
    if (Array.isArray(m.qualifiedQualityTiers) && m.qualifiedQualityTiers.every((v) => typeof v === 'string')) {
      qualifiedQualityTiers = m.qualifiedQualityTiers.slice();
    } else if (qualityBlock === null) {
      qualityBlock = 'quality_tier_qualification_invalid';
    }
  }
  const measured = readMeasuredParallelism(m, deviceId, modelId, contextTokensPerSlot, policy);
  return { modelId, memoryEstimate, memoryError, qualityBlock, qualifiedTaskClasses, qualifiedQualityTiers, measured, contextTokensPerSlot };
}

function normalizeState(state) {
  const s = isRecord(state) ? state : {};
  const active = [];
  const activeIds = new Set();
  if (Array.isArray(s.active)) {
    for (const e of s.active) {
      if (!isRecord(e) || typeof e.requestId !== 'string' || e.requestId === '' || activeIds.has(e.requestId)) continue;
      activeIds.add(e.requestId);
      active.push({
        requestId: e.requestId,
        slot: Number.isInteger(e.slot) && e.slot >= 0 ? e.slot : null,
        admittedAt: isFiniteNumber(e.admittedAt) ? e.admittedAt : null,
        taskClass: typeof e.taskClass === 'string' ? e.taskClass : null,
      });
    }
  }
  const seen = {};
  if (isRecord(s.seen)) {
    for (const [id, value] of Object.entries(s.seen)) {
      if (isRecord(value) && isFiniteNumber(value.firstSeenAt)) seen[id] = { firstSeenAt: value.firstSeenAt };
    }
  }
  return { active, seen };
}

function prepareRequests(rawRequests, now, prev, policy, modelInfo) {
  const byId = new Map();
  let ignored = 0;
  for (const raw of rawRequests) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || raw.id === '') {
      ignored += 1;
      continue;
    }
    if (byId.has(raw.id)) {
      ignored += 1;
      continue;
    }
    byId.set(raw.id, raw);
  }
  const ids = [...byId.keys()].sort(compareIds);
  const prepared = [];
  for (const id of ids) {
    const raw = byId.get(id);
    let rejection = null;
    const taskClass = typeof raw.taskClass === 'string' ? raw.taskClass : null;
    const priorityOk = raw.priority === undefined || isFiniteNumber(raw.priority);
    const queuedAtOk = raw.queuedAt === undefined || isFiniteNumber(raw.queuedAt);
    if (!priorityOk) rejection = { reasonCode: RC.DEFER_INVALID_REQUEST, detail: 'priority_not_finite', recommendation: 'fix_request' };
    else if (!queuedAtOk) rejection = { reasonCode: RC.DEFER_INVALID_REQUEST, detail: 'queuedAt_not_finite', recommendation: 'fix_request' };
    else if (taskClass === null || taskClass === '' || !LOCAL_MODEL_CONCURRENCY_TASK_CLASSES.includes(taskClass)) {
      rejection = { reasonCode: RC.DEFER_MODEL_QUALITY, detail: 'unknown_task_class', recommendation: 'requires_stronger_model' };
    } else if (modelInfo.qualifiedTaskClasses === null || !modelInfo.qualifiedTaskClasses.includes(taskClass)) {
      rejection = { reasonCode: RC.DEFER_MODEL_QUALITY, detail: 'task_class_not_qualified', recommendation: 'requires_stronger_model' };
    } else if (raw.qualityTier !== undefined) {
      if (typeof raw.qualityTier !== 'string' || !LOCAL_MODEL_CONCURRENCY_QUALITY_TIERS.includes(raw.qualityTier)) {
        rejection = { reasonCode: RC.DEFER_MODEL_QUALITY, detail: 'unknown_quality_tier', recommendation: 'requires_stronger_model' };
      } else if (modelInfo.qualifiedQualityTiers === null) {
        rejection = { reasonCode: RC.DEFER_MODEL_QUALITY, detail: 'quality_tier_unverified', recommendation: 'requires_stronger_model' };
      } else if (!modelInfo.qualifiedQualityTiers.includes(raw.qualityTier)) {
        rejection = { reasonCode: RC.DEFER_MODEL_QUALITY, detail: 'quality_tier_not_qualified', recommendation: 'requires_stronger_model' };
      }
    }

    const prevSeen = prev.seen[id] && prev.seen[id].firstSeenAt <= now ? prev.seen[id].firstSeenAt : null;
    let firstSeenAt = prevSeen !== null ? prevSeen : now;
    if (raw.queuedAt !== undefined && isFiniteNumber(raw.queuedAt) && raw.queuedAt < firstSeenAt) firstSeenAt = raw.queuedAt;
    const waitedMs = Math.max(0, now - firstSeenAt);
    const steps = Math.floor(waitedMs / policy.agingIntervalMs);
    const agingBoost = Math.min(policy.maxAgingBoost, steps * policy.agingBoost);
    const priority = raw.priority !== undefined && isFiniteNumber(raw.priority) ? raw.priority : policy.defaultPriority;
    prepared.push({
      id,
      taskClass,
      priority,
      effectivePriority: priority + agingBoost,
      waitedMs,
      agingBoost,
      starved: waitedMs >= policy.starvationDeadlineMs,
      firstSeenAt,
      qualityTier: raw.qualityTier !== undefined ? raw.qualityTier : null,
      rejection,
    });
  }
  return { prepared, ignored };
}

function baseDecisionFor(p, entry) {
  return {
    requestId: p ? p.id : entry.requestId,
    outcome: null,
    slot: null,
    taskClass: p ? (p.taskClass ?? null) : (entry && entry.taskClass ? entry.taskClass : null),
    priority: p ? p.priority : null,
    effectivePriority: p ? p.effectivePriority : null,
    waitedMs: p ? p.waitedMs : 0,
    agingBoost: p ? p.agingBoost : 0,
    starved: p ? p.starved : false,
    queueRank: null,
    waitPosition: null,
    reasonCode: null,
    detail: null,
    recommendation: null,
  };
}

function applyRejection(decision, rejection) {
  decision.outcome = 'defer';
  decision.reasonCode = rejection.reasonCode;
  decision.detail = rejection.detail;
  decision.recommendation = rejection.recommendation;
  return decision;
}

/**
 * Pure planner. See the module header for inputs and semantics.
 *
 * @param {object} input
 * @param {number} input.now       injected epoch-ms clock (finite number)
 * @param {object} [input.device]  device descriptor + telemetry snapshot
 * @param {object} [input.model]   model metadata + measured parallelism + qualification
 * @param {Array}  [input.requests] queued and (when state.active) running requests
 * @param {object} [input.policy]  overrides for LOCAL_MODEL_CONCURRENCY_POLICY
 * @param {object} [input.state]   previous report.state
 * @returns {object} a deeply frozen, JSON-serialisable plan report
 */
export function planLocalModelConcurrency(input = {}) {
  if (!isRecord(input)) throw new LocalModelConcurrencyPolicyError('invalid_input', 'planLocalModelConcurrency expects an object');
  const now = input.now;
  if (!isFiniteNumber(now)) throw new LocalModelConcurrencyPolicyError('invalid_clock', 'now must be a finite epoch-millisecond number (injected clock)');
  const policy = resolveLocalModelConcurrencyPolicy(input.policy);

  const device = isRecord(input.device) ? input.device : null;
  const deviceId = device !== null && typeof device.id === 'string' && device.id.trim() !== '' ? device.id.trim() : null;
  const profile = deviceId !== null && isRecord(policy.devicePolicies[deviceId]) ? policy.devicePolicies[deviceId] : null;
  const model = isRecord(input.model) ? input.model : {};
  const rawRequests = Array.isArray(input.requests) ? input.requests : [];
  const prev = normalizeState(input.state);

  const tele = device !== null && profile !== null ? readDeviceTelemetry(device, profile, now, policy) : emptyTelemetry();
  const modelInfo = readModelInfo(model, deviceId, policy);
  const memoryEstimate = modelInfo.memoryEstimate;
  const floorBytes = profile !== null ? Math.max(policy.memoryFloorBytes, profile.memoryFloorBytes) : null;
  const available = tele.availableMemoryBytes;

  let budgetAboveFloorBytes = null;
  let maxFitSlots = 0;
  if (memoryEstimate !== null && isFiniteNumber(available) && floorBytes !== null) {
    budgetAboveFloorBytes = available - floorBytes - memoryEstimate.weightsBytes - memoryEstimate.runtimeOverheadBytes;
    maxFitSlots = budgetAboveFloorBytes < 0 ? 0 : Math.floor(budgetAboveFloorBytes / memoryEstimate.perSlotOverheadBytes);
  }

  const measured = modelInfo.measured;
  let effectiveCap = null;
  if (profile !== null) {
    let cap = Math.min(policy.maxSlots, policy.hardMaxSlots, profile.maxSlots, profile.hardMaxSlots, measured.effectiveMax);
    if (deviceId === 'device-b') cap = Math.min(cap, DEVICE_B_TESTED_SAFE_MAX_SLOTS);
    else if (profile.evidenceMaxSlots !== null) cap = Math.min(cap, profile.evidenceMaxSlots);
    if (profile.dedicatedToVanthor !== true) cap = Math.min(cap, 1);
    if (!Number.isFinite(cap) || cap < 0) cap = 0;
    effectiveCap = Math.floor(cap);
  }

  let blocker = null;
  if (device === null) blocker = makeBlocker(RC.DEFER_UNKNOWN_TELEMETRY, 'missing_telemetry:device');
  else if (deviceId === null) blocker = makeBlocker(RC.DEFER_UNKNOWN_TELEMETRY, 'missing_telemetry:device.id');
  else if (profile === null) blocker = makeBlocker(RC.DEFER_DEVICE_NOT_ELIGIBLE, `unknown_device_profile:${deviceId}`);
  else {
    blocker = evaluateDeviceBlocker(tele, policy, profile);
    if (blocker === null && modelInfo.memoryError !== null) blocker = makeBlocker(RC.DEFER_UNKNOWN_MODEL, modelInfo.memoryError);
    if (blocker === null && modelInfo.qualityBlock !== null) blocker = makeBlocker(RC.DEFER_MODEL_QUALITY, modelInfo.qualityBlock);
    if (blocker === null && isFiniteNumber(available) && floorBytes !== null && available < floorBytes) {
      blocker = makeBlocker(RC.DEFER_MEMORY, 'below_memory_floor');
    }
    if (blocker === null && maxFitSlots < 1) blocker = makeBlocker(RC.DEFER_MEMORY, 'model_exceeds_memory_budget');
    if (blocker === null && effectiveCap !== null && effectiveCap < 1) blocker = makeBlocker(RC.DEFER_CAPACITY, 'concurrency_cap_zero');
  }

  const slotsAllowed = blocker === null && effectiveCap !== null ? Math.min(effectiveCap, maxFitSlots) : 0;

  const { prepared, ignored } = prepareRequests(rawRequests, now, prev, policy, modelInfo);
  const preparedById = new Map(prepared.map((p) => [p.id, p]));
  const activeSet = new Set(prev.active.map((e) => e.requestId));
  const decisionById = new Map();
  const nextActive = [];
  const admissionOrder = [];
  let waiting = 0;
  let backpressureRejected = 0;
  let oldestWaitMs = null;

  if (blocker !== null) {
    for (const entry of prev.active) {
      const p = preparedById.get(entry.requestId) ?? null;
      const decision = baseDecisionFor(p, entry);
      decision.outcome = 'preempt';
      decision.reasonCode = blocker.reasonCode;
      decision.detail = blocker.detail;
      decision.recommendation = 'drain_cooperatively_release_slot';
      decisionById.set(decision.requestId, decision);
    }
    for (const p of prepared) {
      if (activeSet.has(p.id)) continue;
      const decision = baseDecisionFor(p, null);
      decision.outcome = 'defer';
      decision.reasonCode = blocker.reasonCode;
      decision.detail = blocker.detail;
      decision.recommendation = blocker.recommendation;
      decisionById.set(p.id, decision);
    }
  } else {
    const memoryLimited = maxFitSlots < effectiveCap;
    const slotUsed = new Array(slotsAllowed).fill(null);

    const activeEligible = [];
    for (const entry of prev.active) {
      const p = preparedById.get(entry.requestId) ?? null;
      if (p === null) {
        const decision = baseDecisionFor(null, entry);
        decision.outcome = 'preempt';
        decision.reasonCode = RC.DEFER_INVALID_REQUEST;
        decision.detail = 'request_absent';
        decision.recommendation = 'drain_cooperatively_release_slot';
        decisionById.set(entry.requestId, decision);
        continue;
      }
      if (p.rejection !== null) {
        const decision = baseDecisionFor(p, entry);
        decision.outcome = 'preempt';
        decision.reasonCode = p.rejection.reasonCode;
        decision.detail = p.rejection.detail;
        decision.recommendation = 'drain_cooperatively_release_slot';
        decisionById.set(p.id, decision);
        continue;
      }
      activeEligible.push({ entry, p });
    }
    activeEligible.sort((a, b) => {
      if (a.p.effectivePriority !== b.p.effectivePriority) return b.p.effectivePriority - a.p.effectivePriority;
      const aa = a.entry.admittedAt ?? now;
      const ba = b.entry.admittedAt ?? now;
      if (aa !== ba) return aa - ba;
      return compareIds(a.p.id, b.p.id);
    });
    for (const { entry, p } of activeEligible) {
      let slot = -1;
      if (Number.isInteger(entry.slot) && entry.slot >= 0 && entry.slot < slotsAllowed && slotUsed[entry.slot] === null) {
        slot = entry.slot;
      } else {
        for (let i = 0; i < slotsAllowed; i += 1) {
          if (slotUsed[i] === null) { slot = i; break; }
        }
      }
      if (slot < 0) {
        const decision = baseDecisionFor(p, entry);
        decision.outcome = 'preempt';
        decision.reasonCode = memoryLimited ? RC.DEFER_MEMORY : RC.DEFER_CAPACITY;
        decision.detail = memoryLimited ? 'memory_budget_reduced_slots' : 'slots_reduced_by_cap';
        decision.recommendation = 'drain_cooperatively_release_slot';
        decisionById.set(p.id, decision);
        continue;
      }
      slotUsed[slot] = p.id;
      nextActive.push({ requestId: p.id, slot, taskClass: p.taskClass, admittedAt: isFiniteNumber(entry.admittedAt) ? entry.admittedAt : now });
      const decision = baseDecisionFor(p, entry);
      decision.outcome = 'continue';
      decision.slot = slot;
      decision.reasonCode = RC.CONTINUE;
      decision.recommendation = 'keep_running_in_shared_model_slot';
      decisionById.set(p.id, decision);
    }

    const queued = prepared.filter((p) => !activeSet.has(p.id));
    for (const p of queued) {
      if (p.rejection !== null) decisionById.set(p.id, applyRejection(baseDecisionFor(p, null), p.rejection));
    }
    const candidates = queued.filter((p) => p.rejection === null).sort((a, b) => {
      if (a.effectivePriority !== b.effectivePriority) return b.effectivePriority - a.effectivePriority;
      if (a.firstSeenAt !== b.firstSeenAt) return a.firstSeenAt - b.firstSeenAt;
      return compareIds(a.id, b.id);
    });
    for (let i = 0; i < candidates.length; i += 1) {
      const p = candidates[i];
      const rank = i + 1;
      const free = slotUsed.indexOf(null);
      if (free !== -1) {
        slotUsed[free] = p.id;
        nextActive.push({ requestId: p.id, slot: free, taskClass: p.taskClass, admittedAt: now });
        admissionOrder.push(p.id);
        const decision = baseDecisionFor(p, null);
        decision.outcome = 'admit';
        decision.slot = free;
        decision.queueRank = rank;
        decision.reasonCode = RC.ADMIT;
        decision.recommendation = 'run_in_shared_model_slot';
        decisionById.set(p.id, decision);
        continue;
      }
      waiting += 1;
      const waitPosition = waiting;
      const overDepth = waitPosition > policy.maxQueueDepth;
      if (overDepth) backpressureRejected += 1;
      if (oldestWaitMs === null || p.waitedMs > oldestWaitMs) oldestWaitMs = p.waitedMs;
      const decision = baseDecisionFor(p, null);
      decision.outcome = 'defer';
      decision.queueRank = rank;
      decision.waitPosition = waitPosition;
      if (overDepth) {
        decision.reasonCode = RC.DEFER_BACKPRESSURE;
        decision.detail = 'queue_depth_exceeded';
        decision.recommendation = 'retry_later';
      } else {
        decision.reasonCode = memoryLimited ? RC.DEFER_MEMORY : RC.DEFER_CAPACITY;
        decision.detail = memoryLimited ? 'memory_budget_exhausted' : 'slots_busy_at_cap';
        decision.recommendation = RECOMMENDATION_BY_REASON[decision.reasonCode];
      }
      decisionById.set(p.id, decision);
    }
  }

  const decisions = [...decisionById.values()].sort((a, b) => compareIds(a.requestId, b.requestId));
  const admittedCount = decisions.filter((d) => d.outcome === 'admit').length;
  const continuedCount = decisions.filter((d) => d.outcome === 'continue').length;
  const preemptedCount = decisions.filter((d) => d.outcome === 'preempt').length;
  const deferredCount = decisions.filter((d) => d.outcome === 'defer').length;
  const slotsUsed = admittedCount + continuedCount;

  const requiredBytes = memoryEstimate === null
    ? null
    : memoryEstimate.weightsBytes + memoryEstimate.runtimeOverheadBytes + slotsAllowed * memoryEstimate.perSlotOverheadBytes;
  const headroomBytes = requiredBytes !== null && isFiniteNumber(available) ? available - requiredBytes : null;
  const acceptedWaiting = waiting - backpressureRejected;

  const nextActiveSorted = [...nextActive].sort((a, b) => compareIds(a.requestId, b.requestId));
  const nextSeen = {};
  for (const p of prepared) nextSeen[p.id] = { firstSeenAt: p.firstSeenAt };
  const nextState = {
    version: LOCAL_MODEL_CONCURRENCY_STATE_VERSION,
    updatedAt: now,
    deviceId,
    modelId: modelInfo.modelId,
    active: nextActiveSorted,
    seen: nextSeen,
  };

  const report = {
    format: LOCAL_MODEL_CONCURRENCY_REPORT_FORMAT,
    version: LOCAL_MODEL_CONCURRENCY_REPORT_VERSION,
    now,
    scope: LOCAL_MODEL_CONCURRENCY_COMPOSITION.scope,
    deviceId,
    modelId: modelInfo.modelId,
    blocked: blocker !== null,
    blocker,
    slotsAllowed,
    slotsUsed,
    slotsFree: slotsAllowed - slotsUsed,
    limits: {
      policyMaxSlots: policy.maxSlots,
      policyHardMaxSlots: policy.hardMaxSlots,
      unmeasuredMaxSlots: policy.unmeasuredMaxSlots,
      deviceProfileMaxSlots: profile !== null ? profile.maxSlots : null,
      deviceProfileHardMaxSlots: profile !== null ? profile.hardMaxSlots : null,
      deviceEvidenceMaxSlots: profile !== null ? profile.evidenceMaxSlots : null,
      dedicatedToVanthor: profile !== null ? profile.dedicatedToVanthor === true : null,
      measuredMaxConcurrent: measured.applies ? measured.maxConcurrent : null,
      effectiveCap,
      memoryFitSlots: maxFitSlots,
      slotsAllowed,
    },
    memory: {
      totalMemoryBytes: tele.totalMemoryBytes,
      availableMemoryBytes: available,
      memoryFloorBytes: floorBytes,
      weightsBytes: memoryEstimate !== null ? memoryEstimate.weightsBytes : null,
      runtimeOverheadBytes: memoryEstimate !== null ? memoryEstimate.runtimeOverheadBytes : null,
      contextTokensPerSlot: memoryEstimate !== null ? memoryEstimate.contextTokensPerSlot : null,
      kvBytesPerTokenPerSlot: memoryEstimate !== null ? memoryEstimate.kvBytesPerTokenPerSlot : null,
      workerOverheadBytesPerSlot: memoryEstimate !== null ? memoryEstimate.workerOverheadBytesPerSlot : null,
      perSlotOverheadBytes: memoryEstimate !== null ? memoryEstimate.perSlotOverheadBytes : null,
      perSlotOverheadSource: memoryEstimate !== null ? memoryEstimate.perSlotOverheadSource : null,
      budgetAboveFloorBytes,
      maxFitSlots,
      slotsCounted: slotsAllowed,
      requiredBytes,
      headroomBytes,
      floorSatisfied: headroomBytes !== null && floorBytes !== null ? headroomBytes >= floorBytes : null,
    },
    measuredParallelism: {
      provided: measured.provided,
      applies: measured.applies,
      maxConcurrent: measured.maxConcurrent,
      testedLevels: measured.testedLevels,
      effectiveMaxSlots: measured.effectiveMax,
      detail: measured.detail,
    },
    telemetry: {
      architecture: tele.architecture,
      measured: tele.measured,
      unknown: tele.unknown,
      stale: tele.stale,
      staleDetail: tele.staleDetail,
      observedAt: tele.observedAt,
    },
    queue: {
      waiting,
      acceptedWaiting,
      maxQueueDepth: policy.maxQueueDepth,
      saturated: waiting > 0 && acceptedWaiting >= policy.maxQueueDepth,
      backpressureRejected,
      oldestWaitMs,
    },
    counts: {
      requested: rawRequests.length,
      considered: prepared.length,
      ignoredRequests: ignored,
      admitted: admittedCount,
      continued: continuedCount,
      preempted: preemptedCount,
      deferred: deferredCount,
    },
    decisions,
    admissionOrder,
    state: nextState,
    sideEffects: false,
    advisoryOnly: true,
    boundaries: {
      spawnsWorkers: false,
      spawnsSubagents: false,
      usesCloud: false,
      killsOrSignalsWorkers: false,
      loadsOrUnloadsModels: false,
      readsClockOrRandomness: false,
      startsTimers: false,
      performsActions: false,
    },
    claims: {
      measuredSpeedup: null,
      concurrencySpeedupAssumed: false,
      speedupClaim: 'not_asserted',
    },
    evidence: {
      source: DEVICE_B_LOCAL_MODEL_EVIDENCE.source,
      testedSafeMaxConcurrent: DEVICE_B_TESTED_SAFE_MAX_SLOTS,
      memoryFloorBytesDeviceB: DEVICE_B_LOCAL_MODEL_EVIDENCE.memoryFloorBytes,
      minAvailableMemoryBytesObserved: DEVICE_B_LOCAL_MODEL_EVIDENCE.minAvailableMemoryBytesObserved,
    },
  };

  return deepFreeze(report);
}

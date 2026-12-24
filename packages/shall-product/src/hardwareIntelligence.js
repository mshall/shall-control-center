// V7 C2 — Hardware Intelligence: pure, deterministic, fail-safe host-capability evaluator.
//
// This module turns a caller-supplied snapshot of observed host facts (CPU,
// load average, memory pressure/free/total, swap, thermal state, disk free and
// reserve, model residency, power/battery and active builds) plus the previous
// durable state into a decision:
//
//   - the Eco / Balanced / Performance effective limits (concurrency, CPU
//     share, loaded-model budget) with every throttle explained;
//   - a per-job memory estimate, OS/UI headroom reservation and a memory-aware
//     concurrency ceiling so concurrency is lowered BEFORE memory is exhausted;
//   - queued-job admission decisions: large engine builds and model loads are
//     serialized (one at a time), disk-heavy jobs stop at the disk reserve,
//     and heavy work is held on a low-battery / Eco-on-battery snapshot;
//   - idle managed-model release hints only (never foreign, busy, pinned or
//     unproven-idle models), with cooldowns that prevent load/unload cycling;
//   - recovery explanations: safety reductions apply immediately, relaxations
//     require a sustained recovery window AND a cooldown so noisy readings
//     cannot flap the limits.
//
// This module is deliberately pure and self-contained:
//   - no imports, no I/O, no child processes, no OS calls, no timers, no
//     randomness, and no knowledge of a specific machine model. Nothing here
//     hard-codes an "M5" or a "64 GB" host: every fact comes from the injected
//     snapshot, and a missing / unsupported metric is reported as unavailable
//     or unknown instead of being guessed.
//   - snapshots are never mutated; the same inputs and state always produce
//     the same JSON-serialisable report.
//   - missing/invalid *required* observations fail safe: no new job is admitted
//     and no model is released until a complete snapshot is reported.
//   - advisory only: it never kills or signals a process, never overrides OS
//     thermal controls, never changes sleep/power settings, and never shifts a
//     private workload to a cloud provider (cloudFallback is 'disabled').
//
// The host runtime owns applying any returned hint. evaluateHardwareIntelligence
// is the pure decision function; runHardwareIntelligenceCycle is a thin effect
// wrapper that additionally invokes an injected release callback once per
// selected idle managed model (never twice for the same still-pending release).

export const HARDWARE_INTELLIGENCE_REPORT_FORMAT = 'shall-hardware-intelligence-report';
export const HARDWARE_INTELLIGENCE_REPORT_VERSION = 1;
export const HARDWARE_INTELLIGENCE_STATE_FORMAT = 'shall-hardware-intelligence-state';
export const HARDWARE_INTELLIGENCE_STATE_VERSION = 1;

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

export const HARDWARE_PROFILE_IDS = Object.freeze(['eco', 'balanced', 'performance']);

export const HARDWARE_PROFILES = Object.freeze({
  eco: Object.freeze({
    id: 'eco',
    label: 'Eco',
    description: 'Favor light work, fewer workers and battery preservation.',
    maxConcurrency: 1,
    cpuShare: 0.25,
    maxLoadedModels: 1,
    modelIdleMs: 10 * MINUTE,
    defaultJobMemoryBytes: 1 * GIB,
    lightOnlyOnBattery: true,
  }),
  balanced: Object.freeze({
    id: 'balanced',
    label: 'Balanced',
    description: 'Default; protect foreground responsiveness and adapt to measured pressure.',
    maxConcurrency: 2,
    cpuShare: 0.5,
    maxLoadedModels: 2,
    modelIdleMs: 30 * MINUTE,
    defaultJobMemoryBytes: 2 * GIB,
    lightOnlyOnBattery: false,
  }),
  performance: Object.freeze({
    id: 'performance',
    label: 'Performance',
    description: 'Increase parallelism only with safe resource headroom.',
    maxConcurrency: 4,
    cpuShare: 0.75,
    maxLoadedModels: 4,
    modelIdleMs: 60 * MINUTE,
    defaultJobMemoryBytes: 4 * GIB,
    lightOnlyOnBattery: false,
  }),
});

export const HARDWARE_PROFILE_LABELS = Object.freeze(Object.fromEntries(
  HARDWARE_PROFILE_IDS.map((id) => [id, HARDWARE_PROFILES[id].label]),
));

// Profile-independent safety thresholds. All are overridable through
// options.thresholds (validated strictly; unknown keys throw).
export const HARDWARE_INTELLIGENCE_THRESHOLDS = Object.freeze({
  // power / battery
  lowBatteryEnterPercent: 20,
  onBatteryMaxConcurrency: 2,
  onBatteryCpuShare: 0.5,
  lowPowerModeMaxConcurrency: 1,
  lowPowerModeCpuShare: 0.25,
  // CPU
  cpuLoadPerCoreCaution: 0.9,
  cpuLoadPerCoreCritical: 1.5,
  // memory
  memoryFreeCautionPercent: 20,
  memoryFreeCriticalPercent: 10,
  osReserveRatio: 0.15,
  osReserveMinBytes: 4 * GIB,
  uiReserveBytes: 1.5 * GIB,
  // swap
  swapUsedPercentHigh: 85,
  // disk
  diskReserveBytes: 10 * GIB,
  diskReservePercent: 5,
  defaultDiskJobBytes: 2 * GIB,
  // job classification / models
  largeJobMemoryBytes: 6 * GIB,
  modelReloadCooldownMs: 5 * MINUTE,
  modelMinResidencyMs: 2 * MINUTE,
  // hysteresis
  recoverySustainMs: 120 * SECOND,
  cooldownMs: 60 * SECOND,
  futureSkewMs: 120 * SECOND,
});

export const HARDWARE_INTELLIGENCE_LIMITS = Object.freeze({
  maxConcurrency: 8,
  maxLoadedModels: 8,
  maxModelIdleMs: 24 * 60 * MINUTE,
  maxThresholdMs: 24 * 60 * 60 * SECOND,
});

// The guarantees the evaluator makes. Tests and UI may surface these; the
// integrator must not weaken them.
export const HARDWARE_INTELLIGENCE_POLICY = Object.freeze({
  advisoryOnly: true,
  neverKillsProcesses: true,
  neverMutatesSystemSettings: true,
  neverOverridesThermalControls: true,
  neverShiftsWorkloadsToCloud: true,
  cloudFallback: 'disabled',
  onlyReleasesIdleManagedModels: true,
  reductionsApplyImmediately: true,
  relaxationsRequireCooldownAndSustainedRecovery: true,
  missingFactsFailSafe: true,
  note: 'Advisory limits only. This evaluator never terminates or signals a process, never overrides OS thermal controls, never changes power or sleep settings, never unloads a model that is not owned/managed by Vanthor and proven idle, and never shifts a private workload to a cloud provider. Unsupported metrics are reported unavailable; missing or malformed required facts hold new work and releases until a complete snapshot is supplied.',
});

// Memory estimates (bytes) used when a job does not declare its own estimate.
// A model-load without an explicit estimate falls back to largeJobMemoryBytes.
export const HARDWARE_JOB_MEMORY_ESTIMATES = Object.freeze({
  light: 512 * MIB,
  test: 1 * GIB,
  download: 256 * MIB,
  build: 2 * GIB,
  'engine-build': 6 * GIB,
});

export const HARDWARE_JOB_KINDS = Object.freeze(['light', 'test', 'download', 'build', 'engine-build', 'model-load', 'other']);

// Metrics reported with an explicit availability status. Required metrics make
// up the fail-safe set; the optional ones only produce an unavailable note.
export const HARDWARE_METRICS = Object.freeze([
  'cpu', 'load', 'memory', 'memoryPressure', 'swap', 'thermal', 'disk',
  'power', 'battery', 'gpu', 'modelResidency', 'activeBuilds',
]);

export const HARDWARE_REQUIRED_METRICS = Object.freeze([
  'cpu', 'load', 'memory', 'memoryPressure', 'swap', 'thermal', 'disk',
  'power', 'battery', 'activeBuilds',
]);

export const HARDWARE_OPTIONAL_METRICS = Object.freeze(['gpu', 'modelResidency']);

const PROFILE_ID_SET = new Set(HARDWARE_PROFILE_IDS);
const THRESHOLD_KEYS = Object.freeze(Object.keys(HARDWARE_INTELLIGENCE_THRESHOLDS));
const LARGE_JOB_KINDS = new Set(['engine-build', 'model-load']);
const HEAVY_JOB_KINDS = new Set(['engine-build', 'model-load', 'build']);
const DISK_HEAVY_KINDS = new Set(['engine-build', 'build', 'model-download', 'download', 'export']);
const THERMAL_STATES = new Set(['nominal', 'fair', 'serious', 'critical']);
const MEMORY_PRESSURE_STATES = new Set(['normal', 'warning', 'critical']);
const PRESSURE_LEVELS = Object.freeze(['nominal', 'caution', 'constrained', 'critical']);
const SEVERITIES = Object.freeze(['info', 'caution', 'warning', 'critical']);
const ACTIVE_JOB_STATES = new Set(['running', 'loading', 'active', 'in-progress', 'in_progress']);
const QUEUED_JOB_STATES = new Set(['queued', 'pending', 'waiting', 'requested', 'scheduled']);
const PROFILE_ALIASES = Object.freeze({ battery_saver: 'eco', batterysaver: 'eco', 'battery-saver': 'eco' });

export class HardwareIntelligenceError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'HardwareIntelligenceError';
    this.code = code;
  }
}

const fail = (code, message) => { throw new HardwareIntelligenceError(code, message); };

// --- small pure helpers ------------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const nonNegativeFinite = (value) => isFiniteNumber(value) && value >= 0;
const isMissingValue = (value) => value === undefined || value === null;
const firstDefined = (...values) => {
  for (const value of values) if (!isMissingValue(value)) return value;
  return undefined;
};
const clamp01 = (value) => Math.min(1, Math.max(0, value));

function toMs(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return NaN;
    return Date.parse(trimmed);
  }
  return NaN;
}

const iso = (ms) => new Date(ms).toISOString();
const isIso = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value));

function fmtGiB(bytes) {
  if (!isFiniteNumber(bytes)) return 'unknown';
  return `${(bytes / GIB).toFixed(2)} GiB`;
}

function fmtPercent(value) {
  if (!isFiniteNumber(value)) return 'unknown';
  return `${value.toFixed(1)}%`;
}

function severityFor(level) {
  // 0/1 caution, 2 warning, 3 critical — mapped onto the shared severity words.
  if (level >= 3) return 'critical';
  if (level === 2) return 'warning';
  if (level === 1) return 'caution';
  return 'info';
}

// --- input validation / option resolution ------------------------------------

function normalizeProfileId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (!trimmed) return null;
  if (PROFILE_ID_SET.has(trimmed)) return trimmed;
  if (Object.prototype.hasOwnProperty.call(PROFILE_ALIASES, trimmed)) return PROFILE_ALIASES[trimmed];
  const compact = trimmed.replace(/_/g, '');
  for (const id of HARDWARE_PROFILE_IDS) if (id === compact) return id;
  return null;
}

function resolveNow(options) {
  if (options.now === undefined) return Date.now();
  const ms = toMs(options.now);
  if (!Number.isFinite(ms)) fail('hardware-intelligence/invalid-input', 'now must be a Date, epoch milliseconds, or ISO timestamp');
  return ms;
}

function resolveThresholds(options) {
  const out = { ...HARDWARE_INTELLIGENCE_THRESHOLDS };
  if (options.thresholds === undefined) return out;
  const input = options.thresholds;
  if (!isRecord(input)) fail('hardware-intelligence/invalid-thresholds', 'thresholds must be a plain object');
  for (const key of Object.keys(input)) {
    if (!THRESHOLD_KEYS.includes(key)) fail('hardware-intelligence/invalid-thresholds', `unknown threshold: ${key}`);
  }
  const percentKeys = ['lowBatteryEnterPercent', 'memoryFreeCautionPercent', 'memoryFreeCriticalPercent', 'swapUsedPercentHigh', 'diskReservePercent'];
  const bytesKeys = ['osReserveMinBytes', 'uiReserveBytes', 'diskReserveBytes', 'defaultDiskJobBytes', 'largeJobMemoryBytes'];
  const msKeys = ['modelReloadCooldownMs', 'modelMinResidencyMs', 'recoverySustainMs', 'cooldownMs', 'futureSkewMs'];
  const positiveKeys = ['cpuLoadPerCoreCaution', 'cpuLoadPerCoreCritical'];
  const concurrencyKeys = ['onBatteryMaxConcurrency', 'lowPowerModeMaxConcurrency'];
  for (const key of percentKeys) {
    if (input[key] === undefined) continue;
    if (!isFiniteNumber(input[key]) || input[key] < 0 || input[key] > 100) {
      fail('hardware-intelligence/invalid-thresholds', `${key} must be a number between 0 and 100`);
    }
    out[key] = input[key];
  }
  for (const key of bytesKeys) {
    if (input[key] === undefined) continue;
    if (!nonNegativeFinite(input[key])) fail('hardware-intelligence/invalid-thresholds', `${key} must be a non-negative finite number`);
    out[key] = input[key];
  }
  for (const key of msKeys) {
    if (input[key] === undefined) continue;
    if (!Number.isInteger(input[key]) || input[key] < 0 || input[key] > HARDWARE_INTELLIGENCE_LIMITS.maxThresholdMs) {
      fail('hardware-intelligence/invalid-thresholds', `${key} must be an integer between 0 and ${HARDWARE_INTELLIGENCE_LIMITS.maxThresholdMs}`);
    }
    out[key] = input[key];
  }
  for (const key of positiveKeys) {
    if (input[key] === undefined) continue;
    if (!isFiniteNumber(input[key]) || input[key] <= 0) fail('hardware-intelligence/invalid-thresholds', `${key} must be a positive number`);
    out[key] = input[key];
  }
  for (const key of concurrencyKeys) {
    if (input[key] === undefined) continue;
    if (!Number.isInteger(input[key]) || input[key] < 1 || input[key] > HARDWARE_INTELLIGENCE_LIMITS.maxConcurrency) {
      fail('hardware-intelligence/invalid-thresholds', `${key} must be an integer between 1 and ${HARDWARE_INTELLIGENCE_LIMITS.maxConcurrency}`);
    }
    out[key] = input[key];
  }
  if (input.osReserveRatio !== undefined) {
    if (!isFiniteNumber(input.osReserveRatio) || input.osReserveRatio < 0 || input.osReserveRatio > 1) {
      fail('hardware-intelligence/invalid-thresholds', 'osReserveRatio must be a number between 0 and 1');
    }
    out.osReserveRatio = input.osReserveRatio;
  }
  if (out.memoryFreeCriticalPercent > out.memoryFreeCautionPercent) {
    fail('hardware-intelligence/invalid-thresholds', 'memoryFreeCriticalPercent must be less than or equal to memoryFreeCautionPercent');
  }
  if (out.cpuLoadPerCoreCritical < out.cpuLoadPerCoreCaution) {
    fail('hardware-intelligence/invalid-thresholds', 'cpuLoadPerCoreCritical must be greater than or equal to cpuLoadPerCoreCaution');
  }
  return out;
}

function resolveRequestedProfile(options, previous) {
  let raw;
  if (options.profile !== undefined) raw = options.profile;
  else if (previous) raw = previous.requestedProfile;
  else raw = 'balanced';
  const id = normalizeProfileId(raw);
  if (!id) fail('hardware-intelligence/invalid-profile', `profile must be one of ${HARDWARE_PROFILE_IDS.join(', ')}`);
  return id;
}

// --- durable state validation -------------------------------------------------

function assertLimitsShape(limits, label) {
  if (!isRecord(limits)) fail('hardware-intelligence/invalid-state', `${label} must be a plain object`);
  if (!Number.isInteger(limits.maxConcurrency) || limits.maxConcurrency < 0 || limits.maxConcurrency > HARDWARE_INTELLIGENCE_LIMITS.maxConcurrency) {
    fail('hardware-intelligence/invalid-state', `${label}.maxConcurrency must be an integer between 0 and ${HARDWARE_INTELLIGENCE_LIMITS.maxConcurrency}`);
  }
  if (!isFiniteNumber(limits.cpuShare) || limits.cpuShare < 0 || limits.cpuShare > 1) {
    fail('hardware-intelligence/invalid-state', `${label}.cpuShare must be a number between 0 and 1`);
  }
  if (!Number.isInteger(limits.maxLoadedModels) || limits.maxLoadedModels < 0 || limits.maxLoadedModels > HARDWARE_INTELLIGENCE_LIMITS.maxLoadedModels) {
    fail('hardware-intelligence/invalid-state', `${label}.maxLoadedModels must be an integer between 0 and ${HARDWARE_INTELLIGENCE_LIMITS.maxLoadedModels}`);
  }
}

/**
 * Validate a previously returned report.state. Throws HardwareIntelligenceError
 * with code 'hardware-intelligence/invalid-state' on tampering.
 */
export function assertHardwareIntelligenceState(state) {
  if (!isRecord(state)) fail('hardware-intelligence/invalid-state', 'state must be a plain object');
  if (state.format !== HARDWARE_INTELLIGENCE_STATE_FORMAT) {
    fail('hardware-intelligence/invalid-state', `state.format must be ${HARDWARE_INTELLIGENCE_STATE_FORMAT}`);
  }
  if (state.version !== HARDWARE_INTELLIGENCE_STATE_VERSION) {
    fail('hardware-intelligence/invalid-state', `state.version must be ${HARDWARE_INTELLIGENCE_STATE_VERSION}`);
  }
  if (!PROFILE_ID_SET.has(state.requestedProfile)) {
    fail('hardware-intelligence/invalid-state', 'state.requestedProfile is not a known profile');
  }
  assertLimitsShape(state.limits, 'state.limits');
  if (!(state.lastThrottleAt === null || state.lastThrottleAt === undefined || isIso(state.lastThrottleAt))) {
    fail('hardware-intelligence/invalid-state', 'state.lastThrottleAt must be null or an ISO timestamp');
  }
  if (state.pendingRelax !== null && state.pendingRelax !== undefined) {
    const pending = state.pendingRelax;
    if (!isRecord(pending)) fail('hardware-intelligence/invalid-state', 'state.pendingRelax must be null or a plain object');
    assertLimitsShape(pending.limits, 'state.pendingRelax.limits');
    if (!isIso(pending.since)) fail('hardware-intelligence/invalid-state', 'state.pendingRelax.since must be an ISO timestamp');
  }
  if (state.modelLifecycle !== undefined) {
    if (!isRecord(state.modelLifecycle)) fail('hardware-intelligence/invalid-state', 'state.modelLifecycle must be a plain object');
    for (const [id, entry] of Object.entries(state.modelLifecycle)) {
      if (!id) fail('hardware-intelligence/invalid-state', 'state.modelLifecycle keys must be non-empty model ids');
      if (!isRecord(entry)) fail('hardware-intelligence/invalid-state', `state.modelLifecycle[${id}] must be a plain object`);
      if (!(entry.lastReleaseAt === null || entry.lastReleaseAt === undefined || isIso(entry.lastReleaseAt))) {
        fail('hardware-intelligence/invalid-state', `state.modelLifecycle[${id}].lastReleaseAt must be null or an ISO timestamp`);
      }
      if (!(entry.lastLoadStartedAt === null || entry.lastLoadStartedAt === undefined || isIso(entry.lastLoadStartedAt))) {
        fail('hardware-intelligence/invalid-state', `state.modelLifecycle[${id}].lastLoadStartedAt must be null or an ISO timestamp`);
      }
      if (entry.awaitingUnload !== undefined && typeof entry.awaitingUnload !== 'boolean') {
        fail('hardware-intelligence/invalid-state', `state.modelLifecycle[${id}].awaitingUnload must be a boolean`);
      }
      if (entry.releaseCount !== undefined && (!Number.isInteger(entry.releaseCount) || entry.releaseCount < 0)) {
        fail('hardware-intelligence/invalid-state', `state.modelLifecycle[${id}].releaseCount must be a non-negative integer`);
      }
    }
  }
  return true;
}

export function parseHardwareIntelligenceState(text) {
  if (typeof text !== 'string') fail('hardware-intelligence/invalid-state', 'state text must be a string');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('hardware-intelligence/invalid-state', 'state text is not valid JSON');
  }
  assertHardwareIntelligenceState(parsed);
  return parsed;
}

function normalizeLifecycle(raw) {
  const out = {};
  if (!isRecord(raw)) return out;
  for (const id of Object.keys(raw)) {
    const entry = raw[id];
    if (!isRecord(entry)) continue;
    out[id] = {
      lastReleaseAtMs: isIso(entry.lastReleaseAt) ? Date.parse(entry.lastReleaseAt) : null,
      lastLoadStartedAtMs: isIso(entry.lastLoadStartedAt) ? Date.parse(entry.lastLoadStartedAt) : null,
      awaitingUnload: entry.awaitingUnload === true,
      releaseCount: Number.isInteger(entry.releaseCount) && entry.releaseCount >= 0 ? entry.releaseCount : 0,
    };
  }
  return out;
}

function serializeLifecycle(lifecycle) {
  const out = {};
  for (const id of Object.keys(lifecycle).sort()) {
    const entry = lifecycle[id];
    out[id] = {
      lastReleaseAt: entry.lastReleaseAtMs === null ? null : iso(entry.lastReleaseAtMs),
      lastLoadStartedAt: entry.lastLoadStartedAtMs === null ? null : iso(entry.lastLoadStartedAtMs),
      awaitingUnload: entry.awaitingUnload === true,
      releaseCount: entry.releaseCount,
    };
  }
  return out;
}

// --- snapshot normalisation ---------------------------------------------------

function availabilityFrom({ anyPresent, missingRequired, invalid }) {
  if (!anyPresent) return 'unavailable';
  if (invalid || missingRequired) return 'unknown';
  return 'available';
}

function normalizeGpu(raw) {
  if (isMissingValue(raw)) return { status: 'unavailable', value: null };
  if (typeof raw === 'string') {
    const name = raw.trim();
    if (!name) return { status: 'unknown', value: null };
    return { status: 'available', value: { name, cores: null, memoryBytes: null } };
  }
  if (!isRecord(raw)) return { status: 'unknown', value: null };
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : null;
  const cores = Number.isInteger(raw.cores) && raw.cores > 0 ? raw.cores : null;
  const memoryBytes = nonNegativeFinite(raw.memoryBytes) ? raw.memoryBytes : null;
  if (name === null && cores === null && memoryBytes === null) return { status: 'unknown', value: null };
  return { status: 'available', value: { name, cores, memoryBytes } };
}

function normalizeLoadedModel(item, nowMs, futureSkewMs) {
  if (!isRecord(item)) return null;
  const id = typeof item.id === 'string' ? item.id.trim() : '';
  if (!id) return null;
  const owner = item.owner === 'shall' ? 'shall' : item.owner === 'other' ? 'other' : 'unknown';
  const managed = typeof item.managed === 'boolean' ? item.managed : owner === 'shall';
  let lastUsedMs = null;
  if (item.lastUsedAt !== undefined && item.lastUsedAt !== null) {
    const ms = toMs(item.lastUsedAt);
    if (Number.isFinite(ms) && ms - nowMs <= futureSkewMs) lastUsedMs = ms;
  }
  let idleMs = nonNegativeFinite(item.idleMs) ? item.idleMs : null;
  if (idleMs === null && lastUsedMs !== null) idleMs = Math.max(0, nowMs - lastUsedMs);
  const rawState = typeof item.state === 'string' ? item.state.trim().toLowerCase() : null;
  return {
    id,
    owner,
    managed,
    bytes: nonNegativeFinite(item.bytes) ? item.bytes : null,
    idle: typeof item.idle === 'boolean' ? item.idle : null,
    idleMs,
    lastUsedAt: lastUsedMs === null ? null : iso(lastUsedMs),
    lastUsedAtMs: lastUsedMs,
    busy: item.busy === true,
    pinned: item.pinned === true,
    state: rawState ?? 'loaded',
  };
}

function normalizeJob(raw) {
  if (!isRecord(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const kind = typeof raw.kind === 'string' && raw.kind.trim() ? raw.kind.trim().toLowerCase() : 'other';
  let state = 'queued';
  const stateRaw = typeof raw.state === 'string' ? raw.state.trim().toLowerCase()
    : typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : null;
  if (stateRaw !== null && ACTIVE_JOB_STATES.has(stateRaw)) state = 'active';
  else if (stateRaw !== null && QUEUED_JOB_STATES.has(stateRaw)) state = 'queued';
  else if (typeof raw.running === 'boolean') state = raw.running ? 'active' : 'queued';
  return {
    id,
    kind,
    state,
    largeFlag: raw.large === true,
    heavyFlag: raw.heavy === true,
    diskHeavyFlag: raw.diskHeavy === true,
    memoryBytes: nonNegativeFinite(raw.memoryBytes) ? raw.memoryBytes : null,
    estimatedMemoryBytes: nonNegativeFinite(raw.estimatedMemoryBytes) ? raw.estimatedMemoryBytes : null,
    diskBytes: nonNegativeFinite(raw.diskBytes) ? raw.diskBytes : null,
    modelBytes: nonNegativeFinite(raw.modelBytes) ? raw.modelBytes : null,
    modelId: typeof raw.modelId === 'string' && raw.modelId.trim() ? raw.modelId.trim() : null,
  };
}

function normalizeSnapshot(snapshot, thresholds, nowMs) {
  const availability = {};

  // --- CPU / load ---
  const cpuObj = isRecord(snapshot.cpu) ? snapshot.cpu : null;
  const cpuCountRaw = cpuObj && !isMissingValue(cpuObj.count) ? cpuObj.count : snapshot.cpuCount;
  const cpuCountValid = Number.isInteger(cpuCountRaw) && cpuCountRaw > 0;
  availability.cpu = isMissingValue(cpuCountRaw) ? 'unavailable' : (cpuCountValid ? 'available' : 'unknown');

  let loadRaw;
  if (cpuObj && !isMissingValue(cpuObj.loadAverage1m)) loadRaw = cpuObj.loadAverage1m;
  else if (!isMissingValue(snapshot.loadAverage1m)) loadRaw = snapshot.loadAverage1m;
  else if (isFiniteNumber(snapshot.load)) loadRaw = snapshot.load;
  else if (isRecord(snapshot.load)) {
    const perCore = snapshot.load.perCore;
    if (!isMissingValue(perCore)) {
      if (nonNegativeFinite(perCore) && cpuCountValid) loadRaw = perCore * cpuCountRaw;
      else loadRaw = perCore; // invalid value -> 'unknown' below
    } else {
      loadRaw = firstDefined(snapshot.load.average1m, snapshot.load.loadAverage1m, snapshot.load.load1);
    }
  }
  const loadValid = nonNegativeFinite(loadRaw);
  availability.load = isMissingValue(loadRaw) ? 'unavailable' : (loadValid ? 'available' : 'unknown');

  // --- memory / pressure / swap ---
  const memObj = isRecord(snapshot.memory) ? snapshot.memory : null;
  const memTotalRaw = firstDefined(memObj && memObj.totalBytes, snapshot.totalMemoryBytes);
  const memFreeRaw = firstDefined(
    memObj && memObj.freeBytes,
    memObj && memObj.availableBytes,
    snapshot.freeMemoryBytes,
    snapshot.availableMemoryBytes,
  );
  const memTotalValid = nonNegativeFinite(memTotalRaw) && memTotalRaw > 0;
  const memFreeValid = nonNegativeFinite(memFreeRaw);
  const memAnyPresent = !isMissingValue(memTotalRaw) || !isMissingValue(memFreeRaw);
  const memInvalid = (!isMissingValue(memTotalRaw) && !memTotalValid)
    || (!isMissingValue(memFreeRaw) && !memFreeValid)
    || (memTotalValid && memFreeValid && memFreeRaw > memTotalRaw);
  availability.memory = availabilityFrom({
    anyPresent: memAnyPresent,
    missingRequired: isMissingValue(memTotalRaw) || isMissingValue(memFreeRaw),
    invalid: memInvalid,
  });

  let pressureRaw = memObj ? firstDefined(memObj.pressure, memObj.level) : undefined;
  if (pressureRaw === undefined) pressureRaw = snapshot.memoryPressure;
  if (isRecord(pressureRaw)) pressureRaw = firstDefined(pressureRaw.level, pressureRaw.pressure, pressureRaw.state);
  const pressureValid = typeof pressureRaw === 'string' && MEMORY_PRESSURE_STATES.has(pressureRaw);
  availability.memoryPressure = isMissingValue(pressureRaw) ? 'unavailable' : (pressureValid ? 'available' : 'unknown');

  const swapObj = isRecord(snapshot.swap) ? snapshot.swap : (memObj && isRecord(memObj.swap) ? memObj.swap : null);
  const swapUsedRaw = swapObj && !isMissingValue(swapObj.usedBytes) ? swapObj.usedBytes : snapshot.swapUsedBytes;
  const swapTotalRaw = swapObj && !isMissingValue(swapObj.totalBytes) ? swapObj.totalBytes : snapshot.swapTotalBytes;
  const swapUsedValid = nonNegativeFinite(swapUsedRaw);
  const swapTotalValid = nonNegativeFinite(swapTotalRaw);
  const swapAnyPresent = !isMissingValue(swapUsedRaw) || !isMissingValue(swapTotalRaw);
  const swapInvalid = (!isMissingValue(swapUsedRaw) && !swapUsedValid)
    || (!isMissingValue(swapTotalRaw) && !swapTotalValid)
    || (swapUsedValid && swapTotalValid && swapUsedRaw > swapTotalRaw);
  availability.swap = availabilityFrom({
    anyPresent: swapAnyPresent,
    missingRequired: isMissingValue(swapUsedRaw) || isMissingValue(swapTotalRaw),
    invalid: swapInvalid,
  });

  // --- thermal ---
  let thermalRaw = snapshot.thermal;
  if (isRecord(thermalRaw)) thermalRaw = firstDefined(thermalRaw.state, thermalRaw.level);
  const thermalValid = typeof thermalRaw === 'string' && THERMAL_STATES.has(thermalRaw);
  availability.thermal = isMissingValue(thermalRaw) ? 'unavailable' : (thermalValid ? 'available' : 'unknown');

  // --- disk ---
  const diskObj = isRecord(snapshot.disk) ? snapshot.disk : null;
  const diskFreeRaw = firstDefined(diskObj && diskObj.freeBytes, snapshot.diskFreeBytes);
  const diskTotalRaw = firstDefined(diskObj && diskObj.totalBytes, snapshot.diskTotalBytes);
  const diskReserveRaw = diskObj ? diskObj.reserveBytes : undefined;
  const diskFreeValid = nonNegativeFinite(diskFreeRaw);
  const diskTotalValid = nonNegativeFinite(diskTotalRaw) && diskTotalRaw > 0;
  const diskReserveValid = nonNegativeFinite(diskReserveRaw);
  const diskAnyPresent = !isMissingValue(diskFreeRaw) || !isMissingValue(diskTotalRaw);
  const diskInvalid = (!isMissingValue(diskFreeRaw) && !diskFreeValid)
    || (!isMissingValue(diskTotalRaw) && !diskTotalValid)
    || (!isMissingValue(diskReserveRaw) && !diskReserveValid)
    || (diskTotalValid && diskFreeValid && diskFreeRaw > diskTotalRaw);
  availability.disk = availabilityFrom({
    anyPresent: diskAnyPresent,
    missingRequired: isMissingValue(diskFreeRaw),
    invalid: diskInvalid,
  });

  // --- power ---
  const powerObj = isRecord(snapshot.power) ? snapshot.power : null;
  let onAc = null;
  let lowPowerMode = null;
  let powerInvalid = false;
  if (powerObj) {
    if (typeof powerObj.onAc === 'boolean') onAc = powerObj.onAc;
    else if (!isMissingValue(powerObj.onAc)) powerInvalid = true;
    if (typeof powerObj.source === 'string') {
      const source = powerObj.source.trim().toLowerCase();
      if (['ac', 'ups', 'mains', 'external'].includes(source)) {
        if (onAc === null) onAc = true;
      } else if (['battery', 'batt'].includes(source)) {
        if (onAc === null) onAc = false;
      } else if (source !== '' && source !== 'unknown') {
        powerInvalid = true;
      }
    }
    if (!isMissingValue(powerObj.lowPowerMode)) {
      if (typeof powerObj.lowPowerMode === 'boolean') lowPowerMode = powerObj.lowPowerMode;
      else powerInvalid = true;
    }
  }
  availability.power = !powerObj ? 'unavailable' : (powerInvalid || onAc === null ? 'unknown' : 'available');

  // --- battery ---
  const batteryObj = isRecord(snapshot.battery) ? snapshot.battery : null;
  let batteryPresent = null;
  let batteryPercent = null;
  let batteryCharging = null;
  let batteryInvalid = false;
  if (batteryObj) {
    if (typeof batteryObj.present === 'boolean') batteryPresent = batteryObj.present;
    else if (!isMissingValue(batteryObj.present)) batteryInvalid = true;
    if (!isMissingValue(batteryObj.charging)) {
      if (typeof batteryObj.charging === 'boolean') batteryCharging = batteryObj.charging;
      else batteryInvalid = true;
    }
    if (!isMissingValue(batteryObj.percent)) {
      if (isFiniteNumber(batteryObj.percent) && batteryObj.percent >= 0 && batteryObj.percent <= 100) batteryPercent = batteryObj.percent;
      else batteryInvalid = true;
    }
  }
  let batteryStatus;
  if (!batteryObj) batteryStatus = 'unavailable';
  else if (batteryInvalid) batteryStatus = 'unknown';
  else if (batteryPresent === false) {
    batteryStatus = 'available';
    batteryPercent = null;
  } else if (batteryPercent !== null) {
    batteryStatus = 'available';
    if (batteryPresent === null) batteryPresent = true;
  } else batteryStatus = 'unknown';
  availability.battery = batteryStatus;

  // --- GPU (optional) ---
  const gpu = normalizeGpu(snapshot.gpu);
  availability.gpu = gpu.status;

  // --- model residency ---
  const modelsRaw = snapshot.loadedModels;
  let loadedModels = [];
  let ignoredModelEntries = 0;
  let modelResidencyStatus;
  if (isMissingValue(modelsRaw)) modelResidencyStatus = 'unavailable';
  else if (!Array.isArray(modelsRaw)) modelResidencyStatus = 'unknown';
  else {
    modelResidencyStatus = 'available';
    const seen = new Set();
    for (const item of modelsRaw) {
      const model = normalizeLoadedModel(item, nowMs, thresholds.futureSkewMs);
      if (!model || seen.has(model.id)) {
        ignoredModelEntries += 1;
        continue;
      }
      seen.add(model.id);
      loadedModels.push(model);
    }
    loadedModels.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  availability.modelResidency = modelResidencyStatus;

  // --- active builds / queued jobs ---
  const jobsRaw = snapshot.activeBuilds !== undefined ? snapshot.activeBuilds : snapshot.jobs;
  let jobs = [];
  let ignoredJobEntries = 0;
  let activeBuildsStatus;
  if (isMissingValue(jobsRaw)) activeBuildsStatus = 'unavailable';
  else if (!Array.isArray(jobsRaw)) activeBuildsStatus = 'unknown';
  else {
    activeBuildsStatus = 'available';
    const seen = new Set();
    for (const item of jobsRaw) {
      const job = normalizeJob(item);
      if (!job || seen.has(job.id)) {
        ignoredJobEntries += 1;
        continue;
      }
      seen.add(job.id);
      jobs.push(job);
    }
  }
  availability.activeBuilds = activeBuildsStatus;

  const unavailableMetrics = HARDWARE_METRICS.filter((metric) => availability[metric] === 'unavailable');
  const unknownMetrics = HARDWARE_METRICS.filter((metric) => availability[metric] === 'unknown');
  const missingRequiredMetrics = HARDWARE_REQUIRED_METRICS.filter((metric) => availability[metric] !== 'available');

  let swapUsedPercent = null;
  if (availability.swap === 'available') {
    swapUsedPercent = swapTotalRaw === 0 ? 0 : Math.min(100, (swapUsedRaw / swapTotalRaw) * 100);
  }
  const memoryFreePercent = availability.memory === 'available'
    ? Math.min(100, Math.max(0, (memFreeRaw / memTotalRaw) * 100))
    : null;
  const diskFreePercent = availability.disk === 'available' && diskTotalValid
    ? Math.min(100, Math.max(0, (diskFreeRaw / diskTotalRaw) * 100))
    : null;

  const host = isRecord(snapshot.host) ? snapshot.host : {};
  const hostString = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);

  return {
    availability,
    unavailableMetrics,
    unknownMetrics,
    missingRequiredMetrics,
    factsComplete: missingRequiredMetrics.length === 0,
    facts: {
      cpu: { count: cpuCountValid ? cpuCountRaw : null, loadAverage1m: loadValid ? loadRaw : null },
      memory: {
        totalBytes: availability.memory === 'available' ? memTotalRaw : null,
        freeBytes: availability.memory === 'available' ? memFreeRaw : null,
        pressure: pressureValid ? pressureRaw : null,
        swapUsedBytes: availability.swap === 'available' ? swapUsedRaw : null,
        swapTotalBytes: availability.swap === 'available' ? swapTotalRaw : null,
        swapUsedPercent,
        freePercent: memoryFreePercent,
      },
      thermal: thermalValid ? thermalRaw : null,
      disk: {
        freeBytes: diskFreeValid ? diskFreeRaw : null,
        totalBytes: diskTotalValid ? diskTotalRaw : null,
        reserveBytes: diskReserveValid ? diskReserveRaw : null,
        freePercent: diskFreePercent,
      },
      power: { onAc, lowPowerMode },
      battery: {
        present: batteryStatus === 'available' ? batteryPresent : null,
        percent: batteryStatus === 'available' ? batteryPercent : null,
        charging: batteryStatus === 'available' ? batteryCharging : null,
      },
      gpu: gpu.value,
      loadedModels,
      jobs,
      ignoredModelEntries,
      ignoredJobEntries,
      host: {
        model: hostString(host.model),
        cpuModel: hostString(host.cpuModel),
        os: hostString(host.os),
        architecture: hostString(host.architecture),
      },
    },
  };
}

// --- job classification / memory estimate -------------------------------------

function jobEstimate(job, profile, thresholds) {
  if (nonNegativeFinite(job.estimatedMemoryBytes)) return { bytes: job.estimatedMemoryBytes, source: 'declared' };
  if (job.kind === 'model-load' && nonNegativeFinite(job.modelBytes)) return { bytes: job.modelBytes, source: 'model-bytes' };
  if (Object.prototype.hasOwnProperty.call(HARDWARE_JOB_MEMORY_ESTIMATES, job.kind)) {
    return { bytes: HARDWARE_JOB_MEMORY_ESTIMATES[job.kind], source: 'kind-default' };
  }
  if (job.kind === 'model-load') return { bytes: thresholds.largeJobMemoryBytes, source: 'kind-default' };
  return { bytes: profile.defaultJobMemoryBytes, source: 'profile-default' };
}

function classifyJob(job, profile, thresholds) {
  const estimate = jobEstimate(job, profile, thresholds);
  const large = job.largeFlag || LARGE_JOB_KINDS.has(job.kind) || estimate.bytes >= thresholds.largeJobMemoryBytes;
  const heavy = job.heavyFlag || large || HEAVY_JOB_KINDS.has(job.kind);
  const diskHeavy = job.diskHeavyFlag || DISK_HEAVY_KINDS.has(job.kind);
  const diskEstimateBytes = job.diskBytes !== null ? job.diskBytes : (diskHeavy ? thresholds.defaultDiskJobBytes : 0);
  return {
    id: job.id,
    kind: job.kind,
    state: job.state,
    large,
    heavy,
    diskHeavy,
    estimateBytes: estimate.bytes,
    estimateSource: estimate.source,
    diskEstimateBytes,
  };
}

/**
 * Estimate one job's memory footprint in bytes.
 * Order: declared estimatedMemoryBytes -> modelBytes (model-load) -> kind
 * default -> the profile's defaultJobMemoryBytes. Pure; never throws for a
 * malformed numeric field (it falls through to the next source).
 */
export function estimateJobMemoryBytes(job, options = {}) {
  if (!isRecord(job)) fail('hardware-intelligence/invalid-job', 'job must be a plain object');
  if (!isRecord(options)) fail('hardware-intelligence/invalid-input', 'options must be a plain object');
  const profileId = normalizeProfileId(options.profile === undefined ? 'balanced' : options.profile);
  if (!profileId) fail('hardware-intelligence/invalid-profile', `profile must be one of ${HARDWARE_PROFILE_IDS.join(', ')}`);
  const thresholds = resolveThresholds(options);
  const profile = HARDWARE_PROFILES[profileId];
  const kind = typeof job.kind === 'string' && job.kind.trim() ? job.kind.trim().toLowerCase() : 'other';
  const normalized = {
    kind,
    estimatedMemoryBytes: nonNegativeFinite(job.estimatedMemoryBytes) ? job.estimatedMemoryBytes : null,
    modelBytes: nonNegativeFinite(job.modelBytes) ? job.modelBytes : null,
  };
  return jobEstimate(normalized, profile, thresholds);
}

/**
 * Classify a job for admission/serialization. Returns the same fields used in
 * report.builds.admission entries.
 */
export function classifyHardwareJob(job, options = {}) {
  if (!isRecord(job)) fail('hardware-intelligence/invalid-job', 'job must be a plain object');
  if (!isRecord(options)) fail('hardware-intelligence/invalid-input', 'options must be a plain object');
  const profileId = normalizeProfileId(options.profile === undefined ? 'balanced' : options.profile);
  if (!profileId) fail('hardware-intelligence/invalid-profile', `profile must be one of ${HARDWARE_PROFILE_IDS.join(', ')}`);
  const thresholds = resolveThresholds(options);
  const normalized = normalizeJob(job);
  if (!normalized) fail('hardware-intelligence/invalid-job', 'job must include a non-empty string id');
  return classifyJob(normalized, HARDWARE_PROFILES[profileId], thresholds);
}

// --- memory / disk budget ------------------------------------------------------

function computeBudgets(hostFacts, profile, thresholds) {
  const memoryAvailable = hostFacts.facts.memory.totalBytes !== null && hostFacts.facts.memory.freeBytes !== null;
  let memory = {
    totalBytes: null,
    freeBytes: null,
    freePercent: null,
    pressure: hostFacts.facts.memory.pressure,
    swapUsedBytes: hostFacts.facts.memory.swapUsedBytes,
    swapTotalBytes: hostFacts.facts.memory.swapTotalBytes,
    swapUsedPercent: hostFacts.facts.memory.swapUsedPercent,
    osReserveBytes: null,
    uiReserveBytes: null,
    reserveBytes: null,
    perJobEstimateBytes: profile.defaultJobMemoryBytes,
    runningJobEstimateBytes: null,
    runningGrowthReserveBytes: null,
    availableForNewJobsBytes: null,
    memoryConcurrencyCap: null,
  };
  const classified = hostFacts.facts.jobs.map((job) => classifyJob(job, profile, thresholds));
  if (memoryAvailable) {
    const total = hostFacts.facts.memory.totalBytes;
    const free = hostFacts.facts.memory.freeBytes;
    const osReserveBytes = Math.max(thresholds.osReserveMinBytes, Math.ceil(total * thresholds.osReserveRatio));
    const uiReserveBytes = thresholds.uiReserveBytes;
    const reserveBytes = osReserveBytes + uiReserveBytes;
    const running = hostFacts.facts.jobs
      .map((job, index) => ({ job, classified: classified[index] }))
      .filter(({ job }) => job.state === 'active');
    let runningJobEstimateBytes = 0;
    let runningGrowthReserveBytes = 0;
    for (const { job, classified: c } of running) {
      runningJobEstimateBytes += c.estimateBytes;
      const measured = job.memoryBytes === null ? 0 : job.memoryBytes;
      runningGrowthReserveBytes += Math.max(0, c.estimateBytes - measured);
    }
    const rawAvailable = free - reserveBytes - runningGrowthReserveBytes;
    const availableForNewJobsBytes = Math.max(0, rawAvailable);
    const memoryConcurrencyCap = Math.floor(availableForNewJobsBytes / profile.defaultJobMemoryBytes);
    memory = {
      ...memory,
      totalBytes: total,
      freeBytes: free,
      freePercent: hostFacts.facts.memory.freePercent,
      osReserveBytes,
      uiReserveBytes,
      reserveBytes,
      runningJobEstimateBytes,
      runningGrowthReserveBytes,
      availableForNewJobsBytes,
      memoryConcurrencyCap,
    };
  }

  const diskAvailable = hostFacts.facts.disk.freeBytes !== null;
  let disk = {
    freeBytes: hostFacts.facts.disk.freeBytes,
    totalBytes: hostFacts.facts.disk.totalBytes,
    freePercent: hostFacts.facts.disk.freePercent,
    reserveBytes: null,
    reserveBytesConfigured: thresholds.diskReserveBytes,
    reserveBytesSnapshot: hostFacts.facts.disk.reserveBytes,
    reserveBytesPercent: null,
    headroomBytes: null,
    blocked: false,
  };
  if (diskAvailable) {
    const free = hostFacts.facts.disk.freeBytes;
    const total = hostFacts.facts.disk.totalBytes;
    const percentReserve = total !== null ? Math.ceil(total * (thresholds.diskReservePercent / 100)) : 0;
    const snapshotReserve = hostFacts.facts.disk.reserveBytes ?? 0;
    const reserveBytes = Math.max(thresholds.diskReserveBytes, percentReserve, snapshotReserve);
    const headroomBytes = free - reserveBytes;
    disk = { ...disk, reserveBytes, reserveBytesPercent: percentReserve, headroomBytes, blocked: headroomBytes <= 0 };
  }

  return { classified, memory, disk };
}

// --- target limits --------------------------------------------------------------

function computeTarget({ profile, thresholds, hostFacts, budgets }) {
  const reasons = [];
  const add = (code, message, level = 1, extra = {}) => {
    reasons.push({ code, message, level, ...extra });
  };
  const facts = hostFacts.facts;

  if (!hostFacts.factsComplete) {
    const missing = hostFacts.missingRequiredMetrics;
    add(
      'facts-incomplete',
      `Required host facts are unavailable or unknown (${missing.join(', ')}); new jobs and model releases are held until a complete snapshot is reported.`,
      3,
    );
    return {
      limits: {
        maxConcurrency: 0,
        cpuShare: Math.min(profile.cpuShare, thresholds.lowPowerModeCpuShare),
        maxLoadedModels: profile.maxLoadedModels,
      },
      reasons,
      holdHeavyReasons: [{ code: 'facts-incomplete', message: 'New heavy work is held while required host facts are missing.' }],
      diskBlocked: false,
      failSafe: true,
    };
  }

  let maxConcurrency = profile.maxConcurrency;
  let cpuShare = profile.cpuShare;
  let maxLoadedModels = profile.maxLoadedModels;
  const holdHeavyReasons = [];
  const holdHeavy = (code, message) => {
    if (!holdHeavyReasons.some((entry) => entry.code === code)) holdHeavyReasons.push({ code, message });
  };
  const halve = () => { maxConcurrency = Math.max(1, Math.floor(maxConcurrency / 2)); };

  const onAc = facts.power.onAc;
  if (onAc !== true) {
    maxConcurrency = Math.min(maxConcurrency, thresholds.onBatteryMaxConcurrency);
    cpuShare = Math.min(cpuShare, thresholds.onBatteryCpuShare);
    add(
      'on-battery',
      `AC power is not confirmed (${onAc === false ? 'running on battery' : 'power source unknown'}); concurrency is capped at ${thresholds.onBatteryMaxConcurrency} and CPU share at ${thresholds.onBatteryCpuShare}.`,
      1,
    );
    if (profile.lightOnlyOnBattery) {
      holdHeavy(
        'eco-battery-preservation',
        'Eco defers heavy jobs while on battery to preserve battery; light work retains the remaining slot.',
      );
      add('eco-battery-preservation', 'Eco profile defers heavy jobs while on battery to preserve the battery.', 1);
    }
    const percent = facts.battery.percent;
    if (percent !== null && facts.battery.present !== false && percent <= thresholds.lowBatteryEnterPercent) {
      maxConcurrency = Math.min(maxConcurrency, 1);
      holdHeavy(
        'low-battery',
        `Battery is at ${percent}% (at or below ${thresholds.lowBatteryEnterPercent}%): new heavy jobs are deferred.`,
      );
      add(
        'low-battery',
        `Battery is at ${percent}% on battery power (at or below ${thresholds.lowBatteryEnterPercent}%); concurrency is capped at 1 and new heavy jobs are deferred.`,
        2,
      );
    }
  }

  if (facts.power.lowPowerMode === true) {
    maxConcurrency = Math.min(maxConcurrency, thresholds.lowPowerModeMaxConcurrency);
    cpuShare = Math.min(cpuShare, thresholds.lowPowerModeCpuShare);
    add(
      'low-power-mode',
      `OS Low Power Mode is reported; concurrency is capped at ${thresholds.lowPowerModeMaxConcurrency} and CPU share at ${thresholds.lowPowerModeCpuShare}.`,
      2,
    );
  }

  if (facts.thermal === 'fair') {
    halve();
    add('thermal-fair', 'Thermal state is fair; heavy parallel work is halved.', 1);
  } else if (facts.thermal === 'serious' || facts.thermal === 'critical') {
    maxConcurrency = 1;
    maxLoadedModels = 0;
    add(
      `thermal-${facts.thermal}`,
      `Thermal state is ${facts.thermal}; concurrency is capped at 1 and idle managed models are eligible for release (the OS thermal controls are never overridden).`,
      facts.thermal === 'critical' ? 3 : 2,
    );
  }

  if (facts.memory.pressure === 'warning') {
    halve();
    add('memory-pressure-warning', 'Memory pressure is warning; heavy parallel work is halved.', 1);
  } else if (facts.memory.pressure === 'critical') {
    maxConcurrency = 1;
    maxLoadedModels = 0;
    add('memory-pressure-critical', 'Memory pressure is critical; concurrency is capped at 1 and idle managed models are eligible for release.', 3);
  }

  const freePercent = facts.memory.freePercent;
  if (freePercent !== null) {
    if (freePercent < thresholds.memoryFreeCriticalPercent) {
      maxConcurrency = Math.min(maxConcurrency, 1);
      maxLoadedModels = 0;
      add(
        'memory-free-critical',
        `Free memory is ${fmtPercent(freePercent)} of total (below ${fmtPercent(thresholds.memoryFreeCriticalPercent)}); concurrency is capped at 1 and idle managed models are eligible for release.`,
        3,
      );
    } else if (freePercent < thresholds.memoryFreeCautionPercent) {
      halve();
      add(
        'memory-free-caution',
        `Free memory is ${fmtPercent(freePercent)} of total (below ${fmtPercent(thresholds.memoryFreeCautionPercent)}); heavy parallel work is halved before exhaustion.`,
        1,
      );
    }
  }

  const cpuCount = facts.cpu.count;
  const load = facts.cpu.loadAverage1m;
  const loadPerCore = cpuCount !== null && load !== null ? load / cpuCount : null;
  if (loadPerCore !== null) {
    if (loadPerCore >= thresholds.cpuLoadPerCoreCritical) {
      maxConcurrency = Math.min(maxConcurrency, 1);
      add(
        'cpu-load-critical',
        `CPU load is ${loadPerCore.toFixed(2)} per core (at or above ${thresholds.cpuLoadPerCoreCritical}); concurrency is capped at 1.`,
        2,
      );
    } else if (loadPerCore >= thresholds.cpuLoadPerCoreCaution) {
      halve();
      add(
        'cpu-load-caution',
        `CPU load is ${loadPerCore.toFixed(2)} per core (at or above ${thresholds.cpuLoadPerCoreCaution}); heavy parallel work is halved.`,
        1,
      );
    }
  }

  const swapPercent = facts.memory.swapUsedPercent;
  if (swapPercent !== null && swapPercent >= thresholds.swapUsedPercentHigh) {
    maxConcurrency = Math.min(maxConcurrency, 1);
    add(
      'swap-used-high',
      `Swap usage is ${fmtPercent(swapPercent)} (at or above ${thresholds.swapUsedPercentHigh}%); concurrency is capped at 1.`,
      2,
    );
  }

  if (budgets.disk.blocked) {
    add(
      'disk-reserve',
      `Free disk space is ${fmtGiB(budgets.disk.freeBytes)}, at or below the configured reserve of ${fmtGiB(budgets.disk.reserveBytes)} (${fmtGiB(budgets.disk.headroomBytes)} headroom); new disk-heavy jobs are stopped at the reserve.`,
      2,
    );
  }

  const memoryCap = budgets.memory.memoryConcurrencyCap;
  if (memoryCap !== null && memoryCap < maxConcurrency) {
    maxConcurrency = memoryCap;
    add(
      'memory-headroom',
      `Memory headroom for new jobs is ${fmtGiB(budgets.memory.availableForNewJobsBytes)} (free ${fmtGiB(budgets.memory.freeBytes)} minus ${fmtGiB(budgets.memory.reserveBytes)} reserved for macOS and the UI, minus ${fmtGiB(budgets.memory.runningGrowthReserveBytes)} running-job growth reserve) and the profile's per-job estimate is ${fmtGiB(budgets.memory.perJobEstimateBytes)}; concurrency is capped at ${memoryCap}.`,
      memoryCap === 0 ? 2 : 1,
    );
  }

  return {
    limits: {
      maxConcurrency: Math.max(0, Math.min(maxConcurrency, HARDWARE_INTELLIGENCE_LIMITS.maxConcurrency)),
      cpuShare,
      maxLoadedModels,
    },
    reasons,
    holdHeavyReasons,
    diskBlocked: budgets.disk.blocked,
    failSafe: false,
  };
}

// --- hysteresis / transition -----------------------------------------------------

const sameLimits = (a, b) => a.maxConcurrency === b.maxConcurrency
  && a.cpuShare === b.cpuShare
  && a.maxLoadedModels === b.maxLoadedModels;

function describeLimits(limits) {
  return `concurrency ${limits.maxConcurrency}, CPU share ${limits.cpuShare}, model budget ${limits.maxLoadedModels}`;
}

function limitsAreThrottled(limits, profile) {
  return limits.maxConcurrency < profile.maxConcurrency
    || limits.cpuShare < profile.cpuShare
    || limits.maxLoadedModels < profile.maxLoadedModels;
}

function resolveTransition({ previous, target, requestedProfile, profile, nowMs, thresholds }) {
  const targetLimits = target.limits;
  const transition = {
    type: 'initial',
    changed: false,
    direction: 'none',
    from: null,
    to: { ...targetLimits },
    messages: [],
  };
  let effectiveLimits;
  let pendingRelax = null;
  let lastThrottleAtMs = null;

  if (!previous) {
    effectiveLimits = { ...targetLimits };
    if (limitsAreThrottled(effectiveLimits, profile)) lastThrottleAtMs = nowMs;
    transition.to = { ...effectiveLimits };
    return { effectiveLimits, pendingRelax, lastThrottleAtMs, transition };
  }

  const prevLimits = { ...previous.limits };
  const prevPending = previous.pendingRelax
    ? { limits: { ...previous.pendingRelax.limits }, sinceMs: previous.pendingRelax.sinceMs }
    : null;
  lastThrottleAtMs = previous.lastThrottleAtMs;

  if (previous.requestedProfile !== requestedProfile) {
    effectiveLimits = { ...targetLimits };
    pendingRelax = null;
    lastThrottleAtMs = limitsAreThrottled(effectiveLimits, profile) ? nowMs : null;
    transition.type = 'profile-change';
    transition.changed = !sameLimits(prevLimits, effectiveLimits);
    transition.direction = transition.changed ? 'mixed' : 'none';
    transition.from = prevLimits;
    transition.to = { ...effectiveLimits };
    transition.messages.push(
      `Profile changed from ${previous.requestedProfile} to ${requestedProfile}; limits are now ${describeLimits(effectiveLimits)}.`,
    );
    return { effectiveLimits, pendingRelax, lastThrottleAtMs, transition };
  }

  const tighter = targetLimits.maxConcurrency < prevLimits.maxConcurrency
    || targetLimits.cpuShare < prevLimits.cpuShare
    || targetLimits.maxLoadedModels < prevLimits.maxLoadedModels;
  const looser = targetLimits.maxConcurrency > prevLimits.maxConcurrency
    || targetLimits.cpuShare > prevLimits.cpuShare
    || targetLimits.maxLoadedModels > prevLimits.maxLoadedModels;

  if (tighter) {
    const next = {
      maxConcurrency: Math.min(prevLimits.maxConcurrency, targetLimits.maxConcurrency),
      cpuShare: Math.min(prevLimits.cpuShare, targetLimits.cpuShare),
      maxLoadedModels: Math.min(prevLimits.maxLoadedModels, targetLimits.maxLoadedModels),
    };
    effectiveLimits = next;
    pendingRelax = null;
    transition.from = prevLimits;
    transition.to = { ...next };
    transition.changed = !sameLimits(prevLimits, next);
    if (transition.changed) {
      lastThrottleAtMs = nowMs;
      transition.type = 'tighten';
      transition.direction = 'tighten';
      transition.messages.push(`Safety reduction applied immediately: ${describeLimits(prevLimits)} -> ${describeLimits(next)}.`);
    } else {
      transition.type = 'none';
    }
    return { effectiveLimits, pendingRelax, lastThrottleAtMs, transition };
  }

  if (!looser) {
    effectiveLimits = prevLimits;
    pendingRelax = null;
    transition.type = 'none';
    transition.from = prevLimits;
    transition.to = { ...prevLimits };
    return { effectiveLimits, pendingRelax, lastThrottleAtMs, transition };
  }

  // target is looser: require a sustained recovery window and a cooldown.
  const sameCandidate = prevPending && sameLimits(prevPending.limits, targetLimits);
  const sinceMs = sameCandidate ? prevPending.sinceMs : nowMs;
  const cooldownUntil = lastThrottleAtMs === null ? -Infinity : lastThrottleAtMs + thresholds.cooldownMs;
  const sustainUntil = sinceMs + thresholds.recoverySustainMs;
  const eligibleAtMs = Math.max(cooldownUntil, sustainUntil);

  if (eligibleAtMs <= nowMs) {
    effectiveLimits = { ...targetLimits };
    pendingRelax = null;
    transition.type = 'recovery';
    transition.changed = true;
    transition.direction = 'relax';
    transition.from = prevLimits;
    transition.to = { ...effectiveLimits };
    transition.messages.push(
      `Sustained recovery: limits relaxed ${describeLimits(prevLimits)} -> ${describeLimits(effectiveLimits)} after ${Math.round((nowMs - sinceMs) / SECOND)}s of consistent headroom.`,
    );
    return { effectiveLimits, pendingRelax, lastThrottleAtMs, transition };
  }

  effectiveLimits = prevLimits;
  pendingRelax = { limits: { ...targetLimits }, sinceMs };
  transition.type = 'pending-recovery';
  transition.from = prevLimits;
  transition.to = { ...prevLimits };
  transition.pendingLimits = { ...targetLimits };
  transition.eligibleAt = iso(eligibleAtMs);
  transition.messages.push(
    `Improvement observed but limits stay at ${describeLimits(prevLimits)} until recovery is sustained (earliest ${iso(eligibleAtMs)}; needs ${thresholds.recoverySustainMs} ms sustained and a ${thresholds.cooldownMs} ms cooldown).`,
  );
  return { effectiveLimits, pendingRelax, lastThrottleAtMs, transition };
}

// --- model release selection ------------------------------------------------------

function modelIsProvenIdle(model, profile) {
  if (model.idle === false) return false;
  if (model.idle === true) return true;
  if (model.idle === null && model.idleMs !== null && model.idleMs >= profile.modelIdleMs) return true;
  return false;
}

function selectModelReleases({
  loadedModels,
  modelBudget,
  modelResidencyStatus,
  failSafe,
  profile,
  thresholds,
  lifecycle,
  nowMs,
}) {
  const result = {
    budget: modelBudget,
    loadedCount: loadedModels.length,
    idleManagedCount: 0,
    releaseIds: [],
    releases: [],
    pendingReleaseIds: [],
    blockedReasons: [],
    budgetUnmet: false,
    remainingExcess: 0,
  };

  if (loadedModels.length > 0) {
    result.idleManagedCount = loadedModels.filter((model) => (
      model.managed === true && modelIsProvenIdle(model, profile) && !model.busy && !model.pinned && model.state === 'loaded'
    )).length;
  }
  result.pendingReleaseIds = loadedModels
    .filter((model) => lifecycle[model.id] && lifecycle[model.id].awaitingUnload === true)
    .map((model) => model.id);

  if (failSafe) {
    result.blockedReasons.push('facts-incomplete');
    return result;
  }
  if (modelResidencyStatus !== 'available') {
    result.blockedReasons.push(modelResidencyStatus === 'unknown' ? 'model-residency-unknown' : 'model-residency-unavailable');
    return result;
  }

  const candidates = loadedModels.filter((model) => {
    if (model.managed !== true) return false; // only Vanthor-managed / owned models
    if (model.busy || model.pinned) return false;
    if (model.state !== 'loaded') return false;
    if (!modelIsProvenIdle(model, profile)) return false;
    const entry = lifecycle[model.id];
    if (entry && entry.awaitingUnload === true) return false; // release already issued; wait for the unload to be observed
    if (entry && entry.lastLoadStartedAtMs !== null && nowMs - entry.lastLoadStartedAtMs < thresholds.modelMinResidencyMs) {
      return false; // minimum residency after an admitted load to prevent load/unload thrash
    }
    return true;
  });

  const excess = loadedModels.length - modelBudget;
  result.budgetUnmet = excess > 0;
  // A release already issued (awaitingUnload) is expected to free a slot; do
  // not over-release from a still-stale snapshot that has not observed it yet.
  const pendingUnloadCount = result.pendingReleaseIds.length;
  result.remainingExcess = Math.max(0, excess - pendingUnloadCount);
  if (result.remainingExcess <= 0) return result;
  const releaseCount = Math.min(candidates.length, result.remainingExcess);

  const activityOf = (model) => {
    if (model.lastUsedAtMs !== null) return model.lastUsedAtMs;
    if (model.idleMs !== null) return nowMs - model.idleMs;
    return nowMs;
  };
  const ordered = [...candidates].sort((a, b) => {
    const delta = activityOf(a) - activityOf(b);
    if (delta !== 0) return delta;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const selected = ordered.slice(0, releaseCount);
  const reasonCode = modelBudget === 0 ? 'model-budget-zero' : 'model-budget-exceeded';
  for (const model of selected) {
    const idleText = isFiniteNumber(model.idleMs) ? `${Math.round(model.idleMs / SECOND)}s` : 'reported idle';
    result.releaseIds.push(model.id);
    result.releases.push({
      id: model.id,
      bytes: model.bytes,
      idleMs: model.idleMs,
      reasonCodes: [reasonCode],
      message: `Idle Vanthor-managed model ${model.id} is eligible for release (loaded ${loadedModels.length} > budget ${modelBudget}; idle ${idleText}).`,
    });
    const entry = lifecycle[model.id] ?? { lastReleaseAtMs: null, lastLoadStartedAtMs: null, awaitingUnload: false, releaseCount: 0 };
    entry.awaitingUnload = true;
    entry.lastReleaseAtMs = nowMs;
    entry.releaseCount += 1;
    lifecycle[model.id] = entry;
  }
  result.remainingExcess = Math.max(0, result.remainingExcess - selected.length);
  return result;
}

// --- admission decisions -----------------------------------------------------------

function decideAdmissions({
  jobs,
  classified,
  limits,
  failSafe,
  holdHeavyReasons,
  diskBlocked,
  disk,
  memory,
  thresholds,
  lifecycle,
  modelResidencyStatus,
  nowMs,
}) {
  const ordered = jobs.map((job, index) => ({ job, c: classified[index] }));
  const active = ordered.filter(({ job }) => job.state === 'active');
  let activeCount = active.length;
  let largeActive = active.some(({ c }) => c.large);
  let remainingMemory = memory.availableForNewJobsBytes;
  const admission = [];
  const admittedModelIds = [];
  const admittedJobIds = [];

  for (const { job, c } of ordered) {
    if (job.state !== 'queued') continue;
    const reasons = [];
    const push = (code, message) => { reasons.push({ code, message }); };

    if (failSafe) {
      push('facts-incomplete', 'Required host facts are unavailable or unknown; new work is held.');
    } else {
      if (limits.maxConcurrency <= 0) {
        push('concurrency-cap', `No worker slots are available: the effective concurrency limit is ${limits.maxConcurrency}.`);
      } else if (activeCount >= limits.maxConcurrency) {
        push('concurrency-cap', `Concurrency limit ${limits.maxConcurrency} is reached with ${activeCount} active job(s).`);
      }
      if (c.large && largeActive) {
        push('serialize-large-job', 'A large engine build or model load is already active; large jobs are serialized to one at a time.');
      }
      if (c.kind === 'model-load' && modelResidencyStatus !== 'available') {
        push('model-residency-unknown', 'Loaded-model residency is unavailable or unknown; model loads are held.');
      }
      if (c.kind === 'model-load' && job.modelId) {
        const entry = lifecycle[job.modelId];
        const sinceReleaseMs = entry ? nowMs - entry.lastReleaseAtMs : null;
        if (entry && entry.lastReleaseAtMs !== null && sinceReleaseMs < thresholds.modelReloadCooldownMs) {
          const remaining = thresholds.modelReloadCooldownMs - sinceReleaseMs;
          push(
            'model-reload-cooldown',
            `Model ${job.modelId} was released ${Math.round(sinceReleaseMs / SECOND)}s ago; reload is deferred for ${Math.ceil(remaining / SECOND)}s to prevent load/unload cycling.`,
          );
        }
      }
      if (c.heavy) {
        for (const hold of holdHeavyReasons) push(hold.code, hold.message);
      }
      if (c.diskHeavy) {
        if (diskBlocked || disk.blocked === true) {
          push('disk-reserve', 'New disk-heavy jobs are stopped because free disk space is at or below the configured reserve.');
        } else if (disk.headroomBytes !== null && c.diskEstimateBytes > disk.headroomBytes) {
          push(
            'insufficient-disk-headroom',
            `Estimated disk need ${fmtGiB(c.diskEstimateBytes)} exceeds the disk headroom above the reserve (${fmtGiB(disk.headroomBytes)}).`,
          );
        }
      }
      if (remainingMemory !== null && c.estimateBytes > remainingMemory) {
        push(
          'insufficient-memory-headroom',
          `Estimated memory ${fmtGiB(c.estimateBytes)} exceeds the remaining memory headroom (${fmtGiB(remainingMemory)}).`,
        );
      }
    }

    let decision = reasons.length === 0 ? 'start' : 'defer';
    let explanation;
    if (decision === 'start') {
      activeCount += 1;
      if (remainingMemory !== null) remainingMemory -= c.estimateBytes;
      if (c.large) largeActive = true;
      admittedJobIds.push(job.id);
      if (c.kind === 'model-load' && job.modelId) admittedModelIds.push(job.modelId);
      explanation = `Start: estimated ${fmtGiB(c.estimateBytes)} fits the remaining memory headroom and the worker slot, serialization and disk rules allow this job.`;
    } else {
      explanation = reasons.map((reason) => reason.message).join(' ');
    }

    admission.push({
      id: job.id,
      kind: c.kind,
      large: c.large,
      heavy: c.heavy,
      diskHeavy: c.diskHeavy,
      estimateBytes: c.estimateBytes,
      estimateSource: c.estimateSource,
      diskEstimateBytes: c.diskEstimateBytes,
      decision,
      reasonCodes: [...new Set(reasons.map((reason) => reason.code))],
      reasons,
      explanation,
    });
  }

  return {
    admission,
    admittedJobIds,
    admittedModelIds,
    activeJobIds: active.map(({ job }) => job.id),
    activeLargeJobIds: active.filter(({ c }) => c.large).map(({ job }) => job.id),
    activeCount: active.length,
    queuedCount: admission.length,
    largeActive,
  };
}

// --- main evaluator -----------------------------------------------------------------

/**
 * Evaluate one Hardware Intelligence decision from an observed host snapshot
 * and optional previous state.
 *
 * options: {
 *   now?: Date | number | ISO string,
 *   profile?: 'eco' | 'balanced' | 'performance' (defaults to previous state, else 'balanced'),
 *   state?: previous report.state (validated),
 *   thresholds?: partial override of HARDWARE_INTELLIGENCE_THRESHOLDS,
 * }
 *
 * Pure: never mutates snapshot/options/state; throws only for invalid options,
 * invalid previous state or an unknown profile. Malformed snapshot metrics are
 * normalised to unknown and handled fail-safe, never thrown.
 */
export function evaluateHardwareIntelligence(snapshot = {}, options = {}) {
  if (!isRecord(snapshot)) fail('hardware-intelligence/invalid-input', 'snapshot must be a plain object');
  if (!isRecord(options)) fail('hardware-intelligence/invalid-input', 'options must be a plain object');

  const nowMs = resolveNow(options);
  const thresholds = resolveThresholds(options);
  const previousState = options.state === undefined || options.state === null ? null : options.state;
  if (previousState !== null) assertHardwareIntelligenceState(previousState);
  const requestedProfile = resolveRequestedProfile(options, previousState);
  const profile = HARDWARE_PROFILES[requestedProfile];

  const hostFacts = normalizeSnapshot(snapshot, thresholds, nowMs);
  const budgets = computeBudgets(hostFacts, profile, thresholds);
  const target = computeTarget({ profile, thresholds, hostFacts, budgets });

  const previous = previousState === null ? null : {
    requestedProfile: previousState.requestedProfile,
    limits: { ...previousState.limits },
    lastThrottleAtMs: previousState.lastThrottleAt ? Date.parse(previousState.lastThrottleAt) : null,
    pendingRelax: previousState.pendingRelax
      ? { limits: { ...previousState.pendingRelax.limits }, sinceMs: Date.parse(previousState.pendingRelax.since) }
      : null,
    reasons: Array.isArray(previousState.reasons)
      ? previousState.reasons.filter((reason) => isRecord(reason) && typeof reason.code === 'string')
        .map((reason) => ({ code: reason.code, message: typeof reason.message === 'string' ? reason.message : '' }))
      : [],
    modelLifecycle: normalizeLifecycle(previousState.modelLifecycle),
  };

  const { effectiveLimits, pendingRelax, lastThrottleAtMs, transition } = resolveTransition({
    previous,
    target,
    requestedProfile,
    profile,
    nowMs,
    thresholds,
  });

  // Lifecycle: clear awaitingUnload once the model is no longer reported loaded.
  const lifecycle = {};
  if (previous) {
    for (const id of Object.keys(previous.modelLifecycle)) lifecycle[id] = { ...previous.modelLifecycle[id] };
  }
  const loadedModelIds = new Set(hostFacts.facts.loadedModels.map((model) => model.id));
  for (const id of Object.keys(lifecycle)) {
    if (lifecycle[id].awaitingUnload === true && !loadedModelIds.has(id)) lifecycle[id].awaitingUnload = false;
  }

  const modelSelection = selectModelReleases({
    loadedModels: hostFacts.facts.loadedModels,
    modelBudget: effectiveLimits.maxLoadedModels,
    modelResidencyStatus: hostFacts.availability.modelResidency,
    failSafe: target.failSafe,
    profile,
    thresholds,
    lifecycle,
    nowMs,
  });

  const admissions = decideAdmissions({
    jobs: hostFacts.facts.jobs,
    classified: budgets.classified,
    limits: effectiveLimits,
    failSafe: target.failSafe,
    holdHeavyReasons: target.holdHeavyReasons,
    diskBlocked: target.diskBlocked,
    disk: budgets.disk,
    memory: budgets.memory,
    thresholds,
    lifecycle,
    modelResidencyStatus: hostFacts.availability.modelResidency,
    nowMs,
  });

  // Record admitted model loads for the minimum-residency release guard.
  for (const modelId of admissions.admittedModelIds) {
    const entry = lifecycle[modelId] ?? { lastReleaseAtMs: null, lastLoadStartedAtMs: null, awaitingUnload: false, releaseCount: 0 };
    entry.lastLoadStartedAtMs = nowMs;
    lifecycle[modelId] = entry;
  }

  // Prune lifecycle entries that can no longer matter for cooldowns.
  const retainMs = Math.max(thresholds.modelReloadCooldownMs, thresholds.modelMinResidencyMs, thresholds.recoverySustainMs);
  for (const id of Object.keys(lifecycle)) {
    if (loadedModelIds.has(id)) continue;
    const entry = lifecycle[id];
    if (entry.awaitingUnload) continue;
    const lastTouched = Math.max(entry.lastReleaseAtMs ?? -Infinity, entry.lastLoadStartedAtMs ?? -Infinity);
    if (lastTouched !== -Infinity && nowMs - lastTouched > retainMs) delete lifecycle[id];
  }

  // --- explanations ---
  const explanations = target.reasons.map((reason) => ({
    code: reason.code,
    kind: 'throttle',
    severity: severityFor(reason.level),
    message: reason.message,
  }));

  if (transition.type === 'recovery') {
    const currentCodes = new Set(target.reasons.map((reason) => reason.code));
    for (const old of (previous ? previous.reasons : [])) {
      if (!currentCodes.has(old.code)) {
        explanations.push({
          code: `${old.code}-relieved`,
          kind: 'recovery',
          severity: 'info',
          message: `Recovered: ${old.message}`,
        });
      }
    }
    explanations.push({
      code: 'limits-relaxed',
      kind: 'recovery',
      severity: 'info',
      message: transition.messages[0],
    });
  } else if (transition.type === 'pending-recovery') {
    explanations.push({
      code: 'recovery-pending',
      kind: 'recovery',
      severity: 'info',
      message: transition.messages[0],
    });
  } else if (transition.type === 'tighten' && transition.messages.length > 0) {
    explanations.push({ code: 'limits-tightened', kind: 'throttle', severity: 'caution', message: transition.messages[0] });
  } else if (transition.type === 'profile-change') {
    explanations.push({ code: 'profile-changed', kind: 'info', severity: 'info', message: transition.messages[0] });
  }

  for (const release of modelSelection.releases) {
    explanations.push({
      code: 'model-release',
      kind: 'model-release',
      severity: 'info',
      message: release.message,
      modelId: release.id,
    });
  }
  if (modelSelection.budgetUnmet && modelSelection.remainingExcess > 0 && modelSelection.blockedReasons.length === 0) {
    explanations.push({
      code: 'model-budget-unmet',
      kind: 'info',
      severity: 'caution',
      message: `Loaded models (${modelSelection.loadedCount}) exceed the budget (${modelSelection.budget}) but no idle Vanthor-managed model can be released; busy, pinned, foreign, unknown or not-yet-idle models are never touched.`,
    });
  }
  for (const blocked of modelSelection.blockedReasons) {
    explanations.push({
      code: `model-release-skipped`,
      kind: 'info',
      severity: 'caution',
      message: `Model release is skipped (${blocked}); no model is unloaded on an incomplete or unavailable snapshot.`,
    });
  }

  // --- reason codes ---
  const reasonCodes = [];
  const addCode = (code) => { if (!reasonCodes.includes(code)) reasonCodes.push(code); };
  for (const reason of target.reasons) addCode(reason.code);
  if (transition.type === 'pending-recovery') addCode('recovery-pending');
  if (transition.type === 'recovery') addCode('recovery-applied');
  for (const decision of admissions.admission) for (const code of decision.reasonCodes) addCode(code);
  if (modelSelection.releaseIds.length > 0) addCode('model-release');
  for (const blocked of modelSelection.blockedReasons) addCode(blocked);

  let maxReasonLevel = 0;
  for (const reason of target.reasons) maxReasonLevel = Math.max(maxReasonLevel, reason.level);
  if (transition.type === 'pending-recovery') maxReasonLevel = Math.max(maxReasonLevel, 1);

  const activeCount = admissions.activeCount;
  const concurrency = {
    max: effectiveLimits.maxConcurrency,
    active: activeCount,
    queued: admissions.queuedCount,
    availableSlots: Math.max(0, effectiveLimits.maxConcurrency - activeCount),
    observedActive: activeCount,
    memoryConcurrencyCap: budgets.memory.memoryConcurrencyCap,
    queuedAdmitted: admissions.admission.filter((entry) => entry.decision === 'start').length,
    queuedDeferred: admissions.admission.filter((entry) => entry.decision === 'defer').length,
  };

  const loadedModels = hostFacts.facts.loadedModels;
  const loadedBytes = loadedModels.reduce((sum, model) => sum + (model.bytes ?? 0), 0);
  const managedModels = loadedModels.filter((model) => model.managed === true);
  const idleManagedModels = loadedModels.filter((model) => (
    model.managed === true && modelIsProvenIdle(model, profile) && !model.busy && !model.pinned && model.state === 'loaded'
  ));

  const state = {
    format: HARDWARE_INTELLIGENCE_STATE_FORMAT,
    version: HARDWARE_INTELLIGENCE_STATE_VERSION,
    requestedProfile,
    evaluatedAt: iso(nowMs),
    limits: { ...effectiveLimits },
    reasonCodes: [...reasonCodes],
    // While a relaxation is pending, keep the reasons that produced the
    // currently effective limits so a later recovery can explain what lifted.
    reasons: (transition.type === 'pending-recovery' && previous ? previous.reasons : target.reasons)
      .map((reason) => ({ code: reason.code, message: reason.message })),
    pressureLevel: PRESSURE_LEVELS[Math.min(3, maxReasonLevel)],
    lastThrottleAt: lastThrottleAtMs === null ? null : iso(lastThrottleAtMs),
    pendingRelax: pendingRelax === null ? null : {
      limits: { ...pendingRelax.limits },
      since: iso(pendingRelax.sinceMs),
    },
    modelLifecycle: serializeLifecycle(lifecycle),
  };

  const report = {
    format: HARDWARE_INTELLIGENCE_REPORT_FORMAT,
    version: HARDWARE_INTELLIGENCE_REPORT_VERSION,
    evaluatedAt: iso(nowMs),
    profile: {
      requested: requestedProfile,
      effective: requestedProfile,
      label: profile.label,
      description: profile.description,
      preset: {
        maxConcurrency: profile.maxConcurrency,
        cpuShare: profile.cpuShare,
        maxLoadedModels: profile.maxLoadedModels,
        modelIdleMs: profile.modelIdleMs,
        defaultJobMemoryBytes: profile.defaultJobMemoryBytes,
        lightOnlyOnBattery: profile.lightOnlyOnBattery,
      },
      autoAdjusted: false,
    },
    policy: HARDWARE_INTELLIGENCE_POLICY,
    thresholds: { ...thresholds },
    availability: { ...hostFacts.availability },
    unavailableMetrics: [...hostFacts.unavailableMetrics],
    unknownMetrics: [...hostFacts.unknownMetrics],
    missingRequiredMetrics: [...hostFacts.missingRequiredMetrics],
    factsComplete: hostFacts.factsComplete,
    failSafe: {
      active: target.failSafe,
      reasonCodes: target.failSafe ? ['facts-incomplete'] : [],
      message: target.failSafe
        ? 'Required host facts are unavailable or unknown; no new job is admitted and no model is released.'
        : 'Required host facts are available.',
    },
    host: {
      identity: hostFacts.facts.host,
      cpu: {
        cores: hostFacts.facts.cpu.count,
        loadAverage1m: hostFacts.facts.cpu.loadAverage1m,
        loadPerCore: hostFacts.facts.cpu.count !== null && hostFacts.facts.cpu.loadAverage1m !== null
          ? hostFacts.facts.cpu.loadAverage1m / hostFacts.facts.cpu.count
          : null,
      },
      gpu: hostFacts.facts.gpu,
      memory: {
        totalBytes: hostFacts.facts.memory.totalBytes,
        freeBytes: hostFacts.facts.memory.freeBytes,
        freePercent: hostFacts.facts.memory.freePercent,
        pressure: hostFacts.facts.memory.pressure,
      },
      swap: {
        usedBytes: hostFacts.facts.memory.swapUsedBytes,
        totalBytes: hostFacts.facts.memory.swapTotalBytes,
        usedPercent: hostFacts.facts.memory.swapUsedPercent,
      },
      thermal: hostFacts.facts.thermal,
      disk: {
        freeBytes: hostFacts.facts.disk.freeBytes,
        totalBytes: hostFacts.facts.disk.totalBytes,
        freePercent: hostFacts.facts.disk.freePercent,
        reserveBytes: budgets.disk.reserveBytes,
        headroomBytes: budgets.disk.headroomBytes,
      },
      power: { ...hostFacts.facts.power },
      battery: { ...hostFacts.facts.battery },
      modelResidency: {
        loaded: loadedModels.length,
        managed: managedModels.length,
        idleManaged: idleManagedModels.length,
        loadedBytes,
        ignoredEntries: hostFacts.facts.ignoredModelEntries,
        models: loadedModels.map((model) => ({
          id: model.id,
          owner: model.owner,
          managed: model.managed,
          bytes: model.bytes,
          idle: model.idle,
          idleMs: model.idleMs,
          busy: model.busy,
          pinned: model.pinned,
          state: model.state,
        })),
      },
      activeBuilds: {
        active: admissions.activeCount,
        queued: admissions.queuedCount,
        activeLarge: admissions.activeLargeJobIds.length,
        activeJobIds: admissions.activeJobIds,
        activeLargeJobIds: admissions.activeLargeJobIds,
        ignoredEntries: hostFacts.facts.ignoredJobEntries,
      },
    },
    limits: {
      maxConcurrency: effectiveLimits.maxConcurrency,
      cpuShare: effectiveLimits.cpuShare,
      maxLoadedModels: effectiveLimits.maxLoadedModels,
      profileMaxConcurrency: profile.maxConcurrency,
      profileCpuShare: profile.cpuShare,
      profileMaxLoadedModels: profile.maxLoadedModels,
    },
    concurrency,
    memory: budgets.memory,
    disk: budgets.disk,
    builds: {
      serializeLargeJobs: true,
      maxLargeJobs: 1,
      admission: admissions.admission,
      admittedJobIds: admissions.admittedJobIds,
      activeJobIds: admissions.activeJobIds,
      activeLargeJobIds: admissions.activeLargeJobIds,
      activeLarge: admissions.activeLargeJobIds.length > 0,
      holdHeavyReasons: target.holdHeavyReasons.map((entry) => ({ ...entry })),
    },
    models: {
      budget: effectiveLimits.maxLoadedModels,
      loadedCount: modelSelection.loadedCount,
      idleManagedCount: modelSelection.idleManagedCount,
      releaseIdleModelIds: modelSelection.releaseIds,
      releases: modelSelection.releases,
      pendingReleaseIds: modelSelection.pendingReleaseIds,
      blockedReasons: modelSelection.blockedReasons,
      budgetUnmet: modelSelection.budgetUnmet,
      remainingExcess: modelSelection.remainingExcess,
    },
    explanations,
    reasonCodes,
    pressureLevel: PRESSURE_LEVELS[Math.min(3, maxReasonLevel)],
    transition,
    state,
  };

  return report;
}

/**
 * Thin effect wrapper: evaluate, then invoke options.releaseIdleModel(modelId,
 * release) once for every id in report.models.releaseIdleModelIds.
 *
 * The returned report.state marks each selected model awaitingUnload, so
 * feeding that state into the next cycle prevents the same release callback
 * from firing again while the model is still reported loaded. The callback is
 * invoked at most once per release event; a still-loaded model is never
 * re-requested until the unload is observed in a later snapshot. Exceptions
 * from the callback propagate to the caller.
 */
export function runHardwareIntelligenceCycle(snapshot = {}, options = {}) {
  if (!isRecord(options)) fail('hardware-intelligence/invalid-input', 'options must be a plain object');
  const releaseIdleModel = options.releaseIdleModel;
  if (releaseIdleModel !== undefined && typeof releaseIdleModel !== 'function') {
    fail('hardware-intelligence/invalid-input', 'releaseIdleModel must be a function');
  }
  const report = evaluateHardwareIntelligence(snapshot, options);
  const releasedModelIds = [];
  if (releaseIdleModel) {
    for (const id of report.models.releaseIdleModelIds) {
      const release = report.models.releases.find((entry) => entry.id === id);
      releaseIdleModel(id, release);
      releasedModelIds.push(id);
    }
  }
  return { report, state: report.state, releasedModelIds };
}

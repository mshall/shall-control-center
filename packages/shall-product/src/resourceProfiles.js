// V6.4 §10 — Resource profiles and Travel Mode decision layer.
//
// Pure, deterministic evaluator for the eight resource profiles:
// Battery Saver, Quiet, Balanced, Performance, Game Development, Night Shift,
// Travel Mode and Custom.
//
// It turns a caller-supplied snapshot of observed host facts (power source,
// battery, thermal state, CPU load, memory pressure, swap, disk, active
// compilation and loaded models) plus the previous durable state into a
// decision: limits for heavy parallel work, whether background indexing is
// postponed, which *idle owned* models may be released, and (for Travel Mode
// only) a time-limited, AC-only, explicitly opted-in keep-awake window.
//
// This module is deliberately pure:
//   - no imports, no I/O, no child processes, no OS calls, no timers;
//   - it never kills or signals any process, never changes sleep settings and
//     never touches security settings or unrelated applications;
//   - missing, malformed or unconfirmed facts always fail safe (heavy work is
//     held at one slot, indexing is postponed, keep-awake is never enabled);
//   - safety reductions apply immediately, while relaxations require a sustained
//     recovery window AND a cooldown so noisy readings cannot make limits flap.
//
// The host runtime owns applying the returned hints. This file only produces a
// JSON-serialisable report and the state to pass into the next evaluation.

export const RESOURCE_PROFILE_REPORT_FORMAT = 'shall-resource-profile-report';
export const RESOURCE_PROFILE_REPORT_VERSION = 1;
export const RESOURCE_PROFILE_STATE_FORMAT = 'shall-resource-profile-state';
export const RESOURCE_PROFILE_STATE_VERSION = 1;

const MINUTE = 60 * 1000;
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

export const RESOURCE_PROFILE_THRESHOLDS = Object.freeze({
  lowBatteryEnterPercent: 20,
  lowBatteryExitPercent: 30,
  onBatteryMaxConcurrency: 2,
  cpuLoadPerCoreCaution: 0.9,
  cpuLoadPerCoreCritical: 1.5,
  swapUsedPercentHigh: 85,
  swapGrowthBytesHigh: 512 * MIB,
  minDiskFreeBytes: 10 * GIB,
  minDiskFreePercent: 10,
  cooldownMs: 60 * 1000,
  relaxSustainMs: 120 * 1000,
  futureSkewMs: 120 * 1000,
});

export const RESOURCE_PROFILE_LIMITS = Object.freeze({
  minKeepAwakeMinutes: 1,
  defaultKeepAwakeMinutes: 60,
  maxKeepAwakeMinutes: 240,
  maxConcurrency: 16,
  maxLoadedModels: 16,
  maxModelIdleMs: 24 * 60 * MINUTE,
});

export const RESOURCE_PROFILE_CUSTOM_DEFAULTS = Object.freeze({
  maxConcurrency: 2,
  cpuShare: 0.5,
  indexing: 'normal',
  maxLoadedModels: 2,
  modelIdleMs: 60 * MINUTE,
});

const uiHints = (reduceMotion, deferNonUrgentNotifications, suggestWarmDisplay) => Object.freeze({
  reduceMotion,
  deferNonUrgentNotifications,
  suggestWarmDisplay,
});

// Profile presets. maxConcurrency is an upper bound only: safety caps from the
// observed facts are applied on top of it. maxLoadedModels is the total warm
// model budget; only idle models owned by Vanthor may be released to respect it.
// modelIdleMs is how long an owned model must have been idle before release.
export const RESOURCE_PROFILES = Object.freeze({
  battery_saver: Object.freeze({
    id: 'battery_saver',
    label: 'Battery Saver',
    maxConcurrency: 1,
    cpuShare: 0.25,
    maxLoadedModels: 0,
    indexing: 'deferred',
    modelIdleMs: 10 * MINUTE,
    uiHints: uiHints(true, true, false),
  }),
  quiet: Object.freeze({
    id: 'quiet',
    label: 'Quiet',
    maxConcurrency: 1,
    cpuShare: 0.25,
    maxLoadedModels: 1,
    indexing: 'deferred',
    modelIdleMs: 30 * MINUTE,
    uiHints: uiHints(true, true, false),
  }),
  balanced: Object.freeze({
    id: 'balanced',
    label: 'Balanced',
    maxConcurrency: 2,
    cpuShare: 0.5,
    maxLoadedModels: 2,
    indexing: 'normal',
    modelIdleMs: 60 * MINUTE,
    uiHints: uiHints(false, false, false),
  }),
  performance: Object.freeze({
    id: 'performance',
    label: 'Performance',
    maxConcurrency: 4,
    cpuShare: 0.75,
    maxLoadedModels: 4,
    indexing: 'normal',
    modelIdleMs: 120 * MINUTE,
    uiHints: uiHints(false, false, false),
  }),
  game_development: Object.freeze({
    id: 'game_development',
    label: 'Game Development',
    maxConcurrency: 3,
    cpuShare: 0.65,
    maxLoadedModels: 3,
    indexing: 'deferred',
    modelIdleMs: 60 * MINUTE,
    uiHints: uiHints(false, false, false),
  }),
  night_shift: Object.freeze({
    id: 'night_shift',
    label: 'Night Shift',
    maxConcurrency: 1,
    cpuShare: 0.3,
    maxLoadedModels: 1,
    indexing: 'deferred',
    modelIdleMs: 30 * MINUTE,
    uiHints: uiHints(true, true, true),
  }),
  travel_mode: Object.freeze({
    id: 'travel_mode',
    label: 'Travel Mode',
    maxConcurrency: 1,
    cpuShare: 0.35,
    maxLoadedModels: 2,
    indexing: 'deferred',
    modelIdleMs: 60 * MINUTE,
    uiHints: uiHints(false, false, false),
  }),
  custom: Object.freeze({
    id: 'custom',
    label: 'Custom',
    maxConcurrency: RESOURCE_PROFILE_CUSTOM_DEFAULTS.maxConcurrency,
    cpuShare: RESOURCE_PROFILE_CUSTOM_DEFAULTS.cpuShare,
    maxLoadedModels: RESOURCE_PROFILE_CUSTOM_DEFAULTS.maxLoadedModels,
    indexing: RESOURCE_PROFILE_CUSTOM_DEFAULTS.indexing,
    modelIdleMs: RESOURCE_PROFILE_CUSTOM_DEFAULTS.modelIdleMs,
    uiHints: uiHints(false, false, false),
  }),
});

export const RESOURCE_PROFILE_IDS = Object.freeze(Object.keys(RESOURCE_PROFILES));

export const RESOURCE_PROFILE_LABELS = Object.freeze(Object.fromEntries(
  RESOURCE_PROFILE_IDS.map((id) => [id, RESOURCE_PROFILES[id].label]),
));

// The guarantees the evaluator makes. Tests and UI may surface these; the
// integrator must not weaken them.
export const RESOURCE_PROFILE_POLICY = Object.freeze({
  neverKillsProcesses: true,
  neverKillsUnrelatedApps: true,
  neverDisablesSystemSleep: true,
  neverChangesSecuritySettings: true,
  neverMutatesSystemSettings: true,
  onlyReleasesIdleOwnedModels: true,
  reductionsApplyImmediately: true,
  relaxationsRequireCooldownAndSustainedRecovery: true,
  keepAwakeRequiresExplicitOptInAndConfirmedAc: true,
  keepAwakeIsTimeLimitedAndReversible: true,
  missingFactsFailSafe: true,
  note: 'This evaluator returns advisory limits only. It never terminates or signals a process, never touches unrelated apps, never disables sleep, never changes security, firewall or permission settings, and never releases a model that is not owned by Vanthor and proven idle. Keep-awake is available only in Travel Mode after an explicit opt-in, only while AC is confirmed, for a bounded window, and is released (restoring prior sleep behaviour) on stop, expiry, AC loss, profile change or error.',
});

const REQUIRED_FACTS = Object.freeze(['power', 'battery', 'thermal', 'cpu', 'memory', 'swap', 'disk']);
const THERMAL_STATES = new Set(['nominal', 'fair', 'serious', 'critical']);
const MEMORY_PRESSURE_STATES = new Set(['normal', 'warning', 'critical']);
const PRESSURE_LEVELS = Object.freeze(['nominal', 'caution', 'constrained', 'critical']);
const COMPILATION_OWNERS = new Set(['shall', 'other', 'unknown']);
const PROFILE_ID_SET = new Set(RESOURCE_PROFILE_IDS);
const THRESHOLD_KEYS = Object.freeze(Object.keys(RESOURCE_PROFILE_THRESHOLDS));
const CUSTOM_POLICY_KEYS = Object.freeze(['maxConcurrency', 'cpuShare', 'indexing', 'maxLoadedModels', 'modelIdleMs']);
const RESTORE_ON = Object.freeze(['manual-stop', 'expiry', 'ac-power-lost', 'profile-change', 'error']);

export class ResourceProfileError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ResourceProfileError';
    this.code = code;
  }
}

const fail = (code, message) => { throw new ResourceProfileError(code, message); };

// --- small pure helpers -----------------------------------------------------

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const nonNegativeFinite = (value) => isFiniteNumber(value) && value >= 0;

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

function cloneLimits(limits) {
  return {
    maxConcurrency: limits.maxConcurrency,
    cpuShare: limits.cpuShare,
    maxLoadedModels: limits.maxLoadedModels,
    postponeIndexing: limits.postponeIndexing,
  };
}

function sameLimits(a, b) {
  return a.maxConcurrency === b.maxConcurrency
    && a.cpuShare === b.cpuShare
    && a.maxLoadedModels === b.maxLoadedModels
    && a.postponeIndexing === b.postponeIndexing;
}

function tightenLimits(current, target) {
  return {
    maxConcurrency: Math.min(current.maxConcurrency, target.maxConcurrency),
    cpuShare: Math.min(current.cpuShare, target.cpuShare),
    maxLoadedModels: Math.min(current.maxLoadedModels, target.maxLoadedModels),
    postponeIndexing: current.postponeIndexing || target.postponeIndexing,
  };
}

function samePending(pending, target) {
  return pending.effectiveProfile === target.effectiveProfile && sameLimits(pending.limits, target.limits);
}

// 'tighten' when next is never more permissive than prev and differs somewhere;
// 'relax' the other way round; 'mixed' is possible only on an explicit change.
function directionOf(prevLimits, nextLimits) {
  if (sameLimits(prevLimits, nextLimits)) return 'none';
  const nextAtMost = nextLimits.maxConcurrency <= prevLimits.maxConcurrency
    && nextLimits.cpuShare <= prevLimits.cpuShare
    && nextLimits.maxLoadedModels <= prevLimits.maxLoadedModels
    && (nextLimits.postponeIndexing !== false || prevLimits.postponeIndexing === false);
  const prevAtMost = prevLimits.maxConcurrency <= nextLimits.maxConcurrency
    && prevLimits.cpuShare <= nextLimits.cpuShare
    && prevLimits.maxLoadedModels <= nextLimits.maxLoadedModels
    && (prevLimits.postponeIndexing !== false || nextLimits.postponeIndexing === false);
  if (nextAtMost) return 'tighten';
  if (prevAtMost) return 'relax';
  return 'mixed';
}

// --- option resolution -------------------------------------------------------

function resolveNow(options) {
  if (options.now === undefined) return Date.now();
  const ms = toMs(options.now);
  if (!Number.isFinite(ms)) fail('resource-profile/invalid-input', 'now must be a Date, epoch milliseconds, or ISO timestamp');
  return ms;
}

function resolveThresholds(options) {
  const out = { ...RESOURCE_PROFILE_THRESHOLDS };
  if (options.thresholds === undefined) return out;
  const input = options.thresholds;
  if (!isRecord(input)) fail('resource-profile/invalid-thresholds', 'thresholds must be a plain object');
  for (const key of Object.keys(input)) {
    if (!THRESHOLD_KEYS.includes(key)) fail('resource-profile/invalid-thresholds', `unknown threshold: ${key}`);
  }
  const percent = (key) => {
    const value = input[key];
    if (value === undefined) return;
    if (!isFiniteNumber(value) || value < 0 || value > 100) {
      fail('resource-profile/invalid-thresholds', `${key} must be a number between 0 and 100`);
    }
    out[key] = value;
  };
  const nonNegative = (key, integer = false) => {
    const value = input[key];
    if (value === undefined) return;
    if (!nonNegativeFinite(value) || (integer && !Number.isInteger(value))) {
      fail('resource-profile/invalid-thresholds', `${key} must be a ${integer ? 'non-negative integer' : 'non-negative number'}`);
    }
    out[key] = value;
  };
  percent('lowBatteryEnterPercent');
  percent('lowBatteryExitPercent');
  if (input.onBatteryMaxConcurrency !== undefined) {
    const value = input.onBatteryMaxConcurrency;
    if (!Number.isInteger(value) || value < 1 || value > RESOURCE_PROFILE_LIMITS.maxConcurrency) {
      fail('resource-profile/invalid-thresholds',
        `onBatteryMaxConcurrency must be an integer between 1 and ${RESOURCE_PROFILE_LIMITS.maxConcurrency}`);
    }
    out.onBatteryMaxConcurrency = value;
  }
  if (input.cpuLoadPerCoreCaution !== undefined) {
    const value = input.cpuLoadPerCoreCaution;
    if (!isFiniteNumber(value) || value <= 0) fail('resource-profile/invalid-thresholds', 'cpuLoadPerCoreCaution must be a positive number');
    out.cpuLoadPerCoreCaution = value;
  }
  if (input.cpuLoadPerCoreCritical !== undefined) {
    const value = input.cpuLoadPerCoreCritical;
    if (!isFiniteNumber(value) || value <= 0) fail('resource-profile/invalid-thresholds', 'cpuLoadPerCoreCritical must be a positive number');
    out.cpuLoadPerCoreCritical = value;
  }
  percent('swapUsedPercentHigh');
  nonNegative('swapGrowthBytesHigh');
  nonNegative('minDiskFreeBytes');
  percent('minDiskFreePercent');
  nonNegative('cooldownMs', true);
  nonNegative('relaxSustainMs', true);
  nonNegative('futureSkewMs', true);
  if (out.lowBatteryExitPercent < out.lowBatteryEnterPercent) {
    fail('resource-profile/invalid-thresholds', 'lowBatteryExitPercent must be greater than or equal to lowBatteryEnterPercent');
  }
  if (out.cpuLoadPerCoreCritical < out.cpuLoadPerCoreCaution) {
    fail('resource-profile/invalid-thresholds', 'cpuLoadPerCoreCritical must be greater than or equal to cpuLoadPerCoreCaution');
  }
  return out;
}

function normalizeProfileId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (PROFILE_ID_SET.has(trimmed)) return trimmed;
  const snake = trimmed.toLowerCase().replace(/[\s-]+/g, '_');
  if (PROFILE_ID_SET.has(snake)) return snake;
  const compact = snake.replace(/_/g, '');
  for (const id of RESOURCE_PROFILE_IDS) {
    if (id.replace(/_/g, '') === compact) return id;
  }
  return null;
}

function validateCustomPolicyValues(raw, thrower) {
  const out = { ...RESOURCE_PROFILE_CUSTOM_DEFAULTS };
  if (raw === undefined || raw === null) return out;
  if (!isRecord(raw)) thrower('customPolicy must be a plain object');
  for (const key of Object.keys(raw)) {
    if (!CUSTOM_POLICY_KEYS.includes(key)) thrower(`unknown customPolicy key: ${key}`);
  }
  if (raw.maxConcurrency !== undefined) {
    if (!Number.isInteger(raw.maxConcurrency) || raw.maxConcurrency < 1 || raw.maxConcurrency > RESOURCE_PROFILE_LIMITS.maxConcurrency) {
      thrower(`customPolicy.maxConcurrency must be an integer between 1 and ${RESOURCE_PROFILE_LIMITS.maxConcurrency}`);
    }
    out.maxConcurrency = raw.maxConcurrency;
  }
  if (raw.cpuShare !== undefined) {
    if (!isFiniteNumber(raw.cpuShare) || raw.cpuShare <= 0 || raw.cpuShare > 1) {
      thrower('customPolicy.cpuShare must be a number in (0, 1]');
    }
    out.cpuShare = raw.cpuShare;
  }
  if (raw.indexing !== undefined) {
    if (raw.indexing !== 'normal' && raw.indexing !== 'deferred') {
      thrower('customPolicy.indexing must be "normal" or "deferred"');
    }
    out.indexing = raw.indexing;
  }
  if (raw.maxLoadedModels !== undefined) {
    if (!Number.isInteger(raw.maxLoadedModels) || raw.maxLoadedModels < 0 || raw.maxLoadedModels > RESOURCE_PROFILE_LIMITS.maxLoadedModels) {
      thrower(`customPolicy.maxLoadedModels must be an integer between 0 and ${RESOURCE_PROFILE_LIMITS.maxLoadedModels}`);
    }
    out.maxLoadedModels = raw.maxLoadedModels;
  }
  if (raw.modelIdleMs !== undefined) {
    if (!Number.isInteger(raw.modelIdleMs) || raw.modelIdleMs < 0 || raw.modelIdleMs > RESOURCE_PROFILE_LIMITS.maxModelIdleMs) {
      thrower(`customPolicy.modelIdleMs must be an integer between 0 and ${RESOURCE_PROFILE_LIMITS.maxModelIdleMs}`);
    }
    out.modelIdleMs = raw.modelIdleMs;
  }
  return out;
}

function resolveCustomPolicy(options, previous) {
  if (options.customPolicy !== undefined) {
    return validateCustomPolicyValues(
      options.customPolicy,
      (message) => fail('resource-profile/invalid-custom-policy', message),
    );
  }
  if (previous) return { ...previous.customPolicy };
  return { ...RESOURCE_PROFILE_CUSTOM_DEFAULTS };
}

function resolveKeepAwakeOption(raw) {
  if (raw === undefined) return { action: 'none', minutes: null };
  if (raw === true) return { action: 'start', minutes: null };
  if (raw === false) return { action: 'stop', minutes: null };
  if (!isRecord(raw)) fail('resource-profile/invalid-input', 'keepAwake must be true, false, or { enabled: true, minutes }');
  if (raw.enabled === false) return { action: 'stop', minutes: null };
  if (raw.enabled !== true && raw.optIn !== true) {
    fail('resource-profile/invalid-input', 'keepAwake requires an explicit opt-in: true or { enabled: true, minutes }');
  }
  let minutes = null;
  if (raw.minutes !== undefined) {
    if (!Number.isInteger(raw.minutes)
      || raw.minutes < RESOURCE_PROFILE_LIMITS.minKeepAwakeMinutes
      || raw.minutes > RESOURCE_PROFILE_LIMITS.maxKeepAwakeMinutes) {
      fail('resource-profile/invalid-input',
        `keepAwake.minutes must be an integer between ${RESOURCE_PROFILE_LIMITS.minKeepAwakeMinutes} and ${RESOURCE_PROFILE_LIMITS.maxKeepAwakeMinutes}`);
    }
    minutes = raw.minutes;
  }
  return { action: 'start', minutes };
}

function policyForProfile(profileId, customPolicy) {
  if (profileId === 'custom') {
    return {
      maxConcurrency: customPolicy.maxConcurrency,
      cpuShare: customPolicy.cpuShare,
      maxLoadedModels: customPolicy.maxLoadedModels,
      indexing: customPolicy.indexing,
      modelIdleMs: customPolicy.modelIdleMs,
      uiHints: RESOURCE_PROFILES.custom.uiHints,
    };
  }
  return RESOURCE_PROFILES[profileId];
}

// --- state validation -------------------------------------------------------

function checkLimitValues(value, bad, label) {
  if (!isRecord(value)) bad(`${label} must be an object`);
  const { maxConcurrency, cpuShare, maxLoadedModels, postponeIndexing } = value;
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > RESOURCE_PROFILE_LIMITS.maxConcurrency) {
    bad(`${label}.maxConcurrency must be an integer between 1 and ${RESOURCE_PROFILE_LIMITS.maxConcurrency}`);
  }
  if (!isFiniteNumber(cpuShare) || cpuShare <= 0 || cpuShare > 1) bad(`${label}.cpuShare must be a number in (0, 1]`);
  if (!Number.isInteger(maxLoadedModels) || maxLoadedModels < 0 || maxLoadedModels > RESOURCE_PROFILE_LIMITS.maxLoadedModels) {
    bad(`${label}.maxLoadedModels must be an integer between 0 and ${RESOURCE_PROFILE_LIMITS.maxLoadedModels}`);
  }
  if (typeof postponeIndexing !== 'boolean') bad(`${label}.postponeIndexing must be a boolean`);
}

const isoString = (value) => typeof value === 'string' && Number.isFinite(toMs(value));

/**
 * Validate a durable resource-profile state. Returns the same object (never
 * mutates it); throws ResourceProfileError('resource-profile/invalid-state').
 */
export function assertResourceProfileState(state) {
  const bad = (detail) => fail('resource-profile/invalid-state', `not a valid resource profile state: ${detail}`);
  if (!isRecord(state)) bad('state must be a plain object');
  if (state.format !== RESOURCE_PROFILE_STATE_FORMAT) bad('format');
  if (state.version !== RESOURCE_PROFILE_STATE_VERSION) bad('version');
  if (!PROFILE_ID_SET.has(state.requestedProfile)) bad('requestedProfile');
  if (!PROFILE_ID_SET.has(state.effectiveProfile)) bad('effectiveProfile');
  if (typeof state.batterySaver !== 'boolean') bad('batterySaver');
  checkLimitValues(state.limits, bad, 'limits');
  if (!isRecord(state.customPolicy)) bad('customPolicy');
  validateCustomPolicyValues(state.customPolicy, bad);
  if (!isoString(state.changedAt)) bad('changedAt');
  if (!isoString(state.cooldownUntil)) bad('cooldownUntil');
  if (!isoString(state.updatedAt)) bad('updatedAt');
  if (!Object.prototype.hasOwnProperty.call(state, 'pending')) bad('pending');
  if (state.pending !== null) {
    if (!isRecord(state.pending)) bad('pending');
    if (!isoString(state.pending.since)) bad('pending.since');
    if (!PROFILE_ID_SET.has(state.pending.effectiveProfile)) bad('pending.effectiveProfile');
    checkLimitValues(state.pending.limits, bad, 'pending.limits');
  }
  if (!Object.prototype.hasOwnProperty.call(state, 'keepAwake')) bad('keepAwake');
  if (state.keepAwake !== null) {
    const k = state.keepAwake;
    if (!isRecord(k)) bad('keepAwake');
    if (!isoString(k.startedAt)) bad('keepAwake.startedAt');
    if (!isoString(k.expiresAt)) bad('keepAwake.expiresAt');
    if (!Number.isInteger(k.durationMinutes)
      || k.durationMinutes < RESOURCE_PROFILE_LIMITS.minKeepAwakeMinutes
      || k.durationMinutes > RESOURCE_PROFILE_LIMITS.maxKeepAwakeMinutes) {
      bad('keepAwake.durationMinutes');
    }
  }
  return state;
}

/** Parse a persisted state JSON string; throws resource-profile/invalid-state. */
export function parseResourceProfileState(text) {
  if (typeof text !== 'string') fail('resource-profile/invalid-state', 'state JSON must be a string');
  let parsed;
  try { parsed = JSON.parse(text); } catch { fail('resource-profile/invalid-state', 'state JSON is not valid JSON'); }
  return assertResourceProfileState(parsed);
}

// --- fact normalization ------------------------------------------------------

function normalizeLoadedModels(raw, nowMs, thresholds) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!id || seen.has(id)) continue;
    seen.add(id);
    let lastUsedMs = null;
    if (item.lastUsedAt !== undefined && item.lastUsedAt !== null) {
      const ms = toMs(item.lastUsedAt);
      if (Number.isFinite(ms) && ms - nowMs <= thresholds.futureSkewMs) lastUsedMs = ms;
    }
    let idleMs = null;
    if (isFiniteNumber(item.idleMs) && item.idleMs >= 0) idleMs = item.idleMs;
    else if (lastUsedMs !== null) idleMs = Math.max(0, nowMs - lastUsedMs);
    out.push({
      id,
      owner: item.owner === 'shall' ? 'shall' : item.owner === 'other' ? 'other' : 'unknown',
      pinned: item.pinned === true,
      busy: item.busy === true,
      idle: typeof item.idle === 'boolean' ? item.idle : null,
      idleMs,
      lastUsedAt: lastUsedMs === null ? null : iso(lastUsedMs),
      bytes: isFiniteNumber(item.bytes) && item.bytes >= 0 ? item.bytes : null,
    });
  }
  out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return out;
}

function normalizeFacts(snapshot, thresholds, nowMs) {
  const missing = [];
  const invalid = [];
  const markMissing = (fact) => { if (!missing.includes(fact)) missing.push(fact); };
  const markInvalid = (fact) => {
    if (!invalid.includes(fact)) invalid.push(fact);
    markMissing(fact);
  };

  // power
  let onAc = null;
  let lowPowerMode = null;
  if (isRecord(snapshot.power)) {
    const p = snapshot.power;
    if (typeof p.onAc === 'boolean') onAc = p.onAc;
    else if (p.onAc !== undefined && p.onAc !== null) markInvalid('power');
    if (onAc === null && typeof p.source === 'string') {
      if (p.source === 'ac' || p.source === 'ups' || p.source === 'mains') onAc = true;
      else if (p.source === 'battery') onAc = false;
      else if (p.source !== 'unknown') markInvalid('power');
    }
    if (typeof p.lowPowerMode === 'boolean') lowPowerMode = p.lowPowerMode;
    else if (p.lowPowerMode !== undefined && p.lowPowerMode !== null) markInvalid('power');
  }
  if (onAc === null) markMissing('power');

  // battery
  let batteryPresent = null;
  let batteryPercent = null;
  let batteryCharging = null;
  if (isRecord(snapshot.battery)) {
    const b = snapshot.battery;
    if (typeof b.present === 'boolean') batteryPresent = b.present;
    else if (b.present !== undefined && b.present !== null) markInvalid('battery');
    if (isFiniteNumber(b.percent) && b.percent >= 0 && b.percent <= 100) batteryPercent = b.percent;
    else if (b.percent !== undefined && b.percent !== null) markInvalid('battery');
    if (typeof b.charging === 'boolean') batteryCharging = b.charging;
    else if (b.charging !== undefined && b.charging !== null) markInvalid('battery');
    if (batteryPresent === null) batteryPresent = batteryPercent !== null ? true : null;
    if (batteryPresent === false) batteryPercent = null;
  }
  if (!(batteryPresent === false || batteryPercent !== null)) markMissing('battery');

  // thermal
  let thermal = null;
  {
    const raw = snapshot.thermal;
    let state = null;
    let seen = false;
    if (typeof raw === 'string') { seen = true; state = raw; }
    else if (isRecord(raw)) { seen = true; state = raw.state; }
    if (typeof state === 'string' && THERMAL_STATES.has(state)) thermal = state;
    else if (seen && state !== undefined && state !== null && state !== 'unknown') markInvalid('thermal');
  }
  if (thermal === null) markMissing('thermal');

  // memory pressure
  let memoryPressure = null;
  {
    let seen = false;
    let candidate = null;
    const raw = snapshot.memory;
    if (isRecord(raw)) { seen = true; candidate = raw.pressure !== undefined ? raw.pressure : raw.level; }
    else if (typeof raw === 'string') { seen = true; candidate = raw; }
    else if (raw !== undefined && raw !== null) { seen = true; candidate = raw; }
    if (candidate === undefined || candidate === null) {
      const fallback = snapshot.memoryPressure;
      if (isRecord(fallback)) { seen = true; candidate = fallback.level !== undefined ? fallback.level : fallback.pressure; }
      else if (typeof fallback === 'string') { seen = true; candidate = fallback; }
      else if (fallback !== undefined && fallback !== null) { seen = true; candidate = fallback; }
    }
    if (isRecord(candidate)) candidate = candidate.level !== undefined ? candidate.level : candidate.pressure;
    if (typeof candidate === 'string' && MEMORY_PRESSURE_STATES.has(candidate)) memoryPressure = candidate;
    else if (seen && candidate !== undefined && candidate !== null && candidate !== 'unknown') markInvalid('memory');
  }
  if (memoryPressure === null) markMissing('memory');

  // cpu
  let cpuCount = null;
  let loadAverage1m = null;
  {
    const cpuRaw = isRecord(snapshot.cpu) ? snapshot.cpu : null;
    const countRaw = cpuRaw && cpuRaw.count !== undefined ? cpuRaw.count : snapshot.cpuCount;
    const loadRaw = cpuRaw && cpuRaw.loadAverage1m !== undefined ? cpuRaw.loadAverage1m : snapshot.loadAverage1m;
    if (countRaw !== undefined && countRaw !== null) {
      if (Number.isInteger(countRaw) && countRaw > 0) cpuCount = countRaw;
      else markInvalid('cpu');
    }
    if (loadRaw !== undefined && loadRaw !== null) {
      if (isFiniteNumber(loadRaw) && loadRaw >= 0) loadAverage1m = loadRaw;
      else markInvalid('cpu');
    }
  }
  if (cpuCount === null || loadAverage1m === null) markMissing('cpu');

  // swap
  let swapUsed = null;
  let swapTotal = null;
  let swapGrowth = null;
  {
    const swapRaw = isRecord(snapshot.swap) ? snapshot.swap : null;
    const usedRaw = swapRaw && swapRaw.usedBytes !== undefined ? swapRaw.usedBytes : snapshot.swapUsedBytes;
    const totalRaw = swapRaw && swapRaw.totalBytes !== undefined ? swapRaw.totalBytes : snapshot.swapTotalBytes;
    const growthRaw = swapRaw && swapRaw.growthBytes !== undefined ? swapRaw.growthBytes : snapshot.swapGrowthBytes;
    if (usedRaw !== undefined && usedRaw !== null) {
      if (nonNegativeFinite(usedRaw)) swapUsed = usedRaw;
      else markInvalid('swap');
    }
    if (totalRaw !== undefined && totalRaw !== null) {
      if (nonNegativeFinite(totalRaw)) swapTotal = totalRaw;
      else markInvalid('swap');
    }
    if (growthRaw !== undefined && growthRaw !== null) {
      if (isFiniteNumber(growthRaw)) swapGrowth = growthRaw;
      else markInvalid('swap');
    }
    if (swapUsed !== null && swapTotal !== null && swapTotal === 0 && swapUsed > 0) markInvalid('swap');
  }
  let swapUsedPercent = null;
  if (swapUsed !== null && swapTotal !== null && !(swapTotal === 0 && swapUsed > 0)) {
    swapUsedPercent = swapTotal === 0 ? 0 : Math.min(100, (swapUsed / swapTotal) * 100);
  }
  if (swapUsed === null || swapTotal === null) markMissing('swap');

  // disk
  let diskFree = null;
  let diskTotal = null;
  {
    const diskRaw = isRecord(snapshot.disk) ? snapshot.disk : null;
    const freeRaw = diskRaw && diskRaw.freeBytes !== undefined ? diskRaw.freeBytes : snapshot.diskFreeBytes;
    const totalRaw = diskRaw && diskRaw.totalBytes !== undefined ? diskRaw.totalBytes : snapshot.diskTotalBytes;
    if (freeRaw !== undefined && freeRaw !== null) {
      if (nonNegativeFinite(freeRaw)) diskFree = freeRaw;
      else markInvalid('disk');
    }
    if (totalRaw !== undefined && totalRaw !== null) {
      if (nonNegativeFinite(totalRaw) && totalRaw > 0) diskTotal = totalRaw;
      else markInvalid('disk');
    }
  }
  let diskFreePercent = null;
  if (diskFree !== null && diskTotal !== null) {
    diskFreePercent = Math.min(100, Math.max(0, (diskFree / diskTotal) * 100));
  }
  if (diskFree === null || diskTotal === null) markMissing('disk');

  // compilation (optional)
  let compilationActive = false;
  let compilationOwner = null;
  let compilationQueued = null;
  {
    const raw = snapshot.compilation;
    if (raw === true) compilationActive = true;
    else if (isRecord(raw)) {
      compilationActive = raw.active === true;
      if (typeof raw.owner === 'string' && COMPILATION_OWNERS.has(raw.owner)) compilationOwner = raw.owner;
      if (Number.isInteger(raw.queued) && raw.queued >= 0) compilationQueued = raw.queued;
    }
  }

  const loadedModels = normalizeLoadedModels(snapshot.loadedModels, nowMs, thresholds);
  const orderedMissing = REQUIRED_FACTS.filter((fact) => missing.includes(fact));
  const orderedInvalid = REQUIRED_FACTS.filter((fact) => invalid.includes(fact));

  return {
    facts: {
      power: { onAc, lowPowerMode },
      battery: { present: batteryPresent, percent: batteryPercent, charging: batteryCharging },
      thermal,
      cpu: { count: cpuCount, loadAverage1m },
      memory: { pressure: memoryPressure },
      swap: { usedBytes: swapUsed, totalBytes: swapTotal, usedPercent: swapUsedPercent, growthBytes: swapGrowth },
      disk: { freeBytes: diskFree, totalBytes: diskTotal, freePercent: diskFreePercent },
      compilation: { active: compilationActive, queued: compilationQueued, owner: compilationOwner },
      loadedModels,
    },
    missingFacts: orderedMissing,
    invalidFacts: orderedInvalid,
  };
}

// --- target evaluation -------------------------------------------------------

function computeTarget(requestedProfile, customPolicy, facts, missingFacts, thresholds, previousBatterySaver) {
  const reasons = [];
  const add = (code, message) => reasons.push({ code, message });

  const onAc = facts.power.onAc;
  const lowPowerMode = facts.power.lowPowerMode === true;
  const batteryPercent = facts.battery.percent;
  const batteryLow = batteryPercent !== null && facts.battery.present !== false
    && batteryPercent <= thresholds.lowBatteryEnterPercent;
  const batteryRecovered = onAc === true
    || facts.battery.present === false
    || (batteryPercent !== null && batteryPercent >= thresholds.lowBatteryExitPercent);
  const saverDesired = lowPowerMode || (onAc !== true && batteryLow);
  const saverRecovery = !lowPowerMode && batteryRecovered;

  let effectiveProfile = requestedProfile;
  if (requestedProfile !== 'battery_saver') {
    if (previousBatterySaver === true) {
      effectiveProfile = saverDesired ? 'battery_saver' : (saverRecovery ? requestedProfile : 'battery_saver');
    } else if (saverDesired) {
      effectiveProfile = 'battery_saver';
    }
  }

  if (effectiveProfile === 'battery_saver' && requestedProfile !== 'battery_saver') {
    if (lowPowerMode) {
      add('low-power-mode', 'OS Low Power Mode is reported; the Battery Saver profile is selected automatically.');
    } else if (saverDesired) {
      add('low-battery', `Battery is at ${Math.round(batteryPercent)}% on non-AC power (at or below ${thresholds.lowBatteryEnterPercent}%); the Battery Saver profile is selected automatically.`);
    } else {
      add('battery-saver-hysteresis', 'Battery Saver remains in effect until the battery recovers to the exit threshold (or AC is confirmed) and the recovery is sustained.');
    }
  }

  const policy = policyForProfile(effectiveProfile, customPolicy);
  let maxConcurrency = policy.maxConcurrency;
  let cpuShare = policy.cpuShare;
  let maxLoadedModels = policy.maxLoadedModels;
  let postponeIndexing = policy.indexing === 'deferred';
  const indexingCodes = [];
  if (postponeIndexing) indexingCodes.push('profile-deferred-indexing');

  const half = () => Math.max(1, Math.floor(maxConcurrency / 2));

  if (missingFacts.length > 0) {
    add('missing-facts', `Required facts are missing or invalid (${missingFacts.join(', ')}); heavy parallel work is held at 1 and indexing is postponed.`);
    maxConcurrency = 1;
    cpuShare = Math.min(cpuShare, 0.25);
    postponeIndexing = true;
    indexingCodes.push('facts-incomplete');
  }

  if (onAc !== true) {
    add('on-battery', 'AC power is not confirmed; background work is limited as if on battery.');
    maxConcurrency = Math.min(maxConcurrency, thresholds.onBatteryMaxConcurrency);
    cpuShare = Math.min(cpuShare, 0.5);
  }

  let pressureLevel = 0;
  const bump = (level) => { pressureLevel = Math.max(pressureLevel, level); };
  if (missingFacts.length > 0) bump(2);
  if (onAc !== true) bump(1);
  if (lowPowerMode) bump(2);
  if (effectiveProfile === 'battery_saver' && requestedProfile !== 'battery_saver') bump(2);

  if (facts.thermal === 'fair') {
    add('thermal-fair', 'Thermal state is fair; heavy parallel work is halved.');
    maxConcurrency = half();
    bump(1);
  } else if (facts.thermal === 'serious') {
    add('thermal-serious', 'Thermal state is serious; heavy parallel work is capped at 1 and warm models are released when idle.');
    maxConcurrency = 1;
    maxLoadedModels = 0;
    bump(2);
  } else if (facts.thermal === 'critical') {
    add('thermal-critical', 'Thermal state is critical; heavy parallel work is capped at 1 and warm models are released when idle.');
    maxConcurrency = 1;
    maxLoadedModels = 0;
    bump(3);
  }

  if (facts.memory.pressure === 'warning') {
    add('memory-warning', 'Memory pressure is warning; heavy parallel work is halved.');
    maxConcurrency = half();
    bump(1);
  } else if (facts.memory.pressure === 'critical') {
    add('memory-critical', 'Memory pressure is critical; heavy parallel work is capped at 1 and warm models are released when idle.');
    maxConcurrency = 1;
    maxLoadedModels = 0;
    bump(3);
  }

  let cpuLoadPerCore = null;
  if (facts.cpu.count !== null && facts.cpu.loadAverage1m !== null) {
    cpuLoadPerCore = facts.cpu.loadAverage1m / facts.cpu.count;
  }
  if (cpuLoadPerCore !== null && cpuLoadPerCore >= thresholds.cpuLoadPerCoreCritical) {
    add('cpu-load-critical', `CPU load is ${cpuLoadPerCore.toFixed(2)} per core (at or above ${thresholds.cpuLoadPerCoreCritical}); heavy parallel work is capped at 1.`);
    maxConcurrency = 1;
    bump(2);
  } else if (cpuLoadPerCore !== null && cpuLoadPerCore >= thresholds.cpuLoadPerCoreCaution) {
    add('cpu-load-caution', `CPU load is ${cpuLoadPerCore.toFixed(2)} per core (at or above ${thresholds.cpuLoadPerCoreCaution}); heavy parallel work is halved.`);
    maxConcurrency = half();
    bump(1);
  }

  let swapHigh = false;
  if (facts.swap.usedPercent !== null && facts.swap.usedPercent >= thresholds.swapUsedPercentHigh) {
    swapHigh = true;
    add('swap-used-high', `Swap usage is ${facts.swap.usedPercent.toFixed(1)}% (at or above ${thresholds.swapUsedPercentHigh}%); heavy parallel work is capped at 1.`);
    maxConcurrency = 1;
    bump(2);
  }
  if (facts.swap.growthBytes !== null && facts.swap.growthBytes >= thresholds.swapGrowthBytesHigh) {
    swapHigh = true;
    add('swap-growth-high', `Swap grew by ${(facts.swap.growthBytes / MIB).toFixed(0)} MiB (at or above ${(thresholds.swapGrowthBytesHigh / MIB).toFixed(0)} MiB); heavy parallel work is capped at 1.`);
    maxConcurrency = 1;
    bump(2);
  }

  let diskLow = false;
  if (facts.disk.freeBytes !== null) {
    const bytesLow = facts.disk.freeBytes < thresholds.minDiskFreeBytes;
    const percentLow = facts.disk.freePercent !== null && facts.disk.freePercent < thresholds.minDiskFreePercent;
    if (bytesLow || percentLow) {
      diskLow = true;
      add('disk-low', `Free disk space is ${(facts.disk.freeBytes / GIB).toFixed(1)} GiB (${facts.disk.freePercent === null ? 'unknown %' : `${facts.disk.freePercent.toFixed(1)}%`}), below the minimum; heavy parallel work is capped at 1 and indexing is postponed.`);
      maxConcurrency = 1;
      bump(2);
    }
  }

  const compilationBusy = facts.compilation.active
    || (facts.compilation.queued !== null && facts.compilation.queued > 0);
  if (compilationBusy) {
    add('compilation-active', 'A compilation is active or queued; heavy parallel work is capped at 1 and indexing is postponed.');
    maxConcurrency = 1;
    bump(1);
  }

  if (compilationBusy) { postponeIndexing = true; indexingCodes.push('compilation-active'); }
  if (facts.thermal === 'serious' || facts.thermal === 'critical') { postponeIndexing = true; indexingCodes.push('thermal-pressure'); }
  if (facts.memory.pressure === 'critical') { postponeIndexing = true; indexingCodes.push('memory-critical'); }
  if (diskLow) { postponeIndexing = true; indexingCodes.push('disk-low'); }
  if (swapHigh) { postponeIndexing = true; indexingCodes.push('swap-high'); }
  if (lowPowerMode) { postponeIndexing = true; indexingCodes.push('low-power-mode'); }

  const uniqueIndexingCodes = [...new Set(indexingCodes)];
  const reasonCodes = [...new Set(reasons.map((r) => r.code))];
  if (postponeIndexing) reasonCodes.push('indexing-postponed');

  return {
    effectiveProfile,
    autoDowngraded: effectiveProfile !== requestedProfile,
    limits: { maxConcurrency, cpuShare, maxLoadedModels, postponeIndexing },
    indexing: { postpone: postponeIndexing, reasonCodes: uniqueIndexingCodes },
    reasons,
    reasonCodes: [...new Set(reasonCodes)],
    pressureLevel: PRESSURE_LEVELS[pressureLevel],
  };
}

// --- keep-awake (Travel Mode only, explicit opt-in, AC-only, time-limited) --

function evaluateKeepAwake(previousKeepAwake, option, requestedProfile, facts, nowMs, nowIso) {
  let state = previousKeepAwake ? { ...previousKeepAwake } : null;
  let reason = state ? 'active' : 'not-requested';
  let requested = false;

  if (option.action === 'stop') {
    if (state) reason = 'stopped';
    else reason = 'stopped';
    state = null;
  } else if (option.action === 'start') {
    requested = true;
    const minutes = option.minutes === null
      ? RESOURCE_PROFILE_LIMITS.defaultKeepAwakeMinutes
      : option.minutes;
    if (requestedProfile !== 'travel_mode') {
      state = null;
      reason = 'profile-not-travel-mode';
    } else if (facts.power.onAc !== true) {
      state = null;
      reason = facts.power.onAc === false ? 'ac-power-required' : 'ac-power-unknown';
    } else {
      state = {
        startedAt: nowIso,
        expiresAt: iso(nowMs + minutes * MINUTE),
        durationMinutes: minutes,
      };
      reason = 'started';
    }
  }

  if (state && requestedProfile !== 'travel_mode') {
    state = null;
    reason = 'profile-changed';
  }
  if (state && facts.power.onAc !== true) {
    state = null;
    reason = facts.power.onAc === false ? 'ac-power-lost' : 'ac-power-unknown';
  }
  if (state && nowMs >= toMs(state.expiresAt)) {
    state = null;
    reason = 'expired';
  }

  const active = state !== null;
  if (active) {
    requested = true;
    if (reason === 'not-requested') reason = 'active';
  }

  const report = {
    requested: requested || active,
    active,
    explicitOptInRequired: true,
    onAcOnly: true,
    durationMinutes: state ? state.durationMinutes : null,
    startedAt: active ? state.startedAt : null,
    expiresAt: active ? state.expiresAt : null,
    reason,
    acPower: facts.power.onAc,
    restoreOn: [...RESTORE_ON],
    restoresPriorSleepBehavior: true,
    note: 'Keep-awake is available only in Travel Mode after an explicit opt-in, only while AC power is confirmed, and only for a bounded window (1-240 minutes). The host must release the sleep assertion and restore the prior sleep behaviour on manual stop, expiry, AC loss, profile change or error. This module never changes OS sleep settings.',
  };
  return { state, report };
}

// --- model release selection -------------------------------------------------

function selectIdleModelReleases(models, maxLoadedModels, modelIdleMs, nowMs) {
  const isIdleOwned = (model) => {
    if (model.owner !== 'shall') return false;
    if (model.pinned === true || model.busy === true) return false;
    if (model.idle === false) return false;
    if (model.idle === true) return true;
    if (model.idleMs !== null && model.idleMs >= modelIdleMs) return true;
    return false;
  };
  const candidates = models.filter(isIdleOwned);
  const fixedCount = models.length - candidates.length;
  const excess = Math.max(0, fixedCount + candidates.length - maxLoadedModels);
  const releaseCount = Math.min(candidates.length, excess);
  const activityOf = (model) => {
    if (model.lastUsedAt !== null) return toMs(model.lastUsedAt);
    if (model.idleMs !== null) return nowMs - model.idleMs;
    return nowMs;
  };
  const ordered = [...candidates].sort((a, b) => {
    const delta = activityOf(a) - activityOf(b);
    if (delta !== 0) return delta;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const releaseIds = ordered.slice(0, releaseCount).map((model) => model.id);
  return {
    maxLoadedModels,
    modelIdleMs,
    observedModels: models.length,
    ownedModels: models.filter((model) => model.owner === 'shall').length,
    idleOwnedModels: candidates.length,
    releaseCount,
    releaseIdleModelIds: releaseIds,
  };
}

// --- main evaluator ----------------------------------------------------------

/**
 * Evaluate one resource-profile decision from observed facts and the optional
 * previous state. Pure: the snapshot, options and state are never mutated.
 *
 * options: {
 *   now?: Date | number | ISO string,
 *   profile?: profile id or label (defaults to previous.requestedProfile, else 'balanced'),
 *   state?: previous report.state (validated),
 *   customPolicy?: { maxConcurrency?, cpuShare?, indexing?, maxLoadedModels?, modelIdleMs? },
 *   thresholds?: partial override of RESOURCE_PROFILE_THRESHOLDS,
 *   keepAwake?: true | false | { enabled: true, minutes?: 1..240 }
 * }
 */
export function evaluateResourceProfile(snapshot = {}, options = {}) {
  if (!isRecord(snapshot)) fail('resource-profile/invalid-input', 'snapshot must be a plain object');
  if (!isRecord(options)) fail('resource-profile/invalid-input', 'options must be a plain object');

  const nowMs = resolveNow(options);
  const nowIso = iso(nowMs);
  const thresholds = resolveThresholds(options);
  const previous = options.state === undefined || options.state === null
    ? null
    : assertResourceProfileState(options.state);

  let requestedProfile;
  if (options.profile !== undefined) {
    const resolved = normalizeProfileId(options.profile);
    if (resolved === null) fail('resource-profile/invalid-profile', `unknown resource profile: ${String(options.profile)}`);
    requestedProfile = resolved;
  } else if (previous) {
    requestedProfile = previous.requestedProfile;
  } else {
    requestedProfile = 'balanced';
  }

  const customPolicy = resolveCustomPolicy(options, previous);
  const keepAwakeOption = resolveKeepAwakeOption(options.keepAwake);
  const { facts, missingFacts, invalidFacts } = normalizeFacts(snapshot, thresholds, nowMs);

  const explicitChange = previous !== null && (
    requestedProfile !== previous.requestedProfile
    || (requestedProfile === 'custom' && JSON.stringify(customPolicy) !== JSON.stringify(previous.customPolicy))
  );

  const target = computeTarget(
    requestedProfile,
    customPolicy,
    facts,
    missingFacts,
    thresholds,
    explicitChange ? null : (previous ? previous.batterySaver : null),
  );

  // Keep-awake is evaluated from the previous persistent window plus the
  // optional explicit opt-in/stop request. It never depends on resource
  // pressure and holds no timer: expiry is judged against the injected clock.
  const keepAwakeResult = evaluateKeepAwake(
    previous ? previous.keepAwake : null,
    keepAwakeOption,
    requestedProfile,
    facts,
    nowMs,
    nowIso,
  );
  const keepAwakeState = keepAwakeResult.state;

  const batterySaverOf = (effectiveProfile) => requestedProfile !== 'battery_saver' && effectiveProfile === 'battery_saver';

  const makeState = ({ effectiveProfile, limits, changedAt, cooldownUntil, pending }) => ({
    format: RESOURCE_PROFILE_STATE_FORMAT,
    version: RESOURCE_PROFILE_STATE_VERSION,
    requestedProfile,
    effectiveProfile,
    batterySaver: batterySaverOf(effectiveProfile),
    customPolicy: { ...customPolicy },
    limits: cloneLimits(limits),
    changedAt,
    cooldownUntil,
    pending: pending
      ? { since: pending.since, effectiveProfile: pending.effectiveProfile, limits: cloneLimits(pending.limits) }
      : null,
    keepAwake: keepAwakeState ? { ...keepAwakeState } : null,
    updatedAt: nowIso,
  });

  const cooldownUntilAfterChange = iso(nowMs + thresholds.cooldownMs);

  let state;
  let transition = {
    type: 'initial',
    changed: false,
    held: false,
    direction: 'none',
    previousEffectiveProfile: previous ? previous.effectiveProfile : null,
    previousLimits: previous ? cloneLimits(previous.limits) : null,
    cooldownUntil: null,
    cooldownRemainingMs: 0,
    pendingSince: null,
    pendingEffectiveProfile: null,
    pendingLimits: null,
    heldReasons: [],
    reasonCodes: [...target.reasonCodes],
  };

  if (!previous) {
    state = makeState({
      effectiveProfile: target.effectiveProfile,
      limits: target.limits,
      changedAt: nowIso,
      cooldownUntil: cooldownUntilAfterChange,
      pending: null,
    });
  } else if (explicitChange) {
    const changed = !sameLimits(previous.limits, target.limits)
      || previous.effectiveProfile !== target.effectiveProfile;
    state = makeState({
      effectiveProfile: target.effectiveProfile,
      limits: target.limits,
      changedAt: changed ? nowIso : previous.changedAt,
      cooldownUntil: cooldownUntilAfterChange,
      pending: null,
    });
    transition = {
      ...transition,
      type: 'user-profile-change',
      changed,
      direction: changed ? directionOf(previous.limits, target.limits) : 'none',
      reasonCodes: [...new Set([...target.reasonCodes, 'user-profile-change'])],
    };
  } else {
    const tightened = tightenLimits(previous.limits, target.limits);
    if (!sameLimits(tightened, previous.limits)) {
      state = makeState({
        effectiveProfile: target.effectiveProfile,
        limits: tightened,
        changedAt: nowIso,
        cooldownUntil: cooldownUntilAfterChange,
        pending: null,
      });
      transition = {
        ...transition,
        type: 'tighten',
        changed: true,
        direction: 'tighten',
        reasonCodes: [...new Set([...target.reasonCodes, 'limits-tightened'])],
      };
    } else if (sameLimits(target.limits, previous.limits)) {
      const profileChanged = target.effectiveProfile !== previous.effectiveProfile;
      state = makeState({
        effectiveProfile: target.effectiveProfile,
        limits: previous.limits,
        changedAt: profileChanged ? nowIso : previous.changedAt,
        cooldownUntil: profileChanged ? cooldownUntilAfterChange : previous.cooldownUntil,
        pending: null,
      });
      transition = {
        ...transition,
        type: profileChanged ? 'tighten' : 'none',
        changed: profileChanged,
        direction: 'none',
        reasonCodes: profileChanged
          ? [...new Set([...target.reasonCodes, 'profile-changed'])]
          : [...target.reasonCodes],
      };
    } else {
      // The target is more permissive in at least one dimension and no
      // dimension tightened: require the same target for the sustain window
      // AND the cooldown since the last applied change.
      const pendingSince = previous.pending && samePending(previous.pending, target)
        ? previous.pending.since
        : nowIso;
      const pendingMs = nowMs - toMs(pendingSince);
      const heldReasons = [];
      if (nowMs < toMs(previous.cooldownUntil)) heldReasons.push('cooldown');
      if (pendingMs < thresholds.relaxSustainMs) heldReasons.push('sustain-window');

      if (heldReasons.length === 0) {
        state = makeState({
          effectiveProfile: target.effectiveProfile,
          limits: target.limits,
          changedAt: nowIso,
          cooldownUntil: cooldownUntilAfterChange,
          pending: null,
        });
        transition = {
          ...transition,
          type: 'relax',
          changed: true,
          direction: 'relax',
          reasonCodes: [...new Set([...target.reasonCodes, 'limits-relaxed'])],
        };
      } else {
        state = makeState({
          effectiveProfile: previous.effectiveProfile,
          limits: previous.limits,
          changedAt: previous.changedAt,
          cooldownUntil: previous.cooldownUntil,
          pending: { since: pendingSince, effectiveProfile: target.effectiveProfile, limits: target.limits },
        });
        transition = {
          ...transition,
          type: 'hold',
          changed: false,
          held: true,
          direction: 'none',
          pendingSince,
          pendingEffectiveProfile: target.effectiveProfile,
          pendingLimits: cloneLimits(target.limits),
          heldReasons,
          reasonCodes: [...new Set([...target.reasonCodes, 'relaxation-held', ...heldReasons.map((r) => `hold:${r}`)])],
        };
      }
    }
  }

  transition.cooldownUntil = state.cooldownUntil;
  transition.cooldownRemainingMs = Math.max(0, toMs(state.cooldownUntil) - nowMs);
  transition.pendingSince = state.pending ? state.pending.since : null;
  transition.pendingEffectiveProfile = state.pending ? state.pending.effectiveProfile : null;
  transition.pendingLimits = state.pending ? cloneLimits(state.pending.limits) : null;
  if (state.pending && transition.type !== 'hold') {
    transition.type = 'hold';
    transition.held = true;
    transition.heldReasons = transition.heldReasons.length > 0 ? transition.heldReasons : ['pending'];
  }

  const appliedPolicy = policyForProfile(state.effectiveProfile, customPolicy);
  const modelRuntime = selectIdleModelReleases(
    facts.loadedModels,
    state.limits.maxLoadedModels,
    appliedPolicy.modelIdleMs,
    nowMs,
  );
  const releaseIdleModels = [...modelRuntime.releaseIdleModelIds];

  const indexing = {
    postpone: state.limits.postponeIndexing,
    reasonCodes: state.limits.postponeIndexing
      ? (target.indexing.postpone && target.indexing.reasonCodes.length > 0
        ? target.indexing.reasonCodes
        : ['hysteresis-hold'])
      : [],
  };

  const profile = {
    id: state.effectiveProfile,
    label: RESOURCE_PROFILE_LABELS[state.effectiveProfile],
    uiHints: { ...appliedPolicy.uiHints },
  };

  return {
    format: RESOURCE_PROFILE_REPORT_FORMAT,
    version: RESOURCE_PROFILE_REPORT_VERSION,
    generatedAt: nowIso,
    requestedProfile,
    effectiveProfile: state.effectiveProfile,
    autoDowngraded: state.effectiveProfile !== requestedProfile,
    profile,
    limits: cloneLimits(state.limits),
    indexing,
    pressure: {
      level: target.pressureLevel,
      reasonCodes: [...target.reasonCodes],
      missingFacts: [...missingFacts],
      invalidFacts: [...invalidFacts],
      reasons: target.reasons.map((reason) => ({ code: reason.code, message: reason.message })),
    },
    facts: JSON.parse(JSON.stringify(facts)),
    factsComplete: missingFacts.length === 0,
    missingFacts: [...missingFacts],
    invalidFacts: [...invalidFacts],
    releaseIdleModels,
    modelRuntime: {
      maxLoadedModels: modelRuntime.maxLoadedModels,
      modelIdleMs: modelRuntime.modelIdleMs,
      observedModels: modelRuntime.observedModels,
      ownedModels: modelRuntime.ownedModels,
      idleOwnedModels: modelRuntime.idleOwnedModels,
      releaseCount: modelRuntime.releaseCount,
      releaseIdleModelIds: [...modelRuntime.releaseIdleModelIds],
      note: 'Only models owned by Vanthor that are not pinned or busy and are proven idle are eligible. This report never terminates a process and never touches unowned models.',
    },
    keepAwake: keepAwakeResult.report,
    transition,
    integration: {
      scheduler: {
        maxConcurrency: state.limits.maxConcurrency,
        cpuShare: state.limits.cpuShare,
        postponeIndexing: state.limits.postponeIndexing,
      },
      modelRuntime: {
        maxLoadedModels: state.limits.maxLoadedModels,
        modelIdleMs: appliedPolicy.modelIdleMs,
        releaseIdleModelIds: [...releaseIdleModels],
      },
      indexing: { postpone: state.limits.postponeIndexing },
      note: 'Advisory hints for the host scheduler and model runtime. The host applies them; this module never mutates process, sleep or security state.',
    },
    policy: { ...RESOURCE_PROFILE_POLICY },
    state: JSON.parse(JSON.stringify(state)),
  };
}

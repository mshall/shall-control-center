// V10 POWER-RECOVERY — pure, synthetic-only capability + readiness model.
// Task IDs: SW-606 / PWR-01, PWR-02, PWR-03, PWR-04, PWR-05, PWR-06, PWR-07,
// PWR-08, PWR-09 (P0 safe prerequisite; read-only modeling, not device wiring).
//
// This module is deliberately inert:
//   * zero imports, no I/O, no OS probes, no child processes, no sockets, no
//     timers, no randomness, no clock reads. Every host fact, observation and
//     clock value is INJECTED by the caller.
//   * it only evaluates caller-supplied facts and returns plain, frozen,
//     JSON-serialisable values. Nothing here wakes, sleeps, restarts, shuts
//     down, locks, unlocks, drains, transfers or otherwise touches a device.
//   * "supported" is never inferred from a different model/architecture and
//     synthetic evidence never promotes real hardware: untested facts stay
//     "untested" (Pending). No report can claim a successful real power action.
//
// Sections:
//   1. model catalog (Intel x86_64 secondary candidate is its own profile)
//   2. relay, readiness checks and capability readiness
//   3. honest power-state derivation
//   4. capability-gated command authorization + bounded ledger
//   5. battery / thermal thresholds and bounded watchdog recovery
//   6. portable workload transfer (fencing, reconciliation, no duplicates)
//   7. per-model recovery matrix (untested hardware stays pending)
//
// Real hardware/power/relay execution requires separate explicit permission
// and evidence; this file must not be wired to any live action on its own.

export const POWER_RECOVERY_SCHEMA = 'shall.powerRecovery.v1';
export const POWER_RECOVERY_VERSION = 1;
export const POWER_RECOVERY_READINESS_SCHEMA = 'shall.powerRecovery.readiness.v1';
export const POWER_RECOVERY_RELAY_SCHEMA = 'shall.powerRecovery.relay.v1';
export const POWER_RECOVERY_STATE_SCHEMA = 'shall.powerRecovery.state.v1';
export const POWER_RECOVERY_COMMAND_SCHEMA = 'shall.powerRecovery.command.v1';
export const POWER_RECOVERY_LEDGER_SCHEMA = 'shall.powerRecovery.commandLedger.v1';
export const POWER_RECOVERY_THRESHOLD_SCHEMA = 'shall.powerRecovery.thresholds.v1';
export const POWER_RECOVERY_WATCHDOG_SCHEMA = 'shall.powerRecovery.watchdog.v1';
export const POWER_RECOVERY_TRANSFER_SCHEMA = 'shall.powerRecovery.transfer.v1';
export const POWER_RECOVERY_MATRIX_SCHEMA = 'shall.powerRecovery.matrix.v1';

export class PowerRecoveryError extends Error {
  constructor(code, message, details) {
    super(message || code);
    this.name = 'PowerRecoveryError';
    this.code = code;
    this.details = details;
  }
}

const fail = (code, message, details) => {
  throw new PowerRecoveryError(code, message, details);
};

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFiniteNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const isNonEmptyString = (value) => typeof value === 'string' && value.trim().length > 0;

const asMs = (value) => {
  if (isFiniteNumber(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
};
const isoOrNull = (ms) => (isFiniteNumber(ms) ? new Date(ms).toISOString() : null);

const cloneJson = (value) => {
  if (value === undefined) return null;
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
};

const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
};

const countStatuses = (items) => {
  const counts = { supported: 0, unsupported: 0, untested: 0, total: items.length };
  for (const item of items) {
    if (item && item.status === 'supported') counts.supported += 1;
    else if (item && item.status === 'unsupported') counts.unsupported += 1;
    else counts.untested += 1;
  }
  return counts;
};

// ===========================================================================
// 1. Model catalog — PWR-02: explicit per-architecture profiles.
// ===========================================================================
//
// The Intel MacBook Pro 16-inch 2019 (MacBookPro16,1, x86_64) is a named
// SECONDARY worker candidate. It has its own build and startup-behaviour
// profile: Apple Silicon startup behaviour is never copied onto it, and a
// passing Apple Silicon evidence row never promotes any Intel row.

export const POWER_RECOVERY_MODELS = Object.freeze([
  Object.freeze({
    id: 'macbook-pro-16-2019-intel',
    label: 'MacBook Pro 16-inch 2019 (Intel x86_64)',
    platform: 'macos',
    architecture: 'x86_64',
    modelIdentifier: 'MacBookPro16,1',
    role: 'secondary-worker-candidate',
    buildRequirement: 'own x86_64-compatible build and test evidence',
    testRequirement: 'own Intel hardware evidence',
    startupBehaviorIsolation: 'intel-x86_64-evidence-only',
    inheritsAppleSiliconStartupBehavior: false,
  }),
  Object.freeze({
    id: 'macbook-pro-m5-pro',
    label: 'MacBook Pro (M5 Pro, Apple Silicon)',
    platform: 'macos',
    architecture: 'arm64',
    modelIdentifier: null,
    role: 'primary-worker-candidate',
    buildRequirement: 'arm64-compatible build and test evidence',
    testRequirement: 'own Apple Silicon hardware evidence',
    startupBehaviorIsolation: 'apple-silicon-evidence-only',
    inheritsAppleSiliconStartupBehavior: false,
  }),
  Object.freeze({
    id: 'mac-mini-future',
    label: 'Mac mini (future Apple Silicon candidate)',
    platform: 'macos',
    architecture: 'arm64',
    modelIdentifier: null,
    role: 'future-candidate',
    buildRequirement: 'own arm64 build and test evidence',
    testRequirement: 'own hardware evidence',
    startupBehaviorIsolation: 'future-profile-untested',
    inheritsAppleSiliconStartupBehavior: false,
  }),
  Object.freeze({
    id: 'linux-host-future',
    label: 'Linux host (future candidate)',
    platform: 'linux',
    architecture: 'x86_64',
    modelIdentifier: null,
    role: 'future-candidate',
    buildRequirement: 'own Linux build and test evidence',
    testRequirement: 'own hardware evidence',
    startupBehaviorIsolation: 'future-profile-untested',
    inheritsAppleSiliconStartupBehavior: false,
  }),
  Object.freeze({
    id: 'windows-host-future',
    label: 'Windows host (future candidate)',
    platform: 'windows',
    architecture: 'x86_64',
    modelIdentifier: null,
    role: 'future-candidate',
    buildRequirement: 'own Windows build and test evidence',
    testRequirement: 'own hardware evidence',
    startupBehaviorIsolation: 'future-profile-untested',
    inheritsAppleSiliconStartupBehavior: false,
  }),
]);

const MODEL_BY_ID = new Map(POWER_RECOVERY_MODELS.map((model) => [model.id, model]));

// ===========================================================================
// 2. Scopes, capabilities, readiness checks
// ===========================================================================

export const POWER_RECOVERY_SCOPES = Object.freeze({
  READINESS: 'device.power.read',
  WAKE: 'device.power.wake',
  AC_RESTORE: 'device.power.ac_restore',
  KEEP_AWAKE: 'device.power.keep_awake',
  LOCK: 'device.power.lock',
  SLEEP: 'device.power.sleep',
  RESTART: 'device.power.restart',
  SHUTDOWN: 'device.power.shutdown',
  DIAGNOSTICS: 'device.power.diagnostics',
  WORKLOAD_TRANSFER: 'workspace.power.transfer',
});

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export const POWER_RECOVERY_CAPABILITIES = Object.freeze([
  Object.freeze({
    id: 'wake',
    label: { en: 'Wake from sleep', ar: 'الإيقاظ من السكون' },
    helpId: 'power-recovery.capability.wake',
    scope: POWER_RECOVERY_SCOPES.WAKE,
    stepUpRequired: true,
    allowedStates: Object.freeze(['sleep']),
    requiresDrain: false,
    requiresAc: false,
    workspaceScoped: false,
    rateLimit: Object.freeze({ max: 6, windowMs: HOUR_MS }),
    maxRequestTtlMs: 2 * MINUTE_MS,
    readinessChecks: Object.freeze(['architecture', 'os_security', 'wake_settings', 'network_adapter', 'independent_relay']),
    hostRequirement: 'wol',
    helpNote: 'Wake-from-sleep only. WoL is never a cold boot and never guarantees boot.',
  }),
  Object.freeze({
    id: 'ac_restore',
    label: { en: 'Restore power on AC return', ar: 'استعادة الطاقة عند عودة التيار' },
    helpId: 'power-recovery.capability.ac_restore',
    scope: POWER_RECOVERY_SCOPES.AC_RESTORE,
    stepUpRequired: true,
    allowedStates: Object.freeze(['confirmed_off']),
    requiresDrain: false,
    requiresAc: true,
    workspaceScoped: false,
    rateLimit: Object.freeze({ max: 4, windowMs: HOUR_MS }),
    maxRequestTtlMs: 2 * MINUTE_MS,
    readinessChecks: Object.freeze(['architecture', 'os_security', 'ac_power', 'wake_settings']),
    hostRequirement: 'acRestore',
    helpNote: 'Only when the host reports supported AC restore and a connected charger.',
  }),
  Object.freeze({
    id: 'keep_awake',
    label: { en: 'Temporary keep-awake on AC', ar: 'إبقاء مستيقظ مؤقتاً على التيار' },
    helpId: 'power-recovery.capability.keep_awake',
    scope: POWER_RECOVERY_SCOPES.KEEP_AWAKE,
    stepUpRequired: true,
    allowedStates: Object.freeze(['ready']),
    requiresDrain: false,
    requiresAc: true,
    workspaceScoped: false,
    rateLimit: Object.freeze({ max: 12, windowMs: HOUR_MS }),
    maxRequestTtlMs: 4 * HOUR_MS,
    readinessChecks: Object.freeze(['architecture', 'os_security', 'ac_power', 'thermal_resource', 'lid', 'login_filevault']),
    hostRequirement: 'acConnected',
    helpNote: 'Temporary, expiring and AC-only; never an indefinite power setting change.',
  }),
  Object.freeze({
    id: 'lock',
    label: { en: 'Lock screen', ar: 'قفل الشاشة' },
    helpId: 'power-recovery.capability.lock',
    scope: POWER_RECOVERY_SCOPES.LOCK,
    stepUpRequired: true,
    allowedStates: Object.freeze(['ready']),
    requiresDrain: false,
    requiresAc: false,
    workspaceScoped: false,
    rateLimit: Object.freeze({ max: 30, windowMs: HOUR_MS }),
    maxRequestTtlMs: MINUTE_MS,
    readinessChecks: Object.freeze(['architecture', 'os_security', 'login_filevault']),
    hostRequirement: null,
    helpNote: 'Locks the session; never bypasses login or FileVault.',
  }),
  Object.freeze({
    id: 'sleep',
    label: { en: 'Sleep', ar: 'السكون' },
    helpId: 'power-recovery.capability.sleep',
    scope: POWER_RECOVERY_SCOPES.SLEEP,
    stepUpRequired: true,
    allowedStates: Object.freeze(['ready']),
    requiresDrain: true,
    requiresAc: false,
    workspaceScoped: false,
    rateLimit: Object.freeze({ max: 4, windowMs: HOUR_MS }),
    maxRequestTtlMs: MINUTE_MS,
    readinessChecks: Object.freeze(['architecture', 'os_security']),
    hostRequirement: null,
    helpNote: 'Requires a completed drain; immediately executed, never delayed.',
  }),
  Object.freeze({
    id: 'restart',
    label: { en: 'Restart', ar: 'إعادة التشغيل' },
    helpId: 'power-recovery.capability.restart',
    scope: POWER_RECOVERY_SCOPES.RESTART,
    stepUpRequired: true,
    allowedStates: Object.freeze(['ready']),
    requiresDrain: true,
    requiresAc: false,
    workspaceScoped: false,
    rateLimit: Object.freeze({ max: 4, windowMs: HOUR_MS }),
    maxRequestTtlMs: MINUTE_MS,
    readinessChecks: Object.freeze(['architecture', 'os_security', 'login_filevault']),
    hostRequirement: null,
    helpNote: 'Requires a completed drain; immediately executed, never delayed.',
  }),
  Object.freeze({
    id: 'shutdown',
    label: { en: 'Shut down', ar: 'إيقاف التشغيل' },
    helpId: 'power-recovery.capability.shutdown',
    scope: POWER_RECOVERY_SCOPES.SHUTDOWN,
    stepUpRequired: true,
    allowedStates: Object.freeze(['ready']),
    requiresDrain: true,
    requiresAc: false,
    workspaceScoped: false,
    rateLimit: Object.freeze({ max: 4, windowMs: HOUR_MS }),
    maxRequestTtlMs: MINUTE_MS,
    readinessChecks: Object.freeze(['architecture', 'os_security', 'login_filevault']),
    hostRequirement: null,
    helpNote: 'Requires a completed drain; immediately executed, never delayed; forced power cuts refused.',
  }),
  Object.freeze({
    id: 'diagnostics',
    label: { en: 'Collect diagnostics', ar: 'جمع التشخيصات' },
    helpId: 'power-recovery.capability.diagnostics',
    scope: POWER_RECOVERY_SCOPES.DIAGNOSTICS,
    stepUpRequired: false,
    allowedStates: Object.freeze(['ready']),
    requiresDrain: false,
    requiresAc: false,
    workspaceScoped: false,
    rateLimit: Object.freeze({ max: 30, windowMs: HOUR_MS }),
    maxRequestTtlMs: 2 * MINUTE_MS,
    readinessChecks: Object.freeze(['architecture', 'os_security', 'agents', 'tools']),
    hostRequirement: null,
    helpNote: 'Read-only host diagnostics; explicit opt-in and scope are still required.',
  }),
  Object.freeze({
    id: 'workload_transfer',
    label: { en: 'Transfer portable workload', ar: 'نقل العمل المحمول' },
    helpId: 'power-recovery.capability.workload_transfer',
    scope: POWER_RECOVERY_SCOPES.WORKLOAD_TRANSFER,
    stepUpRequired: true,
    allowedStates: Object.freeze(['ready']),
    requiresDrain: false,
    requiresAc: false,
    workspaceScoped: true,
    rateLimit: Object.freeze({ max: 10, windowMs: HOUR_MS }),
    maxRequestTtlMs: 5 * MINUTE_MS,
    readinessChecks: Object.freeze(['architecture', 'os_security', 'agents', 'tools', 'network_adapter', 'independent_relay', 'login_filevault']),
    hostRequirement: null,
    helpNote: 'Device and workspace scoped; use evaluateWorkloadTransfer for fencing and reconciliation.',
  }),
]);

const CAPABILITY_BY_ID = new Map(POWER_RECOVERY_CAPABILITIES.map((capability) => [capability.id, capability]));

export const POWER_RECOVERY_CHECK_DEFINITIONS = Object.freeze([
  Object.freeze({ id: 'architecture', area: 'architecture', label: { en: 'Architecture', ar: 'المعمارية' }, helpId: 'power-recovery.readiness.architecture' }),
  Object.freeze({ id: 'os_security', area: 'os', label: { en: 'OS and security support', ar: 'دعم نظام التشغيل والأمان' }, helpId: 'power-recovery.readiness.os_security' }),
  Object.freeze({ id: 'agents', area: 'agents', label: { en: 'Compatible agents', ar: 'الوكلاء المتوافقون' }, helpId: 'power-recovery.readiness.agents' }),
  Object.freeze({ id: 'tools', area: 'tools', label: { en: 'Compatible tools', ar: 'الأدوات المتوافقة' }, helpId: 'power-recovery.readiness.tools' }),
  Object.freeze({ id: 'battery_health', area: 'battery', label: { en: 'Battery health', ar: 'صحة البطارية' }, helpId: 'power-recovery.readiness.battery_health' }),
  Object.freeze({ id: 'ac_power', area: 'power', label: { en: 'AC power', ar: 'التيار الكهربائي' }, helpId: 'power-recovery.readiness.ac_power' }),
  Object.freeze({ id: 'thermal_resource', area: 'thermal', label: { en: 'Thermal and resource limits', ar: 'الحرارة وحدود الموارد' }, helpId: 'power-recovery.readiness.thermal_resource' }),
  Object.freeze({ id: 'network_adapter', area: 'network', label: { en: 'Network adapter', ar: 'محوّل الشبكة' }, helpId: 'power-recovery.readiness.network_adapter' }),
  Object.freeze({ id: 'wake_settings', area: 'wake', label: { en: 'Wake settings', ar: 'إعدادات الاستيقاظ' }, helpId: 'power-recovery.readiness.wake_settings' }),
  Object.freeze({ id: 'lid', area: 'lid', label: { en: 'Lid and clamshell', ar: 'الغطاء ووضع الإغلاق' }, helpId: 'power-recovery.readiness.lid' }),
  Object.freeze({ id: 'login_filevault', area: 'login', label: { en: 'Login and FileVault', ar: 'تسجيل الدخول وFileVault' }, helpId: 'power-recovery.readiness.login_filevault' }),
  Object.freeze({ id: 'independent_relay', area: 'relay', label: { en: 'Independent always-on LAN relay', ar: 'مرحّل شبكة محلية مستقل دائم التشغيل' }, helpId: 'power-recovery.readiness.independent_relay' }),
]);

const CHECK_BY_ID = new Map(POWER_RECOVERY_CHECK_DEFINITIONS.map((check) => [check.id, check]));

export const POWER_RECOVERY_STATES = Object.freeze([
  'unreachable',
  'sleep',
  'wake_requested',
  'booting',
  'login_or_filevault_required',
  'ready',
  'confirmed_off',
]);

// The honest forward progression for a remote wake request. Every step is an
// observation, not a promise: no state here equates WoL with a cold boot.
export const POWER_RECOVERY_WAKE_PROGRESSION = Object.freeze([
  'sleep',
  'wake_requested',
  'booting',
  'login_or_filevault_required',
  'ready',
]);

export const POWER_RECOVERY_STATUS = Object.freeze({
  SUPPORTED: 'supported',
  UNSUPPORTED: 'unsupported',
  UNTESTED: 'untested',
});

// ===========================================================================
// 2a. Relay evaluation (PWR-05 / PWR-RELAY)
// ===========================================================================

export const RELAY_KINDS = Object.freeze(['independent-lan-relay', 'private-mobile']);

export function evaluateRelay(relay, options = {}) {
  const nowMs = options.now == null ? NaN : asMs(options.now);
  const clockUsable = Number.isFinite(nowMs);
  const staleMs = isFiniteNumber(options.staleMs) ? options.staleMs : 90_000;
  if (!isPlainObject(relay)) {
    return deepFreeze({
      schema: POWER_RECOVERY_RELAY_SCHEMA,
      version: POWER_RECOVERY_VERSION,
      syntheticOnly: true,
      probesPerformed: false,
      status: 'untested',
      usableForWake: false,
      reasons: [{ code: 'relay_facts_missing' }],
      kind: null,
      independent: null,
      alwaysOn: null,
      trusted: null,
      available: null,
      publicPortsExposed: null,
      lastHeartbeatAt: null,
      stale: null,
      heartbeatFresh: false,
    });
  }

  const reasons = [];
  const kind = isNonEmptyString(relay.kind) ? relay.kind : null;
  const publicPortsExposed =
    relay.publicPortsExposed === true ||
    relay.publicPort === true ||
    relay.portForwarding === true ||
    (Array.isArray(relay.publicPorts) && relay.publicPorts.length > 0);

  if (publicPortsExposed) reasons.push({ code: 'public_ports_forbidden' });
  if (kind === null) reasons.push({ code: 'relay_kind_missing' });
  else if (!RELAY_KINDS.includes(kind)) reasons.push({ code: 'relay_kind_invalid' });

  const flags = ['independent', 'alwaysOn', 'trusted', 'available'];
  for (const flag of flags) {
    if (relay[flag] === false) {
      const code = {
        independent: 'relay_not_independent',
        alwaysOn: 'relay_not_always_on',
        trusted: 'relay_untrusted',
        available: 'relay_unavailable',
      }[flag];
      reasons.push({ code });
    }
  }

  // Freshness is mandatory evidence: a missing clock or a missing heartbeat is
  // never treated as fresh. Hard relay violations still outrank a missing clock
  // (they are "unsupported", not merely "untested").
  let stale = null;
  const heartbeatMissing = relay.lastHeartbeatAt == null;
  if (heartbeatMissing) {
    reasons.push({ code: 'relay_heartbeat_missing' });
  } else if (clockUsable) {
    const hb = asMs(relay.lastHeartbeatAt);
    if (!Number.isFinite(hb)) stale = true;
    else stale = nowMs - hb > staleMs || hb > nowMs;
    if (stale) reasons.push({ code: 'relay_heartbeat_stale' });
  }
  if (!clockUsable) reasons.push({ code: 'relay_clock_missing' });

  const unsupportedIssue =
    publicPortsExposed ||
    (kind !== null && !RELAY_KINDS.includes(kind)) ||
    flags.some((flag) => relay[flag] === false);
  const allTrue = flags.every((flag) => relay[flag] === true);
  let status;
  if (unsupportedIssue) status = 'unsupported';
  else if (!clockUsable || stale === true || heartbeatMissing) status = 'untested';
  else if (kind !== null && allTrue) status = 'supported';
  else {
    status = 'untested';
    if (kind === null || !allTrue) reasons.push({ code: 'relay_facts_incomplete' });
  }

  return deepFreeze({
    schema: POWER_RECOVERY_RELAY_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    syntheticOnly: true,
    probesPerformed: false,
    status,
    usableForWake: status === 'supported',
    reasons,
    kind,
    independent: relay.independent === true ? true : relay.independent === false ? false : null,
    alwaysOn: relay.alwaysOn === true ? true : relay.alwaysOn === false ? false : null,
    trusted: relay.trusted === true ? true : relay.trusted === false ? false : null,
    available: relay.available === true ? true : relay.available === false ? false : null,
    publicPortsExposed: relay.publicPortsExposed == null && !publicPortsExposed ? null : publicPortsExposed,
    lastHeartbeatAt: relay.lastHeartbeatAt ?? null,
    stale,
    heartbeatFresh: clockUsable && !heartbeatMissing && stale === false,
  });
}

// ===========================================================================
// 2b. Readiness wizard (PWR-03) — read-only, facts in, report out.
// ===========================================================================

/**
 * W629-O1 / SW-630 — the one canonical shape rule for the `evidence` option.
 * Readiness (`assessModelSupport`) and the per-model matrix both consume the
 * list returned here, so a lone evidence object promotes both or neither.
 * An explicit array is used as-is; null/undefined means no evidence; any other
 * single value is wrapped and then rejected/skipped by the same unchanged
 * modelId / architecture / build / kind binding checks.
 */
export function normalizePowerRecoveryEvidence(evidenceInput) {
  if (Array.isArray(evidenceInput)) return evidenceInput;
  if (evidenceInput === undefined || evidenceInput === null) return [];
  return [evidenceInput];
}

function assessModelSupport(modelId, evidenceInput) {
  const model = typeof modelId === 'string' ? MODEL_BY_ID.get(modelId) ?? null : null;
  const evidence = normalizePowerRecoveryEvidence(evidenceInput);
  const accepted = [];
  const rejected = [];
  let supportStatus = 'untested';
  let statusReason = model ? 'no_matching_hardware_evidence' : 'model_not_in_catalog';

  if (model) {
    for (const raw of evidence) {
      if (!isPlainObject(raw)) {
        rejected.push({ code: 'invalid_evidence' });
        continue;
      }
      const evModelId = raw.modelId ?? null;
      const evArchitecture = raw.architecture ?? null;
      // F1: evidence must be explicitly bound to this catalog model. Missing or
      // unbound evidence can never promote any profile (Intel or arm64).
      if (!isNonEmptyString(evModelId)) {
        rejected.push({ code: 'evidence_model_missing' });
        continue;
      }
      if (evModelId !== model.id) {
        rejected.push({ code: 'evidence_model_mismatch', evidenceModelId: String(evModelId) });
        continue;
      }
      if (evArchitecture !== model.architecture) {
        rejected.push({ code: 'architecture_mismatch', evidenceArchitecture: evArchitecture == null ? null : String(evArchitecture) });
        continue;
      }
      if (raw.platform != null && raw.platform !== model.platform) {
        rejected.push({ code: 'platform_mismatch' });
        continue;
      }
      if (raw.modelIdentifier != null && model.modelIdentifier != null && raw.modelIdentifier !== model.modelIdentifier) {
        rejected.push({ code: 'model_identifier_mismatch' });
        continue;
      }
      if (raw.kind === 'synthetic') {
        // PWR-09: a simulator pass is never hardware support evidence.
        rejected.push({ code: 'synthetic_evidence_not_hardware' });
        continue;
      }
      if (raw.kind !== 'hardware') {
        rejected.push({ code: 'evidence_kind_invalid' });
        continue;
      }
      const buildArchitecture = raw.buildArchitecture ?? (isPlainObject(raw.build) ? raw.build.architecture : null) ?? null;
      if (buildArchitecture == null) {
        rejected.push({ code: 'build_architecture_missing' });
        continue;
      }
      const buildCompatible = buildArchitecture === 'universal' || buildArchitecture === 'universal2' || buildArchitecture === model.architecture;
      if (!buildCompatible) {
        rejected.push({ code: 'build_architecture_incompatible', buildArchitecture: String(buildArchitecture) });
        continue;
      }
      accepted.push({
        kind: 'hardware',
        modelId: model.id,
        architecture: model.architecture,
        buildArchitecture: String(buildArchitecture),
        passed: raw.passed === true,
        at: raw.at ?? null,
        evidenceId: raw.evidenceId ?? raw.id ?? null,
      });
      // F7: any failed matching hardware test makes the model unsupported; a
      // later (or earlier) pass can never override that adverse evidence.
      if (raw.passed === true) {
        if (supportStatus !== 'unsupported') {
          supportStatus = 'supported';
          statusReason = 'matching_hardware_evidence_passed';
        }
      } else {
        supportStatus = 'unsupported';
        statusReason = 'matching_hardware_evidence_failed';
      }
    }
  }

  return {
    id: model ? model.id : null,
    label: model ? model.label : null,
    platform: model ? model.platform : null,
    architecture: model ? model.architecture : null,
    modelIdentifier: model ? model.modelIdentifier : null,
    role: model ? model.role : null,
    buildRequirement: model ? model.buildRequirement : null,
    testRequirement: model ? model.testRequirement : null,
    startupBehaviorIsolation: model ? model.startupBehaviorIsolation : null,
    inheritsAppleSiliconStartupBehavior: false,
    supportStatus,
    statusReason,
    evidence: { accepted, rejected },
  };
}

function runReadinessChecks(facts, modelEntry, relayReport) {
  const results = [];
  const push = (id, status, reason, detail, observed, extra = {}) => {
    const def = CHECK_BY_ID.get(id);
    results.push({
      id,
      area: def.area,
      label: def.label,
      helpId: def.helpId,
      status,
      reason,
      detail: detail ?? reason,
      observed: observed ?? null,
      ...extra,
    });
  };

  // --- architecture ---------------------------------------------------------
  {
    const a = facts.architecture;
    if (!isPlainObject(a)) push('architecture', 'untested', 'architecture_not_reported', 'Architecture facts were not reported.');
    else if (!modelEntry || !modelEntry.id) push('architecture', 'untested', 'model_not_in_catalog', 'The model id is not in the Power Recovery catalog.');
    else if (isNonEmptyString(a.architecture) && a.architecture !== modelEntry.architecture) {
      push('architecture', 'unsupported', 'architecture_mismatch', 'Reported architecture does not match the selected model profile.');
    } else if (isNonEmptyString(a.platform) && a.platform !== modelEntry.platform) {
      push('architecture', 'unsupported', 'platform_mismatch', 'Reported platform does not match the selected model profile.');
    } else if (isNonEmptyString(a.modelIdentifier) && modelEntry.modelIdentifier && a.modelIdentifier !== modelEntry.modelIdentifier) {
      push('architecture', 'unsupported', 'model_identifier_mismatch', 'Reported model identifier does not match the selected model profile.');
    } else if (!isNonEmptyString(a.architecture) && !isNonEmptyString(a.platform)) {
      push('architecture', 'untested', 'architecture_incomplete', 'Architecture/platform were not reported.');
    } else {
      push('architecture', 'supported', 'architecture_matches_profile', 'Reported architecture matches the selected model profile.', {
        architecture: a.architecture ?? null,
        platform: a.platform ?? null,
        modelIdentifier: a.modelIdentifier ?? null,
      });
    }
  }

  // --- OS / security ------------------------------------------------
  {
    const os = facts.os;
    if (!isPlainObject(os)) push('os_security', 'untested', 'os_security_not_reported');
    else {
      const osFalse = os.supported === false;
      const securityFalse = os.securitySupported === false || (isPlainObject(os.security) && os.security.supported === false);
      const securityTrue = os.securitySupported === true || (isPlainObject(os.security) && os.security.supported === true);
      if (osFalse) push('os_security', 'unsupported', 'os_unsupported');
      else if (securityFalse) push('os_security', 'unsupported', 'os_security_unsupported');
      else if (os.supported === true && securityTrue) {
        push('os_security', 'supported', 'os_security_supported', 'OS and security support reported.', {
          os: os.name ?? null,
          version: os.version ?? null,
        });
      } else push('os_security', 'untested', 'os_security_incomplete');
    }
  }

  // --- compatible agents --------------------------------------------
  {
    const agents = facts.agents;
    if (!Array.isArray(agents)) push('agents', 'untested', 'agents_not_reported');
    else {
      const usable = agents.filter((a) => isPlainObject(a) && a.installed === true && a.compatible === true);
      if (usable.length > 0) {
        push('agents', 'supported', 'compatible_agent_present', 'At least one installed compatible agent reported.', {
          count: usable.length,
          ids: usable.map((a) => (isNonEmptyString(a.id) ? a.id : 'agent')).slice(0, 20),
        });
      } else if (agents.some((a) => isPlainObject(a) && a.installed === true && a.compatible === false)) {
        push('agents', 'unsupported', 'no_compatible_agent');
      } else push('agents', 'unsupported', 'no_agent_installed');
    }
  }

  // --- compatible tools ---------------------------------------------
  {
    const tools = facts.tools;
    if (!Array.isArray(tools)) push('tools', 'untested', 'tools_not_reported');
    else {
      const usable = tools.filter((t) => isPlainObject(t) && t.installed === true && t.compatible === true);
      if (usable.length > 0) {
        push('tools', 'supported', 'compatible_tool_present', 'At least one installed compatible tool reported.', {
          count: usable.length,
          ids: usable.map((t) => (isNonEmptyString(t.id) ? t.id : 'tool')).slice(0, 20),
        });
      } else if (tools.some((t) => isPlainObject(t) && t.installed === true && t.compatible === false)) {
        push('tools', 'unsupported', 'no_compatible_tool');
      } else push('tools', 'unsupported', 'no_tool_installed');
    }
  }

  // --- battery health -----------------------------------------------
  {
    const b = facts.battery;
    if (!isPlainObject(b)) push('battery_health', 'untested', 'battery_facts_not_reported');
    else if (b.present === false) {
      push('battery_health', 'supported', 'battery_not_applicable', 'No battery reported (desktop / AC-only host).', { present: false }, { notApplicable: true });
    } else if (b.health === 'normal' || b.health === 'good') {
      push('battery_health', 'supported', 'battery_health_normal', 'Battery health reported normal.', { health: b.health });
    } else if (b.health === 'service_recommended' || b.health === 'service_now' || b.health === 'poor') {
      push('battery_health', 'unsupported', 'battery_service_recommended', 'Battery health requires service.');
    } else push('battery_health', 'untested', 'battery_health_unknown');
  }

  // --- AC power -----------------------------------------------------
  {
    const p = facts.power;
    if (!isPlainObject(p) || p.acConnected == null) push('ac_power', 'untested', 'ac_state_not_reported');
    else if (p.acConnected === true) push('ac_power', 'supported', 'ac_connected', 'AC power reported connected.', { acConnected: true });
    else if (p.acConnected === false) push('ac_power', 'unsupported', 'ac_not_connected', 'AC power reported disconnected.', { acConnected: false });
    else push('ac_power', 'untested', 'ac_state_not_reported');
  }

  // --- thermal / resource -------------------------------------------
  {
    const t = facts.thermal;
    const r = facts.resource;
    if (!isPlainObject(t) && !isPlainObject(r)) push('thermal_resource', 'untested', 'thermal_resource_not_reported');
    else {
      const pressure = isPlainObject(t) ? t.pressure : null;
      const tempC = isPlainObject(t) && isFiniteNumber(t.temperatureC) ? t.temperatureC : null;
      const memoryFree = isPlainObject(r) && isFiniteNumber(r.memoryFreePercent) ? r.memoryFreePercent : null;
      const diskFree = isPlainObject(r) && isFiniteNumber(r.diskFreePercent) ? r.diskFreePercent : null;
      const hot = pressure === 'serious' || pressure === 'critical' || (tempC != null && tempC >= POWER_RECOVERY_THRESHOLDS.thermal.throttleC);
      const lowMemory = memoryFree != null && memoryFree < 10;
      const lowDisk = diskFree != null && diskFree < 5;
      const hasEnough = isPlainObject(t) && (pressure != null || tempC != null);
      if (hot) push('thermal_resource', 'unsupported', 'thermal_pressure_high');
      else if (lowMemory) push('thermal_resource', 'unsupported', 'memory_resource_low');
      else if (lowDisk) push('thermal_resource', 'unsupported', 'disk_resource_low');
      else if (hasEnough) {
        push('thermal_resource', 'supported', 'thermal_resource_ok', 'Thermal and resource facts reported within limits.', {
          thermalPressure: pressure ?? null,
          temperatureC: tempC,
          memoryFreePercent: memoryFree,
          diskFreePercent: diskFree,
        });
      } else push('thermal_resource', 'untested', 'thermal_resource_incomplete');
    }
  }

  // --- network adapter ----------------------------------------------
  {
    const n = facts.network;
    if (!isPlainObject(n) || !Array.isArray(n.adapters)) push('network_adapter', 'untested', 'network_adapters_not_reported');
    else if (n.adapters.length === 0) push('network_adapter', 'untested', 'network_adapters_missing');
    else {
      const usable = n.adapters.filter((a) => isPlainObject(a) && a.connected === true && (a.type === 'wifi' || a.type === 'ethernet'));
      if (usable.length > 0) {
        push('network_adapter', 'supported', 'network_adapter_connected', 'A connected Wi-Fi or Ethernet adapter is reported.', {
          adapters: usable.map((a) => ({ type: a.type, connected: true })).slice(0, 8),
        });
      } else push('network_adapter', 'unsupported', 'network_adapter_disconnected');
    }
  }

  // --- wake settings ------------------------------------------------
  {
    const w = facts.wake;
    if (!isPlainObject(w)) push('wake_settings', 'untested', 'wake_settings_not_reported');
    else {
      const wol = w.wolSupported;
      const acRestore = w.acRestoreSupported;
      if (wol === true || acRestore === true) {
        push('wake_settings', 'supported', 'wake_setting_supported', 'At least one supported wake path is reported.', {
          wolSupported: wol === true,
          acRestoreSupported: acRestore === true,
        });
      } else if (wol === false && acRestore === false) push('wake_settings', 'unsupported', 'wake_not_supported');
      else push('wake_settings', 'untested', 'wake_settings_incomplete');
    }
  }

  // --- lid / clamshell ----------------------------------------------
  {
    const l = facts.lid;
    if (!isPlainObject(l) || typeof l.closed !== 'boolean') push('lid', 'untested', 'lid_state_not_reported');
    else if (l.closed === false) push('lid', 'supported', 'lid_open', 'Lid reported open.', { closed: false });
    else if (l.closed === true && (l.clamshellMode === true || l.externalDisplayConnected === true)) {
      push('lid', 'supported', 'lid_closed_clamshell_supported', 'Closed lid with clamshell/external display reported.', { closed: true });
    } else push('lid', 'unsupported', 'lid_closed_sleeps', 'Closed lid with no clamshell/external display reported.');
  }

  // --- login / FileVault --------------------------------------------
  {
    const l = facts.login;
    if (!isPlainObject(l)) push('login_filevault', 'untested', 'login_facts_not_reported');
    else if (l.fileVaultEnabled === false) push('login_filevault', 'unsupported', 'filevault_not_enabled');
    else if (l.fileVaultEnabled === true) {
      push('login_filevault', 'supported', 'login_security_reported', 'FileVault and login requirements reported.', {
        fileVaultEnabled: true,
        loginRequiredAfterSleep: typeof l.loginRequiredAfterSleep === 'boolean' ? l.loginRequiredAfterSleep : null,
        autoLoginEnabled: typeof l.autoLoginEnabled === 'boolean' ? l.autoLoginEnabled : null,
      });
    } else push('login_filevault', 'untested', 'login_facts_incomplete');
  }

  // --- independent relay --------------------------------------------
  {
    if (relayReport.status === 'supported') push('independent_relay', 'supported', 'relay_available', 'Trusted independent always-on relay reported available.');
    else if (relayReport.status === 'unsupported') {
      push('independent_relay', 'unsupported', relayReport.reasons[0]?.code ?? 'relay_unusable', 'Relay facts report an unsupported or forbidden configuration.');
    } else push('independent_relay', 'untested', relayReport.reasons[0]?.code ?? 'relay_untested', 'Relay availability was not proven.');
  }

  return results;
}

function evaluateCapabilityReadiness(facts, modelEntry, checksById) {
  const modelStatus = modelEntry ? modelEntry.supportStatus : 'untested';
  return POWER_RECOVERY_CAPABILITIES.map((def) => {
    let status = 'supported';
    const reasons = [];

    for (const checkId of def.readinessChecks) {
      const check = checksById.get(checkId);
      if (!check) {
        if (status !== 'unsupported') status = 'untested';
        reasons.push({ code: 'required_check_untested', check: checkId });
      } else if (check.status === 'unsupported') {
        status = 'unsupported';
        reasons.push({ code: 'required_check_unsupported', check: checkId, detail: check.reason });
      } else if (check.status === 'untested') {
        if (status !== 'unsupported') status = 'untested';
        reasons.push({ code: 'required_check_untested', check: checkId, detail: check.reason });
      }
    }

    const requirement = def.hostRequirement;
    if (requirement === 'wol') {
      if (facts.wake?.wolSupported === false) {
        status = 'unsupported';
        reasons.push({ code: 'wol_not_supported' });
      } else if (facts.wake?.wolSupported !== true) {
        if (status !== 'unsupported') status = 'untested';
        reasons.push({ code: 'wol_support_untested' });
      }
    } else if (requirement === 'acRestore') {
      if (facts.wake?.acRestoreSupported === false) {
        status = 'unsupported';
        reasons.push({ code: 'ac_restore_not_supported' });
      } else if (facts.wake?.acRestoreSupported !== true) {
        if (status !== 'unsupported') status = 'untested';
        reasons.push({ code: 'ac_restore_untested' });
      }
    } else if (requirement === 'acConnected') {
      if (facts.power?.acConnected === false) {
        status = 'unsupported';
        reasons.push({ code: 'ac_required_not_connected' });
      } else if (facts.power?.acConnected !== true) {
        if (status !== 'unsupported') status = 'untested';
        reasons.push({ code: 'ac_state_untested' });
      }
    }

    if (modelStatus === 'unsupported') {
      status = 'unsupported';
      reasons.push({ code: 'model_unsupported', detail: modelEntry.statusReason });
    } else if (modelStatus !== 'supported') {
      if (status !== 'unsupported') status = 'untested';
      reasons.push({ code: 'model_evidence_untested', detail: modelEntry.statusReason });
    }

    return {
      id: def.id,
      label: def.label,
      scope: def.scope,
      helpId: def.helpId,
      status,
      reasons,
      requiredChecks: def.readinessChecks,
      stepUpRequired: def.stepUpRequired,
      allowedStates: def.allowedStates,
      requiresDrain: def.requiresDrain,
      workspaceScoped: def.workspaceScoped,
      rateLimit: def.rateLimit,
      maxRequestTtlMs: def.maxRequestTtlMs,
    };
  });
}

export function evaluatePowerReadiness(input = {}, options = {}) {
  if (!isPlainObject(input)) fail('powerRecovery/invalid-input', 'evaluatePowerReadiness input must be an object');
  if (!isPlainObject(options)) fail('powerRecovery/invalid-options', 'evaluatePowerReadiness options must be an object');

  const nowRaw = options.now ?? input.now;
  const nowMs = nowRaw == null ? NaN : asMs(nowRaw);
  if (nowRaw != null && !Number.isFinite(nowMs)) fail('powerRecovery/invalid-now', 'options.now must be a finite timestamp');
  const clockInjected = Number.isFinite(nowMs);
  const language = options.language ?? 'en';
  if (language !== 'en' && language !== 'ar') fail('powerRecovery/invalid-language', 'options.language must be "en" or "ar"');

  const facts = isPlainObject(input.facts) ? input.facts : {};
  const modelEntry = assessModelSupport(input.modelId ?? null, input.evidence ?? []);
  const relayReport = evaluateRelay(facts.relay, clockInjected ? { now: nowMs } : {});
  const checks = runReadinessChecks(facts, modelEntry, relayReport);
  const checksById = new Map(checks.map((check) => [check.id, check]));
  const capabilities = evaluateCapabilityReadiness(facts, modelEntry, checksById);

  const checkCounts = countStatuses(checks);
  const capabilityCounts = countStatuses(capabilities);
  const allChecksSupported = checks.length > 0 && checks.every((check) => check.status === 'supported');
  const allCapabilitiesSupported =
    capabilities.length > 0 && capabilities.every((capability) => capability.status === 'supported');
  let verdict;
  if (modelEntry.supportStatus === 'unsupported') verdict = 'unsupported';
  else if (!clockInjected) verdict = 'untested';
  // F6: ready requires every mandatory readiness check (battery, AC, thermal,
  // network, wake, lid, login, relay, ...) to be supported/fresh AND every
  // capability ready — never just the capability rows.
  else if (allChecksSupported && allCapabilitiesSupported) verdict = 'ready';
  else if (capabilities.every((c) => c.status === 'untested')) verdict = 'untested';
  else verdict = 'limited';

  const restrictions = ['synthetic_only', 'no_live_probe'];
  if (modelEntry.supportStatus !== 'supported') restrictions.push('hardware_evidence_pending');
  if (!clockInjected) restrictions.push('clock_not_injected');
  if (!allChecksSupported) restrictions.push('readiness_checks_not_all_supported');
  if (relayReport.status !== 'supported') restrictions.push('relay_not_ready');
  if (facts.login?.fileVaultEnabled === true) restrictions.push('login_or_filevault_required_after_boot');
  if (facts.login?.loginRequiredAfterSleep === true) restrictions.push('login_required_after_sleep');
  if (facts.battery?.present === false) restrictions.push('battery_not_present');
  if (checksById.get('battery_health')?.status === 'unsupported') restrictions.push('battery_health_unsupported');
  if (checksById.get('thermal_resource')?.status === 'unsupported') restrictions.push('thermal_or_resource_limited');
  restrictions.push('wol_is_not_cold_boot');

  const heartbeat = isPlainObject(facts.heartbeat) ? cloneJson(facts.heartbeat) : null;
  const activeWork = Array.isArray(facts.activeWork) ? cloneJson(facts.activeWork) : [];
  const lastSuccessfulTest = isPlainObject(facts.lastSuccessfulTest) ? cloneJson(facts.lastSuccessfulTest) : null;
  const power = {
    acConnected: facts.power?.acConnected === true ? true : facts.power?.acConnected === false ? false : null,
    batteryPercent: isFiniteNumber(facts.power?.batteryPercent) ? facts.power.batteryPercent : null,
    present: facts.power?.present === true ? true : facts.power?.present === false ? false : null,
  };

  const helpIds = [
    ...POWER_RECOVERY_CHECK_DEFINITIONS.map((check) => check.helpId),
    ...POWER_RECOVERY_CAPABILITIES.map((capability) => capability.helpId),
  ];

  const report = {
    schema: POWER_RECOVERY_READINESS_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    syntheticOnly: true,
    probesPerformed: false,
    asOf: isoOrNull(nowMs),
    verdict,
    model: modelEntry,
    relay: relayReport,
    checks,
    capabilities,
    summary: { checks: checkCounts, capabilities: capabilityCounts },
    heartbeat,
    activeWork,
    power,
    lastSuccessfulTest,
    restrictions,
    help: { language, ids: helpIds },
  };
  return deepFreeze(report);
}

// ===========================================================================
// 3. Honest power-state derivation (PWR-05 / PWR-STATE)
// ===========================================================================

const DEFAULT_STATE_STALE_MS = 120_000;
const DEFAULT_HEALTH_STALE_MS = 120_000;
const DEFAULT_OFF_STALE_MS = 10 * 60_000;

export function derivePowerState(observation = {}, options = {}) {
  if (!isPlainObject(observation)) fail('powerRecovery/invalid-observation', 'derivePowerState observation must be an object');
  if (!isPlainObject(options)) fail('powerRecovery/invalid-options', 'derivePowerState options must be an object');
  const nowRaw = options.now ?? observation.now;
  const nowMs = nowRaw == null ? NaN : asMs(nowRaw);
  if (!Number.isFinite(nowMs)) fail('powerRecovery/now-required', 'derivePowerState requires an injected options.now timestamp');

  const staleMs = isFiniteNumber(options.staleMs) ? options.staleMs : DEFAULT_STATE_STALE_MS;
  const healthStaleMs = isFiniteNumber(options.healthStaleMs) ? options.healthStaleMs : DEFAULT_HEALTH_STALE_MS;
  const offStaleMs = isFiniteNumber(options.offStaleMs) ? options.offStaleMs : DEFAULT_OFF_STALE_MS;

  const relayProvided = observation.relay != null;
  const relayReport = evaluateRelay(observation.relay, { now: nowMs });
  // F2: reuse the evaluated relay verdict (trust/independent/alwaysOn/available
  // + every public-port alias) instead of a narrower hand-rolled predicate.
  const relayHealthy = relayProvided ? relayReport.status === 'supported' : null;

  const host = isPlainObject(observation.host) ? observation.host : {};
  const hbMs = asMs(host.lastHeartbeatAt);
  const hbFresh = !Number.isFinite(hbMs) || (hbMs <= nowMs + 5_000 && nowMs - hbMs <= staleMs);
  const reachable = host.reachable === true && hbFresh && host.stale !== true;

  const health = isPlainObject(observation.health) ? observation.health : null;
  const healthMs = health ? asMs(health.checkedAt) : NaN;
  const healthFresh =
    health != null &&
    health.authenticated === true &&
    health.ok !== false &&
    Number.isFinite(healthMs) &&
    healthMs <= nowMs + 5_000 &&
    nowMs - healthMs <= healthStaleMs;

  const reportedState = isNonEmptyString(host.reportedState) ? host.reportedState : null;
  const login = isPlainObject(observation.login) ? observation.login : null;
  const loginFlags = login != null && (login.loginWindow === true || login.fileVaultLocked === true);

  const wake = isPlainObject(observation.wakeRequest) ? observation.wakeRequest : null;
  const wakeRequestedMs = wake ? asMs(wake.requestedAt) : NaN;
  const wakeExpiresMs = wake ? asMs(wake.expiresAt) : NaN;
  const wakeActive =
    wake != null &&
    Number.isFinite(wakeRequestedMs) &&
    wakeRequestedMs <= nowMs &&
    (!Number.isFinite(wakeExpiresMs) || nowMs < wakeExpiresMs) &&
    wake.acknowledgedAt == null;

  const off = isPlainObject(observation.off) ? observation.off : null;
  const offMs = off ? asMs(off.confirmedAt) : NaN;
  const offConfirmed = off != null && Number.isFinite(offMs) && offMs <= nowMs + 5_000 && nowMs - offMs <= offStaleMs;

  let state;
  let reason;
  let confidence = 'unknown';
  const evidence = [];

  if (relayProvided && !relayHealthy) {
    state = 'unreachable';
    reason = 'relay_unavailable';
    confidence = 'unknown';
    evidence.push('relay_unavailable');
  } else if (!reachable) {
    if (wakeActive) {
      state = 'wake_requested';
      reason = 'wake_request_pending';
      confidence = 'inferred';
      evidence.push('wake_request_active', 'no_current_heartbeat');
    } else if (offConfirmed) {
      state = 'confirmed_off';
      reason = 'off_confirmed';
      confidence = 'confirmed';
      evidence.push('off_confirmation_fresh');
    } else if (reportedState === 'off') {
      state = 'unreachable';
      reason = 'off_not_confirmed';
      confidence = 'unknown';
      evidence.push('host_reported_off_without_fresh_confirmation');
    } else if (Number.isFinite(hbMs) && nowMs - hbMs > staleMs) {
      state = 'unreachable';
      reason = 'heartbeat_stale';
      evidence.push('heartbeat_stale');
    } else {
      state = 'unreachable';
      reason = relayProvided ? 'no_reachable_host' : 'no_fresh_evidence';
      evidence.push('no_reachable_host');
    }
  } else if (healthFresh) {
    state = 'ready';
    reason = 'authenticated_health_check';
    confidence = 'confirmed';
    evidence.push('authenticated_health_check');
  } else if (reportedState === 'login_or_filevault_required' || loginFlags) {
    state = 'login_or_filevault_required';
    reason = 'login_or_filevault_required';
    confidence = 'confirmed';
    evidence.push('login_or_filevault_required');
  } else if (reportedState === 'booting') {
    state = 'booting';
    reason = 'booting';
    confidence = 'confirmed';
    evidence.push('host_reported_booting');
  } else if (reportedState === 'sleep') {
    if (wakeActive) {
      state = 'wake_requested';
      reason = 'wake_request_pending';
      confidence = 'inferred';
      evidence.push('wake_request_active', 'host_still_reports_sleep');
    } else {
      state = 'sleep';
      reason = 'host_reported_sleep';
      confidence = 'confirmed';
      evidence.push('host_reported_sleep');
    }
  } else if (reportedState === 'off' || offConfirmed) {
    if (offConfirmed) {
      state = 'confirmed_off';
      reason = 'off_confirmed';
      confidence = 'confirmed';
      evidence.push('off_confirmation_fresh');
    } else {
      state = 'unreachable';
      reason = 'off_not_confirmed';
      confidence = 'unknown';
      evidence.push('host_reported_off_without_fresh_confirmation');
    }
  } else if (wakeActive) {
    state = 'wake_requested';
    reason = 'wake_request_pending';
    confidence = 'inferred';
    evidence.push('wake_request_active');
  } else {
    // Reachable but not authenticated-health verified: honest non-ready state.
    state = 'booting';
    reason = 'awaiting_authenticated_health';
    confidence = 'inferred';
    evidence.push('reachable_without_authenticated_health');
  }

  const power = isPlainObject(observation.power) ? observation.power : {};
  let powerPresent = null;
  if (power.present === true) powerPresent = true;
  else if (power.present === false) powerPresent = false;
  else if (power.acConnected === true) powerPresent = true;
  else if (isFiniteNumber(power.batteryPercent)) powerPresent = power.batteryPercent > 0;
  const canBoot = powerPresent === true;

  const wakeFacts = isPlainObject(observation.wake) ? observation.wake : {};
  const canWakeFromSleep =
    state === 'sleep' && powerPresent === true && wakeFacts.wolSupported === true && relayReport.usableForWake === true;
  const canColdBoot = state === 'confirmed_off' && canBoot && wakeFacts.acRestoreSupported === true;
  const bootNotes = ['wol_is_not_cold_boot'];
  if (!canBoot) bootNotes.push('no_power_no_boot_claim');
  if (state === 'login_or_filevault_required') bootNotes.push('login_or_filevault_blocks_ready_without_user');
  if (state === 'confirmed_off') bootNotes.push('wol_cannot_boot_from_off');

  const report = {
    schema: POWER_RECOVERY_STATE_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    syntheticOnly: true,
    probesPerformed: false,
    asOf: isoOrNull(nowMs),
    state,
    reason,
    confidence,
    evidence,
    relayProvided,
    relayAvailable: relayHealthy,
    relayUsableForWake: relayReport.usableForWake === true,
    hostReachable: reachable,
    heartbeatFresh: hbFresh,
    authenticatedHealth: healthFresh,
    wakeRequest: wake
      ? {
          active: wakeActive,
          requestedAt: wake.requestedAt ?? null,
          expiresAt: wake.expiresAt ?? null,
          acknowledged: wake.acknowledgedAt != null,
        }
      : null,
    power: {
      present: powerPresent,
      acConnected: power.acConnected === true ? true : power.acConnected === false ? false : null,
      batteryPercent: isFiniteNumber(power.batteryPercent) ? power.batteryPercent : null,
    },
    boot: {
      canBoot,
      canWakeFromSleep,
      canColdBoot,
      wolIsColdBoot: false,
      guaranteesBoot: false,
      notes: bootNotes,
    },
  };
  return deepFreeze(report);
}

// ===========================================================================
// 4. Capability-gated command authorization (PWR-04 / PWR-CMD)
// ===========================================================================

export const POWER_RECOVERY_LEDGER_LIMIT = 500;
export const POWER_RECOVERY_STEP_UP_MAX_AGE_MS = 5 * MINUTE_MS;
export const POWER_RECOVERY_DELAYED_KEYS = Object.freeze(['notBefore', 'executeAt', 'scheduledAt', 'schedule', 'delayMs', 'delay', 'recurring']);

export function createPowerCommandLedger() {
  return {
    schema: POWER_RECOVERY_LEDGER_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    seen: [],
    rate: {},
    audit: [],
  };
}

function normalizeLedger(input) {
  const base = createPowerCommandLedger();
  if (!isPlainObject(input)) return base;
  if (Array.isArray(input.seen)) {
    for (const entry of input.seen) {
      if (!isPlainObject(entry) || !isNonEmptyString(entry.commandId)) continue;
      base.seen.push({
        commandId: entry.commandId,
        capability: typeof entry.capability === 'string' ? entry.capability : null,
        at: isFiniteNumber(entry.at) ? entry.at : null,
        decision: entry.decision === 'allowed' ? 'allowed' : 'refused',
      });
    }
    base.seen = base.seen.slice(-POWER_RECOVERY_LEDGER_LIMIT);
  }
  if (isPlainObject(input.rate)) {
    for (const [key, times] of Object.entries(input.rate)) {
      if (!Array.isArray(times)) continue;
      base.rate[key] = times.filter((t) => isFiniteNumber(t)).slice(-POWER_RECOVERY_LEDGER_LIMIT);
    }
  }
  if (Array.isArray(input.audit)) {
    base.audit = input.audit.filter((entry) => isPlainObject(entry)).map((entry) => cloneJson(entry)).slice(-POWER_RECOVERY_LEDGER_LIMIT);
  }
  return base;
}

export function accountIsolationKey(account) {
  if (!isPlainObject(account)) return null;
  const issuer = isNonEmptyString(account.issuer) ? account.issuer : null;
  const subject = isNonEmptyString(account.subject) ? account.subject : null;
  if (!issuer || !subject) return null;
  return JSON.stringify([issuer, subject]);
}

export function isSameAccount(left, right) {
  const a = accountIsolationKey(left);
  const b = accountIsolationKey(right);
  return a !== null && b !== null && a === b;
}

export function evaluatePowerCommand(request = {}, context = {}) {
  if (!isPlainObject(request)) fail('powerRecovery/invalid-request', 'evaluatePowerCommand request must be an object');
  if (!isPlainObject(context)) fail('powerRecovery/invalid-context', 'evaluatePowerCommand context must be an object');
  const nowMs = asMs(context.now);
  if (!Number.isFinite(nowMs)) fail('powerRecovery/now-required', 'evaluatePowerCommand requires an injected context.now timestamp');

  const capabilityId = typeof request.capability === 'string' ? request.capability : null;
  const capability = capabilityId ? CAPABILITY_BY_ID.get(capabilityId) ?? null : null;
  const commandId = isNonEmptyString(request.commandId) ? request.commandId : isNonEmptyString(request.id) ? request.id : null;
  const reasons = [];
  const add = (code, detail) => {
    reasons.push(detail === undefined ? { code } : { code, detail });
  };

  if (!commandId) add('command_id_required');
  if (request.explicitOptIn !== true) add('explicit_opt_in_required');
  if (!capability) add('unknown_capability');

  // --- account isolation: issuer + subject are both mandatory -------------
  const authorization = isPlainObject(context.authorization) ? context.authorization : null;
  const requestAccount = isPlainObject(request.account)
    ? { issuer: request.account.issuer, subject: request.account.subject }
    : null;
  const authAccount = authorization
    ? isPlainObject(authorization.account)
      ? { issuer: authorization.account.issuer, subject: authorization.account.subject }
      : { issuer: authorization.issuer, subject: authorization.subject }
    : null;
  const requestKey = accountIsolationKey(requestAccount);
  const authKey = accountIsolationKey(authAccount);
  if (!authorization) add('authorization_required');
  if (requestKey === null || authKey === null) add('account_isolation_required');
  else if (requestKey !== authKey) add('account_mismatch');

  // --- device identity ------------------------------------------------------
  if (!isNonEmptyString(request.deviceId)) add('device_id_required');
  else if (authorization) {
    if (!isNonEmptyString(authorization.deviceId)) add('authorization_device_missing');
    else if (authorization.deviceId !== request.deviceId) add('device_mismatch');
  }
  if (isNonEmptyString(context.target?.deviceId) && context.target.deviceId !== request.deviceId) add('target_device_mismatch');

  // --- one-time pairing (PWR-01) -------------------------------------------
  if (authorization) {
    const pairing = authorization.pairing;
    if (!isPlainObject(pairing)) add('pairing_required');
    else {
      if (pairing.oneTime !== true) add('pairing_not_one_time');
      const consumedMs = asMs(pairing.consumedAt);
      const pairingExpiresMs = asMs(pairing.expiresAt);
      if (!Number.isFinite(consumedMs)) add('pairing_not_redeemed');
      if (!Number.isFinite(pairingExpiresMs)) add('pairing_expiry_required');
      else if (Number.isFinite(consumedMs) && consumedMs > pairingExpiresMs) add('pairing_consumed_after_expiry');
      if (pairing.replayed === true || (isFiniteNumber(pairing.redeemedCount) && pairing.redeemedCount > 1)) add('pairing_replayed');
      if (isNonEmptyString(pairing.deviceId) && pairing.deviceId !== request.deviceId) add('pairing_device_mismatch');
      if (pairing.account != null) {
        const pairingKey = accountIsolationKey(pairing.account);
        if (pairingKey === null || pairingKey !== authKey) add('pairing_account_mismatch');
      }
      if (pairing.kind != null && pairing.kind !== 'qr' && pairing.kind !== 'manual') add('pairing_kind_invalid');
    }

    // --- offline unlink / revocation applies immediately -------------------
    if (authorization.unlinkedAt != null) add('device_unlinked');
    if (authorization.revokedAt != null) add('device_revoked');
    if (authorization.stoppedAt != null) add('stopped');
    if (context.stop === true || (isPlainObject(context.stop) && context.stop.stoppedAt != null)) add('stopped');
    if (context.revoked === true) add('device_revoked');

    // --- scopes: device scope plus workspace scope where required ----------
    const scopes = Array.isArray(authorization.scopes) ? authorization.scopes : [];
    if (capability) {
      if (!scopes.includes(capability.scope)) add('missing_scope', capability.scope);
      if (capability.workspaceScoped) {
        if (!isNonEmptyString(request.workspaceId)) add('workspace_id_required');
        else {
          const workspaceIds = Array.isArray(authorization.workspaceIds) ? authorization.workspaceIds : [];
          if (!workspaceIds.includes(request.workspaceId)) add('workspace_scope_missing');
        }
      }
    }
  }

  // --- expiry: every grant is short-lived and bound to this request ---------
  const expiresMs = asMs(request.expiresAt);
  if (!Number.isFinite(expiresMs)) add('request_expiry_required');
  else if (expiresMs <= nowMs) add('request_expired');
  else if (capability && expiresMs - nowMs > capability.maxRequestTtlMs) add('request_expiry_too_far');

  // --- step-up confirmation (scoped to this command id and fresh) -----------
  if (capability && capability.stepUpRequired) {
    const confirmation = request.confirmation;
    if (!isPlainObject(confirmation) || confirmation.kind !== 'step_up') add('step_up_confirmation_required');
    else {
      const confirmationFor = isNonEmptyString(confirmation.commandId) ? confirmation.commandId : null;
      if (confirmationFor !== commandId) add('step_up_confirmation_mismatch');
      const confirmedMs = asMs(confirmation.confirmedAt);
      if (!Number.isFinite(confirmedMs)) add('step_up_confirmation_time_required');
      else if (confirmedMs > nowMs + 5_000) add('step_up_confirmation_in_future');
      else if (nowMs - confirmedMs > POWER_RECOVERY_STEP_UP_MAX_AGE_MS) add('step_up_confirmation_stale');
      if (confirmation.expiresAt != null) {
        const confirmationExpiresMs = asMs(confirmation.expiresAt);
        if (!Number.isFinite(confirmationExpiresMs) || confirmationExpiresMs <= nowMs) add('step_up_confirmation_expired');
      }
    }
  }

  // --- no delayed destructive commands; no force / security bypass ----------
  for (const key of POWER_RECOVERY_DELAYED_KEYS) {
    if (request[key] != null) add('delayed_commands_not_allowed', key);
  }
  if (request.execute === 'delayed' || request.deferred === true) add('delayed_commands_not_allowed', 'execute');
  if (isPlainObject(request.confirmation) && request.confirmation.notBefore != null) add('delayed_commands_not_allowed', 'confirmation.notBefore');
  if (
    request.force === true ||
    request.forcePowerCut === true ||
    request.bypassLogin === true ||
    request.bypassFileVault === true ||
    request.skipSecurity === true ||
    request.ignoreLid === true
  ) {
    add('security_bypass_not_allowed');
  }

  // --- bounded replay-safe ledger + per-capability rate limit ---------------
  const priorLedger = normalizeLedger(context.ledger);
  if (commandId && priorLedger.seen.some((entry) => entry.commandId === commandId)) add('replay_duplicate');

  let retryAfterMs = null;
  let priorRateTimes = [];
  if (capability) {
    const windowStart = nowMs - capability.rateLimit.windowMs;
    priorRateTimes = (priorLedger.rate[capability.id] ?? []).filter((t) => t > windowStart && t <= nowMs);
    if (priorRateTimes.length >= capability.rateLimit.max) {
      retryAfterMs = Math.max(0, Math.min(...priorRateTimes) + capability.rateLimit.windowMs - nowMs);
      add('rate_limited');
    }
  }

  // --- host capability readiness must already be proven, never assumed ------
  const readiness = isPlainObject(context.readiness)
    ? context.readiness
    : isPlainObject(context.target?.readiness)
      ? context.target.readiness
      : null;
  if (!readiness) add('readiness_required');
  else if (capability) {
    const entry = Array.isArray(readiness.capabilities)
      ? readiness.capabilities.find((c) => isPlainObject(c) && c.id === capability.id) ?? null
      : null;
    if (!entry) add('capability_readiness_missing', capability.id);
    else if (entry.status === 'untested') add('capability_untested');
    else if (entry.status === 'unsupported') add('capability_unsupported');
    else if (entry.status !== 'supported') add('capability_not_supported');
  }

  // --- honest state gate ----------------------------------------------------
  const state = isNonEmptyString(context.state)
    ? context.state
    : isPlainObject(context.powerState) && isNonEmptyString(context.powerState.state)
      ? context.powerState.state
      : null;
  if (!state) add('state_required');
  else if (!POWER_RECOVERY_STATES.includes(state)) add('state_invalid');
  else if (capability) {
    if (state === 'login_or_filevault_required') add('login_or_filevault_required_no_bypass');
    if (!capability.allowedStates.includes(state)) {
      if (capability.id === 'wake' && state === 'confirmed_off') add('wol_is_not_cold_boot');
      else add('state_not_allowed', `${capability.id}:${state}`);
    }
  }

  // --- capability-specific host facts --------------------------------------
  const power = isPlainObject(context.power) ? context.power : null;
  let powerPresent = null;
  if (power) {
    if (power.present === true) powerPresent = true;
    else if (power.present === false) powerPresent = false;
    else if (power.acConnected === true) powerPresent = true;
    else if (isFiniteNumber(power.batteryPercent)) powerPresent = power.batteryPercent > 0;
  }
  const wakeFacts = isPlainObject(context.wake)
    ? context.wake
    : isPlainObject(context.facts?.wake)
      ? context.facts.wake
      : null;
  const relayReport = evaluateRelay(context.relay ?? context.facts?.relay ?? readiness?.relay, { now: nowMs });

  if (capability && capability.id === 'wake') {
    if (powerPresent === false) add('no_power_source');
    else if (powerPresent === null) add('power_state_untested');
    if (wakeFacts == null) add('wake_support_untested');
    else if (wakeFacts.wolSupported === false) add('wake_not_supported');
    else if (wakeFacts.wolSupported !== true) add('wake_support_untested');
    if (!relayReport.usableForWake) add(relayReport.status === 'unsupported' ? 'relay_unavailable' : 'relay_untested');
  }
  if (capability && capability.id === 'ac_restore') {
    if (wakeFacts == null) add('ac_restore_untested');
    else if (wakeFacts.acRestoreSupported === false) add('ac_restore_not_supported');
    else if (wakeFacts.acRestoreSupported !== true) add('ac_restore_untested');
    if (power == null || power.acConnected !== true) add('ac_restore_requires_ac');
  }
  if (capability && capability.requiresAc && (power == null || power.acConnected !== true)) add('ac_required');
  if (capability && capability.requiresDrain) {
    const drain = isPlainObject(context.drain) ? context.drain : null;
    if (!drain || drain.completed !== true) add('drain_required');
    else if (isFiniteNumber(drain.remainingJobs) && drain.remainingJobs > 0) add('drain_incomplete');
  }

  const allowed = reasons.length === 0;
  const reasonCodes = reasons.map((r) => r.code);

  // Fresh, bounded next ledger — the caller's ledger is never mutated.
  const nextRate = { ...priorLedger.rate };
  let newRateTimes = priorRateTimes;
  if (allowed && capability) {
    const windowStart = nowMs - capability.rateLimit.windowMs;
    newRateTimes = [...priorRateTimes.filter((t) => t > windowStart && t <= nowMs), nowMs].slice(-POWER_RECOVERY_LEDGER_LIMIT);
    nextRate[capability.id] = newRateTimes;
  }
  const auditEntry = {
    at: isoOrNull(nowMs),
    commandId,
    capability: capability ? capability.id : capabilityId,
    deviceId: isNonEmptyString(request.deviceId) ? request.deviceId : null,
    accountKey: authKey,
    decision: allowed ? 'allowed' : 'refused',
    reasonCodes,
  };
  const nextLedger = {
    schema: POWER_RECOVERY_LEDGER_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    seen: [
      ...priorLedger.seen,
      ...(commandId ? [{ commandId, capability: capability ? capability.id : capabilityId, at: nowMs, decision: allowed ? 'allowed' : 'refused' }] : []),
    ].slice(-POWER_RECOVERY_LEDGER_LIMIT),
    rate: nextRate,
    audit: [...priorLedger.audit, auditEntry].slice(-POWER_RECOVERY_LEDGER_LIMIT),
  };
  let grant = null;
  if (allowed && capability) {
    const remaining = Math.max(0, capability.rateLimit.max - newRateTimes.length);
    const limitations = ['synthetic_only', 'no_live_action_performed', 'immediate_only'];
    if (capability.id === 'wake') limitations.push('wol_is_not_cold_boot', 'no_boot_guarantee');
    if (capability.id === 'keep_awake') limitations.push('temporary_on_ac');
    grant = {
      commandId,
      capability: capability.id,
      scope: capability.scope,
      deviceId: request.deviceId,
      workspaceId: capability.workspaceScoped ? request.workspaceId : null,
      accountKey: authKey,
      issuedAt: isoOrNull(nowMs),
      expiresAt: isoOrNull(expiresMs),
      executeImmediately: true,
      maxUses: 1,
      stepUpVerified: capability.stepUpRequired,
      drainCompletedBeforeExecute: capability.requiresDrain,
      rateLimitRemaining: remaining,
      limitations,
    };
  }

  return deepFreeze({
    schema: POWER_RECOVERY_COMMAND_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    syntheticOnly: true,
    evaluatedAt: isoOrNull(nowMs),
    commandId,
    capability: capability ? capability.id : capabilityId,
    decision: allowed ? 'allowed' : 'refused',
    allowed,
    reasons,
    retryAfterMs,
    grant,
    audit: auditEntry,
    ledger: nextLedger,
  });
}

// ===========================================================================
// 5. Battery / thermal thresholds + bounded watchdog (PWR-06 / PWR-RECOVERY)
// ===========================================================================

export const POWER_RECOVERY_THRESHOLDS = Object.freeze({
  battery: Object.freeze({
    notifyPercent: 20,
    throttlePercent: 15,
    drainPercent: 10,
    checkpointPercent: 7,
    stopPercent: 5,
  }),
  thermal: Object.freeze({
    notifyC: 80,
    throttleC: 90,
    drainC: 100,
    checkpointC: 105,
    criticalC: 110,
  }),
});

export const POWER_RECOVERY_THRESHOLD_STAGES = Object.freeze(['ok', 'notify', 'throttle', 'drain', 'checkpoint', 'exhausted']);
const STAGE_RANK = Object.freeze({ ok: 0, notify: 1, throttle: 2, drain: 3, checkpoint: 4, exhausted: 5 });
const PRESSURE_FLOOR = Object.freeze({ nominal: 'ok', fair: 'notify', serious: 'throttle', critical: 'checkpoint' });

function resolveThresholds(overrides) {
  const resolved = {
    battery: { ...POWER_RECOVERY_THRESHOLDS.battery },
    thermal: { ...POWER_RECOVERY_THRESHOLDS.thermal },
  };
  if (overrides == null) return resolved;
  if (!isPlainObject(overrides)) fail('powerRecovery/invalid-thresholds', 'thresholds must be an object');
  for (const [section, values] of Object.entries(overrides)) {
    if (!(section in resolved)) fail('powerRecovery/invalid-thresholds', `unknown threshold section: ${section}`);
    if (!isPlainObject(values)) fail('powerRecovery/invalid-thresholds', `${section} thresholds must be an object`);
    for (const [key, value] of Object.entries(values)) {
      if (!(key in resolved[section])) fail('powerRecovery/invalid-thresholds', `unknown threshold: ${section}.${key}`);
      if (!isFiniteNumber(value) || value < 0 || value > 150) fail('powerRecovery/invalid-thresholds', `${section}.${key} must be a finite number in 0..150`);
      resolved[section][key] = value;
    }
  }
  const b = resolved.battery;
  if (!(b.notifyPercent > b.throttlePercent && b.throttlePercent > b.drainPercent && b.drainPercent > b.checkpointPercent && b.checkpointPercent > b.stopPercent)) {
    fail('powerRecovery/invalid-thresholds', 'battery thresholds must satisfy notify > throttle > drain > checkpoint > stop');
  }
  const t = resolved.thermal;
  if (!(t.notifyC < t.throttleC && t.throttleC < t.drainC && t.drainC < t.checkpointC && t.checkpointC < t.criticalC)) {
    fail('powerRecovery/invalid-thresholds', 'thermal thresholds must satisfy notify < throttle < drain < checkpoint < critical');
  }
  return resolved;
}

export function evaluatePowerThresholds(input = {}, options = {}) {
  if (!isPlainObject(input)) fail('powerRecovery/invalid-input', 'evaluatePowerThresholds input must be an object');
  const thresholds = resolveThresholds(options.thresholds);
  const battery = isPlainObject(input.battery) ? input.battery : null;
  const thermal = isPlainObject(input.thermal) ? input.thermal : null;
  const notes = [];
  const triggers = [];
  let assessed = false;

  if (battery) {
    const suspended = battery.onAc === true || battery.acConnected === true || battery.charging === true;
    if (battery.present === false) notes.push('battery_not_present');
    else if (suspended) notes.push('battery_thresholds_suspended_on_ac');
    else if (!isFiniteNumber(battery.percent)) notes.push('battery_percent_untested');
    else {
      assessed = true;
      const percent = battery.percent;
      const b = thresholds.battery;
      let stage = 'ok';
      let threshold = null;
      if (percent <= b.stopPercent) { stage = 'exhausted'; threshold = b.stopPercent; }
      else if (percent <= b.checkpointPercent) { stage = 'checkpoint'; threshold = b.checkpointPercent; }
      else if (percent <= b.drainPercent) { stage = 'drain'; threshold = b.drainPercent; }
      else if (percent <= b.throttlePercent) { stage = 'throttle'; threshold = b.throttlePercent; }
      else if (percent <= b.notifyPercent) { stage = 'notify'; threshold = b.notifyPercent; }
      if (stage !== 'ok') triggers.push({ source: 'battery', kind: 'percent', value: percent, threshold, stage });
    }
  } else notes.push('battery_facts_not_reported');

  if (thermal) {
    const pressure = thermal.pressure;
    const tempC = isFiniteNumber(thermal.temperatureC) ? thermal.temperatureC : null;
    let tempStage = 'ok';
    if (tempC != null) {
      assessed = true;
      const t = thresholds.thermal;
      if (tempC >= t.criticalC) tempStage = 'exhausted';
      else if (tempC >= t.checkpointC) tempStage = 'checkpoint';
      else if (tempC >= t.drainC) tempStage = 'drain';
      else if (tempC >= t.throttleC) tempStage = 'throttle';
      else if (tempC >= t.notifyC) tempStage = 'notify';
      if (tempStage !== 'ok') triggers.push({ source: 'thermal', kind: 'temperatureC', value: tempC, threshold: null, stage: tempStage });
    }
    if (typeof pressure === 'string' && pressure in PRESSURE_FLOOR) {
      assessed = true;
      const pressureStage = PRESSURE_FLOOR[pressure];
      if (STAGE_RANK[pressureStage] > STAGE_RANK[tempStage]) tempStage = pressureStage;
      if (STAGE_RANK[pressureStage] > 0) triggers.push({ source: 'thermal', kind: 'pressure', value: pressure, threshold: null, stage: pressureStage });
    }
    if (tempC == null && typeof pressure !== 'string') notes.push('thermal_facts_untested');
  } else notes.push('thermal_facts_not_reported');

  let stage = 'untested';
  let rank = -1;
  if (assessed) {
    stage = 'ok';
    for (const trigger of triggers) {
      if (STAGE_RANK[trigger.stage] > STAGE_RANK[stage]) stage = trigger.stage;
    }
    rank = STAGE_RANK[stage];
  }

  const actions = {
    notify: rank >= 1,
    throttle: rank >= 2,
    drain: rank >= 3,
    checkpoint: rank >= 4,
    stopStartingNewWork: rank >= 3,
    stopAllWork: rank >= 5,
  };

  return deepFreeze({
    schema: POWER_RECOVERY_THRESHOLD_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    syntheticOnly: true,
    assessed,
    stage,
    rank,
    triggers,
    actions,
    checkpointRequired: rank >= 4,
    checkpointBeforeExhaustion: rank >= 4,
    exhausted: rank >= 5,
    thresholds,
    notes,
  });
}

export const POWER_RECOVERY_WATCHDOG_POLICY = Object.freeze({
  maxRestarts: 3,
  maxReconnects: 6,
  windowMs: 30 * 60_000,
  baseDelayMs: 30_000,
  maxDelayMs: 5 * 60_000,
  bootStallMs: 5 * 60_000,
});

function resolveWatchdogPolicy(overrides) {
  const policy = { ...POWER_RECOVERY_WATCHDOG_POLICY };
  if (overrides == null) return policy;
  if (!isPlainObject(overrides)) fail('powerRecovery/invalid-policy', 'watchdog policy must be an object');
  for (const [key, value] of Object.entries(overrides)) {
    if (!(key in policy)) fail('powerRecovery/invalid-policy', `unknown watchdog policy key: ${key}`);
    if (!isFiniteNumber(value) || value < 0 || !Number.isInteger(value)) fail('powerRecovery/invalid-policy', `watchdog policy ${key} must be a non-negative integer`);
    policy[key] = value;
  }
  if (policy.windowMs <= 0 || policy.baseDelayMs < 0 || policy.maxDelayMs < policy.baseDelayMs) {
    fail('powerRecovery/invalid-policy', 'watchdog policy windowMs/baseDelayMs/maxDelayMs are not coherent');
  }
  return policy;
}

export function planWatchdogRecovery(input = {}, options = {}) {
  if (!isPlainObject(input)) fail('powerRecovery/invalid-input', 'planWatchdogRecovery input must be an object');
  if (!isPlainObject(options)) fail('powerRecovery/invalid-options', 'planWatchdogRecovery options must be an object');
  const nowMs = asMs(input.now);
  if (!Number.isFinite(nowMs)) fail('powerRecovery/now-required', 'planWatchdogRecovery requires input.now');
  const policy = resolveWatchdogPolicy(options.policy);
  const state = typeof input.state === 'string' ? input.state : null;
  if (!state || !POWER_RECOVERY_STATES.includes(state)) fail('powerRecovery/invalid-state', 'input.state must be a known power state');

  const history = Array.isArray(input.history) ? input.history.filter((h) => isPlainObject(h)) : [];
  const inWindow = (action) =>
    history.filter((h) => {
      if (h.action !== action) return false;
      const at = asMs(h.at);
      return Number.isFinite(at) && at > nowMs - policy.windowMs && at <= nowMs;
    }).sort((a, b) => asMs(a.at) - asMs(b.at));

  const restarts = inWindow('restart');
  const reconnects = inWindow('reconnect');
  const checkpoint = isPlainObject(input.checkpoint) ? input.checkpoint : null;
  const checkpointReady = checkpoint != null && checkpoint.complete === true && isNonEmptyString(checkpoint.id) === true;
  const power = isPlainObject(input.power) ? input.power : null;
  let powerAvailable = null;
  if (power) {
    if (power.present === true) powerAvailable = true;
    else if (power.present === false) powerAvailable = false;
    else if (power.acConnected === true) powerAvailable = true;
    else if (isFiniteNumber(power.batteryPercent)) powerAvailable = power.batteryPercent > 0;
  }

  const base = {
    schema: POWER_RECOVERY_WATCHDOG_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    syntheticOnly: true,
    asOf: isoOrNull(nowMs),
    state,
    policy,
    bounds: {
      windowMs: policy.windowMs,
      restartsInWindow: restarts.length,
      reconnectsInWindow: reconnects.length,
      maxRestarts: policy.maxRestarts,
      maxReconnects: policy.maxReconnects,
    },
  };

  const result = (action, allowed, reason, extra = {}) =>
    deepFreeze({
      ...base,
      action,
      allowed,
      reason,
      delayMs: 0,
      nextEligibleAt: null,
      requiresReevaluation: true,
      resumeFromCheckpointId: null,
      ...extra,
    });

  if (input.stopped === true || input.stop === true || input.revoked === true) {
    return result('stop', false, input.revoked === true ? 'revoked' : 'stop_respected');
  }
  if (state === 'login_or_filevault_required') return result('wait', false, 'login_or_filevault_required_no_bypass');
  if (state === 'sleep') return result('wait', false, 'sleeping_no_restart');
  if (state === 'confirmed_off') return result('wait', false, 'confirmed_off_no_watchdog_restart');
  if (state === 'wake_requested') return result('wait', false, 'wake_in_progress');

  if (state === 'ready') {
    if (!checkpointReady) return result('none', false, 'no_complete_checkpoint');
    if (input.reconciled !== true) return result('wait', false, 'reconcile_uncertain_effects_before_resume');
    return result('safe_resume', true, 'safe_resume_from_checkpoint', {
      resumeFromCheckpointId: checkpoint.id,
    });
  }

  if (state === 'booting') {
    const bootStartedMs = asMs(input.bootStartedAt);
    const stalled =
      input.stalled === true ||
      (Number.isFinite(bootStartedMs) && nowMs - bootStartedMs >= policy.bootStallMs && input.stalled !== false);
    if (!stalled) return result('wait', false, 'boot_in_progress');
    if (!checkpointReady) return result('wait', false, 'checkpoint_required_before_restart');
    if (powerAvailable === false) return result('wait', false, 'no_power_source_for_restart');
    if (powerAvailable === null) return result('wait', false, 'power_state_untested');
    if (restarts.length >= policy.maxRestarts) {
      const earliest = asMs(restarts[0].at);
      return result('exhausted', false, 'restart_budget_exhausted', {
        nextEligibleAt: isoOrNull(earliest + policy.windowMs),
      });
    }
    const delayMs = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** restarts.length);
    return result('restart', true, 'bounded_watchdog_restart', {
      delayMs,
      nextEligibleAt: isoOrNull(nowMs + delayMs),
    });
  }

  if (state === 'unreachable') {
    if (reconnects.length >= policy.maxReconnects) {
      const earliest = asMs(reconnects[0].at);
      return result('exhausted', false, 'reconnect_budget_exhausted', {
        nextEligibleAt: isoOrNull(earliest + policy.windowMs),
      });
    }
    const delayMs = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** reconnects.length);
    return result('reconnect', true, 'bounded_reconnect', {
      delayMs,
      nextEligibleAt: isoOrNull(nowMs + delayMs),
    });
  }

  return result('none', false, 'no_watchdog_action');
}

// ===========================================================================
// 6. Portable workload transfer (PWR-07) — fencing, reconciliation, no dupes
// ===========================================================================

export const POWER_RECOVERY_NON_IDEMPOTENT_EFFECTS = Object.freeze(['push', 'deploy', 'migration']);

export function evaluateWorkloadTransfer(input = {}) {
  if (!isPlainObject(input)) fail('powerRecovery/invalid-input', 'evaluateWorkloadTransfer input must be an object');
  const reasons = [];
  const add = (code, detail) => {
    reasons.push(detail === undefined ? { code } : { code, detail });
  };
  const work = isPlainObject(input.work) ? input.work : null;
  const source = isPlainObject(input.source) ? input.source : null;
  const target = isPlainObject(input.target) ? input.target : null;
  if (!work) fail('powerRecovery/invalid-work', 'evaluateWorkloadTransfer requires work');
  if (!source || !target) fail('powerRecovery/invalid-host', 'evaluateWorkloadTransfer requires source and target hosts');

  if (work.kind !== 'portable' && work.portable !== true) add('work_not_portable');
  if (input.stop === true || (isPlainObject(input.stop) && input.stop.stoppedAt != null) || source.stopped === true) add('stop_respected');
  if (input.revoked === true || source.revoked === true || target.revoked === true) add('revoked');

  const sourceKey = accountIsolationKey(source.account);
  const targetKey = accountIsolationKey(target.account);
  if (sourceKey === null || targetKey === null) add('account_isolation_required');
  else if (sourceKey !== targetKey) add('account_mismatch');

  if (!isNonEmptyString(target.deviceId)) add('target_device_id_required');
  else if (target.deviceId === source.deviceId) add('same_host_target');
  if (target.eligible !== true) add('target_not_eligible');
  if (target.authorized !== true) add('target_not_authorized');
  // F3: scopes must be an explicit array containing the workload-transfer
  // scope. Missing / null / non-array scopes fail closed like an empty list.
  if (!Array.isArray(target.scopes) || !target.scopes.includes(POWER_RECOVERY_SCOPES.WORKLOAD_TRANSFER)) {
    add('target_scope_missing');
  }
  if (target.state !== 'ready') add('target_not_ready');
  if (target.readiness != null) {
    const entry = Array.isArray(target.readiness?.capabilities)
      ? target.readiness.capabilities.find((c) => isPlainObject(c) && c.id === 'workload_transfer') ?? null
      : null;
    if (!entry) add('target_capability_untested');
    else if (entry.status === 'untested') add('target_capability_untested');
    else if (entry.status === 'unsupported') add('target_capability_unsupported');
    else if (entry.status !== 'supported') add('target_capability_unsupported');
  } else add('target_readiness_required');

  if (input.reconciled === false) add('reconcile_uncertain_effects_before_retry');

  // --- fencing: every transfer gets a strictly newer writer epoch -----------
  const tokenCandidates = [
    work.fencingToken,
    work.fencingEpoch,
    source.fencingToken,
    source.writerEpoch,
    target.fencingEpoch,
    target.fencingToken,
    input.activeWriter?.fencingToken,
  ].filter((value) => isFiniteNumber(value));
  const previousTokens = [...new Set(tokenCandidates)];
  const previousEpoch = previousTokens.length > 0 ? Math.max(...previousTokens) : 0;
  const nextEpoch = Math.floor(previousEpoch) + 1;

  // --- effect ledger: uncertain effects block retry; applied ones are skipped
  const effects = Array.isArray(work.effects) ? work.effects : [];
  const uncertain = [];
  const toRun = [];
  const skipped = [];
  const deduplicated = [];
  const seenEffectFingerprints = new Map();
  for (const effect of effects) {
    if (!isPlainObject(effect) || !isNonEmptyString(effect.id)) fail('powerRecovery/invalid-effect', 'each work effect requires a non-empty id');
    const kind = isNonEmptyString(effect.kind) ? effect.kind : 'unknown';
    const status = effect.status;
    // F4: one effect id can appear at most once in the batch. Identical repeats
    // are deduplicated; repeats that disagree on kind/status/key are refused.
    const fingerprint = JSON.stringify([effect.id, kind, status ?? null, effect.idempotencyKey ?? null]);
    const seenFingerprint = seenEffectFingerprints.get(effect.id);
    if (seenFingerprint !== undefined) {
      if (seenFingerprint !== fingerprint) add('duplicate_effect_id_conflict', effect.id);
      deduplicated.push({ effectId: effect.id, kind, reason: 'duplicate_effect_id' });
      continue;
    }
    seenEffectFingerprints.set(effect.id, fingerprint);
    if (status === 'confirmed_applied') {
      skipped.push({ effectId: effect.id, kind, reason: 'already_applied' });
    } else if (status === 'confirmed_not_applied' || status === 'pending' || status === 'planned' || status === undefined || status === null) {
      const nonIdempotent = POWER_RECOVERY_NON_IDEMPOTENT_EFFECTS.includes(kind);
      if (nonIdempotent && !isNonEmptyString(effect.idempotencyKey)) add('idempotency_key_required', effect.id);
      toRun.push({ effectId: effect.id, kind, nonIdempotent, idempotencyKey: effect.idempotencyKey ?? null });
    } else if (status === 'uncertain' || status === 'unknown') {
      uncertain.push({ effectId: effect.id, kind, reason: 'effect_uncertain' });
    } else {
      uncertain.push({ effectId: effect.id, kind, reason: 'effect_state_unrecognized' });
    }
  }
  if (uncertain.length > 0) add('reconcile_uncertain_effects_first');

  // --- effects already applied elsewhere must never replay ------------------
  const targetApplied = Array.isArray(target.appliedEffectIds) ? target.appliedEffectIds : [];
  for (const pending of [...toRun]) {
    if (targetApplied.includes(pending.effectId)) {
      skipped.push({ effectId: pending.effectId, kind: pending.kind, reason: 'already_applied_on_target' });
      toRun.splice(toRun.indexOf(pending), 1);
    }
  }

  const allowed = reasons.length === 0;
  const checkpoint = isPlainObject(work.checkpoint) ? work.checkpoint : null;
  const resumeFromCheckpointId =
    checkpoint && checkpoint.complete === true && isNonEmptyString(checkpoint.id) ? checkpoint.id : null;

  return deepFreeze({
    schema: POWER_RECOVERY_TRANSFER_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    syntheticOnly: true,
    executed: false,
    decision: allowed ? 'allowed' : 'refused',
    allowed,
    reasons,
    workId: isNonEmptyString(work.id) ? work.id : null,
    portable: work.kind === 'portable' || work.portable === true,
    source: { deviceId: source.deviceId ?? null, accountKey: sourceKey },
    target: {
      deviceId: target.deviceId ?? null,
      accountKey: targetKey,
      eligible: target.eligible === true,
      authorized: target.authorized === true,
      ready: target.state === 'ready',
    },
    fencing: {
      epoch: nextEpoch,
      previousTokens,
      staleWriterFenced: true,
      staleWriterTokenBehaviour: 'refuse_any_token_below_epoch',
    },
    reconciliation: {
      required: uncertain.length > 0 || input.reconciled === false,
      uncertainEffects: uncertain,
      reconciledInput: input.reconciled === true,
    },
    effectsToRun: toRun,
    effectsSkipped: skipped,
    effectsDeduplicated: deduplicated,
    resumeFromCheckpointId,
    stopRespected: reasons.some((r) => r.code === 'stop_respected'),
    duplicateGuard: {
      skipApplied: true,
      uncertainBlocksRetry: true,
      nonIdempotentRequiresKey: true,
      nonIdempotentKinds: POWER_RECOVERY_NON_IDEMPOTENT_EFFECTS,
      dedupeById: true,
      conflictingDuplicateIdsRefused: true,
    },
  });
}

// ===========================================================================
// 7. Per-model recovery matrix (PWR-08 / PWR-MATRIX)
// ===========================================================================

export const POWER_RECOVERY_MATRIX_CASES = Object.freeze([
  Object.freeze({ id: 'ac-lid-open-wifi-sleep', powerSource: 'ac', lid: 'open', network: 'wifi', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: null }),
  Object.freeze({ id: 'ac-lid-closed-wifi-sleep', powerSource: 'ac', lid: 'closed', network: 'wifi', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: null }),
  Object.freeze({ id: 'battery-lid-open-wifi-sleep', powerSource: 'battery', lid: 'open', network: 'wifi', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: null }),
  Object.freeze({ id: 'battery-lid-closed-wifi-sleep', powerSource: 'battery', lid: 'closed', network: 'wifi', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: null }),
  Object.freeze({ id: 'ac-lid-closed-ethernet-sleep', powerSource: 'ac', lid: 'closed', network: 'ethernet', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: null }),
  Object.freeze({ id: 'battery-lid-closed-ethernet-sleep', powerSource: 'battery', lid: 'closed', network: 'ethernet', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: null }),
  Object.freeze({ id: 'battery-lid-closed-wifi-deep-sleep', powerSource: 'battery', lid: 'closed', network: 'wifi', sleepMode: 'deep_sleep', chargerReturn: false, mobileOffLan: false, failure: null }),
  Object.freeze({ id: 'battery-charger-return', powerSource: 'battery', lid: 'closed', network: 'wifi', sleepMode: 'sleep', chargerReturn: true, mobileOffLan: false, failure: null }),
  Object.freeze({ id: 'battery-mobile-off-lan', powerSource: 'battery', lid: 'closed', network: 'wifi', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: true, failure: null }),
  Object.freeze({ id: 'relay-down', powerSource: 'ac', lid: 'closed', network: 'wifi', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: 'relay_down' }),
  Object.freeze({ id: 'both-asleep', powerSource: 'battery', lid: 'closed', network: 'wifi', sleepMode: 'deep_sleep', chargerReturn: false, mobileOffLan: false, failure: 'both_asleep' }),
  Object.freeze({ id: 'lost-power-network', powerSource: 'battery', lid: 'closed', network: 'wifi', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: 'lost_power_network' }),
  Object.freeze({ id: 'locked-boot', powerSource: 'ac', lid: 'closed', network: 'wifi', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: 'locked_boot' }),
  Object.freeze({ id: 'stale-reconnect', powerSource: 'ac', lid: 'closed', network: 'wifi', sleepMode: 'sleep', chargerReturn: false, mobileOffLan: false, failure: 'stale_reconnect' }),
]);

export function buildPowerRecoveryMatrix(input = {}) {
  if (!isPlainObject(input)) fail('powerRecovery/invalid-input', 'buildPowerRecoveryMatrix input must be an object');
  // W629-O1 / SW-630: same normalizer as readiness — a single evidence object
  // is one-element evidence, never silently dropped while readiness accepts it.
  const evidenceList = normalizePowerRecoveryEvidence(input.evidence);
  const rows = [];

  for (const model of POWER_RECOVERY_MODELS) {
    for (const scenario of POWER_RECOVERY_MATRIX_CASES) {
      let status = 'untested';
      let recoveryMs = null;
      let dataLoss = null;
      let accepted = 0;
      const reasons = [];
      let lastRejectedReason = null;
      for (const raw of evidenceList) {
        if (!isPlainObject(raw)) continue;
        if (raw.modelId !== model.id || raw.caseId !== scenario.id) continue;
        if (raw.architecture !== model.architecture) {
          reasons.push({ code: 'architecture_mismatch' });
          lastRejectedReason = 'architecture_mismatch';
          continue;
        }
        if (raw.kind === 'synthetic') {
          reasons.push({ code: 'synthetic_evidence_not_hardware' });
          lastRejectedReason = 'synthetic_evidence_not_hardware';
          continue;
        }
        if (raw.kind !== 'hardware') {
          reasons.push({ code: 'evidence_kind_invalid' });
          lastRejectedReason = 'evidence_kind_invalid';
          continue;
        }
        if (raw.buildArchitecture != null && raw.buildArchitecture !== 'universal' && raw.buildArchitecture !== model.architecture) {
          reasons.push({ code: 'build_architecture_incompatible' });
          lastRejectedReason = 'build_architecture_incompatible';
          continue;
        }
        accepted += 1;
        // F7: any failed matching hardware test is sticky unsupported in the
        // matrix too; a later or earlier pass cannot re-promote the row.
        if (raw.passed === true) {
          if (status !== 'unsupported') {
            status = 'supported';
            recoveryMs = isFiniteNumber(raw.recoveryMs) ? raw.recoveryMs : null;
            dataLoss = raw.dataLoss ?? null;
          }
        } else {
          status = 'unsupported';
          recoveryMs = null;
          dataLoss = null;
        }
      }
      rows.push({
        modelId: model.id,
        modelLabel: model.label,
        platform: model.platform,
        architecture: model.architecture,
        caseId: scenario.id,
        powerSource: scenario.powerSource,
        lid: scenario.lid,
        network: scenario.network,
        sleepMode: scenario.sleepMode,
        chargerReturn: scenario.chargerReturn,
        mobileOffLan: scenario.mobileOffLan,
        failure: scenario.failure,
        status,
        recoveryMs,
        dataLoss,
        acceptedHardwareEvidence: accepted,
        reasons,
        untestedReason: status === 'untested' ? lastRejectedReason ?? 'no_matching_hardware_evidence' : null,
      });
    }
  }

  const modelSummaries = POWER_RECOVERY_MODELS.map((model) => {
    const modelRows = rows.filter((row) => row.modelId === model.id);
    const supported = modelRows.filter((row) => row.status === 'supported').length;
    const unsupported = modelRows.filter((row) => row.status === 'unsupported').length;
    const untested = modelRows.filter((row) => row.status === 'untested').length;
    let status = 'untested';
    if (supported === modelRows.length) status = 'supported';
    else if (supported > 0) status = 'partial';
    else if (unsupported === modelRows.length) status = 'unsupported';
    return {
      modelId: model.id,
      label: model.label,
      architecture: model.architecture,
      role: model.role,
      status,
      supported,
      unsupported,
      untested,
      total: modelRows.length,
    };
  });

  return deepFreeze({
    schema: POWER_RECOVERY_MATRIX_SCHEMA,
    version: POWER_RECOVERY_VERSION,
    syntheticOnly: true,
    rows,
    models: modelSummaries,
    summary: {
      models: POWER_RECOVERY_MODELS.length,
      scenariosPerModel: POWER_RECOVERY_MATRIX_CASES.length,
      totalRows: rows.length,
      supported: rows.filter((row) => row.status === 'supported').length,
      unsupported: rows.filter((row) => row.status === 'unsupported').length,
      untested: rows.filter((row) => row.status === 'untested').length,
    },
  });
}

// A small explicit reminder for consumers: the simulator status is not action
// evidence. Never write a real "power action succeeded" record from this model.
export const POWER_RECOVERY_LIMITS = Object.freeze({
  syntheticOnly: true,
  probesPerformed: false,
  realPowerActions: 0,
  realNetworkActions: 0,
  hardwareEvidenceRequiredForSupported: true,
  syntheticEvidencePromotesHardware: false,
  woLEqualsColdBoot: false,
  bootPromiseWithoutPower: false,
  publicPortsAllowed: false,
  delayedDestructiveCommandsAllowed: false,
  forcedPowerCutsAllowed: false,
  securityBypassAllowed: false,
});

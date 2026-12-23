/**
 * V7.1 P0-07 / P0-12 — pure deterministic Execution Readiness evaluator.
 *
 * This module answers ONE question honestly: "given the effective runtime
 * configuration and the evidence actually observed right now, may work run
 * supervised, and may it run unattended?"
 *
 * It is a pure decision layer. It never reads a wall clock (every call takes an
 * explicit `now`), never touches fs/network/db/timers/randomness, never mutates
 * its inputs and always returns a deeply frozen snapshot. Identical inputs at
 * the same `now` always produce byte-identical JSON.
 *
 * Design rules:
 *   - EFFECTIVE runtime configuration is the only proof a flag is ON or OFF.
 *     A code default is NOT an observation: a flag whose value comes only from
 *     the code default (or is missing) is `Unknown`, never `Enabled`/`Disabled`.
 *     Every value carries its source + `observedAt`; stale/future-dated
 *     evidence is invalidated to `Unknown` instead of being reused.
 *   - Every check returns one of `Enabled | Disabled | Unknown | Degraded |
 *     Blocked`, a factual `evidence` object with its summary and timestamps,
 *     and AT MOST ONE `remedy` (null only when `Enabled`).
 *   - `unattendedAllowed` is true only when every check in the (configurable)
 *     required list is `Enabled`. Missing/unknown mandatory evidence blocks
 *     unattended readiness. Optional controls (Night Shift executor, managed
 *     model unload, and egress unless the caller adds it to the required list)
 *     are reported separately and do not block.
 *   - `supervisedReady` is true unless a required check is hard `Blocked`.
 *   - `recheckExecutionReadiness(previous, patch)` re-evaluates with fresh
 *     evidence (`now` + patched observations/config) and reports exactly what
 *     changed. Staleness invalidates old evidence, so a wake/resume with no
 *     fresh observation cannot stay `Enabled`.
 *
 * Directive anchors: P0-07 (Execution Readiness surface, effective installed
 * flags, block unattended when mandatory protections are ineffective,
 * contention/low-disk/wake tests) and P0-12 (no fabricated elapsed/readiness
 * evidence; safeguards holding is reported as NOT ready, not as success).
 *
 * Inputs are documented in `docs/implementation/workstreams/v7-p007-readiness.md`.
 * Nothing here is wired to HTTP/UI/storage or to the existing runtime status
 * routes — a later slice supplies observations derived from those routes.
 */

export const EXECUTION_READINESS_SCHEMA = 'shall.executionReadiness.snapshot.v1';
export const EXECUTION_READINESS_VERSION = 1;

export const READINESS_STATUSES = Object.freeze(['Enabled', 'Disabled', 'Unknown', 'Degraded', 'Blocked']);
export const READINESS_OVERALL_STATUSES = Object.freeze(['Ready', 'Degraded', 'Unknown', 'Blocked']);

/** The six opt-in/effective flags the readiness surface must expose. */
export const READINESS_FLAG_IDS = Object.freeze([
  'SHALL_V7_HARDWARE_ENFORCEMENT',
  'SHALL_V7_BUDGET_ENFORCEMENT',
  'SHALL_V7_WATCHDOG_ADMISSION_BLOCK',
  'SHALL_NIGHT_SHIFT_EXECUTOR',
  'SHALL_V7_HARDWARE_UNLOAD',
  'SHALL_V7_EGRESS_ENFORCEMENT',
]);

/** The six observed conditions the readiness surface must expose. */
export const READINESS_OBSERVATION_IDS = Object.freeze([
  'hostPressure',
  'backup',
  'identity',
  'leases',
  'permissions',
  'stopPath',
]);

export const READINESS_CHECK_IDS = Object.freeze([...READINESS_FLAG_IDS, ...READINESS_OBSERVATION_IDS]);

export const READINESS_CHECK_LABELS = Object.freeze({
  SHALL_V7_HARDWARE_ENFORCEMENT: 'Hardware enforcement (scheduler claim cap)',
  SHALL_V7_BUDGET_ENFORCEMENT: 'Global budget enforcement',
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: 'Watchdog admission block',
  SHALL_NIGHT_SHIFT_EXECUTOR: 'Night Shift executor',
  SHALL_V7_HARDWARE_UNLOAD: 'Managed hardware idle-model unload',
  SHALL_V7_EGRESS_ENFORCEMENT: 'Egress enforcement',
  hostPressure: 'Host availability, thermal, memory and disk',
  backup: 'Backup freshness and last verified restore',
  identity: 'Owner identity and authentication',
  leases: 'Active execution leases',
  permissions: 'Permissions and grants',
  stopPath: 'Stop path and emergency control',
});

/**
 * Default mandatory protections for unattended work. The list is configurable
 * through `policy.requiredForUnattended`; `SHALL_NIGHT_SHIFT_EXECUTOR`,
 * `SHALL_V7_HARDWARE_UNLOAD` and (by default) `SHALL_V7_EGRESS_ENFORCEMENT`
 * are optional/advisory. A caller that can send work off the machine should
 * add `SHALL_V7_EGRESS_ENFORCEMENT` to the required list.
 */
export const EXECUTION_READINESS_DEFAULT_REQUIRED = Object.freeze([
  'SHALL_V7_HARDWARE_ENFORCEMENT',
  'SHALL_V7_BUDGET_ENFORCEMENT',
  'SHALL_V7_WATCHDOG_ADMISSION_BLOCK',
  'hostPressure',
  'backup',
  'identity',
  'leases',
  'permissions',
  'stopPath',
]);

export const EXECUTION_READINESS_POLICY_DEFAULTS = Object.freeze({
  requiredForUnattended: EXECUTION_READINESS_DEFAULT_REQUIRED,
  maxObservationAgeMs: 5 * 60_000,
  maxConfigAgeMs: 5 * 60_000,
  futureSkewMs: 60_000,
  maxBackupAgeMs: 7 * 24 * 60 * 60_000,
  maxVerifiedRestoreAgeMs: 30 * 24 * 60 * 60_000,
  memoryFreeCautionPercent: 20,
  memoryFreeCriticalPercent: 10,
  diskMinFreePercent: 5,
  diskWarnFreePercent: 10,
});

/**
 * Sources that attest an EFFECTIVE runtime value (read from the installed
 * environment / createApp options / the running process). Comparisons are
 * lower-cased. A `code-default` / `default` / `assumed` / missing source is
 * NOT an effective observation and is reported as `Unknown`.
 */
export const TRUSTED_EFFECTIVE_SOURCES = Object.freeze([
  'installed',
  'env',
  'environment',
  'createapp',
  'create-app',
  'runtime',
  'effective',
  'process-env',
  'process.env',
  'cli',
  'owner',
  'config',
]);

const SOURCE_ALIASES = new Map([['createApp', 'createapp'], ['create-app', 'createapp']]);

export class ExecutionReadinessError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ExecutionReadinessError';
    this.code = code;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Deterministic time parsing: epoch ms, Date, or a zone-qualified ISO-8601
 * string (a string without an explicit zone is rejected rather than being
 * interpreted in the host's local timezone).
 */
export function readinessTimeMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (!ISO_WITH_ZONE.test(text)) return null;
    const ms = Date.parse(text);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

export function readinessIso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function jsonClone(value) {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(jsonClone);
  if (isRecord(value)) {
    const out = {};
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue;
      out[key] = jsonClone(entry);
    }
    return out;
  }
  return value;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key]);
    Object.freeze(value);
  }
  return value;
}

function normalizeSourceName(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (SOURCE_ALIASES.has(trimmed)) return SOURCE_ALIASES.get(trimmed);
  return trimmed.toLowerCase();
}

function isTrustedSource(value) {
  const name = normalizeSourceName(value);
  return name !== '' && TRUSTED_EFFECTIVE_SOURCES.includes(name);
}

const SEVERITY = Object.freeze({ Enabled: 0, Disabled: 1, Degraded: 1, Unknown: 2, Blocked: 3 });

function worstStatus(statuses) {
  let worst = 'Enabled';
  for (const status of statuses) {
    if ((SEVERITY[status] ?? 0) > (SEVERITY[worst] ?? 0)) worst = status;
  }
  return worst;
}

function overallStatusFrom(worst) {
  if (worst === 'Enabled') return 'Ready';
  if (worst === 'Disabled' || worst === 'Degraded') return 'Degraded';
  return worst;
}

function makeRemedy(code, action) {
  return { code, action };
}

/** Validate + normalise the policy (never reads defaults from the environment). */
function normalizePolicy(raw) {
  const source = raw === undefined || raw === null ? {} : raw;
  if (!isRecord(source)) {
    throw new ExecutionReadinessError('execution-readiness/invalid-policy', 'policy must be a plain object');
  }
  const policy = { ...EXECUTION_READINESS_POLICY_DEFAULTS };

  if (source.requiredForUnattended !== undefined) {
    if (!Array.isArray(source.requiredForUnattended)) {
      throw new ExecutionReadinessError('execution-readiness/invalid-policy', 'policy.requiredForUnattended must be an array of check ids');
    }
    const seen = new Set();
    const list = [];
    for (const id of source.requiredForUnattended) {
      if (typeof id !== 'string' || !READINESS_CHECK_IDS.includes(id)) {
        throw new ExecutionReadinessError('execution-readiness/invalid-policy', `policy.requiredForUnattended contains an unknown check id: ${String(id)}`);
      }
      if (!seen.has(id)) {
        seen.add(id);
        list.push(id);
      }
    }
    if (list.length === 0) {
      throw new ExecutionReadinessError('execution-readiness/invalid-policy', 'policy.requiredForUnattended must require at least one safety check');
    }
    policy.requiredForUnattended = Object.freeze(list);
  } else {
    policy.requiredForUnattended = EXECUTION_READINESS_DEFAULT_REQUIRED;
  }

  for (const key of ['maxObservationAgeMs', 'maxConfigAgeMs', 'futureSkewMs', 'maxBackupAgeMs', 'maxVerifiedRestoreAgeMs']) {
    if (source[key] === undefined) continue;
    if (typeof source[key] !== 'number' || !Number.isFinite(source[key]) || source[key] < 0) {
      throw new ExecutionReadinessError('execution-readiness/invalid-policy', `policy.${key} must be a non-negative finite number of milliseconds`);
    }
    policy[key] = Math.trunc(source[key]);
  }
  for (const key of ['memoryFreeCautionPercent', 'memoryFreeCriticalPercent', 'diskMinFreePercent', 'diskWarnFreePercent']) {
    if (source[key] === undefined) continue;
    if (typeof source[key] !== 'number' || !Number.isFinite(source[key]) || source[key] < 0 || source[key] > 100) {
      throw new ExecutionReadinessError('execution-readiness/invalid-policy', `policy.${key} must be a number between 0 and 100`);
    }
    policy[key] = source[key];
  }
  if (policy.memoryFreeCriticalPercent > policy.memoryFreeCautionPercent) {
    throw new ExecutionReadinessError('execution-readiness/invalid-policy', 'policy.memoryFreeCriticalPercent must not exceed memoryFreeCautionPercent');
  }
  if (policy.diskMinFreePercent > policy.diskWarnFreePercent) {
    throw new ExecutionReadinessError('execution-readiness/invalid-policy', 'policy.diskMinFreePercent must not exceed diskWarnFreePercent');
  }
  return policy;
}

/**
 * Freshness of one observation. Returns `{ ok, observedAt, ageMs, stale,
 * future, reasonCode, reason }`. Missing/invalid/future/stale timestamps are
 * all invalidating: a caller cannot reuse evidence it can no longer date.
 */
function observationFreshness(obs, nowMs, policy) {
  if (!isRecord(obs)) {
    return { ok: false, observedAt: null, ageMs: null, stale: false, future: false, reasonCode: 'unobserved', reason: 'No observation was supplied.' };
  }
  const observedAt = readinessTimeMs(obs.observedAt);
  if (observedAt === null) {
    return { ok: false, observedAt: null, ageMs: null, stale: false, future: false, reasonCode: 'observation_time_missing', reason: 'The observation has no valid zone-qualified observedAt timestamp.' };
  }
  if (observedAt > nowMs + policy.futureSkewMs) {
    return { ok: false, observedAt, ageMs: null, stale: false, future: true, reasonCode: 'observation_in_future', reason: 'The observation timestamp is in the future beyond the allowed clock skew.' };
  }
  const ageMs = Math.max(0, nowMs - observedAt);
  if (ageMs > policy.maxObservationAgeMs) {
    return {
      ok: false, observedAt, ageMs, stale: true, future: false, reasonCode: 'observation_stale',
      reason: `The observation is ${ageMs} ms old, beyond maxObservationAgeMs=${policy.maxObservationAgeMs}; it is invalidated until refreshed.`,
    };
  }
  return { ok: true, observedAt, ageMs, stale: false, future: false, reasonCode: null, reason: null };
}

function evidenceTime(fresh) {
  return {
    observedAt: readyIsoOrNull(fresh.observedAt),
    ageMs: fresh.ageMs ?? null,
    stale: fresh.stale === true,
    future: fresh.future === true,
  };
}

function readyIsoOrNull(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function invalidObservationCheck(id, fresh, extra = {}) {
  const label = READINESS_CHECK_LABELS[id];
  const prefix = id === 'hostPressure' ? 'host' : id;
  const reasonCode = `${prefix}_${fresh.reasonCode}`;
  return {
    id, kind: 'control', label,
    status: 'Unknown',
    effectiveValue: null,
    effectiveSource: null,
    reasonCode,
    reason: `${label}: ${fresh.reason}`,
    remedy: makeRemedy(reasonCode, observationRemedyAction(reasonCode, id)),
    evidence: {
      summary: `${label}: ${fresh.reason}`,
      ...evidenceTime(fresh),
      ...extra,
    },
  };
}

function observationRemedyAction(reasonCode, id) {
  if (reasonCode.endsWith('observation_stale') || reasonCode.endsWith('observation_time_missing')
    || reasonCode.endsWith('observation_in_future') || reasonCode.endsWith('unobserved')) {
    return `Refresh the ${id} observation with a current, timestamped reading, then recheck readiness.`;
  }
  switch (reasonCode) {
    case 'host_unavailable':
      return 'Bring the host runtime back online, confirm it is reachable, then recheck readiness.';
    case 'host_telemetry_incomplete':
    case 'host_telemetry_missing':
    case 'host_telemetry_invalid':
      return 'Refresh complete host telemetry (thermal, memory free %, memory pressure, disk free/total) and recheck readiness.';
    case 'thermal_pressure':
      return 'Let the host cool from serious/critical thermal state, then recheck readiness before starting work.';
    case 'thermal_fair':
      return 'Reduce load or wait for thermal state to return to nominal, then recheck readiness.';
    case 'memory_pressure_critical':
    case 'memory_pressure_warning':
    case 'memory_low_critical':
    case 'memory_low':
      return 'Free host memory or wait for memory pressure to return to normal, then recheck readiness.';
    case 'disk_reserve_breached':
    case 'disk_below_minimum':
    case 'disk_low':
      return 'Free disk space above the reserve/warn threshold, then recheck readiness.';
    case 'host_capacity_zero':
      return 'Restore a non-zero hardware concurrency allowance (check the selected hardware profile) or wait, then recheck.';
    case 'host_pressure_critical':
    case 'host_pressure_constrained':
      return 'Wait for the host pressure level to return to nominal, then recheck readiness.';
    case 'backup_missing':
      return 'Create and record a completed backup, then recheck readiness.';
    case 'backup_failed':
      return 'Fix the backup failure, run a new completed backup, then recheck readiness.';
    case 'backup_stale':
      return 'Run a fresh backup and update lastBackupAt, then recheck readiness.';
    case 'backup_time_invalid':
    case 'backup_time_in_future':
    case 'restore_time_invalid':
    case 'restore_time_in_future':
      return 'Record the real backup/restore timestamps from the runtime evidence, then recheck readiness.';
    case 'restore_never_verified':
      return 'Restore the newest backup into an isolated location, verify it, record lastVerifiedRestoreAt, then recheck.';
    case 'restore_verification_stale':
      return 'Repeat a verified restore of the newest backup and record the new verification time, then recheck readiness.';
    case 'restore_verification_failed':
      return 'Stop and investigate the failed restore verification; fix it and record a successful verified restore, then recheck.';
    case 'identity_locked':
      return 'Re-authenticate the locked owner session, then recheck readiness.';
    case 'identity_not_configured':
      return 'Configure owner authentication for the installed runtime before unattended work, then recheck.';
    case 'identity_unauthenticated':
      return 'Sign in the owner and refresh the identity observation, then recheck readiness.';
    case 'identity_session_invalid':
      return 'Re-establish a valid owner session, then recheck readiness.';
    case 'identity_not_owner_bound':
      return 'Bind the session to the instance owner identity, then recheck readiness.';
    case 'identity_session_expired':
      return 'Re-authenticate the expired owner session, then recheck readiness.';
    case 'identity_expiry_invalid':
      return 'Report a valid session expiry timestamp from the auth runtime, then recheck readiness.';
    case 'identity_unverified':
      return 'Verify the owner identity observation (authenticated/config/ownerBound), then recheck readiness.';
    case 'leases_unobservable':
      return 'Restore readability of the lease store, then recheck readiness.';
    case 'leases_unobserved':
      return 'Read the active lease list from the scheduler/runtime, then recheck readiness.';
    case 'leases_active_list_missing':
      return 'Report the active lease array (or counts) from the lease store, then recheck readiness.';
    case 'lease_expired':
      return 'Reconcile or requeue the expired lease through the scheduler; do not start unattended work on it, then recheck.';
    case 'lease_contention':
      return 'Wait for active leases to finish or raise capacity, then recheck readiness.';
    case 'permission_mode_unknown':
      return 'Read the effective permission mode (auto/manual/full_admin) for the target project, then recheck readiness.';
    case 'permission_mode_manual_read_only':
      return 'Switch the execution to Auto or attach a scoped active Full Admin grant, then recheck readiness.';
    case 'permission_grants_unobserved':
      return 'Read the active permission grants for the target project, then recheck readiness.';
    case 'full_admin_grant_missing':
    case 'full_admin_grant_inactive':
      return 'Create (or renew) an unexpired, unrevoked scoped Full Admin grant for this project, then recheck readiness.';
    case 'stop_path_unavailable':
      return 'Restore the emergency stop/dispatch-freeze path and verify it, then recheck readiness.';
    case 'stop_freeze_engaged':
      return 'Resolve or resume the active stop/freeze explicitly, then recheck readiness.';
    case 'stop_path_unresolved':
      return 'Confirm or reconcile the pending stop acknowledgement before starting new work, then recheck readiness.';
    case 'stop_path_unverified':
      return 'Verify the stop path is available (timestamped control check), then recheck readiness.';
    default:
      return `Refresh the ${id} observation and recheck readiness.`;
  }
}

// ---------------------------------------------------------------------------
// Effective flag checks
// ---------------------------------------------------------------------------

function evaluateFlag(name, input, nowMs, policy) {
  const label = READINESS_CHECK_LABELS[name];
  const config = isRecord(input.effectiveConfig) ? input.effectiveConfig : null;
  const values = config && isRecord(config.values) ? config.values : null;
  const rawEntry = values ? values[name] : undefined;
  const configObservedAt = config ? readinessTimeMs(config.observedAt) : null;

  const base = {
    id: name, kind: 'flag', label,
    status: 'Unknown', effectiveValue: null, effectiveSource: null,
    reasonCode: null, reason: null, remedy: null,
    evidence: null,
  };

  if (!config || !values) {
    const reasonCode = 'flag_effective_config_unobserved';
    return {
      ...base,
      reasonCode,
      reason: `${label}: no effective runtime configuration was observed; the code default is not an effective value.`,
      remedy: makeRemedy(reasonCode, `Capture the effective runtime value of ${name} (installed environment/createApp, not the code default), then recheck readiness.`),
      evidence: { summary: 'effective runtime configuration missing', flag: name, observedValue: null, observedSource: null, observedAt: null, ageMs: null, stale: false, future: false, trustedSource: false },
    };
  }

  if (rawEntry === undefined) {
    const reasonCode = 'flag_unobserved';
    return {
      ...base,
      reasonCode,
      reason: `${label}: ${name} has no effective observed value; the code default is not treated as an effective value.`,
      remedy: makeRemedy(reasonCode, `Expose the effective value of ${name} from the running installed runtime (not its code default), then recheck readiness.`),
      evidence: { summary: `${name} was not present in the effective configuration snapshot`, flag: name, observedValue: null, observedSource: null, observedAt: readyIsoOrNull(configObservedAt), ageMs: null, stale: false, future: false, trustedSource: false },
    };
  }

  let observedValue = null;
  let observedSource = null;
  let observedAt = configObservedAt;
  let codeDefaultDeclared = false;
  if (typeof rawEntry === 'boolean') {
    observedValue = rawEntry;
    observedSource = typeof config.source === 'string' ? config.source : null;
  } else if (isRecord(rawEntry)) {
    if (typeof rawEntry.effective === 'boolean') observedValue = rawEntry.effective;
    else if (typeof rawEntry.value === 'boolean') observedValue = rawEntry.value;
    observedSource = typeof rawEntry.source === 'string'
      ? rawEntry.source
      : (typeof config.source === 'string' ? config.source : null);
    if (rawEntry.observedAt !== undefined) observedAt = readinessTimeMs(rawEntry.observedAt);
    codeDefaultDeclared = rawEntry.codeDefault === true || normalizeSourceName(rawEntry.source) === 'code-default'
      || normalizeSourceName(rawEntry.source) === 'code_default';
  } else {
    observedAt = configObservedAt;
  }

  // Optional caller-supplied prerequisites (SW-401): a flag can be observed
  // true yet still not be EFFECTIVE (e.g. a budget gate flag with no configured
  // limit). Blockers are plain data from the effective-config observation; they
  // can only make a check non-Enabled, never the reverse, and a code-default
  // source can never use them to appear effective.
  const blockers = Array.isArray(rawEntry && rawEntry.blockers)
    ? rawEntry.blockers
      .filter((item) => isRecord(item) && typeof item.code === 'string' && item.code
        && typeof item.reason === 'string' && item.reason
        && READINESS_STATUSES.includes(item.status) && item.status !== 'Enabled')
      .map((item) => ({
        code: item.code,
        status: item.status,
        reason: item.reason,
        remedy: typeof item.remedy === 'string' && item.remedy ? item.remedy : null,
      }))
    : [];
  const extraEvidence = isRecord(rawEntry && rawEntry.evidence) ? rawEntry.evidence : null;

  // Source trust is determined AFTER value parsing. A declared code default is
  // never an effective observation even if someone marks it "true".
  const trustedSource = isTrustedSource(observedSource) && !codeDefaultDeclared;
  const sourceName = normalizeSourceName(observedSource);

  const evidenceBase = {
    ...(extraEvidence ?? {}),
    flag: name,
    observedValue,
    observedSource: typeof observedSource === 'string' ? observedSource : null,
    observedAt: readyIsoOrNull(observedAt),
    ageMs: null,
    stale: false,
    future: false,
    trustedSource,
    codeDefault: codeDefaultDeclared || sourceName === 'code-default' || sourceName === 'code_default'
      || sourceName === 'default' || sourceName === 'assumed' || sourceName === 'unknown',
  };

  if (observedAt === null) {
    const reasonCode = 'flag_observation_time_missing';
    return {
      ...base,
      reasonCode,
      reason: `${label}: the effective value of ${name} has no valid observedAt timestamp, so it cannot be relied on.`,
      remedy: makeRemedy(reasonCode, `Re-read ${name} from the effective runtime with a current observedAt timestamp, then recheck readiness.`),
      evidence: { summary: `${name}: observation time missing`, ...evidenceBase },
    };
  }
  if (observedAt > nowMs + policy.futureSkewMs) {
    const reasonCode = 'flag_observation_in_future';
    return {
      ...base,
      reasonCode,
      reason: `${label}: the effective-value observation for ${name} is dated in the future beyond the allowed clock skew.`,
      remedy: makeRemedy(reasonCode, `Re-read ${name} from the effective runtime with a correct observedAt timestamp, then recheck readiness.`),
      evidence: { summary: `${name}: observation timestamp in the future`, ...evidenceBase },
    };
  }
  const ageMs = Math.max(0, nowMs - observedAt);
  evidenceBase.ageMs = ageMs;
  if (ageMs > policy.maxConfigAgeMs) {
    const reasonCode = 'flag_observation_stale';
    return {
      ...base,
      reasonCode,
      reason: `${label}: the effective-value observation for ${name} is ${ageMs} ms old, beyond maxConfigAgeMs=${policy.maxConfigAgeMs}; it is invalidated.`,
      remedy: makeRemedy(reasonCode, `Re-read ${name} from the currently running effective configuration, then recheck readiness.`),
      evidence: { summary: `${name}: effective configuration observation stale`, ...evidenceBase, stale: true },
    };
  }
  if (observedValue === null) {
    const reasonCode = 'flag_value_unreadable';
    return {
      ...base,
      reasonCode,
      reason: `${label}: the effective value of ${name} is not a boolean.`,
      remedy: makeRemedy(reasonCode, `Report a boolean effective value for ${name}, then recheck readiness.`),
      evidence: { summary: `${name}: effective value is not boolean`, ...evidenceBase },
    };
  }
  if (!trustedSource) {
    const reasonCode = 'flag_source_not_effective';
    return {
      ...base,
      reasonCode,
      reason: `${label}: ${name}=${observedValue} is attributed to "${observedSource ?? 'no source'}", which is not an effective runtime observation (a code default is not proof of the installed value).`,
      remedy: makeRemedy(reasonCode, `Read ${name} from the installed/effective runtime configuration (not its code default), then recheck readiness.`),
      evidence: { summary: `${name}: observed value is not from an effective source`, ...evidenceBase },
    };
  }

  if (blockers.length > 0) {
    const primary = blockers.find((item) => item.status === 'Blocked') ?? blockers[0];
    return {
      ...base,
      status: primary.status,
      effectiveValue: false,
      effectiveSource: observedSource,
      reasonCode: primary.code,
      reason: primary.reason,
      remedy: makeRemedy(primary.code, primary.remedy ?? `Resolve ${primary.code}, then recheck readiness.`),
      evidence: { summary: primary.reason, ...evidenceBase, blockers },
    };
  }

  if (observedValue === true) {
    return {
      ...base,
      status: 'Enabled',
      effectiveValue: true,
      effectiveSource: observedSource,
      reasonCode: null,
      reason: `${label}: effective value true (source: ${observedSource}).`,
      remedy: null,
      evidence: { summary: `${name}=true from ${observedSource}`, ...evidenceBase },
    };
  }

  const reasonCode = 'flag_disabled';
  return {
    ...base,
    status: 'Disabled',
    effectiveValue: false,
    effectiveSource: observedSource,
    reasonCode,
    reason: `${label}: effective value false (source: ${observedSource}).`,
    remedy: makeRemedy(reasonCode, `Set ${name}=1 in the effective installed runtime configuration, restart the runtime if required, then recheck readiness.`),
    evidence: { summary: `${name}=false from ${observedSource}`, ...evidenceBase },
  };
}

// ---------------------------------------------------------------------------
// Host availability / thermal / memory / disk
// ---------------------------------------------------------------------------

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function evaluateHost(obs, nowMs, policy) {
  if (!isRecord(obs)) {
    return invalidObservationCheck('hostPressure', { reasonCode: 'unobserved', reason: 'No host observation was supplied.' }, { available: null });
  }
  const fresh = observationFreshness(obs, nowMs, policy);
  if (!fresh.ok) return invalidObservationCheck('hostPressure', fresh, { available: null });

  if (obs.available === false) {
    return {
      id: 'hostPressure', kind: 'control', label: READINESS_CHECK_LABELS.hostPressure,
      status: 'Blocked', effectiveValue: false, effectiveSource: null,
      reasonCode: 'host_unavailable', reason: 'The host reports that it is unavailable.',
      remedy: makeRemedy('host_unavailable', observationRemedyAction('host_unavailable', 'hostPressure')),
      evidence: { summary: 'host unavailable', ...evidenceTime(fresh), available: false, findings: [{ code: 'host_unavailable', status: 'Blocked' }] },
    };
  }
  if (obs.available !== true) {
    return {
      id: 'hostPressure', kind: 'control', label: READINESS_CHECK_LABELS.hostPressure,
      status: 'Unknown', effectiveValue: null, effectiveSource: null,
      reasonCode: 'host_availability_unverified', reason: 'Host availability was not confirmed (available must be true).',
      remedy: makeRemedy('host_availability_unverified', observationRemedyAction('host_telemetry_incomplete', 'hostPressure')),
      evidence: { summary: 'host availability unverified', ...evidenceTime(fresh), available: null },
    };
  }

  if (obs.failSafeActive === true || obs.factsComplete === false) {
    const missing = Array.isArray(obs.missingMetrics) ? obs.missingMetrics.map(String) : [];
    const reasonCode = 'host_telemetry_incomplete';
    return {
      id: 'hostPressure', kind: 'control', label: READINESS_CHECK_LABELS.hostPressure,
      status: 'Unknown', effectiveValue: null, effectiveSource: null,
      reasonCode,
      reason: `Hardware telemetry is incomplete${missing.length ? ` (missing: ${missing.join(', ')})` : ''}; fail-safe is active, so no unattended work is admitted.`,
      remedy: makeRemedy(reasonCode, observationRemedyAction(reasonCode, 'hostPressure')),
      evidence: { summary: 'host telemetry incomplete (fail-safe)', ...evidenceTime(fresh), available: true, failSafeActive: true, missingMetrics: missing, factsComplete: false },
    };
  }

  const thermal = typeof obs.thermal === 'string' ? obs.thermal.trim().toLowerCase() : null;
  let memoryFreePercent = isFiniteNumber(obs.memoryFreePercent) ? obs.memoryFreePercent : null;
  if (memoryFreePercent === null && isRecord(obs.memory)
    && isFiniteNumber(obs.memory.freePercent)) {
    memoryFreePercent = obs.memory.freePercent;
  } else if (memoryFreePercent === null && isRecord(obs.memory)
    && isFiniteNumber(obs.memory.freeBytes) && isFiniteNumber(obs.memory.totalBytes) && obs.memory.totalBytes > 0) {
    memoryFreePercent = (obs.memory.freeBytes / obs.memory.totalBytes) * 100;
  }
  const memoryPressure = typeof obs.memoryPressure === 'string'
    ? obs.memoryPressure.trim().toLowerCase()
    : (isRecord(obs.memory) && typeof obs.memory.pressure === 'string' ? obs.memory.pressure.trim().toLowerCase() : null);
  let diskFreeBytes = isFiniteNumber(obs.diskFreeBytes) ? obs.diskFreeBytes : null;
  let diskTotalBytes = isFiniteNumber(obs.diskTotalBytes) ? obs.diskTotalBytes : null;
  let diskReserveBytes = isFiniteNumber(obs.diskReserveBytes) ? obs.diskReserveBytes : null;
  if (isRecord(obs.disk)) {
    if (diskFreeBytes === null && isFiniteNumber(obs.disk.freeBytes)) diskFreeBytes = obs.disk.freeBytes;
    if (diskTotalBytes === null && isFiniteNumber(obs.disk.totalBytes)) diskTotalBytes = obs.disk.totalBytes;
    if (diskReserveBytes === null && isFiniteNumber(obs.disk.reserveBytes)) diskReserveBytes = obs.disk.reserveBytes;
  }

  const missingMetrics = Array.isArray(obs.missingMetrics) ? obs.missingMetrics.map(String) : [];
  if (thermal === null) missingMetrics.push('thermal');
  if (memoryFreePercent === null) missingMetrics.push('memoryFreePercent');
  if (diskFreeBytes === null) missingMetrics.push('diskFreeBytes');
  if (diskTotalBytes === null || diskTotalBytes <= 0) missingMetrics.push('diskTotalBytes');
  if (missingMetrics.length > 0) {
    const reasonCode = 'host_telemetry_missing';
    return {
      id: 'hostPressure', kind: 'control', label: READINESS_CHECK_LABELS.hostPressure,
      status: 'Unknown', effectiveValue: null, effectiveSource: null,
      reasonCode,
      reason: `Required host telemetry is missing: ${missingMetrics.join(', ')}.`,
      remedy: makeRemedy(reasonCode, observationRemedyAction(reasonCode, 'hostPressure')),
      evidence: { summary: 'required host telemetry missing', ...evidenceTime(fresh), available: true, missingMetrics },
    };
  }

  const findings = [];
  const add = (code, status, reason) => findings.push({ code, status, reason });

  if (thermal === 'nominal') { /* ok */ }
  else if (thermal === 'fair') add('thermal_fair', 'Degraded', 'Thermal state is fair; heavy parallel work is halved.');
  else if (thermal === 'serious' || thermal === 'critical') add('thermal_pressure', 'Blocked', `Thermal state is ${thermal}; wait before starting new work.`);
  else add('host_telemetry_invalid', 'Unknown', `Thermal state "${thermal}" is not a recognised state.`);

  if (memoryPressure === null || memoryPressure === 'normal') { /* ok */ }
  else if (memoryPressure === 'warning') add('memory_pressure_warning', 'Degraded', 'Memory pressure is warning.');
  else if (memoryPressure === 'critical') add('memory_pressure_critical', 'Blocked', 'Memory pressure is critical.');
  else add('host_telemetry_invalid', 'Unknown', `Memory pressure "${memoryPressure}" is not a recognised state.`);

  if (memoryFreePercent < policy.memoryFreeCriticalPercent) {
    add('memory_low_critical', 'Blocked', `Memory free ${Math.round(memoryFreePercent * 10) / 10}% is below the critical threshold ${policy.memoryFreeCriticalPercent}%.`);
  } else if (memoryFreePercent < policy.memoryFreeCautionPercent) {
    add('memory_low', 'Degraded', `Memory free ${Math.round(memoryFreePercent * 10) / 10}% is below the caution threshold ${policy.memoryFreeCautionPercent}%.`);
  }

  const diskFreePercent = (diskFreeBytes / diskTotalBytes) * 100;
  if (diskReserveBytes !== null && diskFreeBytes < diskReserveBytes) {
    add('disk_reserve_breached', 'Blocked', `Disk free ${diskFreeBytes} bytes is below the reserved ${diskReserveBytes} bytes.`);
  } else if (diskFreePercent < policy.diskMinFreePercent) {
    add('disk_below_minimum', 'Blocked', `Disk free ${Math.round(diskFreePercent * 10) / 10}% is below the minimum ${policy.diskMinFreePercent}%.`);
  } else if (diskFreePercent < policy.diskWarnFreePercent) {
    add('disk_low', 'Degraded', `Disk free ${Math.round(diskFreePercent * 10) / 10}% is below the warning threshold ${policy.diskWarnFreePercent}%.`);
  }

  if (isFiniteNumber(obs.maxConcurrency) && obs.maxConcurrency <= 0) {
    add('host_capacity_zero', 'Blocked', 'The effective hardware concurrency cap is zero.');
  }

  if (typeof obs.pressure === 'string') {
    const pressure = obs.pressure.trim().toLowerCase();
    if (pressure === 'critical') add('host_pressure_critical', 'Blocked', 'Aggregate host pressure is critical.');
    else if (['caution', 'warning', 'constrained'].includes(pressure)) add('host_pressure_constrained', 'Degraded', `Aggregate host pressure is ${pressure}.`);
    else if (pressure !== 'nominal') add('host_telemetry_invalid', 'Unknown', `Aggregate host pressure "${pressure}" is not a recognised level.`);
  }

  const status = findings.length === 0 ? 'Enabled' : worstStatus(findings.map((f) => f.status));
  const primary = findings.find((f) => f.status === status) ?? null;
  const evidence = {
    summary: status === 'Enabled'
      ? `host fresh: thermal ${thermal}, memory free ${Math.round(memoryFreePercent * 10) / 10}%, disk free ${Math.round(diskFreePercent * 10) / 10}%`
      : primary.reason,
    ...evidenceTime(fresh),
    available: true,
    failSafeActive: false,
    thermal,
    memoryFreePercent,
    memoryPressure,
    diskFreeBytes,
    diskTotalBytes,
    diskReserveBytes,
    diskFreePercent,
    maxConcurrency: isFiniteNumber(obs.maxConcurrency) ? obs.maxConcurrency : null,
    pressure: typeof obs.pressure === 'string' ? obs.pressure : null,
    missingMetrics: [],
    findings,
  };

  return {
    id: 'hostPressure', kind: 'control', label: READINESS_CHECK_LABELS.hostPressure,
    status,
    effectiveValue: status === 'Enabled',
    effectiveSource: null,
    reasonCode: primary ? primary.code : null,
    reason: primary ? primary.reason : 'Host availability, thermal, memory and disk are within thresholds.',
    remedy: primary ? makeRemedy(primary.code, observationRemedyAction(primary.code, 'hostPressure')) : null,
    evidence,
  };
}

// ---------------------------------------------------------------------------
// Backup freshness + last verified restore
// ---------------------------------------------------------------------------

function evaluateBackup(obs, nowMs, policy) {
  if (!isRecord(obs)) {
    return invalidObservationCheck('backup', { reasonCode: 'unobserved', reason: 'No backup observation was supplied.' });
  }
  const fresh = observationFreshness(obs, nowMs, policy);
  if (!fresh.ok) return invalidObservationCheck('backup', fresh);

  const findings = [];
  const add = (code, status, reason) => findings.push({ code, status, reason });

  const lastBackupMs = obs.lastBackupAt === null || obs.lastBackupAt === undefined
    ? null
    : readinessTimeMs(obs.lastBackupAt);
  const backupStatus = typeof obs.lastBackupStatus === 'string' ? obs.lastBackupStatus.trim().toLowerCase() : null;
  let backupAgeMs = null;
  if (obs.lastBackupAt === null || obs.lastBackupAt === undefined) {
    add('backup_missing', 'Degraded', 'No completed backup is recorded.');
  } else if (lastBackupMs === null) {
    add('backup_time_invalid', 'Unknown', 'lastBackupAt is not a valid zone-qualified timestamp.');
  } else if (lastBackupMs > nowMs + policy.futureSkewMs) {
    add('backup_time_in_future', 'Unknown', 'lastBackupAt is in the future beyond the allowed clock skew.');
  } else {
    backupAgeMs = Math.max(0, nowMs - lastBackupMs);
    if (backupStatus === 'failed' || backupStatus === 'error') {
      add('backup_failed', 'Degraded', 'The last backup attempt failed.');
    } else if (backupAgeMs > policy.maxBackupAgeMs) {
      add('backup_stale', 'Degraded', `The last completed backup is ${backupAgeMs} ms old, beyond maxBackupAgeMs=${policy.maxBackupAgeMs}.`);
    }
  }

  const verifyMs = obs.lastVerifiedRestoreAt === null || obs.lastVerifiedRestoreAt === undefined
    ? null
    : readinessTimeMs(obs.lastVerifiedRestoreAt);
  let verifyAgeMs = null;
  if (obs.lastVerifiedRestoreAt === null || obs.lastVerifiedRestoreAt === undefined) {
    add('restore_never_verified', 'Degraded', 'No verified restore is recorded.');
  } else if (verifyMs === null) {
    add('restore_time_invalid', 'Unknown', 'lastVerifiedRestoreAt is not a valid zone-qualified timestamp.');
  } else if (verifyMs > nowMs + policy.futureSkewMs) {
    add('restore_time_in_future', 'Unknown', 'lastVerifiedRestoreAt is in the future beyond the allowed clock skew.');
  } else {
    verifyAgeMs = Math.max(0, nowMs - verifyMs);
    if (obs.verifiedRestoreOk === false) {
      add('restore_verification_failed', 'Blocked', 'The last verified restore reported failure.');
    } else if (verifyAgeMs > policy.maxVerifiedRestoreAgeMs) {
      add('restore_verification_stale', 'Degraded', `The last verified restore is ${verifyAgeMs} ms old, beyond maxVerifiedRestoreAgeMs=${policy.maxVerifiedRestoreAgeMs}.`);
    }
  }

  const status = findings.length === 0 ? 'Enabled' : worstStatus(findings.map((f) => f.status));
  const primary = findings.find((f) => f.status === status) ?? null;
  return {
    id: 'backup', kind: 'control', label: READINESS_CHECK_LABELS.backup,
    status,
    effectiveValue: status === 'Enabled',
    effectiveSource: null,
    reasonCode: primary ? primary.code : null,
    reason: primary ? primary.reason : 'Backup is fresh and the last verified restore is current.',
    remedy: primary ? makeRemedy(primary.code, observationRemedyAction(primary.code, 'backup')) : null,
    evidence: {
      summary: status === 'Enabled' ? 'backup fresh; verified restore current' : primary.reason,
      ...evidenceTime(fresh),
      lastBackupAt: readyIsoOrNull(lastBackupMs),
      lastBackupStatus: backupStatus,
      backupAgeMs,
      backupFresh: !findings.some((f) => ['backup_missing', 'backup_failed', 'backup_stale', 'backup_time_invalid', 'backup_time_in_future'].includes(f.code)),
      lastVerifiedRestoreAt: readyIsoOrNull(verifyMs),
      verifiedRestoreOk: typeof obs.verifiedRestoreOk === 'boolean' ? obs.verifiedRestoreOk : null,
      verifiedRestoreAgeMs: verifyAgeMs,
      maxBackupAgeMs: policy.maxBackupAgeMs,
      maxVerifiedRestoreAgeMs: policy.maxVerifiedRestoreAgeMs,
      findings,
    },
  };
}

// ---------------------------------------------------------------------------
// Identity / authentication
// ---------------------------------------------------------------------------

function evaluateIdentity(obs, nowMs, policy) {
  if (!isRecord(obs)) {
    return invalidObservationCheck('identity', { reasonCode: 'unobserved', reason: 'No identity/auth observation was supplied.' });
  }
  const fresh = observationFreshness(obs, nowMs, policy);
  if (!fresh.ok) return invalidObservationCheck('identity', fresh);

  const findings = [];
  const add = (code, status, reason) => findings.push({ code, status, reason });

  let expiresMs = null;
  if (obs.expiresAt !== undefined && obs.expiresAt !== null) {
    expiresMs = readinessTimeMs(obs.expiresAt);
    if (expiresMs === null) add('identity_expiry_invalid', 'Unknown', 'Session expiresAt is not a valid zone-qualified timestamp.');
    else if (expiresMs <= nowMs) add('identity_session_expired', 'Blocked', 'The owner session has expired.');
  }
  if (obs.locked === true || obs.reauthRequired === true) add('identity_locked', 'Blocked', 'The owner session is locked and requires re-authentication.');
  if (obs.configured === false) add('identity_not_configured', 'Blocked', 'Owner authentication is not configured for this runtime.');
  if (obs.authenticated === false || obs.signedIn === false) add('identity_unauthenticated', 'Blocked', 'The owner is not authenticated.');
  if (obs.sessionValid === false) add('identity_session_invalid', 'Blocked', 'The owner session is not valid.');
  if (obs.ownerBound === false) add('identity_not_owner_bound', 'Blocked', 'The session is not bound to the instance owner identity.');
  if (obs.authenticated !== true && obs.signedIn !== true && findings.length === 0) {
    add('identity_unverified', 'Unknown', 'Owner authentication was not confirmed (authenticated must be true).');
  }

  const status = findings.length === 0 ? 'Enabled' : worstStatus(findings.map((f) => f.status));
  const primary = findings.find((f) => f.status === status) ?? null;
  return {
    id: 'identity', kind: 'control', label: READINESS_CHECK_LABELS.identity,
    status,
    effectiveValue: status === 'Enabled',
    effectiveSource: null,
    reasonCode: primary ? primary.code : null,
    reason: primary ? primary.reason : 'Owner identity and session are verified.',
    remedy: primary ? makeRemedy(primary.code, observationRemedyAction(primary.code, 'identity')) : null,
    evidence: {
      summary: status === 'Enabled' ? 'owner identity verified' : primary.reason,
      ...evidenceTime(fresh),
      authenticated: obs.authenticated ?? null,
      signedIn: obs.signedIn ?? null,
      configured: obs.configured ?? null,
      locked: obs.locked === true || obs.reauthRequired === true ? true : (obs.locked ?? null),
      ownerBound: obs.ownerBound ?? null,
      sessionValid: obs.sessionValid ?? null,
      expiresAt: readyIsoOrNull(expiresMs),
      expiresAtMs: expiresMs,
      findings,
    },
  };
}

// ---------------------------------------------------------------------------
// Active leases (shown + stale/expired/contention)
// ---------------------------------------------------------------------------

function normalizeLease(entry, index) {
  if (typeof entry === 'string') return { id: entry, index, owner: null, kind: null, expiresAt: null };
  if (!isRecord(entry)) return { id: null, index, owner: null, kind: null, expiresAt: null };
  const expires = entry.expiresAt ?? entry.leaseExpiresAt ?? null;
  return {
    id: typeof entry.id === 'string' ? entry.id : (entry.id != null ? String(entry.id) : null),
    index,
    owner: typeof entry.owner === 'string' ? entry.owner : (typeof entry.workerId === 'string' ? entry.workerId : null),
    kind: typeof entry.kind === 'string' ? entry.kind : (typeof entry.status === 'string' ? entry.status : null),
    expiresAt: readyIsoOrNull(readinessTimeMs(expires)),
    _expiresAtMs: readinessTimeMs(expires),
  };
}

function evaluateLeases(obs, nowMs, policy) {
  if (!isRecord(obs)) {
    return invalidObservationCheck('leases', { reasonCode: 'unobserved', reason: 'No active-lease observation was supplied.' });
  }
  const fresh = observationFreshness(obs, nowMs, policy);
  if (!fresh.ok) return invalidObservationCheck('leases', fresh);
  if (obs.observable === false) {
    return invalidObservationCheck('leases', {
      reasonCode: 'unobservable', observedAt: fresh.observedAt, ageMs: fresh.ageMs,
      reason: 'The lease store was not observable.',
    });
  }

  let activeSource;
  let countOverride = null;
  if (Array.isArray(obs.active)) activeSource = obs.active;
  else if (isFiniteNumber(obs.active) && obs.active >= 0) { activeSource = null; countOverride = Math.trunc(obs.active); }
  else if (isFiniteNumber(obs.activeCount) && obs.activeCount >= 0) { activeSource = null; countOverride = Math.trunc(obs.activeCount); }
  else {
    return invalidObservationCheck('leases', {
      reasonCode: 'active_list_missing', observedAt: fresh.observedAt, ageMs: fresh.ageMs,
      reason: 'No active lease array or count was supplied.',
    });
  }

  const activeLeases = activeSource
    ? activeSource.map((entry, index) => normalizeLease(entry, index))
    : Array.from({ length: countOverride }, (_, index) => ({ id: null, index, owner: null, kind: null, expiresAt: null, _expiresAtMs: null }));
  const activeCount = activeLeases.length;

  const expiredFromEntries = activeLeases
    .filter((lease) => lease._expiresAtMs !== null && lease._expiresAtMs <= nowMs)
    .map((lease) => lease.id ?? `index:${lease.index}`);
  const listedExpired = Array.isArray(obs.expired)
    ? obs.expired.map((entry) => (typeof entry === 'string' ? entry : (isRecord(entry) && entry.id != null ? String(entry.id) : null))).filter(Boolean)
    : [];
  const listedStale = Array.isArray(obs.stale)
    ? obs.stale.map((entry) => (typeof entry === 'string' ? entry : (isRecord(entry) && entry.id != null ? String(entry.id) : null))).filter(Boolean)
    : [];
  const expiredIds = [...new Set([...expiredFromEntries, ...listedExpired, ...listedStale])];

  const capacity = isFiniteNumber(obs.capacity) && obs.capacity >= 0 ? Math.trunc(obs.capacity) : null;
  const contention = obs.contention === true
    || (capacity !== null && (capacity === 0 || (activeCount > 0 && activeCount >= capacity)));

  const findings = [];
  if (expiredIds.length > 0) findings.push({ code: 'lease_expired', status: 'Blocked', reason: `Expired/stale lease(s) still reported: ${expiredIds.join(', ')}.` });
  if (contention) findings.push({ code: 'lease_contention', status: 'Degraded', reason: capacity !== null ? `Active leases ${activeCount} at/over capacity ${capacity}; contention.` : 'The lease observation reports contention.' });

  const status = findings.length === 0 ? 'Enabled' : worstStatus(findings.map((f) => f.status));
  const primary = findings.find((f) => f.status === status) ?? null;

  const publicLeases = activeLeases.map(({ _expiresAtMs, ...lease }) => lease);
  return {
    id: 'leases', kind: 'control', label: READINESS_CHECK_LABELS.leases,
    status,
    effectiveValue: status === 'Enabled',
    effectiveSource: null,
    reasonCode: primary ? primary.code : null,
    reason: primary ? primary.reason : `Lease state is observable; ${activeCount} active lease(s), no expired lease.`,
    remedy: primary ? makeRemedy(primary.code, observationRemedyAction(primary.code, 'leases')) : null,
    evidence: {
      summary: status === 'Enabled' ? `${activeCount} active lease(s); capacity ${capacity ?? 'unspecified'}` : primary.reason,
      ...evidenceTime(fresh),
      observable: true,
      activeCount,
      activeLeaseIds: publicLeases.map((lease) => lease.id).filter(Boolean),
      activeLeases: publicLeases,
      capacity,
      contention,
      expiredLeaseIds: expiredIds,
      findings,
    },
  };
}

// ---------------------------------------------------------------------------
// Permissions / grants
// ---------------------------------------------------------------------------

const PERMISSION_MODES = Object.freeze(['auto', 'manual', 'full_admin']);

function grantIsActive(grant, nowMs) {
  if (!isRecord(grant)) return false;
  if (grant.revoked === true || grant.revokedAt) return false;
  if (grant.active === false) return false;
  if (typeof grant.status === 'string' && grant.status !== 'active') return false;
  if (grant.mode !== undefined && grant.mode !== 'full_admin') return false;
  if (grant.expiresAt !== undefined && grant.expiresAt !== null) {
    const ms = readinessTimeMs(grant.expiresAt);
    if (ms === null || ms <= nowMs) return false;
  }
  return true;
}

function evaluatePermissions(obs, nowMs, policy) {
  if (!isRecord(obs)) {
    return invalidObservationCheck('permissions', { reasonCode: 'unobserved', reason: 'No permissions/grants observation was supplied.' });
  }
  const fresh = observationFreshness(obs, nowMs, policy);
  if (!fresh.ok) return invalidObservationCheck('permissions', fresh);

  const rawMode = obs.mode ?? obs.effectiveMode ?? obs.permissionMode ?? null;
  const mode = typeof rawMode === 'string' ? rawMode.trim().toLowerCase() : null;
  const listedGrants = Array.isArray(obs.activeGrants) ? obs.activeGrants : null;

  const base = {
    id: 'permissions', kind: 'control', label: READINESS_CHECK_LABELS.permissions,
    effectiveValue: false, effectiveSource: null,
    evidence: {
      ...evidenceTime(fresh),
      mode,
      listedGrantCount: listedGrants ? listedGrants.length : null,
      activeGrantIds: [],
      activeGrantCount: 0,
      projectId: typeof obs.projectId === 'string' ? obs.projectId : null,
      userId: typeof obs.userId === 'string' ? obs.userId : null,
    },
  };

  if (mode === null || !PERMISSION_MODES.includes(mode)) {
    return {
      ...base,
      status: 'Unknown',
      reasonCode: 'permission_mode_unknown',
      reason: `The effective permission mode is missing or not one of auto/manual/full_admin${rawMode !== null ? ` ("${String(rawMode)}")` : ''}.`,
      remedy: makeRemedy('permission_mode_unknown', observationRemedyAction('permission_mode_unknown', 'permissions')),
      evidence: { summary: 'permission mode unknown', ...base.evidence },
    };
  }

  if (mode === 'auto') {
    return {
      ...base,
      status: 'Enabled',
      effectiveValue: true,
      reasonCode: null,
      reason: 'Permissions: Auto is policy-bounded and active.',
      remedy: null,
      evidence: { summary: 'permission mode auto (policy-bounded)', ...base.evidence },
    };
  }

  if (mode === 'manual') {
    return {
      ...base,
      status: 'Disabled',
      reasonCode: 'permission_mode_manual_read_only',
      reason: 'Permissions: Manual mode is read/plan/propose only and does not allow state-changing unattended work.',
      remedy: makeRemedy('permission_mode_manual_read_only', observationRemedyAction('permission_mode_manual_read_only', 'permissions')),
      evidence: { summary: 'permission mode manual (read/plan only)', ...base.evidence },
    };
  }

  // full_admin requires an explicit, scoped, active, unexpired grant.
  if (listedGrants === null) {
    return {
      ...base,
      status: 'Unknown',
      reasonCode: 'permission_grants_unobserved',
      reason: 'Permissions: Full Admin mode requires the active grant list, which was not supplied.',
      remedy: makeRemedy('permission_grants_unobserved', observationRemedyAction('permission_grants_unobserved', 'permissions')),
      evidence: { summary: 'full_admin grants not observed', ...base.evidence, mode },
    };
  }
  const activeGrants = listedGrants.filter((grant) => grantIsActive(grant, nowMs));
  const activeGrantIds = activeGrants.map((grant) => (isRecord(grant) && grant.id != null ? String(grant.id) : null)).filter(Boolean);
  if (activeGrants.length > 0) {
    return {
      ...base,
      status: 'Enabled',
      effectiveValue: true,
      reasonCode: null,
      reason: `Permissions: Full Admin mode has ${activeGrants.length} active scoped grant(s).`,
      remedy: null,
      evidence: { summary: `full_admin with ${activeGrants.length} active grant(s)`, ...base.evidence, mode, activeGrantCount: activeGrants.length, activeGrantIds },
    };
  }
  const reasonCode = listedGrants.length > 0 ? 'full_admin_grant_inactive' : 'full_admin_grant_missing';
  return {
    ...base,
    status: 'Blocked',
    reasonCode,
    reason: listedGrants.length > 0
      ? 'Permissions: Full Admin mode was requested but every listed grant is expired, revoked or inactive.'
      : 'Permissions: Full Admin mode was requested but no active grant exists.',
    remedy: makeRemedy(reasonCode, observationRemedyAction(reasonCode, 'permissions')),
    evidence: { summary: reasonCode === 'full_admin_grant_missing' ? 'full_admin without a grant' : 'full_admin grants all inactive', ...base.evidence, mode, activeGrantCount: 0, activeGrantIds: [] },
  };
}

// ---------------------------------------------------------------------------
// Stop path / control
// ---------------------------------------------------------------------------

function evaluateStopPath(obs, nowMs, policy) {
  if (!isRecord(obs)) {
    return invalidObservationCheck('stopPath', { reasonCode: 'unobserved', reason: 'No stop path/control observation was supplied.' });
  }
  const fresh = observationFreshness(obs, nowMs, policy);
  if (!fresh.ok) return invalidObservationCheck('stopPath', fresh);

  const available = obs.available === true || obs.healthy === true || obs.ready === true;
  const unavailable = obs.available === false || obs.healthy === false || obs.ready === false;
  const findings = [];
  const add = (code, status, reason) => findings.push({ code, status, reason });

  if (unavailable) add('stop_path_unavailable', 'Blocked', 'The stop path/control is reported unavailable.');
  else if (!available) add('stop_path_unverified', 'Unknown', 'Stop path availability was not confirmed (available must be true).');
  if (obs.engaged === true || obs.dispatchFrozen === true) add('stop_freeze_engaged', 'Blocked', 'A stop/dispatch freeze is currently engaged.');
  const pending = isFiniteNumber(obs.pendingAcknowledgements) ? obs.pendingAcknowledgements : 0;
  if (obs.unresolved === true || pending > 0) add('stop_path_unresolved', 'Degraded', `Stop acknowledgement is unresolved (${pending} pending).`);

  const status = findings.length === 0 ? 'Enabled' : worstStatus(findings.map((f) => f.status));
  const primary = findings.find((f) => f.status === status) ?? null;
  return {
    id: 'stopPath', kind: 'control', label: READINESS_CHECK_LABELS.stopPath,
    status,
    effectiveValue: status === 'Enabled',
    effectiveSource: null,
    reasonCode: primary ? primary.code : null,
    reason: primary ? primary.reason : 'Stop path is available and no freeze is engaged.',
    remedy: primary ? makeRemedy(primary.code, observationRemedyAction(primary.code, 'stopPath')) : null,
    evidence: {
      summary: status === 'Enabled' ? 'stop path available' : primary.reason,
      ...evidenceTime(fresh),
      available: available && !unavailable,
      control: typeof obs.control === 'string' ? obs.control : null,
      dispatchFrozen: obs.dispatchFrozen === true,
      engaged: obs.engaged === true,
      pendingAcknowledgements: pending,
      findings,
    },
  };
}

// ---------------------------------------------------------------------------
// Overall evaluation
// ---------------------------------------------------------------------------

const EVALUATORS = Object.freeze({
  hostPressure: evaluateHost,
  backup: evaluateBackup,
  identity: evaluateIdentity,
  leases: evaluateLeases,
  permissions: evaluatePermissions,
  stopPath: evaluateStopPath,
});

/** Check id → observation key in `input.observations`. */
const OBSERVATION_KEY = Object.freeze({
  hostPressure: 'host',
  backup: 'backup',
  identity: 'identity',
  leases: 'leases',
  permissions: 'permissions',
  stopPath: 'stopPath',
});

/**
 * Evaluate execution readiness.
 *
 * @param {object} input
 * @param {number|string|Date} input.now deterministic clock (epoch ms or zone-qualified ISO)
 * @param {object} [input.effectiveConfig] `{ observedAt, source, values:{FLAG: boolean|{value,source,observedAt}} }`
 * @param {object} [input.observations] `{ host, backup, identity, leases, permissions, stopPath }`
 * @param {object} [input.policy] overrides for `EXECUTION_READINESS_POLICY_DEFAULTS`
 * @returns frozen readiness snapshot
 */
export function evaluateExecutionReadiness(input = {}) {
  if (!isRecord(input)) {
    throw new ExecutionReadinessError('execution-readiness/invalid-input', 'readiness input must be a plain object');
  }
  const nowMs = readinessTimeMs(input.now ?? input.evaluatedAt);
  if (nowMs === null) {
    throw new ExecutionReadinessError('execution-readiness/invalid-now', 'now is required: epoch ms, Date, or a zone-qualified ISO-8601 string');
  }
  if (input.observations !== undefined && input.observations !== null && !isRecord(input.observations)) {
    throw new ExecutionReadinessError('execution-readiness/invalid-input', 'observations must be a plain object keyed by host/backup/identity/leases/permissions/stopPath');
  }
  const policy = normalizePolicy(input.policy);
  const observations = isRecord(input.observations) ? input.observations : {};
  const required = new Set(policy.requiredForUnattended);

  const checks = [];
  for (const flag of READINESS_FLAG_IDS) {
    checks.push(evaluateFlag(flag, input, nowMs, policy));
  }
  for (const id of READINESS_OBSERVATION_IDS) {
    checks.push(EVALUATORS[id](observations[OBSERVATION_KEY[id]], nowMs, policy));
  }
  for (const check of checks) {
    check.requiredForUnattended = required.has(check.id);
    check.effective = check.status === 'Enabled';
  }

  const requiredChecks = checks.filter((check) => check.requiredForUnattended);
  const optionalChecks = checks.filter((check) => !check.requiredForUnattended);
  const requiredWorst = worstStatus(requiredChecks.map((check) => check.status));
  const notEnabled = requiredChecks.filter((check) => check.status !== 'Enabled');
  const unattendedAllowed = notEnabled.length === 0;
  const blockedRequired = requiredChecks.filter((check) => check.status === 'Blocked');
  const supervisedReady = blockedRequired.length === 0;

  const byStatus = (status) => notEnabled.filter((check) => check.status === status).map((check) => check.id);
  const unknownIds = byStatus('Unknown');
  const blockedIds = byStatus('Blocked');
  const disabledIds = byStatus('Disabled');
  const degradedIds = byStatus('Degraded');

  const unattendedStatus = unattendedAllowed ? 'Ready' : overallStatusFrom(requiredWorst);
  const supervisedStatus = overallStatusFrom(requiredWorst);
  const unattendedReasonCode = unattendedAllowed ? null
    : blockedIds.length > 0 ? 'required_controls_blocked'
      : unknownIds.length > 0 ? 'required_controls_unknown'
        : disabledIds.length > 0 ? 'required_controls_disabled'
          : 'required_controls_degraded';
  const primaryBlocker = notEnabled.length > 0
    ? { id: notEnabled[0].id, status: notEnabled[0].status, reasonCode: notEnabled[0].reasonCode, remedy: notEnabled[0].remedy }
    : null;

  const leasesCheck = checks.find((check) => check.id === 'leases');
  const activeLeases = leasesCheck && Array.isArray(leasesCheck.evidence.activeLeases) ? leasesCheck.evidence.activeLeases : [];

  const backupCheck = checks.find((check) => check.id === 'backup');
  const backupEvidence = backupCheck ? backupCheck.evidence : null;

  // Earliest moment at which some evidence currently relied on expires. Any
  // time after this without a refresh invalidates the snapshot.
  let validUntilMs = Number.POSITIVE_INFINITY;
  let anyDeadline = false;
  const configObservedAt = isRecord(input.effectiveConfig) ? readinessTimeMs(input.effectiveConfig.observedAt) : null;
  if (configObservedAt !== null) {
    validUntilMs = Math.min(validUntilMs, configObservedAt + policy.maxConfigAgeMs);
    anyDeadline = true;
  }
  for (const id of READINESS_OBSERVATION_IDS) {
    const obs = observations[OBSERVATION_KEY[id]];
    if (!isRecord(obs)) continue;
    const obsAt = readinessTimeMs(obs.observedAt);
    if (obsAt === null) continue;
    validUntilMs = Math.min(validUntilMs, obsAt + policy.maxObservationAgeMs);
    anyDeadline = true;
  }
  const backupObs = isRecord(observations.backup) ? observations.backup : null;
  if (backupObs) {
    const lastBackupMs = readinessTimeMs(backupObs.lastBackupAt);
    if (lastBackupMs !== null) validUntilMs = Math.min(validUntilMs, lastBackupMs + policy.maxBackupAgeMs);
    const verifyMs = readinessTimeMs(backupObs.lastVerifiedRestoreAt);
    if (verifyMs !== null) validUntilMs = Math.min(validUntilMs, verifyMs + policy.maxVerifiedRestoreAgeMs);
  }
  if (!anyDeadline) validUntilMs = nowMs;

  const status = unattendedStatus;
  const overall = {
    status,
    ready: supervisedReady,
    supervised: {
      ready: supervisedReady,
      status: supervisedStatus,
      blockers: blockedRequired.map((check) => ({ id: check.id, status: check.status, reasonCode: check.reasonCode, remedy: check.remedy })),
      warnings: requiredChecks
        .filter((check) => check.status !== 'Enabled' && check.status !== 'Blocked')
        .map((check) => ({ id: check.id, status: check.status, reasonCode: check.reasonCode })),
    },
    unattended: {
      allowed: unattendedAllowed,
      status: unattendedStatus,
      required: [...policy.requiredForUnattended],
      blockers: notEnabled.map((check) => ({
        id: check.id, status: check.status, reasonCode: check.reasonCode,
        remedy: check.remedy ? check.remedy.action : null,
      })),
      unknown: unknownIds,
      blocked: blockedIds,
      disabled: disabledIds,
      degraded: degradedIds,
      primaryBlocker,
      reasonCode: unattendedReasonCode,
    },
    optional: optionalChecks.map((check) => ({
      id: check.id, status: check.status, reasonCode: check.reasonCode,
      remedy: check.remedy ? check.remedy.action : null,
    })),
  };

  const snapshot = {
    schema: EXECUTION_READINESS_SCHEMA,
    version: EXECUTION_READINESS_VERSION,
    evaluatedAt: readinessIso(nowMs),
    evaluatedAtMs: nowMs,
    evidenceValidUntil: readinessIso(validUntilMs),
    evidenceValidUntilMs: validUntilMs,
    unattendedAllowed,
    unattendedReasonCode,
    supervisedReady,
    requiredForUnattended: [...policy.requiredForUnattended],
    statusByFlag: Object.fromEntries(READINESS_FLAG_IDS.map((flag) => [flag, checks.find((check) => check.id === flag).status])),
    checks,
    activeLeases,
    backups: backupEvidence
      ? {
        lastBackupAt: backupEvidence.lastBackupAt,
        lastVerifiedRestoreAt: backupEvidence.lastVerifiedRestoreAt,
        backupAgeMs: backupEvidence.backupAgeMs,
        verifiedRestoreAgeMs: backupEvidence.verifiedRestoreAgeMs,
        verifiedRestoreOk: backupEvidence.verifiedRestoreOk,
      }
      : null,
    overall,
    policy: jsonClone(policy),
    inputs: jsonClone({
      now: nowMs,
      effectiveConfig: input.effectiveConfig ?? null,
      observations,
      policy,
    }),
  };

  return deepFreeze(snapshot);
}

/**
 * True when a previously computed snapshot may no longer be relied on:
 * the clock passed its evidence validity window, the clock moved backwards, or
 * a required check is unknown for lack of current evidence. Callers should
 * call `recheckExecutionReadiness` before resuming or starting work.
 */
export function executionReadinessNeedsRecheck(snapshot, now = null) {
  if (!isRecord(snapshot) || snapshot.schema !== EXECUTION_READINESS_SCHEMA) return true;
  const nowMs = now === null || now === undefined ? snapshot.evaluatedAtMs : readinessTimeMs(now);
  if (!isFiniteNumber(nowMs) || !isFiniteNumber(snapshot.evaluatedAtMs)) return true;
  if (nowMs < snapshot.evaluatedAtMs) return true;
  if (!isFiniteNumber(snapshot.evidenceValidUntilMs)) return true;
  if (nowMs >= snapshot.evidenceValidUntilMs) return true;
  if (snapshot.unattendedAllowed !== true) {
    const checks = Array.isArray(snapshot.checks) ? snapshot.checks : [];
    if (checks.some((check) => check.requiredForUnattended === true && check.status === 'Unknown')) return true;
  }
  return false;
}

function mergeConfig(baseConfig, patchConfig) {
  if (patchConfig === undefined) return baseConfig;
  if (patchConfig === null) return null;
  if (isRecord(patchConfig) && isRecord(baseConfig)) {
    const merged = { ...baseConfig, ...patchConfig };
    if (patchConfig.values !== undefined) {
      merged.values = {
        ...(isRecord(baseConfig.values) ? baseConfig.values : {}),
        ...(isRecord(patchConfig.values) ? patchConfig.values : {}),
      };
    }
    return merged;
  }
  return patchConfig;
}

/**
 * Re-evaluate readiness on resume/work with fresh evidence.
 *
 * `patch` may contain a new `now`, replacement observation objects
 * (`observations.host = {...}`), effective-config updates (merged per flag) and
 * policy overrides. Observations are replaced whole per key (never merged) so
 * stale fields cannot silently survive a refresh. Returns a new frozen snapshot
 * plus a `recheck` block listing every status change and invalidated evidence.
 */
export function recheckExecutionReadiness(previous, patch = {}) {
  if (!isRecord(previous) || previous.schema !== EXECUTION_READINESS_SCHEMA || !isRecord(previous.inputs)) {
    throw new ExecutionReadinessError('execution-readiness/invalid-previous', 'a snapshot returned by evaluateExecutionReadiness is required');
  }
  if (!isRecord(patch)) {
    throw new ExecutionReadinessError('execution-readiness/invalid-input', 'recheck patch must be a plain object');
  }
  const base = previous.inputs;
  const nowMs = patch.now === undefined ? base.now : readinessTimeMs(patch.now);
  if (nowMs === null) {
    throw new ExecutionReadinessError('execution-readiness/invalid-now', 'recheck patch.now must be epoch ms, Date, or a zone-qualified ISO-8601 string');
  }
  const observations = isRecord(patch.observations)
    ? { ...(isRecord(base.observations) ? base.observations : {}), ...patch.observations }
    : (isRecord(base.observations) ? base.observations : {});
  const effectiveConfig = mergeConfig(base.effectiveConfig ?? null, patch.effectiveConfig);
  const policy = isRecord(patch.policy) ? { ...(base.policy ?? {}), ...patch.policy } : (base.policy ?? undefined);

  const next = evaluateExecutionReadiness({ now: nowMs, effectiveConfig, observations, policy });

  const previousById = new Map(previous.checks.map((check) => [check.id, check]));
  const changed = [];
  const invalidated = [];
  for (const check of next.checks) {
    const before = previousById.get(check.id);
    if (!before || before.status !== check.status) {
      const change = {
        id: check.id,
        from: before ? before.status : null,
        to: check.status,
        fromReasonCode: before ? before.reasonCode : null,
        toReasonCode: check.reasonCode,
      };
      changed.push(change);
      if (check.status === 'Unknown' && check.evidence && check.evidence.stale === true) {
        invalidated.push(check.id);
      }
    }
  }

  return deepFreeze({
    ...next,
    recheck: {
      previousEvaluatedAt: previous.evaluatedAt,
      previousEvaluatedAtMs: previous.evaluatedAtMs,
      checkedAt: next.evaluatedAt,
      checkedAtMs: next.evaluatedAtMs,
      changed,
      unchanged: next.checks.filter((check) => {
        const before = previousById.get(check.id);
        return before && before.status === check.status;
      }).length,
      invalidated,
      previousUnattendedAllowed: previous.unattendedAllowed === true,
      becameUnattendedAllowed: previous.unattendedAllowed !== true && next.unattendedAllowed === true,
      lostUnattendedAllowed: previous.unattendedAllowed === true && next.unattendedAllowed !== true,
      previousSupervisedReady: previous.supervisedReady === true,
      becameSupervisedReady: previous.supervisedReady !== true && next.supervisedReady === true,
      lostSupervisedReady: previous.supervisedReady === true && next.supervisedReady !== true,
    },
  });
}

// ---------------------------------------------------------------------------
// Pure adapters for existing runtime/hardware status shapes
// ---------------------------------------------------------------------------

/**
 * Map a `evaluateHardwareIntelligence()` report (the `GET /api/v1/v7/hardware`
 * shape) to a `host` readiness observation. Nothing is invented: missing
 * report fields stay null and the evaluator will mark telemetry Unknown.
 */
export function hostObservationFromHardwareReport(report, options = {}) {
  if (!isRecord(report)) return null;
  const observedAt = options.observedAt !== undefined ? options.observedAt : (report.evaluatedAt ?? null);
  const validAt = readinessTimeMs(observedAt);
  if (validAt === null) return null;
  return {
    observedAt: readyIsoOrNull(validAt),
    available: true,
    factsComplete: report.factsComplete === true,
    failSafeActive: report.failSafe?.active === true,
    thermal: report.host?.thermal ?? null,
    memoryFreePercent: isFiniteNumber(report.host?.memory?.freePercent) ? report.host.memory.freePercent : null,
    memoryPressure: report.host?.memory?.pressure ?? null,
    diskFreeBytes: isFiniteNumber(report.host?.disk?.freeBytes) ? report.host.disk.freeBytes : null,
    diskTotalBytes: isFiniteNumber(report.host?.disk?.totalBytes) ? report.host.disk.totalBytes : null,
    diskReserveBytes: isFiniteNumber(report.host?.disk?.reserveBytes) ? report.host.disk.reserveBytes : null,
    maxConcurrency: isFiniteNumber(report.limits?.maxConcurrency) ? report.limits.maxConcurrency : null,
    pressure: typeof report.pressureLevel === 'string' ? report.pressureLevel : null,
    missingMetrics: Array.isArray(report.missingRequiredMetrics) ? report.missingRequiredMetrics.map(String) : [],
    evidence: 'evaluateHardwareIntelligence report',
  };
}

/**
 * Map the existing `/api/v1/auth/status` shape
 * (`{configured, signedIn, locked?, reauthRequired?}`) to an identity
 * observation. `authenticated` is only true when auth is configured AND the
 * session is signed in; it is never inferred from the code default.
 */
export function identityObservationFromAuthStatus(authStatus, options = {}) {
  if (!isRecord(authStatus)) return null;
  const observedAt = readinessTimeMs(options.observedAt);
  if (observedAt === null) return null;
  return {
    observedAt: readyIsoOrNull(observedAt),
    configured: authStatus.configured === true,
    authenticated: authStatus.configured === true && authStatus.signedIn === true && authStatus.locked !== true,
    signedIn: authStatus.signedIn === true,
    locked: authStatus.locked === true,
    reauthRequired: authStatus.reauthRequired === true,
    ownerBound: options.ownerBound,
    sessionValid: options.sessionValid,
    expiresAt: options.expiresAt ?? null,
    evidence: 'auth/status',
  };
}

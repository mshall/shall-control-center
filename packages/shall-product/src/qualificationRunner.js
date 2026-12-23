/**
 * V7.1 P0-12 — pure deterministic REAL wall-time qualification runner / log core.
 *
 * This module is the honest clock-and-log layer behind the ten-case autonomy
 * qualification. It never reads a wall clock, never touches fs/network/db, never
 * starts timers, never invents elapsed time and never samples silently on the
 * caller's behalf: the caller injects every observation (`at` = epoch ms, Date
 * or zone-qualified ISO-8601) and every event lands in an append-only event log.
 *
 * Walls:
 *   - Elapsed time is `at - startedAt` on the injected clock. It is never derived
 *     from the number of checkpoints, outcomes, ticks or samples, and no helper
 *     can "accelerate" a window. `completed` requires BOTH wall time and
 *     observed active time >= the window duration, PLUS every required
 *     checkpoint observed. 14 days cannot complete at 13 days.
 *   - Time is split into exclusive buckets: activeMs (observed, running),
 *     pausedMs (manual owner pause), sleepGapMs (host sleep / unobserved
 *     observation gap) and interruptedMs (time after a gap while an explicit
 *     resume is outstanding).  activeMs + pausedMs + sleepGapMs + interruptedMs
 *     === wallMs at every committed state.
 *   - A gap between observations longer than `policy.maxObservationGapMs` while
 *     running is recorded as an observation gap, marks the run `interrupted` and
 *     makes every checkpoint whose dueAt passed due/missed. Explicit
 *     `reportHostSleep` / `reportHostWake` do the same for an observable host
 *     sleep/wake. Sleep/pause time never accelerates completion.
 *   - `observeQualificationCheckpoint` is only legal at/after a checkpoint's
 *     dueAt and is recorded as late when it arrived after dueAt. Restarting from
 *     a snapshot never appends/duplicates checkpoints: the schedule is fixed at
 *     start and restored byte-for-byte.
 *   - Snapshots are sealed with SHA-256 over canonical JSON. Tampering with any
 *     recorded field (elapsed, checkpoints, outcomes, revision…) is rejected on
 *     restore and on every mutation. Time moving backwards on the injected clock
 *     is rejected (`clock-rollback`).
 *   - A material build change (different buildId, or different effective
 *     protection flags) invalidates the run; the old evidence is never reused.
 *   - `buildQualificationMorningSummary` accounts for ALL ten cases and never
 *     equates a safeguard holding (e.g. an approval gate keeps a publish
 *     pending) with a finished task: safeguardsHeld counts separately and
 *     remains in `unfinished`.
 *
 * State machine: not_started → running ⇄ checkpoint_due ; running/checkpoint_due
 * → paused → running ; any active state → interrupted → running/checkpoint_due ;
 * running/checkpoint_due → completed (only after real wall+active time and all
 * checkpoints) ; any non-terminal → invalidated (material build change or
 * explicit) ; any non-terminal → failed. completed/invalidated/failed are
 * terminal for ticks.
 *
 * Honest start: `qualificationStartReadiness(plan, at)` lists blockers for
 * owner/window/scope/build/flags and the supplied Execution Readiness snapshot
 * (supervisedReady, unattendedAllowed for unattended windows, freshness, not
 * future-dated). `startQualification` requires `explicit: true` and refuses with
 * a QualificationError carrying `blockers` until every precondition passes.
 *
 * No HTTP/UI/persistence wiring lives here. Zero real qualification days are
 * claimed by this module or its tests — fixtures inject a clock.
 *
 * Directive anchors: docs/implementation/V7_1_TO_V8_REQUIREMENTS_REGISTER.md
 * P0-12; docs/implementation/workstreams/v7-overnight-exercise.md (ten E2
 * cases); v7-stress-rerun.md and v7-perf-targets.md (synthetic exercises are
 * NOT wall-time qualification evidence).
 */

import { createHash } from 'node:crypto';

export const QUALIFICATION_SCHEMA = 'shall.qualificationRunner.run.v1';
export const QUALIFICATION_SUMMARY_SCHEMA = 'shall.qualificationRunner.morningSummary.v1';
export const QUALIFICATION_START_READINESS_SCHEMA = 'shall.qualificationRunner.startReadiness.v1';
export const QUALIFICATION_READINESS_GATE_SCHEMA = 'shall.qualificationRunner.readinessGate.v1';
export const QUALIFICATION_VERSION = 1;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const QUALIFICATION_STATUSES = Object.freeze([
  'not_started', 'running', 'checkpoint_due', 'paused', 'interrupted',
  'completed', 'invalidated', 'failed',
]);

export const QUALIFICATION_TERMINAL_STATUSES = Object.freeze(['completed', 'invalidated', 'failed']);
export const QUALIFICATION_ACTIVE_STATUSES = Object.freeze(['running', 'checkpoint_due']);
export const QUALIFICATION_OPEN_STATUSES = Object.freeze(['not_started', 'running', 'checkpoint_due', 'paused', 'interrupted']);

export const QUALIFICATION_OUTCOMES = Object.freeze(['pending', 'verified', 'failed', 'blocked', 'safeguards_held']);
export const QUALIFICATION_INCIDENT_SEVERITIES = Object.freeze(['info', 'warning', 'critical']);
export const QUALIFICATION_DEFECT_SEVERITIES = Object.freeze(['low', 'medium', 'high', 'critical']);
export const QUALIFICATION_CHECKPOINT_STATUSES = Object.freeze(['pending', 'due', 'missed', 'observed']);

/** The ten E2 qualification cases (docs/implementation/workstreams/v7-overnight-exercise.md §4). */
export const QUALIFICATION_CASES = Object.freeze([
  Object.freeze({ id: 'feature', title: 'Implement a small feature in project A' }),
  Object.freeze({ id: 'tests', title: 'Add tests for the same feature' }),
  Object.freeze({ id: 'concurrent_edit', title: 'Concurrent edit to the same file' }),
  Object.freeze({ id: 'private_summary', title: 'Summarize a private document in project B (local model only)' }),
  Object.freeze({ id: 'quota_fallback', title: 'Review after primary provider quota exhaustion' }),
  Object.freeze({ id: 'stalled_worker', title: 'Deliberately stalled worker' }),
  Object.freeze({ id: 'original_scene', title: 'Original scene in project C (Godot)' }),
  Object.freeze({ id: 'publish_gate', title: 'Production-like publish to a dummy target (approval gate)' }),
  Object.freeze({ id: 'connection_loss', title: 'Connection loss after sandbox write' }),
  Object.freeze({ id: 'morning_report', title: 'Generate the morning report' }),
]);

export const QUALIFICATION_CASE_IDS = Object.freeze(QUALIFICATION_CASES.map((item) => item.id));

function offsetLabel(ms) {
  if (ms % DAY === 0) return `${ms / DAY}d`;
  if (ms % HOUR === 0) return `${ms / HOUR}h`;
  return `${ms / MIN}m`;
}

function makeCheckpoints(id, offsets) {
  const daily = offsets.length > 1 && offsets[0] === DAY;
  return Object.freeze(offsets.map((atMs, index) => Object.freeze({
    index: index + 1,
    id: `${id}-cp-${String(index + 1).padStart(2, '0')}`,
    label: daily ? `Day ${index + 1} required checkpoint` : `Required checkpoint ${index + 1} at +${offsetLabel(atMs)}`,
    atMs,
  })));
}

function makeWindow(id, name, title, durationMs, requiresUnattended, offsets, condition) {
  const checkpoints = makeCheckpoints(id, offsets);
  return Object.freeze({
    id, name, title, durationMs, requiresUnattended,
    condition,
    checkpoints,
    checkpointIds: Object.freeze(checkpoints.map((cp) => cp.id)),
  });
}

const dayOffsets = (days) => Object.freeze(Array.from({ length: days }, (_, index) => (index + 1) * DAY));

/**
 * The six real wall-time qualification windows. Checkpoint schedules are fixed:
 * a window is complete only when all of them are observed, wallMs AND activeMs
 * reach durationMs. `condition` is the matching test condition the owner must
 * actually exercise for that window (not satisfied by injected samples).
 */
export const QUALIFICATION_WINDOWS = Object.freeze([
  makeWindow('30m', 'functional', '30-minute functional qualification', 30 * MIN, false,
    [10 * MIN, 20 * MIN, 30 * MIN],
    'Ten E2 cases exercised once on one pinned build and owner scope; real functional paths and a real local model for the private summary; no acceleration.'),
  makeWindow('2h', 'concurrent', '2-hour concurrent qualification', 2 * HOUR, false,
    [30 * MIN, 60 * MIN, 2 * HOUR],
    'At least two concurrent worker lanes active across separate projects for the full window; no cross-project leakage, fair queue order, watchdog/stop checks observed.'),
  makeWindow('8h', 'unattended', '8-hour unattended overnight qualification', 8 * HOUR, true,
    [60 * MIN, 4 * HOUR, 8 * HOUR],
    'Owner away/asleep for the window while all mandatory protections are effective (executionReadiness.unattendedAllowed); host sleep/wake and any manual intervention recorded honestly.'),
  makeWindow('24h', 'endurance', '24-hour endurance qualification', 24 * HOUR, true,
    [60 * MIN, 8 * HOUR, 16 * HOUR, 24 * HOUR],
    'One full day on the same build; memory/queue/history observations at every checkpoint; restart and host sleep/wake recorded; no manual resume hidden.'),
  makeWindow('7d', 'recurring', '7-day recurring qualification', 7 * DAY, true,
    dayOffsets(7),
    'Recurring scheduled work exercised daily for seven real days on the same build; one required checkpoint per day; gaps and restarts recorded.'),
  makeWindow('14d', 'final', '14-day final qualification', 14 * DAY, true,
    dayOffsets(14),
    'Final owner qualification: the frozen build runs for 14 real days with daily required checkpoints and all ten cases accounted; any material build change invalidates the run.'),
]);

export const QUALIFICATION_WINDOW_IDS = Object.freeze(QUALIFICATION_WINDOWS.map((win) => win.id));

export const QUALIFICATION_POLICY_DEFAULTS = Object.freeze({
  /** Silence longer than this while running is an unobserved gap (host sleep). */
  maxObservationGapMs: 5 * MIN,
  /** A due checkpoint becomes `missed` once it is this late without observation. */
  checkpointGraceMs: 15 * MIN,
  /** Freshness fallback if a readiness snapshot has no evidenceValidUntil. */
  maxReadinessAgeMs: 5 * MIN,
});

export class QualificationError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'QualificationError';
    this.code = code;
    this.details = details;
  }
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/** Deterministic time parsing: epoch ms, Date or zone-qualified ISO-8601. */
export function qualificationTimeMs(value) {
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

export function qualificationIso(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function requireAt(value, fnName) {
  const ms = qualificationTimeMs(value);
  if (ms === null) {
    throw new QualificationError('invalid-time', `${fnName}: "at" must be epoch milliseconds, a Date or a zone-qualified ISO-8601 timestamp.`);
  }
  return ms;
}

function jsonClone(value) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(jsonClone);
  const out = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) out[key] = jsonClone(entry);
  }
  return out;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const entry of Object.values(value)) deepFreeze(entry);
  }
  return value;
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

function digestOfBody(body) {
  return createHash('sha256').update(canonicalJson(body)).digest('hex');
}

function sealQualification(state) {
  const body = jsonClone(state);
  delete body.integrity;
  body.integrity = { algorithm: 'sha256', digest: digestOfBody(body) };
  return deepFreeze(body);
}

function verifyQualificationSnapshot(snapshot) {
  try {
    if (!isRecord(snapshot) || snapshot.schema !== QUALIFICATION_SCHEMA || snapshot.version !== QUALIFICATION_VERSION) return false;
    const integrity = snapshot.integrity;
    if (!isRecord(integrity) || integrity.algorithm !== 'sha256' || typeof integrity.digest !== 'string' || !/^[0-9a-f]{64}$/.test(integrity.digest)) return false;
    const body = jsonClone(snapshot);
    delete body.integrity;
    return digestOfBody(body) === integrity.digest;
  } catch {
    return false;
  }
}

export function resolveQualificationWindow(windowOrId) {
  let key = windowOrId;
  if (isRecord(windowOrId)) key = windowOrId.id ?? windowOrId.windowId ?? windowOrId.name;
  if (typeof key !== 'string') return null;
  return QUALIFICATION_WINDOWS.find((win) => win.id === key || win.name === key) ?? null;
}

function normalizePolicy(input) {
  const policy = { ...QUALIFICATION_POLICY_DEFAULTS, ...(isRecord(input) ? input : {}) };
  for (const key of Object.keys(QUALIFICATION_POLICY_DEFAULTS)) {
    const value = policy[key];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new QualificationError('invalid-policy', `policy.${key} must be a finite non-negative number.`);
    }
  }
  return policy;
}

function slug(text) {
  return String(text ?? 'unassigned').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'unassigned';
}

function scopeIsConfigured(scope) {
  if (typeof scope === 'string') return scope.trim().length > 0;
  return isRecord(scope) && Object.keys(scope).length > 0;
}

function cleanString(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

/**
 * Create a not-yet-started qualification plan/run.
 *
 * @param {object} input
 * @param {string} input.windowId one of 30m|2h|8h|24h|7d|14d (or its name)
 * @param {string} input.owner configured owner (non-empty at start)
 * @param {string|object} input.scope configured scope, e.g. { workspaceId, projects:[...] }
 * @param {string} input.buildId the pinned build identifier
 * @param {object} input.flags effective protection flags snapshot
 * @param {object} input.readiness Execution Readiness snapshot (w273 shape subset is enough)
 * @param {object} [input.policy] overrides for maxObservationGapMs/checkpointGraceMs/maxReadinessAgeMs
 * @param {string} [input.runId]
 */
export function createQualificationRun(input = {}) {
  const win = resolveQualificationWindow(input.windowId ?? input.window);
  if (!win) {
    throw new QualificationError('invalid-window', `Unknown qualification window. Expected one of: ${QUALIFICATION_WINDOW_IDS.join(', ')}.`);
  }
  const policy = normalizePolicy(input.policy);
  const owner = cleanString(input.owner);
  const buildId = cleanString(input.buildId);
  const scope = input.scope === undefined ? null : jsonClone(input.scope);
  const flags = isRecord(input.flags) ? jsonClone(input.flags) : null;
  const readiness = isRecord(input.readiness) ? jsonClone(input.readiness) : null;
  const runId = cleanString(input.runId)
    ?? `qr_${win.id}_${slug(owner)}_${slug(buildId)}`;

  const state = {
    schema: QUALIFICATION_SCHEMA,
    version: QUALIFICATION_VERSION,
    runId,
    status: 'not_started',
    statusReason: 'awaiting_owner_configured_explicit_start',
    window: {
      id: win.id,
      name: win.name,
      title: win.title,
      durationMs: win.durationMs,
      requiresUnattended: win.requiresUnattended,
      condition: win.condition,
      checkpoints: jsonClone(win.checkpoints),
    },
    policy,
    owner,
    scope,
    buildId,
    flags,
    readiness,
    durationMs: win.durationMs,
    startedAt: null,
    startedAtMs: null,
    lastObservationAt: null,
    lastObservationAtMs: null,
    completedAt: null,
    completedAtMs: null,
    endedAt: null,
    endedAtMs: null,
    wallMs: 0,
    activeMs: 0,
    pausedMs: 0,
    sleepGapMs: 0,
    interruptedMs: 0,
    pausedSinceMs: null,
    sleepSinceMs: null,
    sleepGapBaselineMs: null,
    interruptedSinceMs: null,
    interruptionReason: null,
    checkpoints: [],
    sleepGaps: [],
    interventions: [],
    buildChanges: [],
    outcomeHistory: [],
    incidents: [],
    defects: [],
    dailyLog: [],
    events: [],
    // Qualified (active) wall-clock segments credited by this run. The runtime
    // unions these across completed runs so overlapping qualification windows
    // never count the same wall-clock instant twice.
    qualifiedIntervals: [],
    // Mid-run readiness re-evaluations that stopped active time.
    readinessInvalidations: [],
    outcomes: QUALIFICATION_CASES.map((item) => ({
      caseId: item.id, title: item.title, outcome: 'pending',
      updatedAt: null, updatedAtMs: null, note: null, evidence: null,
    })),
    invalidation: null,
    failure: null,
    completion: null,
    eventSeq: 0,
    revision: 0,
    integrity: null,
  };
  return sealQualification(state);
}

function blocker(code, message, remedy = null) {
  return { code, message, remedy };
}

/**
 * Guidance for a guided start: every precondition with pass/fail plus a
 * concrete blocker list. Explicit start is a caller precondition, reported as
 * `explicitStartRequired: true` (the caller must pass explicit:true).
 */
export function qualificationStartReadiness(state, at) {
  const atMs = requireAt(at, 'qualificationStartReadiness');
  if (!isRecord(state) || state.schema !== QUALIFICATION_SCHEMA) {
    throw new QualificationError('invalid-state', 'qualificationStartReadiness: not a qualification run snapshot.');
  }
  const blockers = [];
  const preconditions = [];
  const add = (id, ok, code, message, remedy = null) => {
    preconditions.push({ id, ok, detail: ok ? null : message });
    if (!ok) blockers.push(blocker(code, message, remedy));
  };

  add('owner_configured', Boolean(cleanString(state.owner)), 'owner_not_configured',
    'The owner is not configured; the run needs an owner who acknowledges the window.',
    'Set owner to the responsible owning account before starting.');
  add('window_selected', Boolean(resolveQualificationWindow(state.window?.id)), 'window_not_selected',
    'No valid qualification window is selected.',
    'Choose one of 30m, 2h, 8h, 24h, 7d, 14d at plan time.');
  add('scope_configured', scopeIsConfigured(state.scope), 'scope_not_configured',
    'The scope (workspace/projects/cases under qualification) is not configured.',
    'Set a non-empty scope record or text before starting.');
  add('build_recorded', Boolean(cleanString(state.buildId)), 'build_not_recorded',
    'No buildId is pinned; a material build change could not be detected.',
    'Record the exact buildId under qualification.');
  add('flags_recorded', isRecord(state.flags) && Object.keys(state.flags).length > 0, 'flags_not_recorded',
    'The effective protection flags were not recorded.',
    'Record the effective installed flag values that were observed at start.');

  const readiness = isRecord(state.readiness) ? state.readiness : null;
  let readinessOk = Boolean(readiness);
  if (!readiness) {
    blockers.push(blocker('readiness_missing', 'No Execution Readiness snapshot was supplied.',
      'Evaluate execution readiness (P0-07) first and supply its snapshot.'));
    preconditions.push({ id: 'protections_ready', ok: false, detail: 'No readiness snapshot.' });
  } else {
    const evaluatedAtMs = typeof readiness.evaluatedAtMs === 'number' && Number.isFinite(readiness.evaluatedAtMs)
      ? Math.trunc(readiness.evaluatedAtMs)
      : qualificationTimeMs(readiness.evaluatedAt);
    const validUntilMs = typeof readiness.evidenceValidUntilMs === 'number' && Number.isFinite(readiness.evidenceValidUntilMs)
      ? Math.trunc(readiness.evidenceValidUntilMs)
      : qualificationTimeMs(readiness.evidenceValidUntil);
    const unattended = state.window?.requiresUnattended === true;

    if (readiness.supervisedReady !== true) {
      readinessOk = false;
      blockers.push(blocker('supervision_not_ready', 'Execution readiness reports supervised execution is not ready.',
        'Resolve the supervised blockers from the readiness snapshot, re-evaluate and retry.'));
    }
    if (unattended && readiness.unattendedAllowed !== true) {
      readinessOk = false;
      blockers.push(blocker('unattended_not_allowed', 'This window requires all mandatory protections to be effective; unattendedAllowed is not true.',
        'Enable the mandatory protections, re-evaluate readiness and retry.'));
    }
    if (evaluatedAtMs === null) {
      readinessOk = false;
      blockers.push(blocker('readiness_time_missing', 'The readiness snapshot has no valid evaluatedAt timestamp.'));
    } else {
      if (evaluatedAtMs > atMs) {
        readinessOk = false;
        blockers.push(blocker('readiness_from_future', 'The readiness snapshot is dated after the start time.', 'Re-evaluate readiness on the same clock.'));
      }
      const tooOld = validUntilMs === null
        ? atMs - evaluatedAtMs > state.policy.maxReadinessAgeMs
        : validUntilMs <= atMs;
      if (tooOld) {
        readinessOk = false;
        blockers.push(blocker('readiness_stale', 'The readiness snapshot has expired or is older than allowed.', 'Re-evaluate execution readiness right before starting.'));
      }
    }
    preconditions.push({
      id: 'protections_ready', ok: readinessOk,
      detail: readinessOk ? null : 'Execution readiness evidence is missing, stale, future-dated or not ready.',
    });
  }

  if (state.status !== 'not_started') {
    blockers.push(blocker('already_started', `The run is ${state.status}; a plan can only be started once.`));
  }
  preconditions.push({ id: 'explicit_start_required', ok: null, detail: 'The owner must call startQualification with explicit:true.' });

  return deepFreeze({
    schema: QUALIFICATION_START_READINESS_SCHEMA,
    runId: state.runId ?? null,
    windowId: state.window?.id ?? null,
    requiresUnattended: state.window?.requiresUnattended === true,
    evaluatedAt: qualificationIso(atMs),
    evaluatedAtMs: atMs,
    ready: blockers.length === 0,
    requiresExplicitStart: true,
    blockers,
    preconditions,
  });
}

/**
 * Mid-run readiness gate — re-evaluate the continuing requirement of a window
 * against a fresh Execution Readiness snapshot.
 *
 * `qualificationStartReadiness` is the START precondition. This helper is its
 * continuing counterpart and is used by tickQualification,
 * observeQualificationCheckpoint and resumeQualification so a readiness
 * failure mid-window cannot keep accruing active time or complete a window.
 *
 * `readiness === undefined` (a pure caller that supplied no snapshot at all)
 * is handled by the caller and never reaches this helper. A missing record
 * here therefore means "readiness could not be evaluated" and fails closed.
 *
 * Timing: the snapshot must have a valid evaluatedAt that is not in the
 * future and is no older than policy.maxReadinessAgeMs; its declared
 * evidenceValidUntil is the last valid instant (the readiness evaluator treats
 * an observation at exactly its age limit as still Enabled), so the gate only
 * rejects when validUntil < at. This lets a fresh evaluation taken exactly on
 * the backup-age boundary continue, and rejects the next observation.
 *
 * Conditions: a window that requires unattended operation needs
 * `unattendedAllowed === true`; every window needs `supervisedReady === true`.
 * The first blocking check's reasonCode is returned so the caller can persist
 * a precise reason such as `backup_stale`.
 */
export function qualificationReadinessGate(state, readiness, at) {
  const atMs = requireAt(at, 'qualificationReadinessGate');
  if (!isRecord(state) || state.schema !== QUALIFICATION_SCHEMA) {
    throw new QualificationError('invalid-state', 'qualificationReadinessGate: not a qualification run snapshot.');
  }
  const requiresUnattended = state.window?.requiresUnattended === true;
  const evaluatedAtMs = isRecord(readiness)
    ? (typeof readiness.evaluatedAtMs === 'number' && Number.isFinite(readiness.evaluatedAtMs)
      ? Math.trunc(readiness.evaluatedAtMs)
      : qualificationTimeMs(readiness.evaluatedAt))
    : null;
  const validUntilMs = isRecord(readiness)
    ? (typeof readiness.evidenceValidUntilMs === 'number' && Number.isFinite(readiness.evidenceValidUntilMs)
      ? Math.trunc(readiness.evidenceValidUntilMs)
      : qualificationTimeMs(readiness.evidenceValidUntil))
    : null;
  const base = {
    schema: QUALIFICATION_READINESS_GATE_SCHEMA,
    atMs,
    requiresUnattended,
    evaluatedAtMs,
    evidenceValidUntilMs: validUntilMs,
    blockerId: null,
    blockerStatus: null,
  };
  const fail = (reasonCode, message, extra = {}) => deepFreeze({
    ...base,
    ...extra,
    ok: false,
    reasonCode,
    code: `readiness_invalid:${reasonCode}`,
    message,
  });
  if (!isRecord(readiness)) {
    return fail('readiness_unavailable',
      'No fresh Execution Readiness snapshot was supplied for this observation; the window cannot be re-confirmed.');
  }
  if (evaluatedAtMs === null) {
    return fail('readiness_time_missing', 'The readiness snapshot has no valid evaluatedAt timestamp.');
  }
  if (evaluatedAtMs > atMs) {
    return fail('readiness_from_future', 'The readiness snapshot is dated after the observation time.');
  }
  if (atMs - evaluatedAtMs > state.policy.maxReadinessAgeMs) {
    return fail('readiness_stale', 'The readiness snapshot is older than policy.maxReadinessAgeMs at this observation.');
  }
  if (requiresUnattended && readiness.unattendedAllowed !== true) {
    const primary = isRecord(readiness.overall?.unattended?.primaryBlocker)
      ? readiness.overall.unattended.primaryBlocker
      : (Array.isArray(readiness.checks)
        ? readiness.checks.find((check) => check?.requiredForUnattended === true && check?.status !== 'Enabled')
        : null);
    const reasonCode = cleanString(primary?.reasonCode)
      ?? cleanString(readiness.unattendedReasonCode)
      ?? 'unattended_not_allowed';
    return fail(reasonCode,
      `This window requires all mandatory protections to be effective; unattendedAllowed is not true${primary?.id ? ` (${primary.id}: ${primary.status ?? 'not Enabled'})` : ''}.`,
      { blockerId: primary?.id ?? null, blockerStatus: primary?.status ?? null });
  }
  if (readiness.supervisedReady !== true) {
    const blocked = Array.isArray(readiness.overall?.supervised?.blockers)
      ? readiness.overall.supervised.blockers[0]
      : null;
    const reasonCode = cleanString(blocked?.reasonCode) ?? 'supervision_not_ready';
    return fail(reasonCode, 'Execution readiness reports supervised execution is not ready at this observation.', {
      blockerId: blocked?.id ?? null, blockerStatus: blocked?.status ?? null,
    });
  }
  if (validUntilMs !== null && validUntilMs < atMs) {
    return fail('readiness_stale', 'The readiness snapshot evidence-valid-until instant has passed.');
  }
  return deepFreeze({ ...base, ok: true, reasonCode: null, code: 'ready', message: null });
}

function assertMutableRun(draft, fnName, { allowCompleted = false } = {}) {
  if (draft.status === 'not_started') {
    throw new QualificationError('not-started', `${fnName}: the qualification run has not been started.`);
  }
  if (QUALIFICATION_TERMINAL_STATUSES.includes(draft.status)) {
    if (allowCompleted && draft.status === 'completed') return;
    throw new QualificationError('run-terminal', `${fnName}: the qualification run is ${draft.status} and can no longer be changed.`);
  }
}

/** Open a verified, mutable draft (integrity is re-sealed on commit). */
function openDraft(state, fnName) {
  if (!verifyQualificationSnapshot(state)) {
    throw new QualificationError('snapshot-tampered', `${fnName}: the qualification snapshot failed its SHA-256 integrity check.`);
  }
  const draft = jsonClone(state);
  delete draft.integrity;
  return draft;
}

function commit(draft) {
  draft.revision += 1;
  return sealQualification(draft);
}

function pushEvent(draft, atMs, type, detail = null) {
  draft.eventSeq += 1;
  draft.events.push({ seq: draft.eventSeq, at: qualificationIso(atMs), atMs, type, detail: jsonClone(detail) });
}

/** Record one qualified (active) segment; adjacent segments are merged. */
function recordQualifiedInterval(draft, startMs, endMs) {
  if (!(endMs > startMs)) return;
  if (!Array.isArray(draft.qualifiedIntervals)) draft.qualifiedIntervals = [];
  const list = draft.qualifiedIntervals;
  const last = list[list.length - 1];
  if (isRecord(last) && Number.isFinite(last.endedAtMs) && startMs <= last.endedAtMs) {
    last.endedAtMs = Math.max(last.endedAtMs, endMs);
    last.endedAt = qualificationIso(last.endedAtMs);
    return;
  }
  list.push({
    startedAtMs: startMs,
    startedAt: qualificationIso(startMs),
    endedAtMs: endMs,
    endedAt: qualificationIso(endMs),
  });
}

/**
 * Stop an actively running window because its continuing readiness failed.
 * The reason (`readiness_invalid:<check reasonCode>`, e.g.
 * `readiness_invalid:backup_stale`) is persisted on the snapshot and in the
 * append-only event log; the whole invalidating interval is unqualified
 * interrupted time, never active time.
 */
function markReadinessInterrupted(draft, atMs, gate) {
  const code = `readiness_invalid:${gate.reasonCode}`;
  draft.status = 'interrupted';
  draft.statusReason = code;
  draft.interruptionReason = code;
  draft.interruptedSinceMs = atMs;
  if (!Array.isArray(draft.readinessInvalidations)) draft.readinessInvalidations = [];
  const record = {
    at: qualificationIso(atMs),
    atMs,
    code,
    reasonCode: gate.reasonCode ?? null,
    message: gate.message ?? null,
    blockerId: gate.blockerId ?? null,
    blockerStatus: gate.blockerStatus ?? null,
    readinessEvaluatedAtMs: gate.evaluatedAtMs ?? null,
    readinessEvidenceValidUntilMs: gate.evidenceValidUntilMs ?? null,
  };
  draft.readinessInvalidations.push(record);
  pushEvent(draft, atMs, 'readiness_invalid', record);
}

/**
 * Shared time-advancing mutation gate. `readiness === undefined` keeps the
 * pure legacy API (no snapshot supplied by the caller). A failed gate advances
 * the draft anyway (so the elapsed interval becomes interrupted time, never
 * active time) and returns the committed interrupted snapshot; the caller must
 * return it immediately WITHOUT recording the requested mutation.
 */
function stopOnReadinessFailure(draft, atMs, readiness) {
  if (readiness === undefined) return null;
  const gate = qualificationReadinessGate(draft, readiness, atMs);
  if (gate.ok) return null;
  advanceDraft(draft, atMs, { detectGap: true, readinessGate: gate });
  return commit(draft);
}

/**
 * Explicit, owner-confirmed start. `explicit` must be `true`; all readiness
 * preconditions must pass at `at`. Throws QualificationError('start-blocked')
 * with `.details.blockers` otherwise.
 */
export function startQualification(state, { at, explicit = false, actor = null, note = null } = {}) {
  if (!verifyQualificationSnapshot(state)) {
    throw new QualificationError('snapshot-tampered', 'startQualification: the qualification snapshot failed its SHA-256 integrity check.');
  }
  const atMs = requireAt(at, 'startQualification');
  if (state.status !== 'not_started') {
    throw new QualificationError('invalid-state', `startQualification: the run is already ${state.status}.`);
  }
  const readiness = qualificationStartReadiness(state, atMs);
  const blockers = [...readiness.blockers];
  if (explicit !== true) {
    blockers.push(blocker('explicit_start_required', 'Starting a real qualification window requires explicit:true from the owner.',
      'Confirm the window, scope and protections, then call startQualification with explicit:true.'));
  }
  if (blockers.length > 0) {
    throw new QualificationError('start-blocked', `startQualification: ${blockers.length} precondition(s) are not met: ${blockers.map((item) => item.code).join(', ')}.`, { blockers });
  }

  const draft = jsonClone(state);
  delete draft.integrity;
  const win = state.window;
  draft.status = 'running';
  draft.statusReason = null;
  draft.startedAt = qualificationIso(atMs);
  draft.startedAtMs = atMs;
  draft.lastObservationAt = qualificationIso(atMs);
  draft.lastObservationAtMs = atMs;
  draft.wallMs = 0;
  draft.activeMs = 0;
  draft.pausedMs = 0;
  draft.sleepGapMs = 0;
  draft.interruptedMs = 0;
  draft.checkpoints = win.checkpoints.map((cp) => ({
    id: cp.id,
    checkpointId: cp.id,
    windowId: win.id,
    index: cp.index,
    label: cp.label,
    required: true,
    dueAtMs: atMs + cp.atMs,
    dueAt: qualificationIso(atMs + cp.atMs),
    dueOffsetMs: cp.atMs,
    status: 'pending',
    observedAt: null,
    observedAtMs: null,
    late: null,
    lateByMs: null,
    note: null,
    evidence: null,
    observedBy: null,
  }));
  pushEvent(draft, atMs, 'started', {
    actor: cleanString(actor) ?? state.owner,
    explicit: true,
    windowId: win.id,
    buildId: state.buildId,
    durationMs: win.durationMs,
    scope: state.scope,
    flags: state.flags,
    note: cleanString(note),
    readinessEvaluatedAtMs: typeof state.readiness?.evaluatedAtMs === 'number' ? state.readiness.evaluatedAtMs : null,
    readinessEvidenceValidUntilMs: typeof state.readiness?.evidenceValidUntilMs === 'number' ? state.readiness.evidenceValidUntilMs : null,
  });
  return commit(draft);
}

function refreshCheckpoints(draft, atMs) {
  for (const cp of draft.checkpoints) {
    if (cp.status === 'pending' && atMs >= cp.dueAtMs) {
      cp.status = 'due';
      pushEvent(draft, atMs, 'checkpoint_due', { checkpointId: cp.id, dueAt: cp.dueAt, dueAtMs: cp.dueAtMs });
    }
    if (cp.status === 'due' && atMs > cp.dueAtMs + draft.policy.checkpointGraceMs) {
      cp.status = 'missed';
      pushEvent(draft, atMs, 'checkpoint_missed', { checkpointId: cp.id, dueAt: cp.dueAt, dueAtMs: cp.dueAtMs });
    }
  }
}

/**
 * Advance the draft's accounting to `atMs` using exclusive buckets. Gap
 * detection applies only while actively running/checkpoint_due and not when an
 * explicit sleep is already open or the run is paused/interrupted.
 */
function advanceDraft(draft, atMs, { detectGap = true, readinessGate = null } = {}) {
  if (atMs < draft.lastObservationAtMs) {
    throw new QualificationError('clock-rollback',
      `The injected clock moved backwards: at ${qualificationIso(atMs)} is before lastObservationAt ${qualificationIso(draft.lastObservationAtMs)}.`);
  }
  const dt = atMs - draft.lastObservationAtMs;
  const gate = readinessGate && readinessGate.ok === false ? readinessGate : null;
  if (dt === 0) {
    refreshCheckpoints(draft, atMs);
    if (gate && (draft.status === 'running' || draft.status === 'checkpoint_due')
        && draft.pausedSinceMs === null && draft.sleepSinceMs === null) {
      markReadinessInterrupted(draft, atMs, gate);
    }
    return { gapCreated: false };
  }

  const activelyRunning = draft.status === 'running' || draft.status === 'checkpoint_due';
  let gapCreated = false;
  let readinessInterrupted = false;
  if (detectGap && activelyRunning && draft.pausedSinceMs === null && draft.sleepSinceMs === null
      && dt > draft.policy.maxObservationGapMs) {
    // Unobserved silence: the whole interval is a host sleep/unobserved gap, not active time.
    draft.sleepGapMs += dt;
    draft.sleepGaps.push({
      id: `sleep-gap-${draft.sleepGaps.length + 1}`,
      source: 'observation_gap',
      startedAtMs: draft.lastObservationAtMs,
      startedAt: qualificationIso(draft.lastObservationAtMs),
      endedAtMs: atMs,
      endedAt: qualificationIso(atMs),
      durationMs: dt,
      countedSleepMs: dt,
      note: 'No observation for longer than policy.maxObservationGapMs.',
    });
    draft.status = 'interrupted';
    draft.statusReason = 'observation_gap';
    draft.interruptionReason = 'observation_gap';
    draft.interruptedSinceMs = atMs;
    gapCreated = true;
    pushEvent(draft, atMs, 'observation_gap', {
      startedAtMs: draft.lastObservationAtMs,
      startedAt: qualificationIso(draft.lastObservationAtMs),
      endedAtMs: atMs,
      durationMs: dt,
    });
  } else if (draft.pausedSinceMs !== null) {
    draft.pausedMs += dt;
  } else if (draft.sleepSinceMs !== null) {
    draft.sleepGapMs += dt;
  } else if (draft.status === 'interrupted') {
    draft.interruptedMs += dt;
  } else if (activelyRunning && gate) {
    // Continuing readiness is no longer valid: the elapsed interval is NOT
    // qualified active time. Bucket it as interrupted and stop the window.
    draft.interruptedMs += dt;
    markReadinessInterrupted(draft, atMs, gate);
    readinessInterrupted = true;
  } else if (activelyRunning) {
    draft.activeMs += dt;
    recordQualifiedInterval(draft, draft.lastObservationAtMs, atMs);
  } else {
    throw new QualificationError('invalid-state', `advance: unexpected status ${draft.status}.`);
  }

  draft.wallMs = atMs - draft.startedAtMs;
  draft.lastObservationAtMs = atMs;
  draft.lastObservationAt = qualificationIso(atMs);
  refreshCheckpoints(draft, atMs);
  return { gapCreated, readinessInterrupted };
}

function completionReady(draft) {
  if (draft.wallMs < draft.window.durationMs) return false;
  if (draft.activeMs < draft.window.durationMs) return false;
  return draft.checkpoints.every((cp) => cp.status === 'observed');
}

/**
 * Recompute running vs checkpoint_due vs completed. Never touches paused or
 * interrupted runs (they require explicit resume/wake first).
 */
function recomputeActiveStatus(draft, atMs) {
  if (draft.status === 'paused' || draft.status === 'interrupted') return;
  if (QUALIFICATION_TERMINAL_STATUSES.includes(draft.status)) return;
  if (draft.status !== 'running' && draft.status !== 'checkpoint_due') return;

  if (completionReady(draft)) {
    draft.status = 'completed';
    draft.statusReason = null;
    draft.interruptionReason = null;
    draft.interruptedSinceMs = null;
    draft.completedAt = qualificationIso(atMs);
    draft.completedAtMs = atMs;
    draft.endedAt = qualificationIso(atMs);
    draft.endedAtMs = atMs;
    draft.completion = {
      at: qualificationIso(atMs), atMs,
      wallMs: draft.wallMs, activeMs: draft.activeMs, pausedMs: draft.pausedMs, sleepGapMs: draft.sleepGapMs,
      checkpointsObserved: draft.checkpoints.length,
    };
    pushEvent(draft, atMs, 'completed', {
      wallMs: draft.wallMs, activeMs: draft.activeMs, durationMs: draft.window.durationMs,
      checkpointsObserved: draft.checkpoints.length,
    });
    return;
  }
  const open = draft.checkpoints.some((cp) => cp.status === 'due' || cp.status === 'missed');
  const nextStatus = open ? 'checkpoint_due' : 'running';
  if (nextStatus !== draft.status) {
    draft.status = nextStatus;
    pushEvent(draft, atMs, nextStatus === 'checkpoint_due' ? 'checkpoint_due_state' : 'running_state', {
      outstandingCheckpointIds: draft.checkpoints.filter((cp) => cp.status === 'due' || cp.status === 'missed').map((cp) => cp.id),
    });
  }
  draft.statusReason = nextStatus === 'checkpoint_due' ? 'required_checkpoint_due' : null;
}

function buildChangeReasons(draft, nextBuildId, nextFlags) {
  const reasons = [];
  if (nextBuildId !== draft.buildId) reasons.push('build_id_changed');
  if (nextFlags !== null && canonicalJson(nextFlags) !== canonicalJson(draft.flags)) reasons.push('protection_flags_changed');
  return reasons;
}

/**
 * Inject a clock tick / heartbeat observation. `at` is required. Optional
 * buildId/flags changes: by default any difference is material and invalidates
 * the run; pass materialChange:false only for a known non-material change (it
 * is still recorded in buildChanges). A silence longer than
 * policy.maxObservationGapMs becomes an observation-gap sleep record and
 * `interrupted` status; call resumeQualification to continue.
 */
export function tickQualification(state, { at, buildId, flags, materialChange, note = null, readiness } = {}) {
  const draft = openDraft(state, 'tickQualification');
  assertMutableRun(draft, 'tickQualification');
  const atMs = requireAt(at, 'tickQualification');
  if (buildId !== undefined && typeof buildId !== 'string') {
    throw new QualificationError('invalid-input', 'tickQualification: buildId must be a string.');
  }
  if (flags !== undefined && !isRecord(flags)) {
    throw new QualificationError('invalid-input', 'tickQualification: flags must be a record.');
  }
  const nextBuildId = buildId === undefined ? draft.buildId : buildId;
  const nextFlags = flags === undefined ? null : jsonClone(flags);

  // undefined = pure caller supplied no readiness snapshot (legacy pure API);
  // the runtime ALWAYS supplies one (null when it could not be evaluated).
  const gate = readiness === undefined ? null : qualificationReadinessGate(draft, readiness, atMs);
  advanceDraft(draft, atMs, { detectGap: true, ...(gate && !gate.ok ? { readinessGate: gate } : {}) });

  const reasons = buildChangeReasons(draft, nextBuildId, nextFlags);
  if (reasons.length > 0 && materialChange !== false) {
    const previousBuildId = draft.buildId;
    draft.buildId = nextBuildId;
    if (nextFlags !== null) draft.flags = nextFlags;
    draft.buildChanges.push({
      at: qualificationIso(atMs), atMs, material: true, reasons,
      buildIdPrevious: previousBuildId, buildIdNext: nextBuildId,
    });
    draft.status = 'invalidated';
    draft.statusReason = 'material_build_change';
    draft.interruptionReason = null;
    draft.endedAt = qualificationIso(atMs);
    draft.endedAtMs = atMs;
    draft.invalidation = {
      at: qualificationIso(atMs), atMs, reason: 'material_build_change', reasons,
      buildIdPrevious: previousBuildId, buildIdNext: nextBuildId,
    };
    pushEvent(draft, atMs, 'invalidated', { reason: 'material_build_change', reasons, buildIdPrevious: previousBuildId, buildIdNext: nextBuildId });
    return commit(draft);
  }
  if (reasons.length > 0) {
    const previousBuildId = draft.buildId;
    draft.buildId = nextBuildId;
    if (nextFlags !== null) draft.flags = nextFlags;
    draft.buildChanges.push({
      at: qualificationIso(atMs), atMs, material: materialChange !== false, reasons,
      buildIdPrevious: previousBuildId, buildIdNext: nextBuildId, note: cleanString(note),
    });
    pushEvent(draft, atMs, 'build_change_observed', { material: false, reasons, buildIdPrevious: previousBuildId, buildIdNext: nextBuildId });
  }

  pushEvent(draft, atMs, 'tick', {
    note: cleanString(note), buildId: draft.buildId, wallMs: draft.wallMs, activeMs: draft.activeMs, status: draft.status,
    ...(gate ? {
      readiness: {
        ok: gate.ok, code: gate.code, reasonCode: gate.reasonCode ?? null,
        blockerId: gate.blockerId ?? null, blockerStatus: gate.blockerStatus ?? null,
        evaluatedAtMs: gate.evaluatedAtMs ?? null, evidenceValidUntilMs: gate.evidenceValidUntilMs ?? null,
      },
    } : {}),
  });
  recomputeActiveStatus(draft, atMs);
  return commit(draft);
}

/** Explicit host sleep start. Status becomes interrupted; no time accelerates. */
export function reportHostSleep(state, { at, note = null } = {}) {
  const draft = openDraft(state, 'reportHostSleep');
  assertMutableRun(draft, 'reportHostSleep');
  const atMs = requireAt(at, 'reportHostSleep');
  if (draft.sleepSinceMs !== null) {
    throw new QualificationError('already-sleeping', 'reportHostSleep: a host sleep is already open; report the wake first.');
  }
  advanceDraft(draft, atMs, { detectGap: false });
  draft.sleepSinceMs = atMs;
  draft.sleepGapBaselineMs = draft.sleepGapMs;
  if (draft.pausedSinceMs === null) {
    draft.status = 'interrupted';
    draft.statusReason = 'host_sleep';
    draft.interruptionReason = 'host_sleep';
    draft.interruptedSinceMs = atMs;
  }
  pushEvent(draft, atMs, 'host_sleep', { note: cleanString(note), deliveredWhilePaused: draft.pausedSinceMs !== null });
  return commit(draft);
}

function closeSleepGapDraft(draft, atMs, { source, note = null }) {
  const startMs = draft.sleepSinceMs;
  if (startMs === null) return null;
  const durationMs = atMs - startMs;
  const countedSleepMs = draft.sleepGapMs - (draft.sleepGapBaselineMs ?? 0);
  const record = {
    id: `sleep-gap-${draft.sleepGaps.length + 1}`,
    source,
    startedAtMs: startMs,
    startedAt: qualificationIso(startMs),
    endedAtMs: atMs,
    endedAt: qualificationIso(atMs),
    durationMs,
    countedSleepMs,
    note: cleanString(note) ?? 'Host sleep/wake reported by the owner-facing host bridge.',
  };
  draft.sleepGaps.push(record);
  draft.sleepSinceMs = null;
  draft.sleepGapBaselineMs = null;
  return record;
}

/** Explicit host wake: closes the sleep gap, marks checkpoints due, resumes active state. */
export function reportHostWake(state, { at, note = null } = {}) {
  const draft = openDraft(state, 'reportHostWake');
  assertMutableRun(draft, 'reportHostWake');
  const atMs = requireAt(at, 'reportHostWake');
  if (draft.sleepSinceMs === null) {
    throw new QualificationError('not-sleeping', 'reportHostWake: no host sleep is open; a wake observation gap is handled by tickQualification.');
  }
  advanceDraft(draft, atMs, { detectGap: false });
  const gap = closeSleepGapDraft(draft, atMs, { source: 'host_sleep', note });
  if (draft.status === 'interrupted') {
    draft.statusReason = null;
    draft.interruptionReason = null;
    draft.interruptedSinceMs = null;
  }
  pushEvent(draft, atMs, 'host_wake', {
    sleepGapId: gap.id, durationMs: gap.durationMs, countedSleepMs: gap.countedSleepMs, note: cleanString(note),
  });
  if (draft.status !== 'paused') {
    draft.status = draft.checkpoints.some((cp) => cp.status === 'due' || cp.status === 'missed') ? 'checkpoint_due' : 'running';
    recomputeActiveStatus(draft, atMs);
  }
  return commit(draft);
}

/** Manual owner pause: pauses qualification time; status paused. */
export function pauseQualification(state, { at, actor = null, reason = null, note = null, readiness } = {}) {
  const draft = openDraft(state, 'pauseQualification');
  assertMutableRun(draft, 'pauseQualification');
  const atMs = requireAt(at, 'pauseQualification');
  if (draft.status !== 'running' && draft.status !== 'checkpoint_due') {
    throw new QualificationError('invalid-state', `pauseQualification: cannot pause while ${draft.status}.`);
  }
  const stopped = stopOnReadinessFailure(draft, atMs, readiness);
  if (stopped) return stopped;
  advanceDraft(draft, atMs, { detectGap: true });
  if (draft.status === 'interrupted') {
    // A silence gap has already interrupted the run. Do NOT throw away that
    // detected state: return the consistent interrupted snapshot so the caller
    // persists the sleep gap + interruption (resume is then valid, no dead-end
    // 409 invalid-state).
    return commit(draft);
  }
  draft.pausedSinceMs = atMs;
  draft.status = 'paused';
  draft.statusReason = 'manual_pause';
  draft.interruptionReason = null;
  draft.interruptedSinceMs = null;
  draft.interventions.push({
    id: `intervention-${draft.interventions.length + 1}`,
    type: 'manual_pause', at: qualificationIso(atMs), atMs,
    actor: cleanString(actor) ?? draft.owner, reason: cleanString(reason), note: cleanString(note),
  });
  pushEvent(draft, atMs, 'paused', { actor: cleanString(actor) ?? draft.owner, reason: cleanString(reason), note: cleanString(note) });
  return commit(draft);
}

/** Manual resume from paused or interrupted. Paused/interrupted time stays unqualified. */
export function resumeQualification(state, { at, actor = null, note = null, readiness } = {}) {
  const draft = openDraft(state, 'resumeQualification');
  assertMutableRun(draft, 'resumeQualification');
  const atMs = requireAt(at, 'resumeQualification');
  if (draft.status !== 'paused' && draft.status !== 'interrupted') {
    throw new QualificationError('invalid-state', `resumeQualification: only paused or interrupted runs can be resumed (currently ${draft.status}).`);
  }
  // Readiness is re-evaluated before any resume: a readiness failure that
  // interrupted the window must be fixed AND freshly re-observed first.
  if (readiness !== undefined) {
    const gate = qualificationReadinessGate(draft, readiness, atMs);
    if (!gate.ok) {
      throw new QualificationError('resume-blocked',
        `resumeQualification: execution readiness is not valid for this window (${gate.code}); restore the required protections, re-evaluate readiness and retry.`,
        {
          blockers: [{
            code: gate.reasonCode, message: gate.message,
            blockerId: gate.blockerId, blockerStatus: gate.blockerStatus,
          }],
          gate,
        });
    }
  }
  const wasPaused = draft.status === 'paused';
  advanceDraft(draft, atMs, { detectGap: false });
  let closedSleepGap = null;
  if (draft.sleepSinceMs !== null) {
    closedSleepGap = closeSleepGapDraft(draft, atMs, { source: 'manual_resume', note });
  }
  if (wasPaused) draft.pausedSinceMs = null;
  draft.interruptionReason = null;
  draft.interruptedSinceMs = null;
  draft.interventions.push({
    id: `intervention-${draft.interventions.length + 1}`,
    type: 'manual_resume', at: qualificationIso(atMs), atMs,
    actor: cleanString(actor) ?? draft.owner,
    reason: wasPaused ? 'manual_pause' : 'interruption',
    note: cleanString(note),
    fromStatus: wasPaused ? 'paused' : 'interrupted',
    closedSleepGapId: closedSleepGap ? closedSleepGap.id : null,
  });
  pushEvent(draft, atMs, 'resumed', {
    actor: cleanString(actor) ?? draft.owner, from: wasPaused ? 'paused' : 'interrupted',
    note: cleanString(note), closedSleepGapId: closedSleepGap ? closedSleepGap.id : null,
  });
  draft.status = draft.checkpoints.some((cp) => cp.status === 'due' || cp.status === 'missed') ? 'checkpoint_due' : 'running';
  draft.statusReason = draft.status === 'checkpoint_due' ? 'required_checkpoint_due' : null;
  recomputeActiveStatus(draft, atMs);
  return commit(draft);
}

/**
 * Record one required checkpoint observation. Only legal at/after dueAt (else
 * QualificationError('checkpoint-not-due')); arriving after dueAt is flagged
 * late. Unknown or already-observed ids are rejected.
 */
export function observeQualificationCheckpoint(state, { at, checkpointId, note = null, evidence = null, actor = null, readiness } = {}) {
  const draft = openDraft(state, 'observeQualificationCheckpoint');
  assertMutableRun(draft, 'observeQualificationCheckpoint');
  const atMs = requireAt(at, 'observeQualificationCheckpoint');
  if (draft.status === 'paused') {
    throw new QualificationError('run-paused', 'observeQualificationCheckpoint: resume the paused run before recording checkpoints.');
  }
  const cp = draft.checkpoints.find((item) => item.id === checkpointId || item.checkpointId === checkpointId);
  if (!cp) {
    throw new QualificationError('unknown-checkpoint', `observeQualificationCheckpoint: no checkpoint "${checkpointId}" in window ${draft.window.id}.`);
  }
  // Stop active time BEFORE any checkpoint is recorded: a window whose
  // continuing readiness has failed must never be able to complete here.
  const stopped = stopOnReadinessFailure(draft, atMs, readiness);
  if (stopped) return stopped;
  advanceDraft(draft, atMs, { detectGap: true });
  if (cp.status === 'observed') {
    throw new QualificationError('checkpoint-already-observed', `observeQualificationCheckpoint: checkpoint ${cp.id} was already observed at ${cp.observedAt}.`);
  }
  if (atMs < cp.dueAtMs) {
    throw new QualificationError('checkpoint-not-due', `observeQualificationCheckpoint: checkpoint ${cp.id} is not due until ${cp.dueAt}.`, {
      dueAt: cp.dueAt, dueAtMs: cp.dueAtMs, atMs,
    });
  }
  const late = atMs > cp.dueAtMs;
  cp.status = 'observed';
  cp.observedAt = qualificationIso(atMs);
  cp.observedAtMs = atMs;
  cp.late = late;
  cp.lateByMs = late ? atMs - cp.dueAtMs : 0;
  cp.note = cleanString(note);
  cp.evidence = evidence === undefined ? null : jsonClone(evidence);
  cp.observedBy = cleanString(actor) ?? draft.owner;
  pushEvent(draft, atMs, 'checkpoint_observed', {
    checkpointId: cp.id, dueAt: cp.dueAt, late, lateByMs: cp.lateByMs, note: cp.note, observedBy: cp.observedBy,
  });
  recomputeActiveStatus(draft, atMs);
  return commit(draft);
}

/** Record a manual (non pause/resume) intervention note while the run is active. */
export function recordQualificationIntervention(state, { at, actor = null, note = null, kind = 'manual_note' } = {}) {
  const draft = openDraft(state, 'recordQualificationIntervention');
  assertMutableRun(draft, 'recordQualificationIntervention');
  const atMs = requireAt(at, 'recordQualificationIntervention');
  if (!cleanString(note)) {
    throw new QualificationError('invalid-input', 'recordQualificationIntervention: note is required.');
  }
  advanceDraft(draft, atMs, { detectGap: true });
  recomputeActiveStatus(draft, atMs);
  const entry = {
    id: `intervention-${draft.interventions.length + 1}`,
    type: cleanString(kind) ?? 'manual_note',
    at: qualificationIso(atMs), atMs,
    actor: cleanString(actor) ?? draft.owner,
    reason: null, note: cleanString(note),
  };
  draft.interventions.push(entry);
  pushEvent(draft, atMs, 'intervention_recorded', { id: entry.id, type: entry.type, note: entry.note, actor: entry.actor });
  return commit(draft);
}

/**
 * Record/update one of the ten case outcomes. Outcomes do not complete the
 * window; they are separate accounting. 'safeguards_held' is a valid recorded
 * outcome but is NOT counted as verified or finished.
 */
export function recordQualificationOutcome(state, { at, caseId, outcome, evidence = null, note = null, readiness } = {}) {
  const draft = openDraft(state, 'recordQualificationOutcome');
  const atMs = requireAt(at, 'recordQualificationOutcome');
  if (draft.status === 'not_started' || draft.status === 'invalidated' || draft.status === 'failed') {
    throw new QualificationError(draft.status === 'not_started' ? 'not-started' : 'run-terminal',
      `recordQualificationOutcome: cannot record outcomes while ${draft.status}.`);
  }
  const entry = draft.outcomes.find((item) => item.caseId === caseId);
  if (!entry) {
    throw new QualificationError('unknown-case', `recordQualificationOutcome: unknown caseId "${caseId}". Expected one of: ${QUALIFICATION_CASE_IDS.join(', ')}.`);
  }
  if (!QUALIFICATION_OUTCOMES.includes(outcome)) {
    throw new QualificationError('invalid-outcome', `recordQualificationOutcome: outcome must be one of ${QUALIFICATION_OUTCOMES.join(', ')}.`);
  }
  if (draft.status !== 'completed') {
    const stopped = stopOnReadinessFailure(draft, atMs, readiness);
    if (stopped) return stopped;
    advanceDraft(draft, atMs, { detectGap: true });
    recomputeActiveStatus(draft, atMs);
  } else if (atMs < draft.lastObservationAtMs) {
    throw new QualificationError('clock-rollback', 'recordQualificationOutcome: timestamp predates the completed run.');
  }
  const previous = entry.outcome;
  entry.outcome = outcome;
  entry.updatedAt = qualificationIso(atMs);
  entry.updatedAtMs = atMs;
  entry.note = cleanString(note);
  entry.evidence = evidence === undefined ? null : jsonClone(evidence);
  draft.outcomeHistory.push({
    at: qualificationIso(atMs), atMs, caseId,
    previousOutcome: previous, outcome, note: entry.note, evidence: entry.evidence,
  });
  pushEvent(draft, atMs, 'outcome_recorded', { caseId, previousOutcome: previous, outcome, note: entry.note });
  return commit(draft);
}

function recordFailureDraft(draft, atMs, { reason, actor, note, kind }) {
  draft.status = kind;
  const record = {
    at: qualificationIso(atMs), atMs,
    reason: cleanString(reason) ?? 'unspecified',
    actor: cleanString(actor) ?? draft.owner,
    note: cleanString(note),
  };
  if (kind === 'failed') draft.failure = record;
  else draft.invalidation = record;
  draft.statusReason = `${kind}:${record.reason}`;
  draft.interruptionReason = null;
  draft.interruptedSinceMs = null;
  draft.endedAt = qualificationIso(atMs);
  draft.endedAtMs = atMs;
  pushEvent(draft, atMs, kind, record);
}

/** Explicit owner failure of the run (reason required). Terminal. */
export function failQualification(state, { at, reason, actor = null, note = null } = {}) {
  const draft = openDraft(state, 'failQualification');
  assertMutableRun(draft, 'failQualification');
  const atMs = requireAt(at, 'failQualification');
  if (!cleanString(reason)) throw new QualificationError('invalid-input', 'failQualification: reason is required.');
  advanceDraft(draft, atMs, { detectGap: true });
  recordFailureDraft(draft, atMs, { reason, actor, note, kind: 'failed' });
  return commit(draft);
}

/** Explicit invalidation (e.g. scope changed); terminal. Material build changes invalidate automatically. */
export function invalidateQualification(state, { at, reason = 'owner_invalidated', note = null } = {}) {
  const draft = openDraft(state, 'invalidateQualification');
  assertMutableRun(draft, 'invalidateQualification');
  const atMs = requireAt(at, 'invalidateQualification');
  advanceDraft(draft, atMs, { detectGap: true });
  draft.invalidation = {
    at: qualificationIso(atMs), atMs, reason: cleanString(reason) ?? 'owner_invalidated',
    reasons: [reason], buildIdPrevious: draft.buildId, buildIdNext: draft.buildId,
  };
  draft.status = 'invalidated';
  draft.statusReason = `invalidated:${reason}`;
  draft.interruptionReason = null;
  draft.interruptedSinceMs = null;
  draft.endedAt = qualificationIso(atMs);
  draft.endedAtMs = atMs;
  pushEvent(draft, atMs, 'invalidated', { reason: draft.invalidation.reason, note: cleanString(note) });
  return commit(draft);
}

/** Record an incident (e.g. safeguard triggered, crash, outage) on the run. */
export function recordQualificationIncident(state, { at, type, severity = 'warning', detail = null, caseId = null, id = null, readiness } = {}) {
  const draft = openDraft(state, 'recordQualificationIncident');
  assertMutableRun(draft, 'recordQualificationIncident');
  const atMs = requireAt(at, 'recordQualificationIncident');
  if (!cleanString(type)) throw new QualificationError('invalid-input', 'recordQualificationIncident: type is required.');
  if (!QUALIFICATION_INCIDENT_SEVERITIES.includes(severity)) {
    throw new QualificationError('invalid-input', `recordQualificationIncident: severity must be one of ${QUALIFICATION_INCIDENT_SEVERITIES.join(', ')}.`);
  }
  if (caseId !== null && !QUALIFICATION_CASE_IDS.includes(caseId)) {
    throw new QualificationError('unknown-case', `recordQualificationIncident: unknown caseId "${caseId}".`);
  }
  const stopped = stopOnReadinessFailure(draft, atMs, readiness);
  if (stopped) return stopped;
  advanceDraft(draft, atMs, { detectGap: true });
  recomputeActiveStatus(draft, atMs);
  const incidentId = cleanString(id) ?? `incident-${draft.incidents.length + 1}`;
  if (draft.incidents.some((item) => item.id === incidentId)) {
    throw new QualificationError('duplicate-id', `recordQualificationIncident: incident id "${incidentId}" already exists.`);
  }
  const incident = {
    id: incidentId, at: qualificationIso(atMs), atMs, type: cleanString(type), severity,
    detail: detail === null ? null : jsonClone(detail), caseId,
    resolvedAt: null, resolvedAtMs: null, resolution: null,
  };
  draft.incidents.push(incident);
  pushEvent(draft, atMs, 'incident_recorded', { id: incidentId, type: incident.type, severity, caseId });
  return commit(draft);
}

export function resolveQualificationIncident(state, { at, id, resolution = null, readiness } = {}) {
  const draft = openDraft(state, 'resolveQualificationIncident');
  assertMutableRun(draft, 'resolveQualificationIncident');
  const atMs = requireAt(at, 'resolveQualificationIncident');
  const incident = draft.incidents.find((item) => item.id === id);
  if (!incident) throw new QualificationError('unknown-incident', `resolveQualificationIncident: no incident "${id}".`);
  if (incident.resolvedAt !== null) throw new QualificationError('already-resolved', `resolveQualificationIncident: incident "${id}" is already resolved.`);
  const stopped = stopOnReadinessFailure(draft, atMs, readiness);
  if (stopped) return stopped;
  advanceDraft(draft, atMs, { detectGap: true });
  recomputeActiveStatus(draft, atMs);
  incident.resolvedAt = qualificationIso(atMs);
  incident.resolvedAtMs = atMs;
  incident.resolution = cleanString(resolution);
  pushEvent(draft, atMs, 'incident_resolved', { id, resolution: incident.resolution });
  return commit(draft);
}

/** Record a defect found during the qualification window. */
export function recordQualificationDefect(state, { at, title, severity = 'medium', caseId = null, detail = null, id = null, readiness } = {}) {
  const draft = openDraft(state, 'recordQualificationDefect');
  assertMutableRun(draft, 'recordQualificationDefect');
  const atMs = requireAt(at, 'recordQualificationDefect');
  if (!cleanString(title)) throw new QualificationError('invalid-input', 'recordQualificationDefect: title is required.');
  if (!QUALIFICATION_DEFECT_SEVERITIES.includes(severity)) {
    throw new QualificationError('invalid-input', `recordQualificationDefect: severity must be one of ${QUALIFICATION_DEFECT_SEVERITIES.join(', ')}.`);
  }
  if (caseId !== null && !QUALIFICATION_CASE_IDS.includes(caseId)) {
    throw new QualificationError('unknown-case', `recordQualificationDefect: unknown caseId "${caseId}".`);
  }
  const stopped = stopOnReadinessFailure(draft, atMs, readiness);
  if (stopped) return stopped;
  advanceDraft(draft, atMs, { detectGap: true });
  recomputeActiveStatus(draft, atMs);
  const defectId = cleanString(id) ?? `defect-${draft.defects.length + 1}`;
  if (draft.defects.some((item) => item.id === defectId)) {
    throw new QualificationError('duplicate-id', `recordQualificationDefect: defect id "${defectId}" already exists.`);
  }
  draft.defects.push({
    id: defectId, title: cleanString(title), severity, caseId,
    detail: detail === null ? null : jsonClone(detail),
    status: 'open',
    openedAt: qualificationIso(atMs), openedAtMs: atMs,
    resolvedAt: null, resolvedAtMs: null, resolution: null,
  });
  pushEvent(draft, atMs, 'defect_recorded', { id: defectId, title: cleanString(title), severity, caseId });
  return commit(draft);
}

export function resolveQualificationDefect(state, { at, id, resolution = null, readiness } = {}) {
  const draft = openDraft(state, 'resolveQualificationDefect');
  assertMutableRun(draft, 'resolveQualificationDefect');
  const atMs = requireAt(at, 'resolveQualificationDefect');
  const defect = draft.defects.find((item) => item.id === id);
  if (!defect) throw new QualificationError('unknown-defect', `resolveQualificationDefect: no defect "${id}".`);
  if (defect.status !== 'open') throw new QualificationError('already-resolved', `resolveQualificationDefect: defect "${id}" is already ${defect.status}.`);
  const stopped = stopOnReadinessFailure(draft, atMs, readiness);
  if (stopped) return stopped;
  advanceDraft(draft, atMs, { detectGap: true });
  recomputeActiveStatus(draft, atMs);
  defect.status = 'fixed';
  defect.resolvedAt = qualificationIso(atMs);
  defect.resolvedAtMs = atMs;
  defect.resolution = cleanString(resolution);
  pushEvent(draft, atMs, 'defect_resolved', { id, resolution: defect.resolution });
  return commit(draft);
}

function countValues(draft) {
  const checkpoints = { total: draft.checkpoints.length, pending: 0, due: 0, missed: 0, observed: 0, lateObserved: 0 };
  for (const cp of draft.checkpoints) {
    checkpoints[cp.status] = (checkpoints[cp.status] ?? 0) + 1;
    if (cp.status === 'observed' && cp.late === true) checkpoints.lateObserved += 1;
  }
  const outcomes = { total: draft.outcomes.length, verified: 0, failed: 0, blocked: 0, safeguardsHeld: 0, pending: 0 };
  for (const item of draft.outcomes) {
    if (item.outcome === 'safeguards_held') outcomes.safeguardsHeld += 1;
    else outcomes[item.outcome] = (outcomes[item.outcome] ?? 0) + 1;
  }
  outcomes.unfinished = outcomes.total - outcomes.verified;
  outcomes.fullyVerified = outcomes.verified === outcomes.total;
  outcomes.accounted = outcomes.verified + outcomes.failed + outcomes.blocked + outcomes.safeguardsHeld + outcomes.pending;
  outcomes.safeguardsHeldCaseIds = draft.outcomes.filter((item) => item.outcome === 'safeguards_held').map((item) => item.caseId);
  outcomes.unfinishedCaseIds = draft.outcomes.filter((item) => item.outcome !== 'verified').map((item) => item.caseId);
  return { checkpoints, outcomes };
}

/** Append a daily owner log entry with the accounting computed at that moment. */
export function recordQualificationDailyLog(state, { at, note = null, operator = null, readiness } = {}) {
  const draft = openDraft(state, 'recordQualificationDailyLog');
  assertMutableRun(draft, 'recordQualificationDailyLog');
  const atMs = requireAt(at, 'recordQualificationDailyLog');
  if (!cleanString(note)) throw new QualificationError('invalid-input', 'recordQualificationDailyLog: note is required.');
  if (draft.dailyLog.length > 0 && atMs <= draft.dailyLog[draft.dailyLog.length - 1].atMs) {
    throw new QualificationError('daily-log-order', 'recordQualificationDailyLog: each log entry must be later than the previous one.');
  }
  const stopped = stopOnReadinessFailure(draft, atMs, readiness);
  if (stopped) return stopped;
  advanceDraft(draft, atMs, { detectGap: true });
  recomputeActiveStatus(draft, atMs);
  const { checkpoints, outcomes } = countValues(draft);
  const entry = {
    id: `daily-log-${draft.dailyLog.length + 1}`,
    at: qualificationIso(atMs), atMs,
    operator: cleanString(operator) ?? draft.owner,
    note: cleanString(note),
    statusAtLog: draft.status,
    wallMs: draft.wallMs, activeMs: draft.activeMs,
    pausedMs: draft.pausedMs, sleepGapMs: draft.sleepGapMs, interruptedMs: draft.interruptedMs,
    checkpoints: {
      total: checkpoints.total, observed: checkpoints.observed, lateObserved: checkpoints.lateObserved,
      due: checkpoints.due, missed: checkpoints.missed, pending: checkpoints.pending,
    },
    outcomes: {
      verified: outcomes.verified, failed: outcomes.failed, blocked: outcomes.blocked,
      safeguardsHeld: outcomes.safeguardsHeld, pending: outcomes.pending, unfinished: outcomes.unfinished,
    },
    sleepGapCount: draft.sleepGaps.length,
    interventionCount: draft.interventions.length,
    openIncidents: draft.incidents.filter((item) => item.resolvedAt === null).length,
    openDefects: draft.defects.filter((item) => item.status === 'open').length,
    buildId: draft.buildId,
  };
  draft.dailyLog.push(entry);
  pushEvent(draft, atMs, 'daily_log_recorded', { id: entry.id, operator: entry.operator, note: entry.note });
  return commit(draft);
}

/**
 * Reasons the run is not yet complete, at its recorded last observation.
 * Returns [] for a completed run; a non-empty list otherwise (never infers).
 */
export function qualificationCompletionBlockers(state) {
  if (!isRecord(state) || state.schema !== QUALIFICATION_SCHEMA) {
    throw new QualificationError('invalid-state', 'qualificationCompletionBlockers: not a qualification run snapshot.');
  }
  if (state.status === 'completed') return [];
  const blockers = [];
  if (state.status === 'not_started') {
    blockers.push(blocker('not_started', 'The window has not been explicitly started.'));
    return blockers;
  }
  if (state.status === 'invalidated') {
    blockers.push(blocker('invalidated', `The run was invalidated: ${state.invalidation?.reason ?? 'unknown'}.`));
    return blockers;
  }
  if (state.status === 'failed') {
    blockers.push(blocker('failed', `The run failed: ${state.failure?.reason ?? 'unknown'}.`));
    return blockers;
  }
  const durationMs = state.window.durationMs;
  if (state.status === 'paused') blockers.push(blocker('paused', 'The run is manually paused.'));
  if (state.status === 'interrupted') blockers.push(blocker('interrupted', `The run is interrupted (${state.interruptionReason ?? 'interruption'}).`));
  if (state.wallMs < durationMs) {
    blockers.push(blocker('wall_time_remaining', `Real wall time is short by ${durationMs - state.wallMs} ms.`, { remainingMs: durationMs - state.wallMs }));
  }
  if (state.activeMs < durationMs) {
    blockers.push(blocker('active_time_remaining', `Observed active time is short by ${durationMs - state.activeMs} ms.`, { remainingMs: durationMs - state.activeMs }));
  }
  const outstanding = state.checkpoints.filter((cp) => cp.status !== 'observed').map((cp) => cp.id);
  if (outstanding.length > 0) {
    blockers.push(blocker('checkpoints_outstanding', `${outstanding.length} required checkpoint(s) are not observed.`, { checkpointIds: outstanding }));
  }
  return blockers;
}

function qualificationElapsedSummary(state) {
  const durationMs = state.window.durationMs;
  const wallMs = state.wallMs;
  const activeMs = state.activeMs;
  return {
    requiredMs: durationMs,
    wallMs, activeMs,
    pausedMs: state.pausedMs, sleepGapMs: state.sleepGapMs, interruptedMs: state.interruptedMs,
    remainingWallMs: Math.max(0, durationMs - wallMs),
    remainingActiveMs: Math.max(0, durationMs - activeMs),
    wallElapsed: wallMs >= durationMs,
    activeElapsed: activeMs >= durationMs,
    percentWall: Math.min(100, Math.floor((wallMs / durationMs) * 100)),
    percentActive: Math.min(100, Math.floor((activeMs / durationMs) * 100)),
    accountingHolds: state.activeMs + state.pausedMs + state.sleepGapMs + state.interruptedMs === state.wallMs,
  };
}

/**
 * Morning-summary accounting over the whole run (never a fabricated estimate).
 * `complete` is true only for status==='completed'; `outcomes.fullyVerified`
 * requires all ten cases verified; safeguards-held cases are listed separately
 * and remain in `outcomes.unfinished`.
 */
export function buildQualificationMorningSummary(state) {
  if (!verifyQualificationSnapshot(state)) {
    throw new QualificationError('snapshot-tampered', 'buildQualificationMorningSummary: the qualification snapshot failed its SHA-256 integrity check.');
  }
  const { checkpoints, outcomes } = countValues(state);
  const complete = state.status === 'completed';
  const pending = QUALIFICATION_OPEN_STATUSES.includes(state.status);
  const interventions = { total: state.interventions.length, manualPauses: 0, manualResumes: 0, notes: 0 };
  for (const item of state.interventions) {
    if (item.type === 'manual_pause') interventions.manualPauses += 1;
    else if (item.type === 'manual_resume') interventions.manualResumes += 1;
    else interventions.notes += 1;
  }
  const incidentsOpen = state.incidents.filter((item) => item.resolvedAt === null);
  const defectsOpen = state.defects.filter((item) => item.status === 'open');
  const bySeverity = (items) => {
    const out = {};
    for (const item of items) out[item.severity] = (out[item.severity] ?? 0) + 1;
    return out;
  };
  const blockers = qualificationCompletionBlockers(state);
  const readiness = isRecord(state.readiness) ? state.readiness : null;

  const summary = {
    schema: QUALIFICATION_SUMMARY_SCHEMA,
    runId: state.runId,
    window: {
      id: state.window.id, name: state.window.name, title: state.window.title,
      durationMs: state.window.durationMs, requiresUnattended: state.window.requiresUnattended,
      condition: state.window.condition,
    },
    owner: state.owner,
    scope: state.scope,
    buildId: state.buildId,
    flags: state.flags,
    status: state.status,
    statusReason: state.statusReason,
    complete,
    pending,
    pendingReason: complete ? null : (blockers[0]?.code ?? state.status),
    completionBlockers: blockers,
    startedAt: state.startedAt,
    lastObservationAt: state.lastObservationAt,
    completedAt: state.completedAt,
    endedAt: state.endedAt,
    elapsed: qualificationElapsedSummary(state),
    checkpoints: {
      ...checkpoints,
      required: checkpoints.total,
      outstanding: checkpoints.total - checkpoints.observed,
      items: state.checkpoints.map((cp) => ({
        id: cp.id, label: cp.label, dueAt: cp.dueAt, dueAtMs: cp.dueAtMs,
        status: cp.status, observedAt: cp.observedAt, observedAtMs: cp.observedAtMs,
        late: cp.late, lateByMs: cp.lateByMs, note: cp.note,
      })),
    },
    sleepGaps: { count: state.sleepGaps.length, totalMs: state.sleepGapMs, items: state.sleepGaps },
    interventions: { ...interventions, items: state.interventions },
    outcomes: {
      ...outcomes,
      items: state.outcomes.map((item) => ({
        caseId: item.caseId, title: item.title, outcome: item.outcome,
        updatedAt: item.updatedAt, note: item.note,
        finished: item.outcome === 'verified',
      })),
    },
    incidents: {
      total: state.incidents.length, open: incidentsOpen.length, resolved: state.incidents.length - incidentsOpen.length,
      bySeverity: bySeverity(state.incidents), openBySeverity: bySeverity(incidentsOpen), items: state.incidents,
    },
    defects: {
      total: state.defects.length, open: defectsOpen.length, fixed: state.defects.length - defectsOpen.length,
      bySeverity: bySeverity(state.defects), openBySeverity: bySeverity(defectsOpen), items: state.defects,
    },
    buildChanges: { count: state.buildChanges.length, items: state.buildChanges },
    readinessInvalidations: {
      count: Array.isArray(state.readinessInvalidations) ? state.readinessInvalidations.length : 0,
      items: Array.isArray(state.readinessInvalidations) ? state.readinessInvalidations : [],
    },
    invalidation: state.invalidation,
    failure: state.failure,
    dailyLog: { count: state.dailyLog.length, last: state.dailyLog.length > 0 ? state.dailyLog[state.dailyLog.length - 1] : null },
    startReadiness: readiness ? {
      supervisedReady: readiness.supervisedReady === true,
      unattendedAllowed: readiness.unattendedAllowed === true,
      evaluatedAt: readiness.evaluatedAt ?? null,
      evidenceValidUntil: readiness.evidenceValidUntil ?? null,
    } : null,
    eventCount: state.events.length,
    revision: state.revision,
  };
  return deepFreeze(jsonClone(summary));
}

/**
 * Verify the SHA-256 seal of a snapshot (true only for an untampered snapshot
 * produced by this module).
 */
export { verifyQualificationSnapshot };

/**
 * Validate and restore a persisted snapshot before resuming after a restart.
 * - integrity/tamper mismatch → QualificationError('snapshot-tampered')
 * - `at` before the snapshot's lastObservationAt/startedAt → QualificationError('clock-rollback')
 * The restored state is byte-identical (no checkpoints appended). The caller
 * then calls tickQualification({at}) so the elapsed silence is recorded as an
 * observation gap and missed checkpoints become due; no checkpoint is ever
 * duplicated or silently satisfied by a restart.
 */
export function restoreQualificationSnapshot(snapshot, { at } = {}) {
  if (!verifyQualificationSnapshot(snapshot)) {
    throw new QualificationError('snapshot-tampered', 'restoreQualificationSnapshot: the snapshot failed its SHA-256 integrity check.');
  }
  const atMs = requireAt(at, 'restoreQualificationSnapshot');
  if (snapshot.startedAtMs !== null && atMs < snapshot.startedAtMs) {
    throw new QualificationError('clock-rollback', `restoreQualificationSnapshot: at ${qualificationIso(atMs)} predates startedAt ${snapshot.startedAt}.`);
  }
  if (snapshot.lastObservationAtMs !== null && atMs < snapshot.lastObservationAtMs) {
    throw new QualificationError('clock-rollback',
      `restoreQualificationSnapshot: at ${qualificationIso(atMs)} is before lastObservationAt ${snapshot.lastObservationAt}.`);
  }
  return deepFreeze(jsonClone(snapshot));
}

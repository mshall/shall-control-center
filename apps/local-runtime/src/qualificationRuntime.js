// V7.1 P0-12 — durable, owner-controlled runtime around the pure qualification
// runner core (packages/shall-product/src/qualificationRunner.js).
//
// This module owns ONLY the runtime concerns the pure core deliberately leaves
// to its caller:
//
//   * ONE persisted state row in the existing workforce_settings KV table
//     (key v7.qualification.state.v1 — NO migration). It holds the immutable
//     plans plus the last sealed pure snapshot for every plan. Both the outer
//     runtime envelope and every pure snapshot carry a SHA-256 integrity seal.
//     Any parse/schema/digest failure is a hard corruption: every operation
//     fails closed (503) and the row is never silently reset or overwritten.
//   * Real wall-clock transitions. The clock is the createApp clock (v7Now);
//     production uses Date.now. Client-supplied timestamps are never accepted
//     for state transitions. A silence longer than the snapshot's
//     policy.maxObservationGapMs is handled by the pure core as an
//     observation_gap (sleep bucket, interrupted, due checkpoints) — it is
//     never counted as active time.
//   * A synthetic/disposable owner scope guard: plans can only be created for
//     an explicitly acknowledged synthetic/disposable scope (no real customer
//     data). The effective protection flags supplied to a plan must exactly
//     equal the readiness snapshot's effective flags at create/start, and
//     tick/build changes are compared by the pure core (a material change
//     invalidates the run).
//   * Owner-facing views: status, plan list/detail, morning summary and guided
//     start readiness. The runtime never auto-starts a plan and never claims
//     elapsed time that the pure state has not accounted for.
//
// Integrity is an unkeyed SHA-256 envelope (tamper-evident, not a secret/MAC);
// it is not a security boundary against a local actor who can rewrite the DB
// and recompute every digest. Single process, single SQLite writer.

import { createHash } from 'node:crypto';
import {
  QUALIFICATION_CASES,
  QUALIFICATION_WINDOWS,
  QUALIFICATION_POLICY_DEFAULTS,
  QUALIFICATION_CASE_IDS,
  QUALIFICATION_WINDOW_IDS,
  QualificationError,
  createQualificationRun,
  qualificationStartReadiness,
  startQualification,
  tickQualification,
  pauseQualification,
  resumeQualification,
  observeQualificationCheckpoint,
  recordQualificationOutcome,
  recordQualificationIncident,
  resolveQualificationIncident,
  recordQualificationDefect,
  resolveQualificationDefect,
  recordQualificationDailyLog,
  buildQualificationMorningSummary,
  verifyQualificationSnapshot,
  resolveQualificationWindow,
} from '../../../packages/shall-product/src/qualificationRunner.js';

export const V7_QUALIFICATION_STATE_KEY = 'v7.qualification.state.v1';
export const V7_QUALIFICATION_STATE_SCHEMA = 'shall.v7QualificationRuntime.state.v1';
export const V7_QUALIFICATION_STATE_VERSION = 1;
export const V7_QUALIFICATION_STATUS_SCHEMA = 'shall.v7QualificationRuntime.status.v1';
export const V7_QUALIFICATION_LIST_SCHEMA = 'shall.v7QualificationRuntime.plans.v1';
export const V7_QUALIFICATION_PLAN_VIEW_SCHEMA = 'shall.v7QualificationRuntime.planView.v1';
export const V7_QUALIFICATION_WINDOWS_SCHEMA = 'shall.v7QualificationRuntime.windows.v1';

export const V7_QUALIFICATION_MS_PER_DAY = 24 * 60 * 60 * 1000;
export const V7_QUALIFICATION_SCOPE_REQUIREMENTS = Object.freeze({
  synthetic: true,
  disposable: true,
  realCustomerData: false,
});

const RUN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const iso = (ms) => new Date(ms).toISOString();
const sha256Hex = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

function cloneJson(value) {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value));
}

function canonicalJson(value) {
  if (value === null || value === undefined || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}

export class QualificationRuntimeError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = 'QualificationRuntimeError';
    this.code = code;
    this.status = status;
    this.details = details ?? null;
  }
}

/** Map a pure QualificationError to an HTTP-aware runtime error (keeps its code). */
export function mapQualificationError(error) {
  if (error instanceof QualificationRuntimeError) return error;
  const code = typeof error?.code === 'string' ? error.code : 'qualification_runtime/error';
  const message = typeof error?.message === 'string' ? error.message : 'qualification runtime error';
  const details = error?.details && typeof error.details === 'object' ? error.details : null;
  if (!(error instanceof QualificationError) && error?.name !== 'QualificationError') {
    return new QualificationRuntimeError('qualification_runtime/internal_error', message, 500, details);
  }
  let status = 409;
  if (code === 'snapshot-tampered') status = 503;
  else if (['invalid-input', 'invalid-window', 'invalid-policy', 'invalid-time',
    'unknown-checkpoint', 'unknown-case', 'invalid-outcome',
    'unknown-incident', 'unknown-defect', 'duplicate-id'].includes(code)) status = 400;
  return new QualificationRuntimeError(code, message, status, details);
}

// ---------------------------------------------------------------------------
// Synthetic / disposable scope + effective flag helpers
// ---------------------------------------------------------------------------

/**
 * Qualification runs are only allowed on an explicitly synthetic, disposable
 * scope. This is an acknowledgement/validation gate on the owner-supplied
 * scope object; the runtime cannot verify the truth of the acknowledgement.
 * A real-customer-data marker is rejected, never normalised away.
 */
export function validateQualificationScope(scope) {
  const errors = [];
  if (!isRecord(scope)) {
    return { ok: false, errors: [{ code: 'scope_object_required', message: 'scope must be a JSON object describing a synthetic/disposable qualification scope' }] };
  }
  if (scope.synthetic !== true) {
    errors.push({ code: 'scope_synthetic_required', message: 'scope.synthetic must be true — qualification may only use a synthetic fixture scope' });
  }
  if (scope.disposable !== true) {
    errors.push({ code: 'scope_disposable_required', message: 'scope.disposable must be true — the scope must be safe to discard' });
  }
  for (const key of ['realCustomerData', 'containsRealCustomerData', 'customerData', 'productionData', 'liveCustomerData']) {
    if (scope[key] === true) {
      errors.push({ code: 'real_customer_data_forbidden', message: `scope.${key}=true is forbidden — never run qualification against real customer data` });
    }
  }
  const targetKeys = ['workspaceId', 'label', 'name', 'purpose', 'description'];
  const hasTarget = targetKeys.some((key) => typeof scope[key] === 'string' && scope[key].trim().length > 0)
    || (Array.isArray(scope.projects) && scope.projects.length > 0)
    || (Array.isArray(scope.cases) && scope.cases.length > 0);
  if (!hasTarget) {
    errors.push({ code: 'scope_target_required', message: 'scope must name the synthetic workspace/projects/label under qualification' });
  }
  return { ok: errors.length === 0, errors };
}

/** The effective boolean protection flag map from an execution-readiness snapshot. */
export function effectiveFlagsFromReadiness(readiness) {
  const values = readiness?.inputs?.effectiveConfig?.values;
  if (!isRecord(values)) return null;
  const flags = {};
  for (const [id, entry] of Object.entries(values)) {
    const value = isRecord(entry) ? entry.value : entry;
    if (typeof value === 'boolean') flags[id] = value;
  }
  return Object.keys(flags).length > 0 ? flags : null;
}

/**
 * Normalise owner-supplied flags to a plain boolean map. Accepts either
 * `{ FLAG: true }` or the readiness shape `{ FLAG: { value: true, ... } }`.
 * Anything else is invalid (null) — never coerced to a boolean.
 */
export function normalizeQualificationFlags(flags) {
  if (!isRecord(flags)) return null;
  const out = {};
  for (const [id, raw] of Object.entries(flags)) {
    let value = null;
    if (typeof raw === 'boolean') value = raw;
    else if (isRecord(raw) && typeof raw.value === 'boolean') value = raw.value;
    if (value === null) return null;
    out[id] = value;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Build the readiness probe used by the OPT-IN schedule auto-tick, which has
 * no HTTP request. When auth is configured the readiness identity check needs
 * a gate-verified owner context, so a short-lived server-side bootstrap-owner
 * session is minted for this one evaluation and revoked immediately (the token
 * is never exposed). Returns the fresh readiness snapshot, or null when the
 * evaluation is unavailable (the pure gate then fails closed).
 */
export function createQualificationBackgroundReadinessProbe({
  readiness, accountMigration, principalAuthz, ownerId, authRouteGateEnabled,
} = {}) {
  return () => {
    let mintedSessionId = null;
    try {
      let authContext = null;
      if (authRouteGateEnabled === true) {
        const minted = accountMigration.createSessionForUser({
          userId: ownerId, idleTtlMs: 60_000, absoluteTtlMs: 60_000,
        });
        mintedSessionId = minted.sessionId;
        authContext = principalAuthz.resolveSession(minted.token);
      }
      return readiness.check({
        recheck: false, target: null,
        request: { authContext, authSession: null, ownerId },
      });
    } catch {
      return null;
    } finally {
      if (mintedSessionId) {
        try { accountMigration.revokeSession({ sessionId: mintedSessionId, reason: 'v7-qualification-tick-readiness' }); } catch { /* best effort */ }
      }
    }
  };
}

// ---------------------------------------------------------------------------
// Runtime envelope seal (outer SHA-256 over the whole persisted state)
// ---------------------------------------------------------------------------

export function qualificationRuntimeStateDigest(state) {
  const body = cloneJson(state);
  delete body.integrity;
  return sha256Hex(canonicalJson(body));
}

export function sealQualificationRuntimeState(state) {
  const body = cloneJson(state);
  delete body.integrity;
  body.integrity = { algorithm: 'sha256', digest: sha256Hex(canonicalJson(body)) };
  return body;
}

export function verifyQualificationRuntimeState(state) {
  try {
    if (!isRecord(state) || state.schema !== V7_QUALIFICATION_STATE_SCHEMA || state.version !== V7_QUALIFICATION_STATE_VERSION) return false;
    const integrity = state.integrity;
    if (!isRecord(integrity) || integrity.algorithm !== 'sha256' || typeof integrity.digest !== 'string' || !/^[0-9a-f]{64}$/.test(integrity.digest)) return false;
    const body = cloneJson(state);
    delete body.integrity;
    return sha256Hex(canonicalJson(body)) === integrity.digest;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------

/**
 * @param {object} options
 * @param {object} options.db canonical SQLite handle (workforce_settings KV)
 * @param {() => number|string|Date} [options.now] trusted clock (production Date.now)
 * @param {boolean} [options.tickEnabled] whether the existing schedule tick may auto-tick
 * @param {object|null} [options.policy] createApp-level pure policy override (defaults apply)
 * @param {object|null} [options.policyDefaults] pure defaults (tests may inspect)
 */
export function createV7QualificationRuntime({
  db,
  now = () => Date.now(),
  tickEnabled = false,
  policy = null,
} = {}) {
  if (!db || typeof db.prepare !== 'function') throw new TypeError('createV7QualificationRuntime requires a SQLite handle');
  if (typeof now !== 'function') throw new TypeError('createV7QualificationRuntime requires a now() clock');

  function readNowMs() {
    let raw;
    try { raw = now(); } catch {
      throw new QualificationRuntimeError('qualification_runtime/clock_error', 'the qualification clock is unavailable', 500);
    }
    if (raw instanceof Date) raw = raw.getTime();
    if (typeof raw === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/i.test(raw)) raw = Date.parse(raw);
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
      throw new QualificationRuntimeError('qualification_runtime/clock_error', 'the qualification clock returned an invalid time', 500);
    }
    return Math.trunc(raw);
  }

  function freshState(nowMs) {
    return sealQualificationRuntimeState({
      schema: V7_QUALIFICATION_STATE_SCHEMA,
      version: V7_QUALIFICATION_STATE_VERSION,
      plans: [],
      activeRunId: null,
      createdAt: iso(nowMs),
      createdAtMs: nowMs,
      updatedAt: iso(nowMs),
      updatedAtMs: nowMs,
    });
  }

  /** Read + verify. Never mutates, never resets. */
  function readStoredState() {
    let row;
    try {
      row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_QUALIFICATION_STATE_KEY) ?? null;
    } catch {
      return { state: null, present: false, corrupt: true, error: 'state_unreadable' };
    }
    if (!row) return { state: null, present: false, corrupt: false, error: null };
    let parsed;
    try { parsed = JSON.parse(row.value_json); } catch { return { state: null, present: true, corrupt: true, error: 'state_parse' }; }
    if (!isRecord(parsed) || parsed.schema !== V7_QUALIFICATION_STATE_SCHEMA
      || parsed.version !== V7_QUALIFICATION_STATE_VERSION || !Array.isArray(parsed.plans)
      || typeof parsed.updatedAtMs !== 'number') {
      return { state: null, present: true, corrupt: true, error: 'state_schema' };
    }
    if (!verifyQualificationRuntimeState(parsed)) {
      return { state: null, present: true, corrupt: true, error: 'state_integrity' };
    }
    for (const entry of parsed.plans) {
      if (!isRecord(entry) || typeof entry.runId !== 'string' || !isRecord(entry.snapshot)) {
        return { state: null, present: true, corrupt: true, error: 'plan_malformed' };
      }
      if (entry.snapshot.runId !== entry.runId) {
        return { state: null, present: true, corrupt: true, error: 'plan_run_id_mismatch' };
      }
      if (!verifyQualificationSnapshot(entry.snapshot)) {
        return { state: null, present: true, corrupt: true, error: 'snapshot_integrity' };
      }
    }
    if (parsed.activeRunId !== null && !parsed.plans.some((entry) => entry.runId === parsed.activeRunId)) {
      return { state: null, present: true, corrupt: true, error: 'active_run_missing' };
    }
    return { state: parsed, present: true, corrupt: false, error: null };
  }

  function loadHealthyState(nowMs) {
    const loaded = readStoredState();
    if (loaded.corrupt) {
      throw new QualificationRuntimeError(
        'qualification_runtime/state_corrupt',
        'the persisted qualification state failed integrity validation; refusing to serve or modify it',
        503,
        { reason: loaded.error },
      );
    }
    if (!loaded.present) return { state: freshState(nowMs), present: false };
    return { state: loaded.state, present: true };
  }

  function saveState(state, nowMs) {
    const next = cloneJson(state);
    next.schema = V7_QUALIFICATION_STATE_SCHEMA;
    next.version = V7_QUALIFICATION_STATE_VERSION;
    next.updatedAt = iso(nowMs);
    next.updatedAtMs = nowMs;
    const sealed = sealQualificationRuntimeState(next);
    try {
      db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
                  ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
        .run(V7_QUALIFICATION_STATE_KEY, JSON.stringify(sealed), iso(nowMs));
    } catch {
      throw new QualificationRuntimeError('qualification_runtime/persist_failed', 'the qualification state could not be persisted; nothing was changed', 503);
    }
    return sealed;
  }

  function targetRunId(state, runId) {
    if (typeof runId === 'string' && runId.trim()) return runId.trim();
    if (typeof state.activeRunId === 'string' && state.plans.some((entry) => entry.runId === state.activeRunId)) return state.activeRunId;
    if (state.plans.length === 1) return state.plans[0].runId;
    if (state.plans.length === 0) throw new QualificationRuntimeError('qualification_runtime/no_plan', 'no qualification plan exists; create one first', 404);
    throw new QualificationRuntimeError('qualification_runtime/run_required', 'runId is required when more than one qualification plan exists', 400);
  }

  function findPlan(state, runId) {
    const entry = state.plans.find((item) => item.runId === runId);
    if (!entry) throw new QualificationRuntimeError('qualification_runtime/plan_not_found', `no qualification plan "${runId}"`, 404);
    return entry;
  }

  function planMeta(entry) {
    const s = entry.snapshot;
    return {
      schema: V7_QUALIFICATION_PLAN_VIEW_SCHEMA,
      runId: entry.runId,
      windowId: s.window.id,
      windowName: s.window.name,
      windowTitle: s.window.title,
      status: s.status,
      statusReason: s.statusReason,
      interruptionReason: s.interruptionReason ?? null,
      owner: s.owner,
      buildId: s.buildId,
      flags: s.flags,
      scope: s.scope,
      createdAt: entry.createdAt,
      createdAtMs: entry.createdAtMs,
      updatedAt: entry.updatedAt,
      updatedAtMs: entry.updatedAtMs,
      startedAt: s.startedAt,
      startedAtMs: s.startedAtMs,
      lastObservationAt: s.lastObservationAt,
      lastObservationAtMs: s.lastObservationAtMs,
      completedAt: s.completedAt,
      endedAt: s.endedAt,
      durationMs: s.durationMs,
      wallMs: s.wallMs,
      activeMs: s.activeMs,
      pausedMs: s.pausedMs,
      sleepGapMs: s.sleepGapMs,
      interruptedMs: s.interruptedMs,
      revision: s.revision,
      eventCount: s.events.length,
      qualificationDays: s.status === 'completed' ? s.durationMs / V7_QUALIFICATION_MS_PER_DAY : 0,
    };
  }

  /**
   * The qualified (active) wall-clock segments credited by ONE completed run.
   * A completed window never credits more than its required duration; a legacy
   * snapshot without `qualifiedIntervals` credits its duration once, starting
   * at its recorded start (old accounting behaviour, kept only for old rows).
   */
  function completedQualifiedIntervals(snapshot) {
    const durationMs = Number.isFinite(snapshot.window?.durationMs)
      ? snapshot.window.durationMs
      : (Number.isFinite(snapshot.durationMs) ? snapshot.durationMs : 0);
    const raw = [];
    if (Array.isArray(snapshot.qualifiedIntervals)) {
      for (const segment of snapshot.qualifiedIntervals) {
        if (isRecord(segment) && Number.isFinite(segment.startedAtMs) && Number.isFinite(segment.endedAtMs)
            && segment.endedAtMs > segment.startedAtMs) {
          raw.push([segment.startedAtMs, segment.endedAtMs]);
        }
      }
    }
    if (raw.length === 0) {
      if (!Number.isFinite(snapshot.startedAtMs)) return [];
      raw.push([snapshot.startedAtMs, snapshot.startedAtMs + durationMs]);
    }
    raw.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let budgetMs = Math.max(0, durationMs);
    const capped = [];
    for (const [startMs, endMs] of raw) {
      if (budgetMs <= 0) break;
      const spanMs = endMs - startMs;
      if (spanMs <= budgetMs) {
        capped.push([startMs, endMs]);
        budgetMs -= spanMs;
      } else {
        capped.push([startMs, startMs + budgetMs]);
        budgetMs = 0;
      }
    }
    return capped;
  }

  /** Total wall-clock length covered by a set of [startMs, endMs] intervals, counted once. */
  function unionLengthMs(intervals) {
    if (!Array.isArray(intervals) || intervals.length === 0) return 0;
    const sorted = [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    let total = 0;
    let currentStart = sorted[0][0];
    let currentEnd = sorted[0][1];
    for (let index = 1; index < sorted.length; index += 1) {
      const [startMs, endMs] = sorted[index];
      if (startMs <= currentEnd) {
        currentEnd = Math.max(currentEnd, endMs);
      } else {
        total += currentEnd - currentStart;
        currentStart = startMs;
        currentEnd = endMs;
      }
    }
    return total + (currentEnd - currentStart);
  }

  function qualificationAccounting(state) {
    const completed = state.plans.filter((entry) => entry.snapshot.status === 'completed');
    const completedDurationMs = completed.reduce((total, entry) => total + entry.snapshot.window.durationMs, 0);
    // F2 fix: qualification days are the UNION of the qualified (active)
    // wall-clock intervals of completed runs. Two overlapping completed windows
    // therefore count the same wall-clock instant once, never twice. Each run
    // is capped at its required window duration and legacy snapshots without
    // interval telemetry are credited that duration once from their start.
    const intervals = completed.flatMap((entry) => completedQualifiedIntervals(entry.snapshot));
    const completedWindowMs = unionLengthMs(intervals);
    const qualificationDays = completedWindowMs / V7_QUALIFICATION_MS_PER_DAY;
    return {
      method: 'qualified_interval_union',
      completedRuns: completed.length,
      completedRunIds: completed.map((entry) => entry.runId),
      completedWindowMs,
      completedDurationMs,
      overlapDedupedMs: Math.max(0, completedDurationMs - completedWindowMs),
      qualificationDays,
      note: completed.length === 0
        ? 'No qualification window has completed: 0 real qualification days.'
        : 'Only completed windows contribute qualification days, counted once per wall-clock instant (union of their qualified active intervals); overlapping completed windows are de-duplicated; unfinished, invalidated or failed runs contribute none.',
    };
  }

  function buildView(state, entry, atMs) {
    const snapshot = entry.snapshot;
    const summary = buildQualificationMorningSummary(snapshot);
    const startReadiness = snapshot.status === 'not_started' ? qualificationStartReadiness(snapshot, atMs) : null;
    return {
      schema: V7_QUALIFICATION_PLAN_VIEW_SCHEMA,
      plan: planMeta(entry),
      snapshot,
      summary,
      startReadiness,
    };
  }

  function createPlan(input = {}) {
    const atMs = readNowMs();
    const loaded = loadHealthyState(atMs);
    const state = cloneJson(loaded.state);

    const ownerId = typeof input.ownerId === 'string' ? input.ownerId.trim() : '';
    if (!ownerId) throw new QualificationRuntimeError('qualification_runtime/owner_required', 'an authenticated owner is required to create a qualification plan', 400);
    if (!isRecord(input.readinessSnapshot)) {
      throw new QualificationRuntimeError('qualification_runtime/readiness_required', 'a current execution readiness snapshot is required to create a qualification plan', 503);
    }
    const scopeCheck = validateQualificationScope(input.scope);
    if (!scopeCheck.ok) {
      throw new QualificationRuntimeError('qualification_runtime/scope_not_synthetic',
        'qualification plans require an explicit synthetic, disposable scope with no real customer data',
        400, { errors: scopeCheck.errors });
    }
    const providedFlags = normalizeQualificationFlags(input.flags);
    if (!providedFlags) {
      throw new QualificationRuntimeError('qualification_runtime/flags_required', 'flags must be a non-empty record of effective boolean protection flags', 400);
    }
    const effective = effectiveFlagsFromReadiness(input.readinessSnapshot);
    if (!effective) {
      throw new QualificationRuntimeError('qualification_runtime/flags_unavailable', 'the readiness snapshot carries no effective protection flags', 409);
    }
    if (canonicalJson(providedFlags) !== canonicalJson(effective)) {
      throw new QualificationRuntimeError('qualification_runtime/flags_mismatch',
        'flags must equal the current effective protection flags from the readiness snapshot', 409,
        { expected: effective, received: providedFlags });
    }
    const buildId = typeof input.buildId === 'string' ? input.buildId.trim() : '';
    if (!buildId) throw new QualificationRuntimeError('qualification_runtime/build_required', 'buildId is required', 400);
    if (!resolveQualificationWindow(input.windowId)) {
      throw new QualificationRuntimeError('invalid-window', `unknown qualification window; expected one of ${QUALIFICATION_WINDOW_IDS.join(', ')}`, 400);
    }

    let runId = typeof input.runId === 'string' ? input.runId.trim() : '';
    if (runId) {
      if (!RUN_ID_RE.test(runId)) throw new QualificationRuntimeError('qualification_runtime/invalid_run_id', 'runId must match /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/', 400);
      if (state.plans.some((entry) => entry.runId === runId)) {
        throw new QualificationRuntimeError('qualification_runtime/plan_exists', `qualification plan "${runId}" already exists`, 409);
      }
    }

    let snapshot;
    try {
      const planInput = {
        windowId: input.windowId,
        owner: ownerId,
        scope: input.scope,
        buildId,
        flags: providedFlags,
        readiness: input.readinessSnapshot,
        ...(policy ? { policy } : {}),
      };
      if (runId) planInput.runId = runId;
      snapshot = createQualificationRun(planInput);
      if (!runId) {
        const base = snapshot.runId;
        let candidate = base;
        let suffix = 2;
        while (state.plans.some((entry) => entry.runId === candidate)) candidate = `${base}-${suffix++}`;
        runId = candidate;
        if (runId !== snapshot.runId) snapshot = createQualificationRun({ ...planInput, runId });
      }
    } catch (error) {
      throw mapQualificationError(error);
    }

    const entry = {
      runId,
      createdAt: iso(atMs),
      createdAtMs: atMs,
      updatedAt: iso(atMs),
      updatedAtMs: atMs,
      snapshot,
    };
    state.plans.push(entry);
    state.activeRunId = runId;
    const saved = saveState(state, atMs);
    return buildView(saved, saved.plans.find((item) => item.runId === runId), atMs);
  }

  /** Rebuild a not_started plan with the current readiness snapshot + live effective flags. */
  function rebuildNotStarted(snapshot, { readinessSnapshot, effectiveFlags }) {
    const flags = normalizeQualificationFlags(effectiveFlags)
      ?? effectiveFlagsFromReadiness(readinessSnapshot)
      ?? snapshot.flags;
    return createQualificationRun({
      windowId: snapshot.window.id,
      owner: snapshot.owner,
      scope: snapshot.scope,
      buildId: snapshot.buildId,
      flags,
      readiness: isRecord(readinessSnapshot) ? readinessSnapshot : snapshot.readiness,
      policy: snapshot.policy,
      runId: snapshot.runId,
    });
  }

  function start(input = {}) {
    const atMs = readNowMs();
    const loaded = loadHealthyState(atMs);
    const state = cloneJson(loaded.state);
    const runId = targetRunId(state, input.runId);
    const entry = findPlan(state, runId);
    let snapshot = entry.snapshot;
    if (snapshot.status === 'not_started') {
      try {
        snapshot = rebuildNotStarted(snapshot, {
          readinessSnapshot: input.readinessSnapshot,
          effectiveFlags: input.effectiveFlags,
        });
      } catch (error) { throw mapQualificationError(error); }
    }
    let next;
    try {
      next = startQualification(snapshot, {
        at: atMs,
        explicit: input.explicit === true,
        actor: typeof input.actor === 'string' ? input.actor : null,
        note: typeof input.note === 'string' ? input.note : null,
      });
    } catch (error) { throw mapQualificationError(error); }
    entry.snapshot = next;
    entry.updatedAt = iso(atMs);
    entry.updatedAtMs = atMs;
    state.activeRunId = runId;
    const saved = saveState(state, atMs);
    return buildView(saved, saved.plans.find((item) => item.runId === runId), atMs);
  }

  function mutate(input, mutateSnapshot) {
    const atMs = readNowMs();
    const loaded = loadHealthyState(atMs);
    const state = cloneJson(loaded.state);
    const runId = targetRunId(state, input.runId);
    const entry = findPlan(state, runId);
    let next;
    try { next = mutateSnapshot(entry.snapshot, atMs); } catch (error) { throw mapQualificationError(error); }
    entry.snapshot = next;
    entry.updatedAt = iso(atMs);
    entry.updatedAtMs = atMs;
    state.activeRunId = runId;
    const saved = saveState(state, atMs);
    return buildView(saved, saved.plans.find((item) => item.runId === runId), atMs);
  }

  const noteOf = (value) => (typeof value === 'string' && value.trim() ? value : null);
  // Every runtime observation passes a snapshot: the freshly re-evaluated
  // readiness object, or null when it could not be evaluated (fails closed).
  const readinessOf = (input) => (input.readiness === undefined ? null : input.readiness);

  function tick(input = {}) {
    const flags = normalizeQualificationFlags(input.effectiveFlags);
    const buildId = typeof input.buildId === 'string' && input.buildId.trim() ? input.buildId.trim() : undefined;
    const readiness = readinessOf(input);
    return mutate(input, (snapshot, atMs) => tickQualification(snapshot, {
      at: atMs,
      ...(flags ? { flags } : {}),
      ...(buildId !== undefined ? { buildId } : {}),
      readiness,
      note: noteOf(input.note),
    }));
  }

  /**
   * Called ONLY from the existing schedule tick timer when the opt-in flag is
   * ON. Ticks every actively-running plan with one real-clock observation; it
   * never starts a plan, never resumes one and never makes a paused/interrupted
   * period count as active time.
   */
  function tickActive(input = {}) {
    const atMs = readNowMs();
    const loaded = loadHealthyState(atMs);
    const state = cloneJson(loaded.state);
    const flags = normalizeQualificationFlags(input.effectiveFlags);
    const buildId = typeof input.buildId === 'string' && input.buildId.trim() ? input.buildId.trim() : undefined;
    const readiness = readinessOf(input);
    const targets = state.plans.filter((entry) => entry.snapshot.status === 'running' || entry.snapshot.status === 'checkpoint_due');
    const results = [];
    let changed = 0;
    for (const entry of targets) {
      const before = entry.snapshot;
      try {
        const next = tickQualification(before, {
          at: atMs,
          ...(flags ? { flags } : {}),
          ...(buildId !== undefined ? { buildId } : {}),
          readiness,
          note: 'scheduled tick',
        });
        entry.snapshot = next;
        entry.updatedAt = iso(atMs);
        entry.updatedAtMs = atMs;
        changed += 1;
        results.push({
          runId: entry.runId,
          beforeStatus: before.status,
          afterStatus: next.status,
          gapCreated: next.sleepGaps.length > before.sleepGaps.length,
        });
      } catch (error) {
        results.push({ runId: entry.runId, beforeStatus: before.status, afterStatus: before.status, error: typeof error?.code === 'string' ? error.code : 'error' });
      }
    }
    if (changed > 0) saveState(state, atMs);
    return { at: iso(atMs), atMs, ticked: changed, checked: targets.length, results };
  }

  function pause(input = {}) {
    return mutate(input, (snapshot, atMs) => pauseQualification(snapshot, {
      at: atMs,
      actor: typeof input.actor === 'string' ? input.actor : null,
      reason: noteOf(input.reason),
      note: noteOf(input.note),
      readiness: readinessOf(input),
    }));
  }

  function resume(input = {}) {
    const readiness = readinessOf(input);
    return mutate(input, (snapshot, atMs) => resumeQualification(snapshot, {
      at: atMs,
      actor: typeof input.actor === 'string' ? input.actor : null,
      note: noteOf(input.note),
      readiness,
    }));
  }

  function observe(input = {}) {
    const readiness = readinessOf(input);
    return mutate(input, (snapshot, atMs) => observeQualificationCheckpoint(snapshot, {
      at: atMs,
      checkpointId: input.checkpointId,
      note: noteOf(input.note),
      evidence: input.evidence === undefined ? null : input.evidence,
      actor: typeof input.actor === 'string' ? input.actor : null,
      readiness,
    }));
  }

  function recordOutcome(input = {}) {
    return mutate(input, (snapshot, atMs) => recordQualificationOutcome(snapshot, {
      at: atMs,
      caseId: input.caseId,
      outcome: input.outcome,
      evidence: input.evidence === undefined ? null : input.evidence,
      note: noteOf(input.note),
      readiness: readinessOf(input),
    }));
  }

  function recordIncident(input = {}) {
    return mutate(input, (snapshot, atMs) => recordQualificationIncident(snapshot, {
      at: atMs,
      type: input.type,
      severity: input.severity,
      detail: input.detail === undefined ? null : input.detail,
      caseId: input.caseId === undefined ? null : input.caseId,
      id: input.id === undefined ? null : input.id,
      readiness: readinessOf(input),
    }));
  }

  function resolveIncident(input = {}) {
    return mutate(input, (snapshot, atMs) => resolveQualificationIncident(snapshot, {
      at: atMs, id: input.id, resolution: input.resolution === undefined ? null : input.resolution, readiness: readinessOf(input),
    }));
  }

  function recordDefect(input = {}) {
    return mutate(input, (snapshot, atMs) => recordQualificationDefect(snapshot, {
      at: atMs,
      title: input.title,
      severity: input.severity,
      caseId: input.caseId === undefined ? null : input.caseId,
      detail: input.detail === undefined ? null : input.detail,
      id: input.id === undefined ? null : input.id,
      readiness: readinessOf(input),
    }));
  }

  function resolveDefect(input = {}) {
    return mutate(input, (snapshot, atMs) => resolveQualificationDefect(snapshot, {
      at: atMs, id: input.id, resolution: input.resolution === undefined ? null : input.resolution, readiness: readinessOf(input),
    }));
  }

  function dailyLog(input = {}) {
    return mutate(input, (snapshot, atMs) => recordQualificationDailyLog(snapshot, {
      at: atMs,
      note: input.note,
      operator: typeof input.actor === 'string' ? input.actor : null,
      readiness: readinessOf(input),
    }));
  }

  function getPlan(runId) {
    const atMs = readNowMs();
    const loaded = loadHealthyState(atMs);
    const entry = findPlan(loaded.state, runId);
    return buildView(loaded.state, entry, atMs);
  }

  function summary(input = {}) {
    const atMs = readNowMs();
    const loaded = loadHealthyState(atMs);
    const runId = targetRunId(loaded.state, input.runId);
    const entry = findPlan(loaded.state, runId);
    return {
      schema: V7_QUALIFICATION_PLAN_VIEW_SCHEMA,
      at: iso(atMs),
      atMs,
      runId,
      plan: planMeta(entry),
      summary: buildQualificationMorningSummary(entry.snapshot),
      startReadiness: entry.snapshot.status === 'not_started' ? qualificationStartReadiness(entry.snapshot, atMs) : null,
    };
  }

  function listPlans() {
    const atMs = readNowMs();
    const loaded = loadHealthyState(atMs);
    const accounting = qualificationAccounting(loaded.state);
    return {
      schema: V7_QUALIFICATION_LIST_SCHEMA,
      at: iso(atMs),
      atMs,
      activeRunId: loaded.state.activeRunId ?? null,
      qualificationDays: accounting.qualificationDays,
      qualificationAccounting: accounting,
      plans: loaded.state.plans.map(planMeta),
    };
  }

  function status() {
    const atMs = readNowMs();
    const loaded = loadHealthyState(atMs);
    const state = loaded.state;
    const accounting = qualificationAccounting(state);
    const counts = {
      total: state.plans.length,
      not_started: 0, running: 0, checkpoint_due: 0, paused: 0, interrupted: 0,
      completed: 0, invalidated: 0, failed: 0,
    };
    for (const entry of state.plans) {
      const key = entry.snapshot.status;
      if (Object.prototype.hasOwnProperty.call(counts, key)) counts[key] += 1;
    }
    const active = state.plans.find((entry) => entry.runId === state.activeRunId) ?? null;
    return {
      schema: V7_QUALIFICATION_STATUS_SCHEMA,
      healthy: true,
      at: iso(atMs),
      atMs,
      stateKey: V7_QUALIFICATION_STATE_KEY,
      stateSchema: V7_QUALIFICATION_STATE_SCHEMA,
      statePresent: loaded.present,
      tickEnabled: tickEnabled === true,
      tickMechanism: 'existing schedule tick only; opt-in SHALL_V7_QUALIFICATION_TICK=1 (default OFF); no new timer',
      policyDefaults: QUALIFICATION_POLICY_DEFAULTS,
      activeRunId: state.activeRunId ?? null,
      currentStatus: active ? active.snapshot.status : 'not_started',
      active: active ? planMeta(active) : null,
      counts,
      plans: state.plans.map(planMeta),
      qualificationDays: accounting.qualificationDays,
      qualificationAccounting: accounting,
      note: accounting.note,
    };
  }

  function windows() {
    return {
      schema: V7_QUALIFICATION_WINDOWS_SCHEMA,
      windows: QUALIFICATION_WINDOWS,
      windowIds: QUALIFICATION_WINDOW_IDS,
      cases: QUALIFICATION_CASES,
      caseIds: QUALIFICATION_CASE_IDS,
      policyDefaults: QUALIFICATION_POLICY_DEFAULTS,
      policy: policy ? { ...QUALIFICATION_POLICY_DEFAULTS, ...policy } : QUALIFICATION_POLICY_DEFAULTS,
    };
  }

  return {
    stateKey: V7_QUALIFICATION_STATE_KEY,
    tickEnabled: tickEnabled === true,
    readState: readStoredState,
    status,
    windows,
    listPlans,
    getPlan,
    summary,
    createPlan,
    start,
    tick,
    tickActive,
    pause,
    resume,
    observe,
    recordOutcome,
    recordIncident,
    resolveIncident,
    recordDefect,
    resolveDefect,
    dailyLog,
  };
}

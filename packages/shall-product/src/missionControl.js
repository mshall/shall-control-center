// V7 D1 — Mission Control and morning report builder.
//
// Pure deterministic module. No filesystem, network, timers, randomness, database
// reads or writes. Time comes from `options.now`; ids are hashes of canonical
// inputs. Authorization is injected and fail-closed: every workspace, project,
// goal, criterion, step, run, evidence item, event, approval, cost, in-flight
// action and notification candidate is checked against the viewer's optional
// allow-lists AND the optional `authorize(request)` callback. Supplying neither
// an allow-list nor a callback throws rather than showing everything.
//
// The caller injects already-read records; this module never fetches anything.
// It accepts the existing goal view shape (`state`, `acceptanceCriteria`,
// `progress`), the progress view shape (`ownerCategory`, `criteria` with
// `scopeState`), the budget-ledger cost `kind` vocabulary and the approval
// ledger shape. Extra fields on input records are deliberately never copied:
// output is assembled from an explicit whitelist and then deep-redacted.

import { createHash } from 'node:crypto';
import { redactSensitive } from './contextManager.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export const MISSION_CONTROL_SCHEMA = 'shall.missionControl.v1';
export const MORNING_REPORT_SCHEMA = 'shall.missionControl.morningReport.v1';
export const MISSION_CONTROL_NOTIFICATION_SCHEMA = 'shall.missionControl.notifications.v1';
export const MISSION_CONTROL_NOTIFICATION_STATE_SCHEMA = 'shall.missionControl.notificationState.v1';

export const MISSION_CONTROL_STATES = Object.freeze([
  'draft', 'active', 'pausing', 'paused', 'waiting', 'blocked', 'needs_action',
  'verifying', 'completed', 'cancelled', 'archived', 'failed',
]);
export const MISSION_CONTROL_STATE_LABELS = Object.freeze({
  draft: 'Draft', active: 'Active', pausing: 'Pausing', paused: 'Paused',
  waiting: 'Waiting', blocked: 'Blocked', needs_action: 'Needs action',
  verifying: 'Verifying', completed: 'Completed', cancelled: 'Cancelled',
  archived: 'Archived', failed: 'Failed',
});
export const MISSION_CONTROL_PRIORITIES = Object.freeze(['low', 'normal', 'high', 'critical']);
const PRIORITY_RANK = Object.freeze({ critical: 0, high: 1, normal: 2, low: 3 });
export const DECISION_URGENCIES = Object.freeze(['critical', 'high', 'normal', 'low']);
export const STEP_STATUSES = Object.freeze([
  'pending', 'running', 'blocked', 'done', 'verified', 'failed', 'skipped',
  'cancelled', 'waived',
]);
export const IN_FLIGHT_ACTION_STATUSES = Object.freeze([
  'submitted', 'dispatched', 'in_flight', 'unacknowledged', 'unknown',
  'awaiting_receipt', 'reconciling', 'quarantined',
]);
export const CHANGED_EVENT_KINDS = Object.freeze([
  'changed', 'scope_changed', 'criterion_changed', 'weight_changed',
  'scope_removed', 'scope_added', 'reweighted', 'updated',
]);
export const MISSION_CONTROL_DEFAULTS = Object.freeze({
  staleAfterMs: 15 * 60 * 1000,
  etaMaxAgeMs: 24 * HOUR_MS,
  dedupeWindowMs: 10 * 60 * 1000,
  notificationStateRetentionMs: 7 * DAY_MS,
  reportWindowMs: 24 * HOUR_MS,
  urgencyCriticalWithinMs: 2 * HOUR_MS,
  urgencyHighWithinMs: 8 * HOUR_MS,
  urgencyNormalWithinMs: 24 * HOUR_MS,
  timezone: 'UTC',
});
export const MISSION_CONTROL_LOCK_SCREEN_COPY = Object.freeze({
  title: 'Shall Control Center',
  body: 'Open Shall Control Center to review.',
});

const TERMINAL_GOAL_STATES = new Set(['completed', 'cancelled', 'archived', 'failed']);
const CRITERION_EXCLUDED_STATUSES = new Set(['waived', 'cancelled', 'removed', 'excluded']);
const SUCCESSFUL_STEP_STATUSES = new Set(['done', 'verified']);
const RECONCILIATION_REQUIRED_STATUSES = new Set([
  'unacknowledged', 'unknown', 'awaiting_receipt', 'reconciling', 'quarantined',
]);
const COST_KINDS = new Set(['measured', 'estimated', 'included', 'unknown']);
const RUNNING_RUN_STATUSES = new Set(['running', 'executing', 'in_progress', 'working']);
const CHANGED_EVENT_KIND_SET = new Set(CHANGED_EVENT_KINDS);
const SENSITIVE_KEY_WORDS = new Set([
  'password', 'passwd', 'passphrase', 'secret', 'token', 'apikey', 'accesskey',
  'privatekey', 'credential', 'credentials', 'authorization', 'cookie', 'sessionid',
  'mrn', 'diagnosis', 'ssn', 'iban', 'patientname', 'patientid', 'dob', 'email',
  'phone', 'accountnumber', 'cardnumber', 'routingnumber',
]);

export class MissionControlError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = 'MissionControlError';
    this.code = code;
    if (details != null) this.details = details;
  }
}

function fail(code, message, details = null) {
  throw new MissionControlError(code, message, details);
}

function isPlain(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textOrNull(value, max = 4000) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

function requireId(value, path) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('missionControl/invalid-snapshot', `${path} must be a non-empty string`);
  }
  return value.trim();
}

function parseTimeMs(value, code, name) {
  let ms = NaN;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') ms = Date.parse(value);
  if (!Number.isFinite(ms)) fail(code, `${name} must be a valid date/time`);
  return ms;
}

function isoOrNull(value) {
  if (value == null) return null;
  let ms = NaN;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function readNow(value) {
  if (value === undefined || value === null) return Date.now();
  return parseTimeMs(value, 'missionControl/invalid-input', 'now');
}

function readArray(value, name) {
  if (value == null) return [];
  if (!Array.isArray(value)) fail('missionControl/invalid-snapshot', `${name} must be an array`);
  return value;
}

function readDuration(value, name, fallback) {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('missionControl/invalid-input', `${name} must be a non-negative finite number`);
  }
  return value;
}

function validateTimeZone(value) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('missionControl/invalid-input', 'timezone must be an IANA time-zone name');
  }
  const timeZone = value.trim();
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
  } catch {
    fail('missionControl/invalid-timezone', `unknown time zone: ${timeZone}`);
  }
  return timeZone;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/**
 * Canonical JSON serialization (sorted object keys, undefined treated as null in
 * arrays and omitted in objects). Used for deterministic ids and testable,
 * byte-stable output. The module never relies on it for redaction.
 */
export function missionControlStableStringify(value) {
  if (value === null || value === undefined) return 'null';
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => missionControlStableStringify(item === undefined ? null : item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${missionControlStableStringify(value[key])}`).join(',')}}`;
  }
  return 'null';
}

export function missionControlGoalLink(goalId) {
  return `#/mission-control/goals/${encodeURIComponent(String(goalId))}`;
}

export function missionControlStepLink(goalId, stepId) {
  return `#/mission-control/goals/${encodeURIComponent(String(goalId))}/steps/${encodeURIComponent(String(stepId))}`;
}

function stableId(prefix, payload) {
  return `${prefix}-${sha256Hex(missionControlStableStringify(payload)).slice(0, 20)}`;
}

// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

function isSensitiveFieldKey(key) {
  const snake = String(key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
  const compact = snake.replace(/[^a-z0-9]/g, '');
  if (SENSITIVE_KEY_WORDS.has(compact)) return true;
  return snake.split(/[^a-z0-9]+/).filter(Boolean).some((part) => SENSITIVE_KEY_WORDS.has(part));
}

/**
 * Redact secret/patient/financial patterns in one string. Reuses the pure
 * Context Manager rules and additionally masks short values in query strings.
 * Returns `{ text, redacted, count, kinds }` (same shape as contextManager's
 * `redactSensitive`).
 */
export function redactMissionControlText(value) {
  if (typeof value !== 'string') fail('missionControl/invalid-input', 'redactMissionControlText expects a string');
  const base = redactSensitive(value);
  const kinds = new Set(base.kinds);
  let extra = 0;
  let text = base.text.replace(
    /([?&](?:access[_-]?token|token|api[_-]?key|key|secret|password)=)[^&#\s]+/gi,
    (match, prefix) => {
      if (match.includes('[REDACTED:')) return match;
      extra += 1;
      return `${prefix}[REDACTED:secret]`;
    },
  );
  if (extra > 0) kinds.add('secret');
  const count = base.count + extra;
  return { text, redacted: count > 0, count, kinds: [...kinds].sort() };
}

function deepRedact(value, stats) {
  if (typeof value === 'string') {
    const result = redactMissionControlText(value);
    if (result.count > 0) {
      stats.count += result.count;
      for (const kind of result.kinds) stats.kinds.add(kind);
    }
    return result.text;
  }
  if (Array.isArray(value)) return value.map((item) => deepRedact(item, stats));
  if (isPlain(value)) {
    const out = {};
    for (const [key, item] of Object.entries(value)) {
      if (isSensitiveFieldKey(key)) {
        stats.count += 1;
        stats.kinds.add('sensitive_field');
        out[key] = '[REDACTED:sensitive_field]';
      } else {
        out[key] = deepRedact(item, stats);
      }
    }
    return out;
  }
  return value;
}

/**
 * Deep-redact a JSON-like value: string patterns use redactMissionControlText,
 * and values under sensitive field names (password, token, apiKey, patientName,
 * email, …) are replaced with `[REDACTED:sensitive_field]`. Returns a new value.
 */
export function redactMissionControlData(value) {
  const stats = { count: 0, kinds: new Set() };
  const redactedValue = deepRedact(value, stats);
  return {
    value: redactedValue,
    redaction: { redacted: stats.count > 0, count: stats.count, kinds: [...stats.kinds].sort() },
  };
}

function finalize(output) {
  const { value, redaction } = redactMissionControlData(output);
  return { ...value, redaction };
}

// ---------------------------------------------------------------------------
// Time / quiet-hours helpers
// ---------------------------------------------------------------------------

function timeZoneParts(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const pick = (type) => parts.find((part) => part.type === type)?.value;
  return {
    year: pick('year'), month: pick('month'), day: pick('day'),
    hour: Number(pick('hour')), minute: Number(pick('minute')),
  };
}

function localDate(ms, timeZone) {
  const parts = timeZoneParts(ms, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function clockToMinutes(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value));
  if (!match) fail('missionControl/invalid-input', 'quietHours times must use 24-hour HH:MM');
  return Number(match[1]) * 60 + Number(match[2]);
}

function normalizeQuietHours(raw, defaultTimeZone) {
  const out = {
    enabled: false, start: '22:00', end: '07:00', timeZone: defaultTimeZone,
    bypassUrgencies: ['critical'],
  };
  if (raw == null) return out;
  if (!isPlain(raw)) fail('missionControl/invalid-input', 'quietHours must be an object');
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') fail('missionControl/invalid-input', 'quietHours.enabled must be a boolean');
    out.enabled = raw.enabled;
  }
  for (const key of ['start', 'end']) {
    if (raw[key] !== undefined) {
      clockToMinutes(raw[key]);
      out[key] = raw[key];
    }
  }
  if (raw.timeZone !== undefined) out.timeZone = validateTimeZone(raw.timeZone);
  if (raw.bypassUrgencies !== undefined) {
    if (!Array.isArray(raw.bypassUrgencies)) {
      fail('missionControl/invalid-input', 'quietHours.bypassUrgencies must be an array');
    }
    for (const urgency of raw.bypassUrgencies) {
      if (!DECISION_URGENCIES.includes(urgency)) {
        fail('missionControl/invalid-input', `quietHours.bypassUrgencies includes unknown urgency ${String(urgency)}`);
      }
    }
    out.bypassUrgencies = DECISION_URGENCIES.filter((urgency) => raw.bypassUrgencies.includes(urgency));
  }
  return out;
}

function isWithinQuietHours(nowMs, quietHours) {
  if (!quietHours.enabled) return false;
  const parts = timeZoneParts(nowMs, quietHours.timeZone);
  const minute = parts.hour * 60 + parts.minute;
  const start = clockToMinutes(quietHours.start);
  const end = clockToMinutes(quietHours.end);
  if (start > end) return minute >= start || minute < end;
  return minute >= start && minute < end;
}

function latestIso(values) {
  let best = null;
  let bestMs = -Infinity;
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const ms = Date.parse(value);
    if (Number.isFinite(ms) && ms > bestMs) {
      bestMs = ms;
      best = new Date(ms).toISOString();
    }
  }
  return best;
}

function compareIds(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareTimeAsc(a, b) {
  const at = a ? Date.parse(a) : NaN;
  const bt = b ? Date.parse(b) : NaN;
  const aMissing = !Number.isFinite(at);
  const bMissing = !Number.isFinite(bt);
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;
  return at - bt;
}

// ---------------------------------------------------------------------------
// Authorization gate
// ---------------------------------------------------------------------------

function createGate(options) {
  const viewer = options.viewer;
  if (!isPlain(viewer) || typeof viewer.id !== 'string' || !viewer.id.trim()) {
    fail('missionControl/viewer-required', 'viewer with a non-empty id is required');
  }
  const authorize = options.authorize ?? null;
  if (authorize !== null && typeof authorize !== 'function') {
    fail('missionControl/invalid-input', 'authorize must be a function when supplied');
  }
  const workspaceSet = Array.isArray(viewer.workspaceIds) ? new Set(viewer.workspaceIds) : null;
  const projectSet = Array.isArray(viewer.projectIds) ? new Set(viewer.projectIds) : null;
  if (workspaceSet === null && projectSet === null && authorize === null) {
    fail('missionControl/missing-authority',
      'fail-closed: supply viewer.workspaceIds/viewer.projectIds or an authorize(request) callback');
  }

  function allows(kind, record, ctx = {}) {
    let workspaceId = ctx.workspaceId ?? null;
    let projectId = ctx.projectId ?? null;
    if (kind === 'workspace') {
      workspaceId = record?.id ?? workspaceId;
      projectId = null;
    } else if (kind === 'project') {
      projectId = record?.id ?? projectId;
      workspaceId = record?.workspaceId ?? ctx.workspace?.id ?? ctx.workspaceId ?? null;
    } else {
      workspaceId = ctx.workspaceId ?? record?.workspaceId ?? record?.workspace_id ?? null;
      projectId = ctx.projectId ?? record?.projectId ?? record?.project_id ?? null;
    }
    if (viewer.accountId !== undefined && viewer.accountId !== null) {
      const accountId = [record?.accountId, record?.account_id, ctx.workspace?.accountId, ctx.project?.accountId]
        .find((value) => value !== undefined && value !== null) ?? null;
      if (accountId !== null && accountId !== viewer.accountId) return false;
    }
    if (workspaceSet && (workspaceId === null || !workspaceSet.has(workspaceId))) return false;
    if (projectSet && kind !== 'workspace' && (projectId === null || !projectSet.has(projectId))) return false;
    if (authorize) {
      let decision;
      try {
        decision = authorize({
          kind, record, viewer,
          workspace: ctx.workspace ?? null,
          project: ctx.project ?? null,
          goal: ctx.goal ?? null,
          workspaceId, projectId,
        });
      } catch {
        return false;
      }
      if (decision !== true) return false;
    }
    return true;
  }

  return { viewer, allows };
}

// ---------------------------------------------------------------------------
// Normalizers
// ---------------------------------------------------------------------------

const GOAL_STATE_ALIASES = Object.freeze({
  in_progress: 'active', running: 'active', done: 'completed', complete: 'completed',
  canceled: 'cancelled', error: 'failed', needsaction: 'needs_action',
});
const PRIORITY_ALIASES = Object.freeze({ urgent: 'critical', medium: 'normal', moderate: 'normal' });
const URGENCY_ALIASES = Object.freeze({ urgent: 'critical', medium: 'normal', moderate: 'normal' });
const STEP_STATUS_ALIASES = Object.freeze({
  complete: 'done', completed: 'done', succeeded: 'done', success: 'done',
  error: 'failed', canceled: 'cancelled', in_progress: 'running', queued: 'pending',
});
const COST_KIND_ALIASES = Object.freeze({ actual: 'measured' });
const RUN_STATUS_ALIASES = Object.freeze({ executing: 'running', in_progress: 'running', working: 'running' });

function normalizeGoalState(value) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('missionControl/invalid-snapshot', 'goal.state must be a non-empty string');
  }
  let state = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  state = GOAL_STATE_ALIASES[state] ?? state;
  if (state === 'deleted') return null;
  if (!MISSION_CONTROL_STATES.includes(state)) {
    fail('missionControl/invalid-snapshot', `goal.state "${value}" is not supported`);
  }
  return state;
}

function normalizePriority(value) {
  if (value === undefined || value === null) return 'normal';
  if (typeof value !== 'string') fail('missionControl/invalid-snapshot', 'priority must be a string');
  let priority = value.trim().toLowerCase();
  priority = PRIORITY_ALIASES[priority] ?? priority;
  if (!MISSION_CONTROL_PRIORITIES.includes(priority)) {
    fail('missionControl/invalid-snapshot', `priority "${value}" is not supported`);
  }
  return priority;
}

function normalizeUrgency(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail('missionControl/invalid-snapshot', 'urgency must be a string');
  let urgency = value.trim().toLowerCase();
  urgency = URGENCY_ALIASES[urgency] ?? urgency;
  if (!DECISION_URGENCIES.includes(urgency)) {
    fail('missionControl/invalid-snapshot', `urgency "${value}" is not supported`);
  }
  return urgency;
}

function normalizeStepStatus(value) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('missionControl/invalid-snapshot', 'step.status must be a non-empty string');
  }
  let status = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  status = STEP_STATUS_ALIASES[status] ?? status;
  if (!STEP_STATUSES.includes(status)) {
    fail('missionControl/invalid-snapshot', `step.status "${value}" is not supported`);
  }
  return status;
}

function normalizeRunStatus(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  let status = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  status = RUN_STATUS_ALIASES[status] ?? status;
  return RUNNING_RUN_STATUSES.has(status) ? 'running' : status;
}

function normalizeCostKind(value) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('missionControl/invalid-snapshot', 'cost.kind is required');
  }
  let kind = value.trim().toLowerCase();
  kind = COST_KIND_ALIASES[kind] ?? kind;
  if (!COST_KINDS.has(kind)) fail('missionControl/invalid-snapshot', `cost.kind "${value}" is not supported`);
  return kind;
}

function readIdList(value) {
  if (value == null) return [];
  const values = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of values) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const trimmed = item.trim();
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

function readBlocker(rawBlocker, fallbackStepId = null) {
  if (rawBlocker == null) return { text: null, stepId: fallbackStepId };
  if (typeof rawBlocker === 'string') return { text: textOrNull(rawBlocker), stepId: fallbackStepId };
  if (isPlain(rawBlocker)) {
    return {
      text: textOrNull(rawBlocker.message ?? rawBlocker.text ?? rawBlocker.summary ?? rawBlocker.reason) ?? null,
      stepId: rawBlocker.stepId ?? rawBlocker.step_id ?? fallbackStepId ?? null,
    };
  }
  return { text: textOrNull(String(rawBlocker)), stepId: fallbackStepId };
}

function readAction(rawAction, fallbackStepId = null) {
  if (typeof rawAction === 'string') return { text: textOrNull(rawAction), stepId: fallbackStepId };
  if (isPlain(rawAction)) {
    return {
      text: textOrNull(rawAction.text ?? rawAction.action ?? rawAction.nextAction ?? rawAction.summary) ?? null,
      stepId: rawAction.stepId ?? rawAction.step_id ?? fallbackStepId ?? null,
    };
  }
  return { text: null, stepId: fallbackStepId };
}

function recordScopeMatches(record, entry) {
  const workspaceId = record.workspaceId ?? record.workspace_id ?? record.workspace?.id ?? null;
  if (workspaceId !== null && workspaceId !== entry.workspaceId) return false;
  const projectId = record.projectId ?? record.project_id ?? record.project?.id ?? null;
  if (projectId !== null && projectId !== entry.projectId) return false;
  const goalId = record.goalId ?? record.goal_id ?? null;
  if (goalId !== null && goalId !== entry.id) return false;
  return true;
}

function normalizedEta(raw, nowMs, maxAgeMs) {
  if (raw == null) return { eta: null, reason: 'no_measurement' };
  if (!isPlain(raw)) return { eta: null, reason: 'invalid_measurement' };
  if (raw.basis !== 'measured') return { eta: null, reason: 'not_measured' };
  const sampleCount = raw.sampleCount ?? raw.samples;
  if (!Number.isInteger(sampleCount) || sampleCount < 1) {
    return { eta: null, reason: 'insufficient_samples' };
  }
  const earliestMs = raw.earliestAt == null ? NaN : Date.parse(String(raw.earliestAt));
  const latestMs = raw.latestAt == null ? NaN : Date.parse(String(raw.latestAt));
  const measuredMs = raw.measuredAt == null ? NaN : Date.parse(String(raw.measuredAt));
  if (!Number.isFinite(earliestMs) || !Number.isFinite(latestMs) || !Number.isFinite(measuredMs)) {
    return { eta: null, reason: 'invalid_measurement' };
  }
  if (earliestMs > latestMs) return { eta: null, reason: 'invalid_range' };
  if (measuredMs > nowMs) return { eta: null, reason: 'invalid_measurement' };
  if (nowMs - measuredMs > maxAgeMs) return { eta: null, reason: 'stale_measurement' };
  if (latestMs < nowMs) return { eta: null, reason: 'eta_elapsed' };
  const provided = raw.confidence == null ? null : String(raw.confidence).toLowerCase();
  if (provided !== null && !['low', 'medium', 'high'].includes(provided)) {
    return { eta: null, reason: 'invalid_confidence' };
  }
  const derivedConfidence = sampleCount >= 20 ? 'high' : sampleCount >= 5 ? 'medium' : 'low';
  const rank = { low: 0, medium: 1, high: 2 };
  const confidence = provided === null || rank[provided] >= rank[derivedConfidence] ? derivedConfidence : provided;
  return {
    eta: {
      basis: 'measured',
      earliestAt: new Date(earliestMs).toISOString(),
      latestAt: new Date(latestMs).toISOString(),
      confidence,
      sampleCount,
      measuredAt: new Date(measuredMs).toISOString(),
      method: textOrNull(raw.method, 200),
    },
    reason: null,
  };
}

function computeProgress(criteria, scopeChangedFlag) {
  let totalWeight = 0;
  let verifiedWeight = 0;
  let verifiedCriteria = 0;
  let inScopeCriteria = 0;
  let excludedCriteria = 0;
  let failedCriteria = 0;
  let skippedCriteria = 0;
  let scopeChanged = Boolean(scopeChangedFlag);
  for (const criterion of criteria) {
    if (criterion.scopeState === 'added' || criterion.scopeState === 'removed') scopeChanged = true;
    if (!criterion.included) {
      excludedCriteria += 1;
      continue;
    }
    inScopeCriteria += 1;
    totalWeight += criterion.weight;
    if (criterion.verified) {
      verifiedWeight += criterion.weight;
      verifiedCriteria += 1;
    }
    if (criterion.status === 'failed') failedCriteria += 1;
    if (criterion.status === 'skipped') skippedCriteria += 1;
  }
  const measuring = totalWeight > 0;
  const percent = measuring ? Math.round((verifiedWeight / totalWeight) * 10000) / 100 : null;
  return {
    measuring, percent, verifiedWeight, totalWeight, verifiedCriteria,
    criteriaTotal: criteria.length, inScopeCriteria, excludedCriteria,
    failedCriteria, skippedCriteria, scopeChanged,
  };
}

function emptySpend() {
  return { complete: true, unknownCount: 0, recordCount: 0, currencies: [] };
}

function spendFromRecords(costs) {
  if (costs.length === 0) return emptySpend();
  const byCurrency = new Map();
  for (const cost of costs) {
    if (!byCurrency.has(cost.currency)) {
      byCurrency.set(cost.currency, {
        currency: cost.currency, measuredMinor: 0, estimatedMinor: 0, includedMinor: 0,
        unknownCount: 0, unknownAmountMinor: null, knownTotalMinor: 0, recordCount: 0,
      });
    }
    const bucket = byCurrency.get(cost.currency);
    bucket.recordCount += 1;
    if (cost.kind === 'measured') bucket.measuredMinor += cost.amountMinor;
    else if (cost.kind === 'estimated') bucket.estimatedMinor += cost.amountMinor;
    else if (cost.kind === 'included') bucket.includedMinor += cost.amountMinor;
    else bucket.unknownCount += 1;
  }
  let unknownCount = 0;
  let recordCount = 0;
  const currencies = [...byCurrency.values()]
    .map((bucket) => {
      bucket.knownTotalMinor = bucket.measuredMinor + bucket.estimatedMinor + bucket.includedMinor;
      bucket.complete = bucket.unknownCount === 0;
      unknownCount += bucket.unknownCount;
      recordCount += bucket.recordCount;
      return bucket;
    })
    .sort((a, b) => compareIds(a.currency, b.currency));
  return { complete: unknownCount === 0, unknownCount, recordCount, currencies };
}

function mergeSpend(spends) {
  const buckets = new Map();
  let unknownCount = 0;
  let recordCount = 0;
  for (const spend of spends) {
    if (!spend) continue;
    for (const item of spend.currencies) {
      if (!buckets.has(item.currency)) {
        buckets.set(item.currency, {
          currency: item.currency, measuredMinor: 0, estimatedMinor: 0, includedMinor: 0,
          unknownCount: 0, unknownAmountMinor: null, knownTotalMinor: 0, recordCount: 0,
        });
      }
      const bucket = buckets.get(item.currency);
      bucket.measuredMinor += item.measuredMinor;
      bucket.estimatedMinor += item.estimatedMinor;
      bucket.includedMinor += item.includedMinor;
      bucket.unknownCount += item.unknownCount;
      bucket.recordCount += item.recordCount;
    }
  }
  const currencies = [...buckets.values()]
    .map((bucket) => {
      bucket.knownTotalMinor = bucket.measuredMinor + bucket.estimatedMinor + bucket.includedMinor;
      bucket.complete = bucket.unknownCount === 0;
      unknownCount += bucket.unknownCount;
      recordCount += bucket.recordCount;
      return bucket;
    })
    .sort((a, b) => compareIds(a.currency, b.currency));
  return { complete: unknownCount === 0, unknownCount, recordCount, currencies };
}

// ---------------------------------------------------------------------------
// Prepare authorized, normalized data
// ---------------------------------------------------------------------------

function prepare(snapshot, options = {}) {
  if (!isPlain(snapshot)) fail('missionControl/invalid-snapshot', 'snapshot must be an object');
  if (options === null || typeof options !== 'object' || Array.isArray(options)) {
    fail('missionControl/invalid-input', 'options must be an object');
  }
  const nowMs = readNow(options.now);
  const nowIso = new Date(nowMs).toISOString();
  const timezone = validateTimeZone(options.timezone ?? MISSION_CONTROL_DEFAULTS.timezone);
  const gate = createGate(options);
  const viewer = gate.viewer;
  const staleAfterMs = readDuration(options.staleAfterMs, 'staleAfterMs', MISSION_CONTROL_DEFAULTS.staleAfterMs);
  const etaMaxAgeMs = readDuration(options.etaMaxAgeMs, 'etaMaxAgeMs', MISSION_CONTROL_DEFAULTS.etaMaxAgeMs);

  const workspaceMap = new Map();
  for (const item of readArray(snapshot.workspaces, 'workspaces')) {
    if (isPlain(item) && typeof item.id === 'string') workspaceMap.set(item.id, item);
  }
  const projectMap = new Map();
  for (const item of readArray(snapshot.projects, 'projects')) {
    if (isPlain(item) && typeof item.id === 'string') projectMap.set(item.id, item);
  }

  const connectivityRaw = isPlain(snapshot.connectivity) ? snapshot.connectivity : null;
  const connectivity = {
    online: typeof connectivityRaw?.online === 'boolean' ? connectivityRaw.online : null,
    checkedAt: isoOrNull(connectivityRaw?.checkedAt ?? connectivityRaw?.checked_at),
    lastOnlineAt: isoOrNull(connectivityRaw?.lastOnlineAt ?? connectivityRaw?.last_online_at),
  };
  const hostOffline = connectivity.online === false;

  const goalEntries = [];
  const goalById = new Map();
  const stepIndex = new Map();

  for (const rawGoal of readArray(snapshot.goals, 'goals')) {
    if (!isPlain(rawGoal)) fail('missionControl/invalid-snapshot', 'goal records must be objects');
    const id = requireId(rawGoal.id ?? rawGoal.goalId ?? rawGoal.goal_id, 'goal.id');
    const workspaceIdRaw = rawGoal.workspaceId ?? rawGoal.workspace_id ?? rawGoal.workspace?.id;
    if (typeof workspaceIdRaw !== 'string' || !workspaceIdRaw.trim()) {
      fail('missionControl/invalid-snapshot', `goal ${id} is missing workspaceId`);
    }
    const workspaceId = workspaceIdRaw.trim();
    const projectIdRaw = rawGoal.projectId ?? rawGoal.project_id ?? rawGoal.project?.id ?? null;
    const projectId = typeof projectIdRaw === 'string' && projectIdRaw.trim() ? projectIdRaw.trim() : null;
    const workspace = workspaceMap.get(workspaceId)
      ?? { id: workspaceId, name: null, accountId: rawGoal.accountId ?? rawGoal.account_id ?? null };
    if (!gate.allows('workspace', workspace, { workspaceId, workspace, project: null, goal: null })) continue;
    let project = null;
    if (projectId !== null) {
      project = projectMap.get(projectId)
        ?? { id: projectId, workspaceId, name: null, accountId: rawGoal.accountId ?? rawGoal.account_id ?? null };
      if (project.workspaceId !== undefined && project.workspaceId !== null && project.workspaceId !== workspaceId) continue;
      if (!gate.allows('project', project, { workspaceId, projectId, workspace, project, goal: null })) continue;
    }
    const goalCtx = { workspaceId, projectId, workspace, project, goal: rawGoal };
    if (!gate.allows('goal', rawGoal, goalCtx)) continue;

    const state = normalizeGoalState(rawGoal.state ?? rawGoal.status ?? rawGoal.phase);
    if (state === null) continue;
    const title = textOrNull(rawGoal.title ?? rawGoal.goalTitle ?? rawGoal.name) ?? '';
    const priority = normalizePriority(rawGoal.priority);
    const blocker = readBlocker(rawGoal.blocker ?? null, rawGoal.blockerStepId ?? rawGoal.blocker_step_id ?? null);
    const nextAction = readAction(
      rawGoal.nextAction ?? rawGoal.next_action ?? null,
      rawGoal.nextActionStepId ?? rawGoal.next_action_step_id ?? rawGoal.nextStepId ?? rawGoal.next_step_id ?? null,
    );
    const entry = {
      id, workspaceId, projectId, workspace, project, raw: rawGoal,
      title, state, priority,
      ownerId: textOrNull(rawGoal.ownerId ?? rawGoal.ownerUserId ?? rawGoal.owner_id ?? rawGoal.owner_user_id, 200),
      createdAt: isoOrNull(rawGoal.createdAt ?? rawGoal.created_at),
      updatedAt: isoOrNull(rawGoal.updatedAt ?? rawGoal.updated_at),
      lastActivityAt: isoOrNull(rawGoal.lastActivityAt ?? rawGoal.last_activity_at),
      completedAt: isoOrNull(rawGoal.completedAt ?? rawGoal.completed_at),
      deadlineAt: isoOrNull(rawGoal.deadlineAt ?? rawGoal.deadline_at),
      stateReason: textOrNull(rawGoal.stateReason ?? rawGoal.state_reason),
      needsActionFlag: rawGoal.needsAction === true || rawGoal.needs_action === true,
      blockerText: blocker.text, blockerStepId: blocker.stepId ?? null,
      nextActionText: nextAction.text, nextActionStepId: nextAction.stepId ?? null,
      etaRaw: rawGoal.eta ?? rawGoal.etaMeasurement ?? null,
      goalEvidenceIds: readIdList(rawGoal.evidenceIds ?? rawGoal.evidence_ids),
      scopeChangedFlag: rawGoal.scopeChanged === true || rawGoal.scope_changed === true,
      offlineFlag: rawGoal.offline === true || rawGoal.online === false || rawGoal.connectivity === 'offline',
      currentTaskText: textOrNull(rawGoal.currentTask ?? rawGoal.current_task),
      currentTaskId: textOrNull(rawGoal.currentTaskId ?? rawGoal.current_task_id
        ?? rawGoal.currentStepId ?? rawGoal.current_step_id, 200),
      criteria: [], steps: [], runs: [], evidence: [], events: [], decisions: [],
      costs: [], inFlight: [],
    };
    if (goalById.has(id)) fail('missionControl/invalid-snapshot', `duplicate goal id ${id}`);
    goalById.set(id, entry);
    goalEntries.push(entry);

    const rawCriteria = readArray(
      rawGoal.criteria ?? rawGoal.acceptanceCriteria ?? rawGoal.acceptance_criteria,
      `goal ${id} criteria`,
    );
    for (const rawCriterion of rawCriteria) {
      if (!isPlain(rawCriterion)) fail('missionControl/invalid-snapshot', 'criteria records must be objects');
      const criterionId = requireId(rawCriterion.id, 'criterion.id');
      if (!gate.allows('criterion', rawCriterion, goalCtx)) continue;
      const weight = typeof rawCriterion.weight === 'number' ? rawCriterion.weight : Number(rawCriterion.weight);
      if (!Number.isFinite(weight) || weight <= 0) {
        fail('missionControl/invalid-snapshot', `criterion ${criterionId} weight must be a positive number`);
      }
      let status = typeof rawCriterion.status === 'string'
        ? rawCriterion.status.trim().toLowerCase().replace(/[\s-]+/g, '_')
        : 'unverified';
      if (status === 'canceled') status = 'cancelled';
      const scopeState = String(rawCriterion.scopeState ?? rawCriterion.scope_state ?? 'included')
        .trim().toLowerCase();
      const included = !(
        scopeState === 'removed' || scopeState === 'excluded' || rawCriterion.approved === false
        || rawCriterion.inScope === false || CRITERION_EXCLUDED_STATUSES.has(status)
      );
      const text = textOrNull(rawCriterion.text ?? rawCriterion.title ?? rawCriterion.name ?? rawCriterion.summary) ?? '';
      const evidenceId = textOrNull(rawCriterion.evidenceId ?? rawCriterion.evidence_id, 200);
      const evidenceIds = readIdList(rawCriterion.evidenceIds ?? rawCriterion.evidence_ids);
      if (evidenceId && !evidenceIds.includes(evidenceId)) evidenceIds.push(evidenceId);
      const criterionBlocker = readBlocker(rawCriterion.blocker ?? null, null);
      const criterionAction = readAction(rawCriterion.nextAction ?? rawCriterion.next_action ?? null, null);
      const criterion = {
        id: criterionId, text, weight, status, scopeState, included,
        verified: status === 'verified' && included,
        evidenceId, evidenceIds,
        verifiedAt: isoOrNull(rawCriterion.verifiedAt ?? rawCriterion.verified_at),
        updatedAt: isoOrNull(rawCriterion.updatedAt ?? rawCriterion.updated_at),
        reason: textOrNull(rawCriterion.reason ?? rawCriterion.note),
        blocker: criterionBlocker.text,
        nextAction: criterionAction.text,
      };
      entry.criteria.push(criterion);
      stepIndex.set(criterionId, {
        id: criterionId, goalId: id, title: text, kind: 'criterion', status,
        nextAction: criterion.nextAction, blocker: criterion.blocker, reason: criterion.reason,
      });
    }
  }

  function addStep(rawStep, forcedGoalId = null) {
    if (!isPlain(rawStep)) fail('missionControl/invalid-snapshot', 'step records must be objects');
    const stepId = requireId(rawStep.id ?? rawStep.stepId ?? rawStep.step_id, 'step.id');
    const rawGoalId = rawStep.goalId ?? rawStep.goal_id ?? forcedGoalId
      ?? (rawStep.stepId ? stepIndex.get(rawStep.stepId)?.goalId : null) ?? null;
    const entry = rawGoalId ? goalById.get(rawGoalId) : null;
    if (!entry) return;
    if (!recordScopeMatches(rawStep, entry)) return;
    const ctx = {
      workspaceId: entry.workspaceId, projectId: entry.projectId,
      workspace: entry.workspace, project: entry.project, goal: entry.raw,
    };
    if (!gate.allows('step', rawStep, ctx)) return;
    const status = normalizeStepStatus(rawStep.status ?? rawStep.state ?? 'pending');
    const finishedAt = isoOrNull(
      rawStep.finishedAt ?? rawStep.finished_at ?? rawStep.completedAt ?? rawStep.completed_at
      ?? rawStep.endedAt ?? rawStep.ended_at,
    );
    const startedAt = isoOrNull(rawStep.startedAt ?? rawStep.started_at);
    const updatedAt = isoOrNull(rawStep.updatedAt ?? rawStep.updated_at) ?? finishedAt ?? startedAt;
    const title = textOrNull(rawStep.title ?? rawStep.text ?? rawStep.name ?? rawStep.summary) ?? '';
    const blocker = readBlocker(rawStep.blocker ?? null, null);
    const action = readAction(rawStep.nextAction ?? rawStep.next_action ?? null, null);
    const evidenceIds = readIdList(rawStep.evidenceIds ?? rawStep.evidence_ids ?? rawStep.evidenceId ?? rawStep.evidence_id);
    const step = {
      id: stepId, goalId: entry.id,
      criterionId: textOrNull(rawStep.criterionId ?? rawStep.criterion_id, 200),
      title, status, startedAt, finishedAt, updatedAt,
      reason: textOrNull(rawStep.reason ?? rawStep.error ?? rawStep.note),
      blocker: blocker.text,
      blockedOn: textOrNull(rawStep.blockedOn ?? rawStep.blocked_on, 100),
      nextAction: action.text,
      evidenceIds,
    };
    entry.steps.push(step);
    stepIndex.set(stepId, {
      id: stepId, goalId: entry.id, title, kind: 'step', status,
      nextAction: step.nextAction, blocker: step.blocker, reason: step.reason,
      criterionId: step.criterionId,
    });
  }

  for (const rawStep of readArray(snapshot.steps, 'steps')) addStep(rawStep, null);
  for (const entry of goalEntries) {
    for (const rawStep of readArray(entry.raw.steps, `goal ${entry.id} steps`)) addStep(rawStep, entry.id);
  }

  const rawRuns = snapshot.runs !== undefined ? snapshot.runs
    : snapshot.agents !== undefined ? snapshot.agents : [];
  for (const rawRun of readArray(rawRuns, 'runs')) {
    if (!isPlain(rawRun)) fail('missionControl/invalid-snapshot', 'run records must be objects');
    if (rawRun.status === undefined && rawRun.state === undefined) {
      fail('missionControl/invalid-snapshot', 'run.status is required');
    }
    const status = normalizeRunStatus(rawRun.status ?? rawRun.state);
    if (status !== 'running') continue;
    const stepRef = rawRun.stepId ?? rawRun.step_id ?? null;
    const goalId = rawRun.goalId ?? rawRun.goal_id ?? (stepRef ? stepIndex.get(stepRef)?.goalId : null) ?? null;
    const entry = goalId ? goalById.get(goalId) : null;
    if (!entry) continue;
    if (stepRef !== null && stepRef !== undefined && !stepIndex.has(stepRef)) continue;
    if (!recordScopeMatches(rawRun, entry)) continue;
    const ctx = {
      workspaceId: entry.workspaceId, projectId: entry.projectId,
      workspace: entry.workspace, project: entry.project, goal: entry.raw,
    };
    if (!gate.allows('run', rawRun, ctx)) continue;
    const runId = requireId(rawRun.id ?? rawRun.runId ?? rawRun.run_id, 'run.id');
    const agentId = textOrNull(rawRun.agentId ?? rawRun.agent_id ?? rawRun.agent?.id, 200);
    const name = textOrNull(
      rawRun.agentName ?? rawRun.agent_name ?? rawRun.name ?? rawRun.agent?.name ?? rawRun.role,
      200,
    ) ?? agentId ?? runId;
    const currentStepId = textOrNull(
      rawRun.currentStepId ?? rawRun.current_step_id ?? rawRun.currentTaskId ?? rawRun.current_task_id,
      200,
    );
    const stepTitle = currentStepId && stepIndex.has(currentStepId) ? stepIndex.get(currentStepId).title : null;
    const run = {
      id: runId,
      agentId,
      name,
      status: 'running',
      currentTaskId: currentStepId,
      currentTask: textOrNull(rawRun.currentTask ?? rawRun.current_task) ?? stepTitle ?? null,
      startedAt: isoOrNull(rawRun.startedAt ?? rawRun.started_at),
      lastActivityAt: isoOrNull(
        rawRun.lastActivityAt ?? rawRun.last_activity_at ?? rawRun.updatedAt ?? rawRun.updated_at
        ?? rawRun.startedAt ?? rawRun.started_at,
      ),
      offline: rawRun.offline === true || rawRun.online === false || rawRun.connectivity === 'offline',
    };
    entry.runs.push(run);
  }

  const evidenceById = new Map();
  for (const rawEvidence of readArray(snapshot.evidence ?? snapshot.evidenceItems, 'evidence')) {
    if (!isPlain(rawEvidence)) fail('missionControl/invalid-snapshot', 'evidence records must be objects');
    const evidenceId = requireId(rawEvidence.id, 'evidence.id');
    let stepId = textOrNull(rawEvidence.stepId ?? rawEvidence.step_id, 200);
    const criterionId = textOrNull(rawEvidence.criterionId ?? rawEvidence.criterion_id, 200);
    if (stepId === null && criterionId !== null) stepId = null;
    const stepRef = stepId ? stepIndex.get(stepId) : criterionId ? stepIndex.get(criterionId) : null;
    let goalId = rawEvidence.goalId ?? rawEvidence.goal_id ?? stepRef?.goalId ?? null;
    if (!goalId) continue;
    const entry = goalById.get(goalId);
    if (!entry) continue;
    if (stepId !== null && !stepIndex.has(stepId)) continue;
    if (criterionId !== null && !stepIndex.has(criterionId)) continue;
    if (stepId !== null && stepIndex.get(stepId).goalId !== entry.id) continue;
    if (criterionId !== null && stepIndex.get(criterionId).goalId !== entry.id) continue;
    if (!recordScopeMatches(rawEvidence, entry)) continue;
    const ctx = {
      workspaceId: entry.workspaceId, projectId: entry.projectId,
      workspace: entry.workspace, project: entry.project, goal: entry.raw,
    };
    if (!gate.allows('evidence', rawEvidence, ctx)) continue;
    const evidence = {
      id: evidenceId, goalId: entry.id, stepId, criterionId,
      kind: textOrNull(rawEvidence.kind ?? rawEvidence.type, 100) ?? 'evidence',
      title: textOrNull(rawEvidence.title ?? rawEvidence.summary ?? rawEvidence.name ?? rawEvidence.label),
      href: textOrNull(rawEvidence.href ?? rawEvidence.url ?? rawEvidence.link, 2000),
      at: isoOrNull(rawEvidence.at ?? rawEvidence.createdAt ?? rawEvidence.created_at),
      verified: typeof rawEvidence.verified === 'boolean' ? rawEvidence.verified : null,
    };
    entry.evidence.push(evidence);
    if (!evidenceById.has(evidenceId)) evidenceById.set(evidenceId, evidence);
  }

  for (const rawEvent of readArray(snapshot.events, 'events')) {
    if (!isPlain(rawEvent)) fail('missionControl/invalid-snapshot', 'event records must be objects');
    const eventId = requireId(rawEvent.id, 'event.id');
    const at = isoOrNull(rawEvent.at ?? rawEvent.createdAt ?? rawEvent.created_at);
    if (at === null) fail('missionControl/invalid-snapshot', `event ${eventId} at is required`);
    const stepId = textOrNull(
      rawEvent.stepId ?? rawEvent.step_id ?? rawEvent.criterionId ?? rawEvent.criterion_id, 200,
    );
    let goalId = rawEvent.goalId ?? rawEvent.goal_id ?? (stepId ? stepIndex.get(stepId)?.goalId : null) ?? null;
    if (!goalId) continue;
    const entry = goalById.get(goalId);
    if (!entry) continue;
    if (stepId !== null && !stepIndex.has(stepId)) continue;
    if (stepId !== null && stepIndex.get(stepId).goalId !== entry.id) continue;
    if (!recordScopeMatches(rawEvent, entry)) continue;
    const ctx = {
      workspaceId: entry.workspaceId, projectId: entry.projectId,
      workspace: entry.workspace, project: entry.project, goal: entry.raw,
    };
    if (!gate.allows('event', rawEvent, ctx)) continue;
    const kindRaw = textOrNull(rawEvent.kind ?? rawEvent.type, 100) ?? 'event';
    const event = {
      id: eventId, at, kind: kindRaw.trim().toLowerCase().replace(/[\s-]+/g, '_'),
      goalId: entry.id, stepId,
      title: textOrNull(rawEvent.title, 300),
      summary: textOrNull(rawEvent.summary ?? rawEvent.detail ?? rawEvent.message ?? rawEvent.description) ?? '',
    };
    entry.events.push(event);
  }
  for (const entry of goalEntries) {
    entry.events.sort((a, b) => compareTimeAsc(a.at, b.at) || compareIds(a.id, b.id));
    entry.evidence.sort((a, b) => compareTimeAsc(a.at, b.at) || compareIds(a.id, b.id));
    entry.runs.sort((a, b) => {
      const at = a.lastActivityAt ? Date.parse(a.lastActivityAt) : -Infinity;
      const bt = b.lastActivityAt ? Date.parse(b.lastActivityAt) : -Infinity;
      return bt - at || compareIds(a.id, b.id);
    });
  }

  const decisions = [];
  let expiredDecisionCount = 0;
  for (const rawApproval of readArray(snapshot.approvals, 'approvals')) {
    if (!isPlain(rawApproval)) fail('missionControl/invalid-snapshot', 'approval records must be objects');
    const approvalId = requireId(rawApproval.id, 'approval.id');
    const status = String(rawApproval.status ?? 'pending').trim().toLowerCase();
    if (!['pending', 'requested', 'open'].includes(status)) continue;
    const scope = rawApproval.scope ?? null;
    const scopeId = rawApproval.scopeId ?? rawApproval.scope_id ?? null;
    const stepId = textOrNull(
      rawApproval.stepId ?? rawApproval.step_id ?? (scope === 'step' ? scopeId : null), 200,
    );
    let goalId = rawApproval.goalId ?? rawApproval.goal_id ?? (stepId ? stepIndex.get(stepId)?.goalId : null)
      ?? (scope === 'goal' ? scopeId : null) ?? null;
    if (!goalId || !stepId) continue;
    const entry = goalById.get(goalId);
    if (!entry) continue;
    const step = stepIndex.get(stepId);
    if (!step || step.goalId !== entry.id) continue;
    if (!recordScopeMatches(rawApproval, entry)) continue;
    const ctx = {
      workspaceId: entry.workspaceId, projectId: entry.projectId,
      workspace: entry.workspace, project: entry.project, goal: entry.raw,
    };
    if (!gate.allows('approval', rawApproval, ctx)) continue;
    const decisionOwnerId = rawApproval.decisionOwnerId ?? rawApproval.decision_owner_id ?? null;
    if (decisionOwnerId !== null && decisionOwnerId !== undefined && decisionOwnerId !== viewer.id) continue;
    const expiresAt = isoOrNull(rawApproval.expiresAt ?? rawApproval.expires_at);
    if (expiresAt !== null && Date.parse(expiresAt) <= nowMs) {
      expiredDecisionCount += 1;
      continue;
    }
    let urgency = normalizeUrgency(rawApproval.urgency ?? rawApproval.priority);
    let urgencySource = 'explicit';
    if (urgency === null) {
      urgencySource = expiresAt === null ? 'default' : 'expiry';
      if (expiresAt === null) urgency = 'normal';
      else {
        const remaining = Date.parse(expiresAt) - nowMs;
        urgency = remaining <= MISSION_CONTROL_DEFAULTS.urgencyCriticalWithinMs ? 'critical'
          : remaining <= MISSION_CONTROL_DEFAULTS.urgencyHighWithinMs ? 'high'
            : remaining <= MISSION_CONTROL_DEFAULTS.urgencyNormalWithinMs ? 'normal' : 'low';
      }
    }
    const costMinorRaw = rawApproval.costMinor ?? rawApproval.cost_minor ?? rawApproval.amountMinor ?? null;
    const costCurrencyRaw = rawApproval.currency ?? rawApproval.costCurrency ?? null;
    let cost = null;
    if (Number.isInteger(costMinorRaw) && costMinorRaw >= 0 && typeof costCurrencyRaw === 'string') {
      cost = { currency: costCurrencyRaw.trim().toUpperCase(), amountMinor: costMinorRaw };
    }
    const decision = {
      id: approvalId,
      urgency,
      urgencySource,
      title: textOrNull(
        rawApproval.title ?? rawApproval.summary ?? rawApproval.operation ?? rawApproval.label,
        500,
      ) ?? 'Owner decision required',
      operation: textOrNull(rawApproval.operation ?? rawApproval.action, 500),
      detail: textOrNull(rawApproval.detail ?? rawApproval.description, 4000),
      requestedBy: textOrNull(rawApproval.requestedBy ?? rawApproval.requested_by, 200),
      createdAt: isoOrNull(rawApproval.createdAt ?? rawApproval.created_at),
      expiresAt,
      goalId: entry.id,
      goalTitle: entry.title,
      stepId,
      stepTitle: step.title,
      stepHref: missionControlStepLink(entry.id, stepId),
      links: {
        goal: missionControlGoalLink(entry.id),
        step: missionControlStepLink(entry.id, stepId),
      },
      cost,
    };
    entry.decisions.push(decision);
    decisions.push(decision);
  }

  const inFlight = [];
  for (const rawAction of readArray(snapshot.inFlightActions, 'inFlightActions')) {
    if (!isPlain(rawAction)) fail('missionControl/invalid-snapshot', 'in-flight action records must be objects');
    const actionId = requireId(rawAction.id, 'inFlightAction.id');
    if (rawAction.status === undefined && rawAction.state === undefined) {
      fail('missionControl/invalid-snapshot', `inFlightAction ${actionId} status is required`);
    }
    const status = String(rawAction.status ?? rawAction.state).trim().toLowerCase();
    if (!IN_FLIGHT_ACTION_STATUSES.includes(status)) continue;
    const stepId = textOrNull(rawAction.stepId ?? rawAction.step_id, 200);
    const goalId = rawAction.goalId ?? rawAction.goal_id ?? (stepId ? stepIndex.get(stepId)?.goalId : null) ?? null;
    const entry = goalId ? goalById.get(goalId) : null;
    if (!entry) continue;
    if (stepId !== null && !stepIndex.has(stepId)) continue;
    if (stepId !== null && stepIndex.get(stepId).goalId !== entry.id) continue;
    if (!recordScopeMatches(rawAction, entry)) continue;
    const ctx = {
      workspaceId: entry.workspaceId, projectId: entry.projectId,
      workspace: entry.workspace, project: entry.project, goal: entry.raw,
    };
    if (!gate.allows('inFlightAction', rawAction, ctx)) continue;
    const action = {
      id: actionId,
      goalId: entry.id,
      stepId,
      title: textOrNull(rawAction.title ?? rawAction.summary ?? rawAction.operation ?? rawAction.name, 500)
        ?? (stepId ? stepIndex.get(stepId).title : null) ?? null,
      status,
      operationId: textOrNull(rawAction.operationId ?? rawAction.operation_id, 200),
      submittedAt: isoOrNull(rawAction.submittedAt ?? rawAction.submitted_at ?? rawAction.createdAt ?? rawAction.created_at),
      lastCheckedAt: isoOrNull(rawAction.lastCheckedAt ?? rawAction.last_checked_at ?? rawAction.updatedAt ?? rawAction.updated_at),
      reconciliationRequired: RECONCILIATION_REQUIRED_STATUSES.has(status),
      link: stepId ? missionControlStepLink(entry.id, stepId) : missionControlGoalLink(entry.id),
    };
    entry.inFlight.push(action);
    inFlight.push(action);
  }

  const costs = [];
  for (const rawCost of readArray(snapshot.costs ?? snapshot.costRecords ?? snapshot.cost_records, 'costs')) {
    if (!isPlain(rawCost)) fail('missionControl/invalid-snapshot', 'cost records must be objects');
    const costId = requireId(rawCost.id, 'cost.id');
    const kind = normalizeCostKind(rawCost.kind);
    const stepId = textOrNull(rawCost.stepId ?? rawCost.step_id, 200);
    const goalId = rawCost.goalId ?? rawCost.goal_id ?? (stepId ? stepIndex.get(stepId)?.goalId : null) ?? null;
    const entry = goalId ? goalById.get(goalId) : null;
    if (!entry) continue;
    if (stepId !== null && !stepIndex.has(stepId)) continue;
    if (stepId !== null && stepIndex.get(stepId).goalId !== entry.id) continue;
    if (!recordScopeMatches(rawCost, entry)) continue;
    const ctx = {
      workspaceId: entry.workspaceId, projectId: entry.projectId,
      workspace: entry.workspace, project: entry.project, goal: entry.raw,
    };
    if (!gate.allows('cost', rawCost, ctx)) continue;
    const currencyRaw = rawCost.currency ?? rawCost.currencyCode ?? rawCost.currency_code ?? null;
    if (typeof currencyRaw !== 'string' || !currencyRaw.trim()) {
      fail('missionControl/invalid-snapshot', `cost ${costId} currency is required`);
    }
    const currency = currencyRaw.trim().toUpperCase();
    const at = isoOrNull(rawCost.at ?? rawCost.createdAt ?? rawCost.created_at);
    if (at === null) fail('missionControl/invalid-snapshot', `cost ${costId} at is required`);
    let amountMinor = null;
    if (kind !== 'unknown') {
      const rawAmount = rawCost.amountMinor ?? rawCost.amount_minor
        ?? rawCost.amountCents ?? rawCost.amount_cents;
      if (!Number.isInteger(rawAmount) || rawAmount < 0) {
        fail('missionControl/invalid-snapshot', `cost ${costId} amountMinor must be a non-negative integer`);
      }
      amountMinor = rawAmount;
    }
    const cost = {
      id: costId, goalId: entry.id, stepId, kind, amountMinor, currency, at,
      category: textOrNull(rawCost.category, 100),
      source: textOrNull(rawCost.source, 300),
    };
    entry.costs.push(cost);
    costs.push(cost);
  }

  const context = {
    nowMs, nowIso, timezone, viewer, gate, staleAfterMs, etaMaxAgeMs,
    connectivity, hostOffline, goalEntries, goalById, stepIndex, evidenceById,
    decisions, expiredDecisionCount, inFlight, costs, rows: [],
  };

  for (const entry of goalEntries) {
    entry.progress = computeProgress(entry.criteria, entry.scopeChangedFlag);
    entry.spend = spendFromRecords(entry.costs);
    entry.current = pickCurrentTask(entry, stepIndex);
    entry.row = makeRow(entry, context);
    context.rows.push(entry.row);
  }
  return context;
}

function pickCurrentTask(entry, stepIndex) {
  if (entry.currentTaskText) {
    return { currentTask: entry.currentTaskText, currentTaskId: entry.currentTaskId ?? null };
  }
  if (entry.currentTaskId) {
    const step = stepIndex.get(entry.currentTaskId);
    if (step) return { currentTask: step.title || null, currentTaskId: entry.currentTaskId };
  }
  for (const run of entry.runs) {
    if (run.currentTaskId && stepIndex.has(run.currentTaskId)) {
      return {
        currentTask: run.currentTask ?? stepIndex.get(run.currentTaskId).title ?? null,
        currentTaskId: run.currentTaskId,
      };
    }
    if (run.currentTask) return { currentTask: run.currentTask, currentTaskId: run.currentTaskId ?? null };
  }
  for (const step of entry.steps) {
    if (step.status === 'running') return { currentTask: step.title, currentTaskId: step.id };
  }
  for (const criterion of entry.criteria) {
    if (criterion.included && criterion.status === 'in_progress') {
      return { currentTask: criterion.text, currentTaskId: criterion.id };
    }
  }
  return { currentTask: null, currentTaskId: null };
}

function makeRow(entry, context) {
  const { nowMs, staleAfterMs, etaMaxAgeMs, hostOffline } = context;
  const progress = entry.progress;
  let blocker = entry.blockerText ?? null;
  let blockerStepId = entry.blockerStepId ?? null;
  if (!blocker) {
    const blockedStep = entry.steps.find((step) => step.status === 'blocked');
    if (blockedStep) {
      blocker = blockedStep.blocker ?? blockedStep.reason ?? null;
      blockerStepId = blockedStep.id;
    }
  }
  if (!blocker) {
    const blockedCriterion = entry.criteria.find((criterion) => criterion.included && criterion.status === 'blocked');
    if (blockedCriterion) {
      blocker = blockedCriterion.blocker ?? blockedCriterion.reason ?? null;
      blockerStepId = blockedCriterion.id;
    }
  }
  if (!blocker && (entry.state === 'blocked' || entry.state === 'needs_action') && entry.stateReason) {
    blocker = entry.stateReason;
  }

  let nextAction = entry.nextActionText ?? null;
  let nextActionStepId = entry.nextActionStepId ?? null;
  if (!nextAction && entry.current?.currentTaskId) {
    const currentStep = context.stepIndex.get(entry.current.currentTaskId);
    if (currentStep?.nextAction) {
      nextAction = currentStep.nextAction;
      nextActionStepId = currentStep.id;
    }
  }
  if (!nextAction) {
    const openStep = entry.steps.find(
      (step) => !SUCCESSFUL_STEP_STATUSES.has(step.status)
        && !['failed', 'skipped', 'cancelled', 'waived'].includes(step.status)
        && step.nextAction,
    );
    if (openStep) {
      nextAction = openStep.nextAction;
      nextActionStepId = openStep.id;
    }
  }
  if (!nextAction) {
    const openCriterion = entry.criteria.find(
      (criterion) => criterion.included && !criterion.verified && criterion.nextAction,
    );
    if (openCriterion) {
      nextAction = openCriterion.nextAction;
      nextActionStepId = openCriterion.id;
    }
  }
  if (!nextAction && entry.decisions.length > 0) {
    const decision = [...entry.decisions].sort(
      (a, b) => compareTimeAsc(a.expiresAt, b.expiresAt) || compareIds(a.id, b.id),
    )[0];
    nextAction = `Owner decision: ${decision.title}`;
    nextActionStepId = decision.stepId;
  }

  const lastActivityAt = latestIso([
    entry.createdAt, entry.updatedAt, entry.lastActivityAt, entry.completedAt,
    ...entry.criteria.flatMap((criterion) => [criterion.verifiedAt, criterion.updatedAt]),
    ...entry.steps.flatMap((step) => [step.startedAt, step.finishedAt, step.updatedAt]),
    ...entry.runs.flatMap((run) => [run.startedAt, run.lastActivityAt]),
    ...entry.events.map((event) => event.at),
    ...entry.evidence.map((evidence) => evidence.at),
    ...entry.decisions.map((decision) => decision.createdAt),
    ...entry.costs.map((cost) => cost.at),
    ...entry.inFlight.flatMap((action) => [action.submittedAt, action.lastCheckedAt]),
  ]);
  const lastActivityMs = lastActivityAt === null ? null : Date.parse(lastActivityAt);
  const dataAgeMs = lastActivityMs === null ? null : Math.max(0, nowMs - lastActivityMs);
  const stale = lastActivityMs === null || nowMs - lastActivityMs > staleAfterMs;
  const staleReason = lastActivityAt === null ? 'no_activity_recorded'
    : stale ? 'activity_older_than_threshold' : null;

  const offlineSource = hostOffline ? 'host' : entry.offlineFlag ? 'goal' : null;
  const offline = offlineSource !== null;

  const needsActionReasons = [];
  if (entry.state === 'needs_action') needsActionReasons.push('state');
  if (entry.needsActionFlag) needsActionReasons.push('flag');
  if (entry.decisions.length > 0) needsActionReasons.push('owner_decision');
  if (entry.steps.some((step) => step.status === 'blocked' && step.blockedOn === 'owner')) {
    needsActionReasons.push('blocked_on_owner');
  }

  let eta = null;
  let etaReason = null;
  if (TERMINAL_GOAL_STATES.has(entry.state)) {
    etaReason = 'goal_terminal';
  } else {
    const normalized = normalizedEta(entry.etaRaw, nowMs, etaMaxAgeMs);
    eta = normalized.eta;
    etaReason = normalized.reason;
  }

  return {
    id: entry.id,
    kind: 'goal',
    workspaceId: entry.workspaceId,
    workspaceName: textOrNull(entry.workspace?.name, 300),
    projectId: entry.projectId,
    projectName: textOrNull(entry.project?.name, 300),
    goalId: entry.id,
    goalTitle: entry.title,
    goal: {
      id: entry.id,
      title: entry.title,
      state: entry.state,
      stateLabel: MISSION_CONTROL_STATE_LABELS[entry.state],
      priority: entry.priority,
      ownerId: entry.ownerId,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      deadlineAt: entry.deadlineAt,
      completedAt: entry.completedAt,
    },
    state: entry.state,
    status: entry.state,
    stateLabel: MISSION_CONTROL_STATE_LABELS[entry.state],
    priority: entry.priority,
    runningAgents: entry.runs.map((run) => ({ ...run })),
    runningAgentCount: entry.runs.length,
    verifiedPercent: progress.percent,
    progress,
    criteria: entry.criteria.map((criterion) => ({ ...criterion, evidenceIds: [...criterion.evidenceIds] })),
    steps: entry.steps.map((step) => ({ ...step, evidenceIds: [...step.evidenceIds] })),
    currentTask: entry.current.currentTask,
    currentTaskId: entry.current.currentTaskId,
    lastActivityAt,
    spend: entry.spend,
    blocker,
    blockerStepId,
    nextAction,
    nextActionStepId,
    eta,
    etaReason,
    needsAction: needsActionReasons.length > 0,
    needsActionReasons,
    pendingDecisionCount: entry.decisions.length,
    offline,
    offlineSource,
    stale,
    staleReason,
    dataAgeMs,
    timeline: entry.events.map((event) => ({ ...event })),
    evidence: entry.evidence.map((evidence) => ({ ...evidence })),
    link: missionControlGoalLink(entry.id),
  };
}

// ---------------------------------------------------------------------------
// Filters and summary
// ---------------------------------------------------------------------------

function mergeOptionList(current, next) {
  if (next === null) return current;
  return [...new Set([...(current ?? []), ...next])].sort();
}

function filterList(value, name) {
  if (value === undefined || value === null) return null;
  const values = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of values) {
    if (typeof item !== 'string' || !item.trim()) {
      fail('missionControl/invalid-filter', `${name} must be a non-empty string or array of strings`);
    }
    if (!out.includes(item.trim())) out.push(item.trim());
  }
  return out;
}

function sortPriorityFilter(values) {
  if (values === null) return null;
  return [...new Set(values.map((value) => normalizePriority(value)))].sort(
    (a, b) => PRIORITY_RANK[a] - PRIORITY_RANK[b],
  );
}

function normalizeFilters(filters) {
  if (filters === undefined || filters === null) filters = {};
  if (!isPlain(filters)) fail('missionControl/invalid-filter', 'filters must be an object');
  const allowed = new Set([
    'workspaceId', 'workspaceIds', 'workspace', 'workspaces',
    'projectId', 'projectIds', 'project', 'projects',
    'agent', 'agentId', 'agentIds', 'agents',
    'state', 'states', 'priority', 'priorities',
    'needsAction', 'needs_action', 'needsMyAction',
    'from', 'since', 'to', 'until', 'time',
  ]);
  for (const key of Object.keys(filters)) {
    if (!allowed.has(key)) fail('missionControl/invalid-filter', `unknown filter ${key}`);
  }
  let workspaceIds = null;
  for (const key of ['workspaceId', 'workspaceIds', 'workspace', 'workspaces']) {
    workspaceIds = mergeOptionList(workspaceIds, filterList(filters[key], key));
  }
  let projectIds = null;
  for (const key of ['projectId', 'projectIds', 'project', 'projects']) {
    projectIds = mergeOptionList(projectIds, filterList(filters[key], key));
  }
  let agentIds = null;
  for (const key of ['agent', 'agentId', 'agentIds', 'agents']) {
    const list = filterList(filters[key], key);
    if (list !== null && agentIds === null) agentIds = [];
    if (list !== null) {
      for (const value of list) {
        const lower = value.toLowerCase();
        if (!agentIds.includes(lower)) agentIds.push(lower);
      }
    }
  }
  if (agentIds !== null) agentIds.sort();
  let states = null;
  for (const key of ['state', 'states']) {
    const list = filterList(filters[key], key);
    if (list === null) continue;
    const normalized = [];
    for (const value of list) {
      const state = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
      const canonical = GOAL_STATE_ALIASES[state] ?? state;
      if (!MISSION_CONTROL_STATES.includes(canonical)) {
        fail('missionControl/invalid-filter', `unknown state filter ${value}`);
      }
      normalized.push(canonical);
    }
    states = states === null ? normalized : [...new Set([...states, ...normalized])].sort();
  }
  if (states !== null) states.sort();
  let priorities = null;
  for (const key of ['priority', 'priorities']) {
    const list = filterList(filters[key], key);
    if (list !== null) priorities = priorities === null ? sortPriorityFilter(list) : sortPriorityFilter([...priorities, ...list]);
  }
  let needsAction = null;
  for (const key of ['needsAction', 'needs_action', 'needsMyAction']) {
    if (filters[key] === undefined) continue;
    if (typeof filters[key] !== 'boolean') {
      fail('missionControl/invalid-filter', `${key} must be a boolean`);
    }
    needsAction = filters[key];
  }
  const timeFilter = filters.time ?? null;
  if (timeFilter !== null && !isPlain(timeFilter)) {
    fail('missionControl/invalid-filter', 'filters.time must be an object');
  }
  const fromRaw = filters.from ?? filters.since ?? timeFilter?.from ?? null;
  const toRaw = filters.to ?? filters.until ?? timeFilter?.to ?? null;
  const fromMs = fromRaw === null ? null : parseTimeMs(fromRaw, 'missionControl/invalid-filter', 'filters.from');
  const toMs = toRaw === null ? null : parseTimeMs(toRaw, 'missionControl/invalid-filter', 'filters.to');
  if (fromMs !== null && toMs !== null && fromMs > toMs) {
    fail('missionControl/invalid-filter', 'filters.from must not be after filters.to');
  }
  return {
    workspaceIds,
    projectIds,
    agentIds,
    states,
    priorities,
    needsAction,
    from: fromMs === null ? null : new Date(fromMs).toISOString(),
    to: toMs === null ? null : new Date(toMs).toISOString(),
  };
}

function rowMatchesFilters(row, filters) {
  if (filters.workspaceIds !== null && !filters.workspaceIds.includes(row.workspaceId)) return false;
  if (filters.projectIds !== null && (row.projectId === null || !filters.projectIds.includes(row.projectId))) return false;
  if (filters.agentIds !== null) {
    const values = new Set();
    for (const agent of row.runningAgents) {
      for (const value of [agent.id, agent.agentId, agent.name]) {
        if (typeof value === 'string' && value) values.add(value.toLowerCase());
      }
    }
    if (!filters.agentIds.some((candidate) => values.has(candidate))) return false;
  }
  if (filters.states !== null && !filters.states.includes(row.state)) return false;
  if (filters.priorities !== null && !filters.priorities.includes(row.priority)) return false;
  if (filters.needsAction !== null && row.needsAction !== filters.needsAction) return false;
  if (filters.from !== null || filters.to !== null) {
    if (row.lastActivityAt === null) return false;
    const time = Date.parse(row.lastActivityAt);
    if (filters.from !== null && time < Date.parse(filters.from)) return false;
    if (filters.to !== null && time > Date.parse(filters.to)) return false;
  }
  return true;
}

function compareRows(a, b) {
  const needsActionA = a.needsAction ? 0 : 1;
  const needsActionB = b.needsAction ? 0 : 1;
  if (needsActionA !== needsActionB) return needsActionA - needsActionB;
  const priorityDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (priorityDiff !== 0) return priorityDiff;
  const at = a.lastActivityAt ? Date.parse(a.lastActivityAt) : -Infinity;
  const bt = b.lastActivityAt ? Date.parse(b.lastActivityAt) : -Infinity;
  if (at !== bt) return bt - at;
  return compareIds(a.id, b.id);
}

function summarizeRows(rows) {
  const byState = Object.fromEntries(MISSION_CONTROL_STATES.map((state) => [state, 0]));
  const byPriority = Object.fromEntries(MISSION_CONTROL_PRIORITIES.map((priority) => [priority, 0]));
  const summary = {
    rowCount: rows.length,
    byState, byPriority,
    runningAgentCount: 0,
    rowsNeedingAction: 0,
    pendingOwnerDecisions: 0,
    staleRows: 0,
    offlineRows: 0,
    measuringRows: 0,
    unmeasuredRows: 0,
    completedGoals: 0,
    fullyVerifiedGoals: 0,
    criteriaTotal: 0,
    criteriaVerified: 0,
    inScopeCriteria: 0,
    excludedCriteria: 0,
    failedCriteria: 0,
    skippedCriteria: 0,
    verifiedWeight: 0,
    totalWeight: 0,
    verifiedPercent: null,
    spend: emptySpend(),
    lastActivityAt: null,
  };
  let lastActivityAt = null;
  for (const row of rows) {
    byState[row.state] += 1;
    byPriority[row.priority] += 1;
    summary.runningAgentCount += row.runningAgentCount;
    if (row.needsAction) summary.rowsNeedingAction += 1;
    summary.pendingOwnerDecisions += row.pendingDecisionCount;
    if (row.stale) summary.staleRows += 1;
    if (row.offline) summary.offlineRows += 1;
    if (row.progress.measuring) {
      summary.measuringRows += 1;
      summary.criteriaTotal += row.progress.criteriaTotal;
      summary.criteriaVerified += row.progress.verifiedCriteria;
      summary.inScopeCriteria += row.progress.inScopeCriteria;
      summary.excludedCriteria += row.progress.excludedCriteria;
      summary.failedCriteria += row.progress.failedCriteria;
      summary.skippedCriteria += row.progress.skippedCriteria;
      summary.verifiedWeight += row.progress.verifiedWeight;
      summary.totalWeight += row.progress.totalWeight;
    } else {
      summary.unmeasuredRows += 1;
      summary.criteriaTotal += row.progress.criteriaTotal;
      summary.excludedCriteria += row.progress.excludedCriteria;
      summary.inScopeCriteria += row.progress.inScopeCriteria;
      summary.failedCriteria += row.progress.failedCriteria;
      summary.skippedCriteria += row.progress.skippedCriteria;
    }
    if (row.state === 'completed') summary.completedGoals += 1;
    if (row.progress.measuring && row.progress.percent === 100) summary.fullyVerifiedGoals += 1;
    lastActivityAt = latestIso([lastActivityAt, row.lastActivityAt]);
  }
  summary.verifiedPercent = summary.totalWeight > 0
    ? Math.round((summary.verifiedWeight / summary.totalWeight) * 10000) / 100
    : null;
  summary.spend = mergeSpend(rows.map((row) => row.spend));
  summary.lastActivityAt = lastActivityAt;
  return summary;
}

/**
 * Build the Mission Control view for an authorized viewer.
 *
 * `options`:
 *   now            Date | epoch ms | ISO string (default Date.now())
 *   timezone       IANA zone (default UTC)
 *   viewer         { id, accountId?, workspaceIds?, projectIds? }
 *   authorize      optional sync (request) => exactly true (fail-closed)
 *   filters        { workspaceId(s)|workspaces, projectId(s)|projects, agent|agentId(s),
 *                    state(s), priority|priorities, needsAction|needs_action|needsMyAction,
 *                    from|since, to|until, time:{from,to} }
 *   staleAfterMs, etaMaxAgeMs
 */
export function buildMissionControl(snapshot, options = {}) {
  const context = prepare(snapshot, options);
  const filters = normalizeFilters(options.filters ?? {});
  const rows = context.rows.filter((row) => rowMatchesFilters(row, filters)).sort(compareRows);
  const summary = summarizeRows(rows);
  const id = stableId('mc', {
    viewerId: context.viewer.id,
    generatedAt: context.nowIso,
    filters,
    rowIds: rows.map((row) => row.id),
  });
  return finalize({
    schema: MISSION_CONTROL_SCHEMA,
    id,
    generatedAt: context.nowIso,
    timezone: context.timezone,
    viewerId: context.viewer.id,
    filters,
    connectivity: context.connectivity,
    rows,
    summary,
  });
}

// ---------------------------------------------------------------------------
// Morning report
// ---------------------------------------------------------------------------

function groupOwnerDecisions(decisions, expiredCount = 0) {
  const byUrgency = { critical: [], high: [], normal: [], low: [] };
  for (const decision of decisions) {
    if (byUrgency[decision.urgency]) byUrgency[decision.urgency].push(decision);
  }
  const counts = {};
  for (const urgency of DECISION_URGENCIES) {
    byUrgency[urgency].sort(
      (a, b) => compareTimeAsc(a.expiresAt, b.expiresAt) || compareIds(a.id, b.id),
    );
    counts[urgency] = byUrgency[urgency].length;
  }
  return { total: decisions.length, expiredCount, counts, byUrgency };
}

function witnessEvidence(entry, item, type, evidenceById) {
  const found = new Map();
  const wantedIds = new Set(item.evidenceIds ?? []);
  if (type === 'criterion' && item.evidenceId) wantedIds.add(item.evidenceId);
  for (const evidence of entry.evidence) {
    let linked = wantedIds.has(evidence.id);
    if (!linked && type === 'step') linked = evidence.stepId === item.id || (item.criterionId && evidence.criterionId === item.criterionId);
    if (!linked && type === 'criterion') linked = evidence.criterionId === item.id || evidence.stepId === item.id;
    if (!linked) continue;
    const authoritative = evidenceById.get(evidence.id) ?? evidence;
    found.set(authoritative.id, authoritative);
  }
  return [...found.values()].sort((a, b) => compareTimeAsc(a.at, b.at) || compareIds(a.id, b.id));
}

function witnessGoalEvidence(entry, evidenceById) {
  const wanted = new Set(entry.goalEvidenceIds);
  const found = new Map();
  for (const evidence of entry.evidence) {
    const linked = wanted.has(evidence.id)
      || (evidence.stepId === null && evidence.criterionId === null);
    if (!linked) continue;
    const authoritative = evidenceById.get(evidence.id) ?? evidence;
    found.set(authoritative.id, authoritative);
  }
  return [...found.values()].sort((a, b) => compareTimeAsc(a.at, b.at) || compareIds(a.id, b.id));
}

/**
 * Build the morning report from authorized records in `[since, until]`.
 * All eight sections are always present (empty arrays when nothing was
 * recorded) plus counts, full-scope summary and the pending decision groups.
 */
export function buildMorningReport(snapshot, options = {}) {
  const context = prepare(snapshot, options);
  const windowMs = readDuration(options.windowMs, 'windowMs', MISSION_CONTROL_DEFAULTS.reportWindowMs);
  const windowObj = options.window ?? null;
  if (windowObj !== null && !isPlain(windowObj)) {
    fail('missionControl/invalid-input', 'window must be an object');
  }
  const sinceRaw = options.since ?? windowObj?.since;
  const untilRaw = options.until ?? windowObj?.until;
  const untilMs = untilRaw === undefined || untilRaw === null
    ? context.nowMs : parseTimeMs(untilRaw, 'missionControl/invalid-input', 'until');
  const sinceMs = sinceRaw === undefined || sinceRaw === null
    ? untilMs - windowMs : parseTimeMs(sinceRaw, 'missionControl/invalid-input', 'since');
  if (sinceMs > untilMs) fail('missionControl/invalid-input', 'since must not be after until');
  const since = new Date(sinceMs).toISOString();
  const until = new Date(untilMs).toISOString();

  const finished = [];
  const failed = [];
  const skipped = [];
  const changed = [];
  const evidenceOut = new Map();
  const inWindow = (value) => {
    if (value === null) return false;
    const ms = Date.parse(value);
    return Number.isFinite(ms) && ms >= sinceMs && ms <= untilMs;
  };
  const rememberEvidence = (evidence) => {
    for (const item of evidence) {
      if (!evidenceOut.has(item.id)) evidenceOut.set(item.id, item);
    }
  };

  for (const entry of context.goalEntries) {
    if (entry.state === 'completed' && inWindow(entry.completedAt)) {
      const proof = witnessGoalEvidence(entry, context.evidenceById);
      rememberEvidence(proof);
      finished.push({
        id: `finished:goal:${entry.id}`,
        type: 'goal',
        goalId: entry.id,
        stepId: null,
        title: entry.title,
        at: entry.completedAt,
        status: 'completed',
        verified: true,
        evidenceIds: proof.map((evidence) => evidence.id),
        evidenceStatus: proof.length > 0 ? 'recorded' : 'not_recorded',
        reason: entry.stateReason,
        link: missionControlGoalLink(entry.id),
      });
    }
    if (entry.state === 'failed' && inWindow(entry.updatedAt)) {
      failed.push({
        id: `failed:goal:${entry.id}`,
        type: 'goal',
        goalId: entry.id,
        stepId: null,
        title: entry.title,
        at: entry.updatedAt,
        status: 'failed',
        reason: entry.stateReason,
        link: missionControlGoalLink(entry.id),
      });
    }

    let workItems;
    if (entry.steps.length > 0) {
      workItems = entry.steps.map((step) => ({
        type: 'step', id: step.id, title: step.title, status: step.status,
        at: step.finishedAt ?? step.updatedAt, reason: step.reason,
        evidenceIds: step.evidenceIds, criterionId: step.criterionId,
      }));
    } else {
      workItems = entry.criteria.filter((criterion) => criterion.included).map((criterion) => ({
        type: 'criterion', id: criterion.id, title: criterion.text,
        status: criterion.status, at: criterion.verifiedAt ?? criterion.updatedAt,
        reason: criterion.reason, evidenceIds: criterion.evidenceIds, evidenceId: criterion.evidenceId,
      }));
    }
    for (const item of workItems) {
      if (!inWindow(item.at)) continue;
      const link = missionControlStepLink(entry.id, item.id);
      if (SUCCESSFUL_STEP_STATUSES.has(item.status)) {
        const proof = witnessEvidence(entry, item, item.type, context.evidenceById);
        rememberEvidence(proof);
        finished.push({
          id: `finished:${item.type}:${item.id}`,
          type: item.type,
          goalId: entry.id,
          stepId: item.id,
          title: item.title,
          at: item.at,
          status: item.status,
          verified: true,
          evidenceIds: proof.map((evidence) => evidence.id),
          evidenceStatus: proof.length > 0 ? 'recorded' : 'not_recorded',
          reason: item.reason,
          link,
        });
      } else if (item.status === 'failed') {
        failed.push({
          id: `failed:${item.type}:${item.id}`,
          type: item.type,
          goalId: entry.id,
          stepId: item.id,
          title: item.title,
          at: item.at,
          status: 'failed',
          reason: item.reason,
          link,
        });
      } else if (item.status === 'skipped') {
        skipped.push({
          id: `skipped:${item.type}:${item.id}`,
          type: item.type,
          goalId: entry.id,
          stepId: item.id,
          title: item.title,
          at: item.at,
          status: 'skipped',
          reason: item.reason,
          link,
        });
      }
    }

    for (const event of entry.events) {
      if (!inWindow(event.at)) continue;
      if (!CHANGED_EVENT_KIND_SET.has(event.kind)) continue;
      const step = event.stepId ? context.stepIndex.get(event.stepId) : null;
      changed.push({
        id: event.id,
        at: event.at,
        kind: event.kind,
        goalId: entry.id,
        stepId: event.stepId,
        title: step?.title ?? event.title ?? null,
        summary: event.summary,
        link: event.stepId
          ? missionControlStepLink(entry.id, event.stepId)
          : missionControlGoalLink(entry.id),
      });
    }
  }

  finished.sort((a, b) => compareTimeAsc(a.at, b.at) || compareIds(a.id, b.id));
  failed.sort((a, b) => compareTimeAsc(a.at, b.at) || compareIds(a.id, b.id));
  skipped.sort((a, b) => compareTimeAsc(a.at, b.at) || compareIds(a.id, b.id));
  changed.sort((a, b) => compareTimeAsc(a.at, b.at) || compareIds(a.id, b.id));
  const evidence = [...evidenceOut.values()].sort(
    (a, b) => compareTimeAsc(a.at, b.at) || compareIds(a.id, b.id),
  );

  const windowCosts = context.costs.filter((cost) => {
    const ms = Date.parse(cost.at);
    return ms >= sinceMs && ms <= untilMs;
  });
  const cost = spendFromRecords(windowCosts);

  const inFlight = context.inFlight.filter((action) => {
    if (action.submittedAt === null) return true;
    return Date.parse(action.submittedAt) <= untilMs;
  }).map((action) => ({ ...action })).sort(
    (a, b) => compareTimeAsc(a.submittedAt, b.submittedAt) || compareIds(a.id, b.id),
  );

  const ownerDecisions = groupOwnerDecisions(
    context.decisions.map((decision) => ({ ...decision, links: { ...decision.links } })),
    context.expiredDecisionCount,
  );
  const summary = summarizeRows(context.rows);
  const counts = {
    finished: finished.length,
    evidence: evidence.length,
    changed: changed.length,
    failed: failed.length,
    skipped: skipped.length,
    costRecords: cost.recordCount,
    inFlight: inFlight.length,
    ownerDecisions: ownerDecisions.total,
  };
  const id = stableId('mcr', {
    viewerId: context.viewer.id,
    generatedAt: context.nowIso,
    since,
    until,
    finished: finished.map((item) => item.id),
    failed: failed.map((item) => item.id),
    skipped: skipped.map((item) => item.id),
    decisions: ownerDecisions.byUrgency.critical.concat(
      ownerDecisions.byUrgency.high, ownerDecisions.byUrgency.normal, ownerDecisions.byUrgency.low,
    ).map((item) => `${item.id}@${item.stepId}`),
  });
  return finalize({
    schema: MORNING_REPORT_SCHEMA,
    id,
    generatedAt: context.nowIso,
    timezone: context.timezone,
    viewerId: context.viewer.id,
    window: { since, until },
    counts,
    finished,
    evidence,
    changed,
    failed,
    skipped,
    cost,
    inFlight,
    ownerDecisions,
    summary,
  });
}

// ---------------------------------------------------------------------------
// Notification planning: dedupe, quiet hours, daily digest, lock-screen privacy
// ---------------------------------------------------------------------------

function normalizeNotificationState(state) {
  if (state === undefined || state === null) return [];
  if (!isPlain(state) || !Array.isArray(state.seen)) {
    fail('missionControl/invalid-state', 'notification state must have a seen array');
  }
  const out = [];
  for (const item of state.seen) {
    if (!isPlain(item)) fail('missionControl/invalid-state', 'notification state entries must be objects');
    if (typeof item.eventId !== 'string' || !item.eventId) {
      fail('missionControl/invalid-state', 'notification state entry eventId is required');
    }
    if (typeof item.dedupeKey !== 'string' || !item.dedupeKey) {
      fail('missionControl/invalid-state', 'notification state entry dedupeKey is required');
    }
    if (typeof item.notificationId !== 'string' || !item.notificationId) {
      fail('missionControl/invalid-state', 'notification state entry notificationId is required');
    }
    const notifiedAtMs = parseTimeMs(item.notifiedAt, 'missionControl/invalid-state', 'state.seen[].notifiedAt');
    out.push({
      eventId: item.eventId,
      dedupeKey: item.dedupeKey,
      notificationId: item.notificationId,
      notifiedAt: new Date(notifiedAtMs).toISOString(),
      notifiedAtMs,
    });
  }
  return out;
}

function humanizeType(type) {
  const words = type.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * Plan deduped notifications, quiet-hours deferral, a daily digest and generic
 * lock-screen copy from authorized candidate events.
 *
 * `options.state` is the `state` returned by the previous call (pure: nothing is
 * mutated). Quiet hours disable immediate desktop delivery for urgencies not in
 * `bypassUrgencies` (default `['critical']`); deferred items still enter the
 * daily digest. Lock-screen copy is always the same generic title/body and never
 * contains event, goal, project, agent or count information.
 */
export function buildNotificationPlan(snapshot, options = {}) {
  const context = prepare(snapshot, options);
  const timezone = context.timezone;
  const quietHours = normalizeQuietHours(options.quietHours, timezone);
  const quietActive = isWithinQuietHours(context.nowMs, quietHours);
  const dedupeWindowMs = readDuration(
    options.dedupeWindowMs, 'dedupeWindowMs', MISSION_CONTROL_DEFAULTS.dedupeWindowMs,
  );
  const retentionMs = readDuration(
    options.notificationStateRetentionMs, 'notificationStateRetentionMs',
    MISSION_CONTROL_DEFAULTS.notificationStateRetentionMs,
  );
  const priorSeen = normalizeNotificationState(
    options.state !== undefined ? options.state : snapshot.notificationState,
  );
  const seenEventIds = new Set(priorSeen.map((item) => item.eventId));
  const seenKeys = new Map();
  for (const item of priorSeen) {
    const existing = seenKeys.get(item.dedupeKey);
    if (!existing || item.notifiedAtMs > existing.notifiedAtMs) seenKeys.set(item.dedupeKey, item);
  }
  const nextSeen = priorSeen.map((item) => ({ ...item }));

  const rawCandidates = readArray(snapshot.notificationEvents, 'notificationEvents');
  const candidates = [];
  for (const raw of rawCandidates) {
    if (!isPlain(raw)) fail('missionControl/invalid-snapshot', 'notification candidates must be objects');
    const candidateId = requireId(raw.id, 'notificationEvent.id');
    const stepId = textOrNull(raw.stepId ?? raw.step_id, 200);
    const goalId = raw.goalId ?? raw.goal_id ?? (stepId ? stepIndexForGoal(context, stepId) : null) ?? null;
    const entry = goalId ? context.goalById.get(goalId) : null;
    if (!entry) continue;
    if (stepId !== null && !context.stepIndex.has(stepId)) continue;
    if (stepId !== null && context.stepIndex.get(stepId).goalId !== entry.id) continue;
    if (!recordScopeMatches(raw, entry)) continue;
    const ctx = {
      workspaceId: entry.workspaceId, projectId: entry.projectId,
      workspace: entry.workspace, project: entry.project, goal: entry.raw,
    };
    if (!context.gate.allows('notificationEvent', raw, ctx)) continue;
    const typeRaw = textOrNull(raw.type ?? raw.kind, 100) ?? 'activity';
    const type = typeRaw.trim().toLowerCase().replace(/[\s-]+/g, '_');
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(type)) {
      fail('missionControl/invalid-snapshot', `notification type "${typeRaw}" is not supported`);
    }
    const urgency = normalizeUrgency(raw.urgency ?? raw.priority) ?? 'normal';
    const at = isoOrNull(raw.at ?? raw.createdAt ?? raw.created_at) ?? context.nowIso;
    const dedupeRaw = textOrNull(raw.dedupeKey ?? raw.dedupe_key, 500)
      ?? `${type}:${entry.id}:${stepId ?? ''}`;
    const dedupeKey = `dk-${sha256Hex(dedupeRaw).slice(0, 24)}`;
    candidates.push({
      id: candidateId,
      type,
      urgency,
      at,
      atMs: Date.parse(at),
      goalId: entry.id,
      stepId,
      dedupeKey,
      title: textOrNull(raw.title ?? raw.summary, 500),
      body: textOrNull(raw.body ?? raw.message ?? raw.detail, 4000),
    });
  }
  candidates.sort((a, b) => a.atMs - b.atMs || compareIds(a.id, b.id));

  const notifications = [];
  const suppressed = [];
  const deferred = [];
  for (const candidate of candidates) {
    if (seenEventIds.has(candidate.id)) {
      const prior = priorSeen.find((item) => item.eventId === candidate.id)
        ?? nextSeen.find((item) => item.eventId === candidate.id);
      suppressed.push({
        eventId: candidate.id, reason: 'duplicate_event',
        duplicateOf: prior?.notificationId ?? null,
      });
      continue;
    }
    const prior = seenKeys.get(candidate.dedupeKey);
    if (prior && context.nowMs - prior.notifiedAtMs < dedupeWindowMs) {
      suppressed.push({
        eventId: candidate.id, reason: 'duplicate_semantic',
        duplicateOf: prior.notificationId,
      });
      continue;
    }
    const notificationId = `ntf-${sha256Hex(missionControlStableStringify({
      eventId: candidate.id, dedupeKey: candidate.dedupeKey, at: candidate.at,
    })).slice(0, 20)}`;
    const bypass = quietHours.bypassUrgencies.includes(candidate.urgency);
    const immediate = !quietActive || bypass;
    const notification = {
      id: notificationId,
      eventId: candidate.id,
      type: candidate.type,
      urgency: candidate.urgency,
      goalId: candidate.goalId,
      stepId: candidate.stepId,
      link: candidate.stepId
        ? missionControlStepLink(candidate.goalId, candidate.stepId)
        : missionControlGoalLink(candidate.goalId),
      occurredAt: candidate.at,
      createdAt: context.nowIso,
      dedupeKey: candidate.dedupeKey,
      copy: {
        title: candidate.title ?? humanizeType(candidate.type),
        body: candidate.body,
      },
      immediate,
      quietHoursDeferred: quietActive && !bypass,
      bypassedQuietHours: quietActive && bypass,
      channels: { inApp: true, desktop: immediate, digest: true },
      lockScreen: { ...MISSION_CONTROL_LOCK_SCREEN_COPY },
    };
    notifications.push(notification);
    if (quietActive && !bypass) {
      deferred.push({ eventId: candidate.id, notificationId, reason: 'quiet_hours' });
    }
    seenEventIds.add(candidate.id);
    seenKeys.set(candidate.dedupeKey, {
      eventId: candidate.id, dedupeKey: candidate.dedupeKey,
      notificationId, notifiedAtMs: context.nowMs,
    });
    nextSeen.push({
      eventId: candidate.id, dedupeKey: candidate.dedupeKey,
      notificationId, notifiedAt: context.nowIso, notifiedAtMs: context.nowMs,
    });
  }

  const cutoff = context.nowMs - retentionMs;
  const dedupedSeen = new Map();
  for (const item of nextSeen) {
    if (item.notifiedAtMs < cutoff) continue;
    const existing = dedupedSeen.get(item.eventId);
    if (!existing || item.notifiedAtMs > existing.notifiedAtMs) dedupedSeen.set(item.eventId, item);
  }
  const state = {
    schema: MISSION_CONTROL_NOTIFICATION_STATE_SCHEMA,
    updatedAt: context.nowIso,
    seen: [...dedupedSeen.values()].map((item) => ({
      eventId: item.eventId, dedupeKey: item.dedupeKey,
      notificationId: item.notificationId, notifiedAt: item.notifiedAt,
    })).sort((a, b) => compareTimeAsc(a.notifiedAt, b.notifiedAt) || compareIds(a.eventId, b.eventId)),
  };

  const date = localDate(context.nowMs, timezone);
  const byType = {};
  const byUrgency = Object.fromEntries(DECISION_URGENCIES.map((urgency) => [urgency, 0]));
  for (const notification of notifications) {
    byType[notification.type] = (byType[notification.type] ?? 0) + 1;
    byUrgency[notification.urgency] += 1;
  }
  const sortedByType = Object.fromEntries(Object.keys(byType).sort().map((key) => [key, byType[key]]));
  const digest = {
    id: `dig-${sha256Hex(missionControlStableStringify({ date, timezone })).slice(0, 16)}`,
    date,
    timeZone: timezone,
    generatedAt: context.nowIso,
    count: notifications.length,
    notificationIds: notifications.map((notification) => notification.id),
    byType: sortedByType,
    byUrgency,
    quietHoursDeferredCount: deferred.length,
    items: notifications.map((notification) => ({
      id: notification.id,
      notificationId: notification.id,
      eventId: notification.eventId,
      type: notification.type,
      urgency: notification.urgency,
      title: notification.copy.title,
      body: notification.copy.body,
      goalId: notification.goalId,
      stepId: notification.stepId,
      link: notification.link,
      immediate: notification.immediate,
    })),
    lockScreen: { ...MISSION_CONTROL_LOCK_SCREEN_COPY },
  };

  return finalize({
    schema: MISSION_CONTROL_NOTIFICATION_SCHEMA,
    id: stableId('np', {
      viewerId: context.viewer.id, generatedAt: context.nowIso,
      notifications: notifications.map((notification) => notification.id),
    }),
    generatedAt: context.nowIso,
    timezone,
    viewerId: context.viewer.id,
    quietHours: { ...quietHours, active: quietActive },
    notifications,
    suppressed,
    deferred,
    digest,
    state,
  });
}

function stepIndexForGoal(context, stepId) {
  return context.stepIndex.get(stepId)?.goalId ?? null;
}

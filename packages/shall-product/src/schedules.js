// V6.6 B1 — persistent schedules, occurrence ledger and run ledger.
//
// This module is storage + deterministic schedule arithmetic only. It never
// executes a task, calls a provider, opens a network connection or performs an
// external write. A schedule describes what should happen; a queued
// schedule_runs row is the ONLY integration point a later executor may consume
// by its unique idempotency key. Runs for actionSafety = 'external_write' carry
// requiresApproval = 1 and are never caught up after a sleep.
//
// Safety summary:
//   * timezone is an IANA zone validated with Intl (numeric offsets are rejected);
//   * recurrence is a strict structured rule ({freq, interval, hour?, minute?,
//     daysOfWeek?, dayOfMonth?}); next occurrences are computed from the wall
//     clock of the zone, so DST gaps move forward and ambiguous times choose the
//     earlier instant;
//   * quiet hours defer an occurrence to the end of the quiet window (local wall
//     time in the schedule's zone); an occurrence deferred past expiry is dropped;
//   * after a sleep (an occurrence overdue beyond lateGraceMs, default 60s) at
//     most ONE missed safe occurrence is caught up; older missed occurrences are
//     recorded as 'missed'; external_write occurrences are NEVER caught up;
//   * occurrence ids are deterministic (occurrenceIdFor) and unique; every run
//     has a unique idempotency key, so re-ticking or re-processing cannot duplicate;
//   * overlap policy: skip (default), queue, replace — replace is refused for
//     external_write actions;
//   * failure policy: retry (bounded), pause, skip — retry is suppressed for
//     external_write actions (never auto-replay an external side effect);
//   * pause freezes dispatch; resume does not backfill occurrences missed while
//     paused; skip marks one occurrence; delete is a soft delete that cancels
//     open work but keeps the ledger + append-only event history.
import { createHash, randomBytes } from 'node:crypto';
import { promptDestinationArchiveState } from './promptDestinationArchive.js';
import {
  SCHEDULE_RUN_APPROVAL_DEFAULT_TTL_MS, SCHEDULE_RUN_APPROVAL_MIN_TTL_MS, SCHEDULE_RUN_APPROVAL_MAX_TTL_MS,
  SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT, SCHEDULE_RUN_APPROVAL_REQUESTED_EVENT,
  SCHEDULE_RUN_APPROVAL_KIND, SCHEDULE_RUN_APPROVAL_SCOPE,
  SCHEDULE_GRID_RUN_APPROVAL_MODE, SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT,
  SCHEDULE_GRID_RUN_APPROVAL_REVOKED_EVENT,
  isScheduleRunApprovalId, scheduleRunApprovalMarkerId, scheduleRunApprovalPlan,
  scheduleRunApprovalRefusal, scheduleRunApprovalConsumedState,
  scheduleGridRunApprovalPlan, scheduleGridRunApprovalPayload, scheduleGridRunApprovalPayloadHash,
  scheduleGridRunApprovalLiveApproval, scheduleGridRunApprovalOutstandingRequest,
  scheduleRunApprovalReadiness,
} from './scheduleApproval.js';
import {
  SCHEDULE_RETRY_EVENTS, normalizeScheduleRetryPolicy,
  classifyScheduleFailure, retryDeadLetterReasonForClassification, computeRetryDelayMs,
  circuitBreakerState,
} from './scheduleRetry.js';

export const SCHEDULE_FREQUENCIES = Object.freeze(['hourly', 'daily', 'weekly', 'monthly']);
export const SCHEDULE_ACTION_SAFETY = Object.freeze(['safe', 'external_write']);
export const SCHEDULE_OVERLAP_POLICIES = Object.freeze(['skip', 'queue', 'replace']);
export const SCHEDULE_FAILURE_POLICIES = Object.freeze(['retry', 'pause', 'skip']);
export const SCHEDULE_MISSED_RUN_POLICIES = Object.freeze(['catch_up_once', 'skip']);
export const SCHEDULE_STATES = Object.freeze(['active', 'paused']);
export const SCHEDULE_STATUSES = Object.freeze(['active', 'paused', 'expired', 'deleted']);
export const SCHEDULE_OCCURRENCE_STATUSES = Object.freeze([
  'pending', 'queued', 'running', 'succeeded', 'failed', 'skipped', 'missed', 'expired',
  'superseded', 'skipped_overlap', 'cancelled',
]);
export const SCHEDULE_RUN_STATUSES = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
export const SCHEDULE_AUDIT_PREFIX = 'schedule.';
export const SCHEDULE_DEFAULT_LATE_GRACE_MS = 60_000;
export const SCHEDULE_DEFAULT_PREVIEW_COUNT = 3;
export const SCHEDULE_MAX_PREVIEW_COUNT = 10;
export const SCHEDULE_PENDING_AHEAD = 3;
export const SCHEDULE_MAX_SCAN_STEPS = 200_000;
export const SCHEDULE_MAX_MISSED_SCAN = 1_000;
// Explicit owner manual "run now" admission (see ScheduleService.runNow). The
// synthetic occurrence id is deterministic so a repeated admission can never
// create a second occurrence/run. Without an explicit Idempotency-Key the
// admission is deduplicated per schedule inside this UTC epoch-ms window.
export const SCHEDULE_RUN_NOW_OCCURRENCE_PREFIX = 'occ_now_';
export const SCHEDULE_RUN_NOW_WINDOW_MS = 60_000;
export const SCHEDULE_RUN_NOW_MAX_IDEMPOTENCY_KEY = 160;
export const SCHEDULE_RUN_NOW_MAX_REASON = 500;
export const SCHEDULE_TABLES = Object.freeze([
  'schedules', 'schedule_occurrences', 'schedule_runs', 'schedule_events',
]);
// Read-only delivery projection (see ScheduleService.delivery). The codes are a
// closed, ordered vocabulary: every response reports a count for each of them.
export const SCHEDULE_DELIVERY_DEFAULT_LIMIT = 20;
export const SCHEDULE_DELIVERY_MAX_LIMIT = 50;
export const SCHEDULE_DELIVERY_BLOCKER_CODES = Object.freeze([
  'executor_disabled',
  'executor_timer_inactive',
  'retry_backoff',
  'approval_required',
  'schedule_deleted',
  'schedule_paused',
  'schedule_expired',
  'no_project_target',
  'destination_archived',
  'stop_control_barrier',
]);
const SCHEDULE_DELIVERY_QUERY_MAX_PAIRS = 4;
const SCHEDULE_DELIVERY_QUERY_MAX_LENGTH = 512;

// Opt-in bounded history pagination (ScheduleService.history with a query).
// No query => the legacy unpaginated history response is returned unchanged.
export const SCHEDULE_HISTORY_DEFAULT_LIMIT = 50;
export const SCHEDULE_HISTORY_MAX_LIMIT = 200;
export const SCHEDULE_HISTORY_QUERY_MAX_PAIRS = 4;
export const SCHEDULE_HISTORY_QUERY_MAX_LENGTH = 512;
export const SCHEDULE_HISTORY_CURSOR_MAX_LENGTH = 512;

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export class ScheduleError extends Error {
  constructor(code, message, status = 400, details = {}) {
    super(message);
    this.name = 'ScheduleError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

const fail = (code, message, status = 400, details = {}) => { throw new ScheduleError(code, message, status, details); };
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const iso = (ms) => new Date(ms).toISOString();
const pad2 = (value) => String(value).padStart(2, '0');

// ---------------------------------------------------------------------------
// Timezone / DST arithmetic (pure, deterministic; no machine local timezone)
// ---------------------------------------------------------------------------

const FORMATTERS = new Map();
function formatterFor(timeZone) {
  let formatter = FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

/** True only for an IANA zone name accepted by Intl; numeric offsets are rejected. */
export function isValidIanaTimeZone(timeZone) {
  if (typeof timeZone !== 'string') return false;
  const zone = timeZone.trim();
  if (!zone || zone.length > 100) return false;
  // Node's Intl now also accepts fixed offsets like "+04:00". Those are not IANA
  // zones (and would silently ignore DST), so they are refused here.
  if (/^[+-]/.test(zone)) return false;
  try {
    formatterFor(zone);
    return true;
  } catch {
    return false;
  }
}

/** Local wall-clock components of an epoch instant in an IANA zone. */
export function localTimeParts(ms, timeZone) {
  const parts = formatterFor(timeZone).formatToParts(new Date(ms));
  const out = {};
  for (const part of parts) if (part.type !== 'literal') out[part.type] = part.value;
  const year = Number(out.year); const month = Number(out.month); const day = Number(out.day);
  return {
    year, month, day,
    hour: Number(out.hour), minute: Number(out.minute), second: Number(out.second),
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(), // 0 = Sunday
  };
}

function localIso(parts) {
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}:${pad2(parts.second)}`;
}

function offsetAtMs(ms, timeZone) {
  const p = localTimeParts(ms, timeZone);
  const truncated = Math.floor(ms / 1000) * 1000;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - truncated;
}

function addDaysToYmd(year, month, day, delta) {
  const date = new Date(Date.UTC(year, month - 1, day + delta));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * Convert a local wall-clock date/time in an IANA zone to an epoch instant.
 * - ambiguous times (fall-back) choose the EARLIER valid instant;
 * - non-existent times (spring-forward gap) move FORWARD by the gap (e.g.
 *   02:30 in America/New_York on 2026-03-08 becomes 03:30 EDT).
 */
export function resolveLocalWallTime(timeZone, year, month, day, hour, minute) {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offsets = new Set([
    offsetAtMs(target - 36 * HOUR_MS, timeZone),
    offsetAtMs(target, timeZone),
    offsetAtMs(target + 36 * HOUR_MS, timeZone),
  ]);
  const valid = [];
  for (const offset of offsets) {
    const candidate = target - offset;
    const p = localTimeParts(candidate, timeZone);
    if (p.year === year && p.month === month && p.day === day
      && p.hour === hour && p.minute === minute && p.second === 0) {
      valid.push(candidate);
    }
  }
  if (valid.length) return { ms: Math.min(...valid), gapShifted: false };
  // Non-existent wall time: use the pre-transition offset => the wall clock is
  // moved forward by exactly the DST gap (02:30 -> 03:30 in a 1h gap).
  const preTransitionOffset = offsetAtMs(target - 36 * HOUR_MS, timeZone);
  return { ms: target - preTransitionOffset, gapShifted: true };
}

function quietMinutes(quietHours) {
  const toMinutes = (value) => {
    const [hours, minutes] = value.split(':').map(Number);
    return hours * 60 + minutes;
  };
  return { start: toMinutes(quietHours.start), end: toMinutes(quietHours.end) };
}

function applyQuietHoursMs(nominalMs, timeZone, quietHours) {
  if (!quietHours) return nominalMs;
  const { start, end } = quietMinutes(quietHours);
  const local = localTimeParts(nominalMs, timeZone);
  const minutes = local.hour * 60 + local.minute;
  const wrapped = start > end;
  const inside = wrapped ? (minutes >= start || minutes < end) : (minutes >= start && minutes < end);
  if (!inside) return nominalMs;
  const nextDay = wrapped && minutes >= start;
  const date = addDaysToYmd(local.year, local.month, local.day, nextDay ? 1 : 0);
  const endHour = Math.floor(end / 60);
  const endMinute = end % 60;
  const resolved = resolveLocalWallTime(timeZone, date.year, date.month, date.day, endHour, endMinute);
  return Math.max(nominalMs, resolved.ms);
}

/** Deterministic, schedule-scoped occurrence id from the nominal UTC instant. */
export function occurrenceIdFor(scheduleId, nominalAt) {
  const ms = nominalAt instanceof Date ? nominalAt.getTime()
    : (typeof nominalAt === 'number' ? nominalAt : Date.parse(nominalAt));
  if (typeof scheduleId !== 'string' || !scheduleId || !Number.isFinite(ms)) {
    throw new ScheduleError('schedules/invalid-occurrence-id', 'scheduleId and a valid nominal instant are required', 400);
  }
  const digest = createHash('sha256').update(`${scheduleId}|${iso(ms)}`).digest('hex');
  return `occ_${digest.slice(0, 32)}`;
}

/**
 * Deterministic id for one owner-admitted manual run. It uses a distinct
 * `occ_now_` namespace so the recurrence grid (occurrenceIdFor, `occ_<hex32>`)
 * can never collide with a manual admission. The admission key is hashed; the
 * raw caller-supplied Idempotency-Key is never stored in the id.
 */
export function runNowOccurrenceIdFor(scheduleId, admissionKey) {
  if (typeof scheduleId !== 'string' || !scheduleId || typeof admissionKey !== 'string' || !admissionKey) {
    throw new ScheduleError('schedules/invalid-run-now-key', 'scheduleId and an admission key are required', 400);
  }
  const digest = createHash('sha256').update(`run-now|${scheduleId}|${admissionKey}`).digest('hex');
  return `${SCHEDULE_RUN_NOW_OCCURRENCE_PREFIX}${digest.slice(0, 32)}`;
}

/** True only for the synthetic manual occurrence ids produced above. */
export function isRunNowOccurrenceId(value) {
  return typeof value === 'string' && /^occ_now_[0-9a-f]{32}$/.test(value);
}

function slotView(nominalMs, scheduledForMs, timeZone, scheduleId = null, quietHours = null) {
  const lp = localTimeParts(nominalMs, timeZone);
  const sp = localTimeParts(scheduledForMs, timeZone);
  const slot = {
    nominalAt: iso(nominalMs),
    scheduledFor: iso(scheduledForMs),
    localNominal: localIso(lp),
    localScheduledFor: localIso(sp),
    timezone: timeZone,
    utcOffsetMinutes: Math.round(offsetAtMs(nominalMs, timeZone) / 60000),
    quietDeferred: scheduledForMs !== nominalMs,
  };
  if (scheduleId) slot.occurrenceId = occurrenceIdFor(scheduleId, nominalMs);
  return slot;
}

/**
 * Enumerate recurrence-grid occurrences in chronological nominal-time order.
 * Returns { slots, truncated }. `notBeforeMs` is inclusive on the effective
 * (quiet-hours adjusted) scheduledFor; `nominalMaxMs` is inclusive on the
 * nominal instant; expiry is exclusive on nominalAt (nominalAt < expiresAt).
 */
export function enumerateOccurrenceSlots(options = {}) {
  const {
    timeZone, recurrence, startsAtMs, expiresAtMs = null, quietHours = null,
    notBeforeMs = null, nominalMaxMs = null, count = Infinity, scheduleId = null,
    skipIds = null, maxSteps = SCHEDULE_MAX_SCAN_STEPS,
  } = options;
  if (!isValidIanaTimeZone(timeZone)) fail('schedules/invalid-timezone', 'timezone must be a valid IANA zone', 400, { field: 'timezone' });
  if (!isRecord(recurrence) || !SCHEDULE_FREQUENCIES.includes(recurrence.freq)) {
    fail('schedules/invalid-recurrence', 'recurrence.freq is not valid', 400, { field: 'recurrence.freq' });
  }
  if (!Number.isFinite(startsAtMs)) fail('schedules/invalid-input', 'startsAt must be a valid instant', 400, { field: 'startsAt' });
  const slots = [];
  let steps = 0;
  let stopped = false;
  let truncated = false;

  const consider = (nominalMs) => {
    if (stopped) return;
    if (nominalMs < startsAtMs) return;
    if (expiresAtMs != null && nominalMs >= expiresAtMs) { stopped = true; return; }
    if (nominalMaxMs != null && nominalMs > nominalMaxMs) { stopped = true; return; }
    const scheduledForMs = applyQuietHoursMs(nominalMs, timeZone, quietHours);
    if (expiresAtMs != null && scheduledForMs >= expiresAtMs) return;
    if (notBeforeMs != null && scheduledForMs < notBeforeMs) return;
    if (scheduleId && skipIds && skipIds.has(occurrenceIdFor(scheduleId, nominalMs))) return;
    slots.push(slotView(nominalMs, scheduledForMs, timeZone, scheduleId, quietHours));
    if (slots.length >= count) stopped = true;
  };
  const step = () => {
    steps += 1;
    if (steps > maxSteps) { truncated = true; stopped = true; return false; }
    return true;
  };

  const interval = recurrence.interval;
  if (recurrence.freq === 'hourly') {
    for (let n = 0; !stopped; n += 1) {
      if (!step()) break;
      consider(startsAtMs + n * interval * HOUR_MS);
    }
  } else if (recurrence.freq === 'daily') {
    const anchor = localTimeParts(startsAtMs, timeZone);
    for (let n = 0; !stopped; n += 1) {
      if (!step()) break;
      const date = addDaysToYmd(anchor.year, anchor.month, anchor.day, n * interval);
      const wall = resolveLocalWallTime(timeZone, date.year, date.month, date.day, recurrence.hour, recurrence.minute);
      consider(wall.ms);
    }
  } else if (recurrence.freq === 'weekly') {
    const anchor = localTimeParts(startsAtMs, timeZone);
    const weekStart = addDaysToYmd(anchor.year, anchor.month, anchor.day, -anchor.weekday);
    for (let week = 0; !stopped; week += 1) {
      for (const weekday of recurrence.daysOfWeek) {
        if (!step()) break;
        const date = addDaysToYmd(weekStart.year, weekStart.month, weekStart.day, week * interval * 7 + weekday);
        const wall = resolveLocalWallTime(timeZone, date.year, date.month, date.day, recurrence.hour, recurrence.minute);
        consider(wall.ms);
        if (stopped) break;
      }
    }
  } else if (recurrence.freq === 'monthly') {
    const anchor = localTimeParts(startsAtMs, timeZone);
    const anchorMonth = anchor.year * 12 + (anchor.month - 1);
    for (let n = 0; !stopped; n += 1) {
      if (!step()) break;
      const total = anchorMonth + n * interval;
      const year = Math.floor(total / 12);
      const month = (total % 12) + 1;
      const day = Math.min(recurrence.dayOfMonth, daysInMonth(year, month));
      const wall = resolveLocalWallTime(timeZone, year, month, day, recurrence.hour, recurrence.minute);
      consider(wall.ms);
    }
  }
  return { slots, truncated };
}

// ---------------------------------------------------------------------------
// Input validation
// ---------------------------------------------------------------------------

function textField(value, field, { required = false, max = 4000, allowEmpty = false } = {}) {
  if (value === undefined || value === null) {
    if (required) fail('schedules/invalid-input', `${field} is required`, 400, { field });
    return null;
  }
  if (typeof value !== 'string') fail('schedules/invalid-input', `${field} must be text`, 400, { field });
  const trimmed = value.trim();
  if (required && trimmed.length === 0) fail('schedules/invalid-input', `${field} must not be empty`, 400, { field });
  if (trimmed.length > max) fail('schedules/invalid-input', `${field} must be at most ${max} characters`, 400, { field });
  if (!allowEmpty && trimmed.length === 0) fail('schedules/invalid-input', `${field} must not be empty`, 400, { field });
  return trimmed;
}

function idField(value, field, { required = true, max = 200 } = {}) {
  return textField(value, field, { required, max });
}

function instantField(value, field, { required = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (required) fail('schedules/invalid-input', `${field} is required`, 400, { field });
    return null;
  }
  let ms;
  if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'number') ms = value;
  else if (typeof value === 'string') ms = Date.parse(value);
  else ms = NaN;
  if (!Number.isFinite(ms)) fail('schedules/invalid-input', `${field} must be an ISO-8601 date/time with an offset`, 400, { field });
  return ms;
}

function enumField(value, field, allowed, fallback) {
  if (value === undefined || value === null) {
    if (fallback !== undefined) return fallback;
    fail('schedules/invalid-input', `${field} is required`, 400, { field });
  }
  if (typeof value !== 'string' || !allowed.includes(value)) {
    fail('schedules/invalid-input', `${field} must be one of ${allowed.join(', ')}`, 400, { field });
  }
  return value;
}

/** Validate an IANA timezone string and return its trimmed form. */
function timeZoneField(value) {
  if (typeof value !== 'string' || !value.trim()) {
    fail('schedules/invalid-timezone', 'timezone must be a valid IANA zone', 400, { field: 'timezone' });
  }
  const zone = value.trim();
  if (!isValidIanaTimeZone(zone)) {
    fail('schedules/invalid-timezone', `timezone "${zone}" is not a valid IANA zone`, 400, { field: 'timezone' });
  }
  return zone;
}

function normalizeQuietHours(raw) {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (!isRecord(raw)) fail('schedules/invalid-quiet-hours', 'quietHours must be null or {start,end}', 400, { field: 'quietHours' });
  for (const key of Object.keys(raw)) {
    if (!['start', 'end'].includes(key) && raw[key] !== undefined) {
      fail('schedules/invalid-quiet-hours', 'quietHours accepts only start and end', 400, { field: `quietHours.${key}` });
    }
  }
  const pattern = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (typeof raw.start !== 'string' || !pattern.test(raw.start) || typeof raw.end !== 'string' || !pattern.test(raw.end)) {
    fail('schedules/invalid-quiet-hours', 'quietHours.start and quietHours.end must be HH:MM (00:00-23:59)', 400, { field: 'quietHours' });
  }
  if (raw.start === raw.end) {
    fail('schedules/invalid-quiet-hours', 'quietHours.start and quietHours.end must differ', 400, { field: 'quietHours' });
  }
  return { start: raw.start, end: raw.end };
}

/** Validate and fill defaults for the strict structured recurrence rule. */
export function normalizeRecurrenceRule(raw, startsAtMs, timeZone) {
  if (!isRecord(raw)) fail('schedules/invalid-recurrence', 'recurrence must be an object', 400, { field: 'recurrence' });
  const allowed = new Set(['freq', 'interval', 'hour', 'minute', 'daysOfWeek', 'dayOfMonth']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key) && raw[key] !== undefined) {
      fail('schedules/invalid-recurrence', `unknown recurrence field "${key}"`, 400, { field: `recurrence.${key}` });
    }
  }
  const freq = raw.freq;
  if (typeof freq !== 'string' || !SCHEDULE_FREQUENCIES.includes(freq)) {
    fail('schedules/invalid-recurrence', `recurrence.freq must be one of ${SCHEDULE_FREQUENCIES.join(', ')}`, 400, { field: 'recurrence.freq' });
  }
  const interval = raw.interval === undefined || raw.interval === null ? 1 : raw.interval;
  if (!Number.isInteger(interval) || interval < 1 || interval > 10000) {
    fail('schedules/invalid-recurrence', 'recurrence.interval must be an integer between 1 and 10000', 400, { field: 'recurrence.interval' });
  }
  if (freq === 'hourly') {
    for (const field of ['hour', 'minute', 'daysOfWeek', 'dayOfMonth']) {
      if (raw[field] !== undefined && raw[field] !== null) {
        fail('schedules/invalid-recurrence', `recurrence.${field} is not valid for an hourly recurrence`, 400, { field: `recurrence.${field}` });
      }
    }
    return { freq: 'hourly', interval };
  }
  const local = localTimeParts(startsAtMs, timeZone);
  const hour = raw.hour === undefined || raw.hour === null ? local.hour : raw.hour;
  const minute = raw.minute === undefined || raw.minute === null ? local.minute : raw.minute;
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    fail('schedules/invalid-recurrence', 'recurrence.hour must be an integer between 0 and 23', 400, { field: 'recurrence.hour' });
  }
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    fail('schedules/invalid-recurrence', 'recurrence.minute must be an integer between 0 and 59', 400, { field: 'recurrence.minute' });
  }
  if (freq === 'daily') {
    for (const field of ['daysOfWeek', 'dayOfMonth']) {
      if (raw[field] !== undefined && raw[field] !== null) {
        fail('schedules/invalid-recurrence', `recurrence.${field} is not valid for a daily recurrence`, 400, { field: `recurrence.${field}` });
      }
    }
    return { freq: 'daily', interval, hour, minute };
  }
  if (freq === 'weekly') {
    if (raw.dayOfMonth !== undefined && raw.dayOfMonth !== null) {
      fail('schedules/invalid-recurrence', 'recurrence.dayOfMonth is not valid for a weekly recurrence', 400, { field: 'recurrence.dayOfMonth' });
    }
    let days = raw.daysOfWeek;
    if (days === undefined || days === null) days = [local.weekday];
    if (!Array.isArray(days) || days.length === 0 || days.length > 7
      || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) {
      fail('schedules/invalid-recurrence', 'recurrence.daysOfWeek must be a non-empty array of integers 0-6 (0 = Sunday)', 400, { field: 'recurrence.daysOfWeek' });
    }
    const unique = [...new Set(days)].sort((a, b) => a - b);
    return { freq: 'weekly', interval, hour, minute, daysOfWeek: unique };
  }
  // monthly
  if (raw.daysOfWeek !== undefined && raw.daysOfWeek !== null) {
    fail('schedules/invalid-recurrence', 'recurrence.daysOfWeek is not valid for a monthly recurrence', 400, { field: 'recurrence.daysOfWeek' });
  }
  const dayOfMonth = raw.dayOfMonth === undefined || raw.dayOfMonth === null ? local.day : raw.dayOfMonth;
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31) {
    fail('schedules/invalid-recurrence', 'recurrence.dayOfMonth must be an integer between 1 and 31', 400, { field: 'recurrence.dayOfMonth' });
  }
  return { freq: 'monthly', interval, hour, minute, dayOfMonth };
}

const parseJsonOr = (text, fallback) => {
  try { const value = JSON.parse(text); return value ?? fallback; } catch { return fallback; }
};

function jsonEqual(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

/**
 * Strict query parser for the read-only delivery projection: the only accepted
 * parameter is a single `limit` (1..SCHEDULE_DELIVERY_MAX_LIMIT). Unknown,
 * repeated, empty or oversized parameters fail with a 400 ScheduleError. Raw
 * parameter values are never echoed back.
 */
function parseScheduleDeliveryQuery(query) {
  let entries;
  if (query === undefined || query === null) entries = [];
  else if (query instanceof URLSearchParams) {
    const raw = query.toString();
    if (raw.length > SCHEDULE_DELIVERY_QUERY_MAX_LENGTH) {
      fail('schedules/invalid-input', `query must be at most ${SCHEDULE_DELIVERY_QUERY_MAX_LENGTH} characters`, 400, { field: 'query' });
    }
    entries = [...query.entries()];
  } else if (typeof query === 'string') {
    const raw = query.startsWith('?') ? query.slice(1) : query;
    if (raw.length > SCHEDULE_DELIVERY_QUERY_MAX_LENGTH) {
      fail('schedules/invalid-input', `query must be at most ${SCHEDULE_DELIVERY_QUERY_MAX_LENGTH} characters`, 400, { field: 'query' });
    }
    entries = [...new URLSearchParams(raw).entries()];
  } else {
    fail('schedules/invalid-input', 'delivery query must be URLSearchParams or text', 400, { field: 'query' });
  }
  if (entries.length > SCHEDULE_DELIVERY_QUERY_MAX_PAIRS) {
    fail('schedules/invalid-input', `query must contain at most ${SCHEDULE_DELIVERY_QUERY_MAX_PAIRS} parameters`, 400, { field: 'query' });
  }
  let limit = SCHEDULE_DELIVERY_DEFAULT_LIMIT;
  const seen = new Set();
  for (const [key, rawValue] of entries) {
    if (key !== 'limit') {
      fail('schedules/invalid-input', 'query contains an unsupported parameter', 400, { field: 'query' });
    }
    if (seen.has(key)) fail('schedules/invalid-input', 'limit must not be repeated', 400, { field: 'limit' });
    seen.add(key);
    const value = String(rawValue).trim();
    if (!/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > SCHEDULE_DELIVERY_MAX_LIMIT) {
      fail('schedules/invalid-input', `limit must be an integer between 1 and ${SCHEDULE_DELIVERY_MAX_LIMIT}`, 400, { field: 'limit' });
    }
    limit = Number(value);
  }
  return { limit };
}

// The three append-only ledgers read by history(). The sort column is the same
// one the legacy unpaginated query uses (always followed by rowid ASC), so a
// paged read is a stable keyset walk of the exact legacy order.
const SCHEDULE_HISTORY_SORT_COLUMNS = Object.freeze([
  ['events', 'schedule_events', 'created_at'],
  ['occurrences', 'schedule_occurrences', 'nominal_at'],
  ['runs', 'schedule_runs', 'queued_at'],
]);
const SCHEDULE_HISTORY_CURSOR_LETTERS = Object.freeze({ events: 'e', occurrences: 'o', runs: 'r' });

const invalidHistoryQuery = (field, message) => fail('schedules/invalid-input', message, 400, { field });
const invalidHistoryCursor = () => invalidHistoryQuery('cursor', 'cursor is not a valid schedule history cursor');

/**
 * Decode an opaque history cursor. It only carries a keyset position per
 * ledger (`[sortValue, rowid]` or null) — no schedule id, no row content and
 * no capability. Anything that is not the exact canonical base64url JSON shape
 * this module issues is rejected with a 400 that never echoes the raw value.
 */
function decodeScheduleHistoryCursor(raw) {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > SCHEDULE_HISTORY_CURSOR_MAX_LENGTH) invalidHistoryCursor();
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) invalidHistoryCursor();
  let parsed;
  try {
    const bytes = Buffer.from(raw, 'base64url');
    if (bytes.toString('base64url') !== raw) invalidHistoryCursor();
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    invalidHistoryCursor();
  }
  if (!isRecord(parsed)) invalidHistoryCursor();
  const keys = Object.keys(parsed).sort();
  if (!jsonEqual(keys, ['e', 'o', 'r', 'v']) || parsed.v !== 1) invalidHistoryCursor();
  for (const letter of ['e', 'o', 'r']) {
    const state = parsed[letter];
    if (state === null) continue;
    if (!Array.isArray(state) || state.length !== 2) invalidHistoryCursor();
    const [at, rowid] = state;
    if (typeof at !== 'string' || at.length === 0 || at.length > 64 || /[\u0000-\u001f]/.test(at)) invalidHistoryCursor();
    if (!Number.isInteger(rowid) || rowid < 1 || !Number.isSafeInteger(rowid)) invalidHistoryCursor();
  }
  return parsed;
}

function encodeScheduleHistoryCursor(states) {
  const payload = { v: 1, e: null, o: null, r: null };
  for (const [ledger] of SCHEDULE_HISTORY_SORT_COLUMNS) {
    const state = states[ledger];
    payload[SCHEDULE_HISTORY_CURSOR_LETTERS[ledger]] = state ? [state[0], state[1]] : null;
  }
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Strict query parser for bounded history pagination. The only accepted
 * parameters are `limit` (1..SCHEDULE_HISTORY_MAX_LIMIT) and an opaque
 * `cursor` obtained from a previous page's `nextCursor`; each may appear at
 * most once. A query with no entries returns null => caller uses the legacy
 * unpaginated response. Unknown/repeated/empty/oversized parameters fail 400.
 */
function parseScheduleHistoryQuery(query) {
  let entries;
  if (query instanceof URLSearchParams) {
    const raw = query.toString();
    if (raw.length > SCHEDULE_HISTORY_QUERY_MAX_LENGTH) {
      invalidHistoryQuery('query', `query must be at most ${SCHEDULE_HISTORY_QUERY_MAX_LENGTH} characters`);
    }
    entries = [...query.entries()];
  } else if (typeof query === 'string') {
    const raw = query.startsWith('?') ? query.slice(1) : query;
    if (raw.length > SCHEDULE_HISTORY_QUERY_MAX_LENGTH) {
      invalidHistoryQuery('query', `query must be at most ${SCHEDULE_HISTORY_QUERY_MAX_LENGTH} characters`);
    }
    entries = [...new URLSearchParams(raw).entries()];
  } else {
    invalidHistoryQuery('query', 'history query must be URLSearchParams or text');
  }
  if (entries.length === 0) return null;
  if (entries.length > SCHEDULE_HISTORY_QUERY_MAX_PAIRS) {
    invalidHistoryQuery('query', `query must contain at most ${SCHEDULE_HISTORY_QUERY_MAX_PAIRS} parameters`);
  }
  let limit = SCHEDULE_HISTORY_DEFAULT_LIMIT;
  let cursor = null;
  const seen = new Set();
  for (const [key, rawValue] of entries) {
    if (key !== 'limit' && key !== 'cursor') invalidHistoryQuery('query', 'query contains an unsupported parameter');
    if (seen.has(key)) invalidHistoryQuery(key, `${key} must not be repeated`);
    seen.add(key);
    const value = String(rawValue).trim();
    if (key === 'limit') {
      if (!/^[1-9][0-9]{0,3}$/.test(value) || Number(value) > SCHEDULE_HISTORY_MAX_LIMIT) {
        invalidHistoryQuery('limit', `limit must be an integer between 1 and ${SCHEDULE_HISTORY_MAX_LIMIT}`);
      }
      limit = Number(value);
    } else {
      cursor = decodeScheduleHistoryCursor(value);
    }
  }
  return { limit, cursor };
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class ScheduleService {
  /**
   * @param {object} db openStore() SQLite handle with migration 0067 applied.
   * @param {object} [options]
   * @param {() => (number|string|Date)} [options.clock] deterministic clock seam.
   * @param {number} [options.lateGraceMs] occurrences overdue by more than this are
   *   missed-run candidates (default 60s). Set to 0 to treat every past-due
   *   unprocessed occurrence as missed (useful in tests).
   * @param {(input:object)=>object|boolean|null} [options.authorizeSharedActor]
   *   optional w58 shared-actor adapter (same shape as GoalService): consulted
   *   only when the user has a normalized account without an active workspace
   *   organization membership. Callers wire it to an explicit DB-derived share
   *   grant; it never writes membership and absence fails closed.
   */
  constructor(db, options = {}) {
    if (!db || typeof db.prepare !== 'function' || typeof db.exec !== 'function') {
      fail('schedules/invalid-store', 'ScheduleService requires a SQLite store handle', 500);
    }
    if (options.authorizeSharedActor != null && typeof options.authorizeSharedActor !== 'function') {
      fail('schedules/invalid-option', 'authorizeSharedActor must be a function', 500);
    }
    if (options.approvalService != null
      && (typeof options.approvalService !== 'object' || typeof options.approvalService.request !== 'function')) {
      fail('schedules/invalid-option', 'approvalService must expose request()', 500);
    }
    if (options.recordApprovalContext != null && typeof options.recordApprovalContext !== 'function') {
      fail('schedules/invalid-option', 'recordApprovalContext must be a function', 500);
    }
    const lateGrace = options.lateGraceMs ?? SCHEDULE_DEFAULT_LATE_GRACE_MS;
    if (!Number.isFinite(lateGrace) || lateGrace < 0) {
      fail('schedules/invalid-option', 'lateGraceMs must be a non-negative finite number', 500);
    }
    // S-03: conservative retry policy defaults (exponential base 30s,
    // multiplier 2, max delay 15m, 20% downward jitter, 10 retries/hour budget,
    // breaker after 5 consecutive failures with a 5m cooldown). A per-schedule
    // `retryPolicy` override is persisted as an append-only schedule_events row.
    let retryPolicy;
    try { retryPolicy = normalizeScheduleRetryPolicy(options.retryPolicy ?? null); }
    catch (error) { fail('schedules/invalid-option', error?.message ?? 'invalid retryPolicy option', 500); }
    if (options.retryRandom != null && typeof options.retryRandom !== 'function') {
      fail('schedules/invalid-option', 'retryRandom must be a function', 500);
    }
    this.db = db;
    this.authorizeSharedActor = options.authorizeSharedActor ?? null;
    this.approvalService = options.approvalService ?? null;
    // Additive display context for schedule.run_now approvals (w742 F5): the
    // runtime wires this to the Mission Control recordApprovalContext audit
    // path; it is content-free and never an authorization input.
    this.recordApprovalContext = options.recordApprovalContext ?? null;
    this.lateGraceMs = Math.floor(lateGrace);
    this.retryPolicy = retryPolicy;
    this.retryRandom = typeof options.retryRandom === 'function' ? options.retryRandom : Math.random;
    const clock = typeof options.clock === 'function' ? options.clock
      : (typeof options.now === 'function' ? options.now : () => Date.now());
    this.clock = clock;
  }

  // ----- basic helpers ---------------------------------------------------------------

  #clockMs() {
    const value = this.clock();
    const ms = value instanceof Date ? value.getTime()
      : (typeof value === 'number' ? value : (typeof value === 'string' ? Date.parse(value) : NaN));
    if (!Number.isFinite(ms)) fail('schedules/invalid-clock', 'clock must return a valid Date, epoch ms or ISO string', 500);
    return ms;
  }

  #newId(prefix) { return `${prefix}_${randomBytes(12).toString('hex')}`; }

  // ----- S-03 retry state helpers (persisted in append-only schedule_events) ----

  /** Validate an input `retryPolicy`; returns a normalized policy or null. */
  #retryPolicyInput(raw) {
    if (raw === undefined || raw === null) return null;
    try { return normalizeScheduleRetryPolicy(raw, this.retryPolicy); }
    catch (error) {
      fail('schedules/invalid-input', error?.message ?? 'retryPolicy is invalid', 400, {
        field: 'retryPolicy', ...(error?.field ? { retryPolicyField: error.field } : {}),
      });
    }
  }

  /** Effective retry policy for one schedule (latest stored override or service default). */
  #retryPolicyFor(scheduleId) {
    const row = this.db.prepare(`SELECT detail_json FROM schedule_events
      WHERE schedule_id = ? AND type = ? ORDER BY rowid DESC LIMIT 1`)
      .get(scheduleId, SCHEDULE_RETRY_EVENTS.policySet);
    if (!row) return this.retryPolicy;
    try {
      const detail = JSON.parse(row.detail_json ?? '{}');
      return normalizeScheduleRetryPolicy(detail?.policy, this.retryPolicy);
    } catch { return this.retryPolicy; }
  }

  /**
   * The persisted nextRetryAt gate for a retry attempt run, or null when the
   * run is not a scheduled retry. An unreadable gate fails CLOSED (infinite
   * wait) so a corrupted row can never turn into an immediate retry.
   */
  #retryGateForRun(runId) {
    let row;
    try {
      row = this.db.prepare(`SELECT detail_json FROM schedule_events
        WHERE run_id = ? AND type = ? ORDER BY rowid ASC LIMIT 1`)
        .get(runId, SCHEDULE_RETRY_EVENTS.scheduled);
    } catch { return null; }
    if (!row) return null;
    let detail = null;
    try { detail = JSON.parse(row.detail_json ?? '{}'); } catch { detail = null; }
    const ms = detail ? Date.parse(detail.nextRetryAt) : NaN;
    if (!detail || !Number.isFinite(ms)) {
      return { nextRetryAtMs: Number.POSITIVE_INFINITY, nextRetryAt: null, detail: detail ?? {}, invalid: true };
    }
    return { nextRetryAtMs: ms, nextRetryAt: detail.nextRetryAt, detail, invalid: false };
  }

  /**
   * Circuit breaker projection from persisted events + the consecutive failed
   * run streak. 'closed' (retries admitted), 'open' (cooldown: retries denied),
   * 'half_open' (cooldown elapsed: the next retry is a single probe).
   */
  #circuitState(scheduleId, nowMs) {
    const last = this.db.prepare(`SELECT type, detail_json FROM schedule_events
      WHERE schedule_id = ? AND type IN (?, ?) ORDER BY rowid DESC LIMIT 1`)
      .get(scheduleId, SCHEDULE_RETRY_EVENTS.breakerOpened, SCHEDULE_RETRY_EVENTS.breakerClosed);
    let openedUntilMs = null;
    if (last?.type === SCHEDULE_RETRY_EVENTS.breakerOpened) {
      try {
        const detail = JSON.parse(last.detail_json ?? '{}');
        openedUntilMs = Date.parse(detail?.openedUntil);
      } catch { openedUntilMs = null; }
    }
    const derived = circuitBreakerState({
      lastEventType: last?.type ?? null,
      openedUntilMs: Number.isFinite(openedUntilMs) ? openedUntilMs : Number.NaN,
      nowMs,
    });
    let consecutiveFailures = 0;
    try {
      consecutiveFailures = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM schedule_runs
        WHERE schedule_id = ? AND status = 'failed'
          AND rowid > COALESCE((SELECT MAX(rowid) FROM schedule_runs WHERE schedule_id = ? AND status = 'succeeded'), 0)`)
        .get(scheduleId, scheduleId)?.n ?? 0);
    } catch { consecutiveFailures = 0; }
    return {
      state: derived.state,
      openedUntil: Number.isFinite(openedUntilMs) ? iso(openedUntilMs) : null,
      consecutiveFailures,
    };
  }

  /** Rolling per-schedule retry budget usage for the policy window. */
  #retryBudget(scheduleId, nowMs, policy) {
    const windowStart = iso(nowMs - policy.windowMs);
    const used = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM schedule_events
      WHERE schedule_id = ? AND type = ? AND created_at >= ?`)
      .get(scheduleId, SCHEDULE_RETRY_EVENTS.scheduled, windowStart)?.n ?? 0);
    return {
      used, windowStart,
      remaining: Math.max(0, policy.maxRetriesPerWindow - used),
    };
  }

  /** Reason vocabulary for a retry attempt cancelled by another lifecycle path. */
  #retryCancelReason(errorText) {
    const text = String(errorText ?? '').toLowerCase();
    if (text.includes('expired')) return 'schedule_expired';
    if (text.includes('rule changed')) return 'rule_changed';
    if (text.includes('supersed')) return 'superseded';
    if (text.includes('deleted')) return 'schedule_deleted';
    if (text.includes('paused')) return 'paused';
    return 'cancelled';
  }

  /**
   * Cancel every still-queued retry attempt of this schedule that is waiting
   * on its persisted nextRetryAt gate. The occurrence returns to the terminal
   * `failed` state (completed_at set) unless another queued/running attempt
   * still owns it. Caller supplies the transaction and audit actor.
   */
  #cancelPendingRetries(schedule, reason, actorId, nowIso) {
    const rows = this.db.prepare(`SELECT r.id, r.occurrence_id, r.attempt FROM schedule_runs r
      WHERE r.schedule_id = ? AND r.status = 'queued'
        AND EXISTS (SELECT 1 FROM schedule_events e WHERE e.run_id = r.id AND e.type = ?)
      ORDER BY r.rowid ASC`).all(schedule.id, SCHEDULE_RETRY_EVENTS.scheduled);
    let cancelled = 0;
    for (const run of rows) {
      const updated = this.db.prepare(`UPDATE schedule_runs SET status = 'cancelled', finished_at = ?, error = ?
        WHERE id = ? AND status = 'queued'`).run(nowIso, `retry cancelled: ${reason}`, run.id);
      if (Number(updated.changes) !== 1) continue;
      this.db.prepare(`UPDATE schedule_occurrences SET status = 'failed', completed_at = ?, updated_at = ?
        WHERE id = ? AND status = 'queued'
          AND NOT EXISTS (SELECT 1 FROM schedule_runs WHERE occurrence_id = ? AND status IN ('queued', 'running'))`)
        .run(nowIso, nowIso, run.occurrence_id, run.occurrence_id);
      this.#event(schedule, SCHEDULE_RETRY_EVENTS.cancelled, {
        runId: run.id, attempt: run.attempt, reason,
      }, actorId, run.occurrence_id, run.id, nowIso);
      cancelled += 1;
    }
    return cancelled;
  }

  #transaction(work) {
    if (this.db.isTransaction === true) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = work(); this.db.exec('COMMIT'); return result; }
    catch (error) { try { this.db.exec('ROLLBACK'); } catch { /* no transaction active */ } throw error; }
  }

  #row(scheduleId) { return this.db.prepare('SELECT * FROM schedules WHERE id = ?').get(scheduleId) ?? null; }

  #requireSchedule(scheduleId) {
    const id = idField(scheduleId, 'scheduleId');
    const row = this.#row(id);
    if (!row) fail('schedules/not-found', 'schedule not found', 404, { scheduleId: id });
    return row;
  }

  /**
   * Fresh DB membership for a workspace (same legacy + normalized rules as
   * GoalService). Shared accounts are admitted only through the default-off
   * authorizeSharedActor adapter. Never trusts a caller-supplied tenant/role.
   */
  #membership(userId, workspaceId, projectId = null) {
    if (typeof userId !== 'string' || !userId) return null;
    const row = this.db.prepare(`SELECT w.id AS workspace_id, w.org_id AS org_id, o.tenant_id AS tenant_id,
        u.id AS user_id, u.status AS user_status, u.role AS user_role, u.tenant_id AS user_tenant_id,
        om.org_role AS legacy_role
      FROM workspaces w
      JOIN organizations o ON o.id = w.org_id
      JOIN users u ON u.id = ?
      LEFT JOIN org_members om ON om.org_id = w.org_id AND om.user_id = u.id
      WHERE w.id = ?`).get(userId, workspaceId);
    if (!row || row.user_status !== 'active' || row.user_tenant_id !== row.tenant_id) return null;
    const account = this.db.prepare('SELECT id, status FROM shall_accounts WHERE user_id = ?').get(userId);
    if (account) {
      if (account.status !== 'active') return null;
      const membership = this.db.prepare('SELECT id, status FROM shall_account_memberships WHERE account_id = ? AND organization_id = ?').get(account.id, row.org_id);
      if (!membership || membership.status !== 'active') return this.#sharedMembership(row, userId, workspaceId, projectId);
      const roles = this.db.prepare('SELECT role FROM shall_account_membership_roles WHERE membership_id = ?').all(membership.id).map((r) => r.role);
      return { ...row, roles, admin: roles.includes('org_owner') || roles.includes('org_admin') || row.user_role === 'platform_admin' };
    }
    if (!row.legacy_role) return null;
    const roles = [row.legacy_role];
    return { ...row, roles, admin: roles.includes('org_owner') || roles.includes('org_admin') || row.user_role === 'platform_admin' };
  }

  #sharedMembership(row, userId, workspaceId, projectId) {
    if (typeof this.authorizeSharedActor !== 'function') return null;
    let shared;
    try {
      shared = this.authorizeSharedActor(Object.freeze({
        userId, workspaceId, projectId: typeof projectId === 'string' && projectId ? projectId : null,
        organizationId: row.org_id, tenantId: row.tenant_id,
      }));
    } catch { return null; }
    if (shared === true) return { ...row, roles: [], admin: false };
    if (!shared || typeof shared !== 'object' || Array.isArray(shared)) return null;
    const roles = Array.isArray(shared.roles) ? shared.roles.filter((role) => typeof role === 'string') : [];
    return { ...row, roles, admin: shared.admin === true };
  }

  /** Read access: an active member of the schedule's workspace (or shared actor). Non-members see not-found. */
  #accessible(scheduleRow, actorId) {
    if (typeof actorId !== 'string' || !actorId) fail('schedules/invalid-input', 'actorId is required', 400, { field: 'actorId' });
    const membership = this.#membership(actorId, scheduleRow.workspace_id, scheduleRow.project_id ?? null);
    if (!membership) fail('schedules/not-found', 'schedule not found', 404, { scheduleId: scheduleRow.id });
    return membership;
  }

  /**
   * Mutation access: only the persisted schedule owner may change a schedule
   * (same actor identity rule as runNow/requestRunNowApproval:
   * owner_user_id === actorId). Membership is still required first so a
   * non-member keeps the indistinct 404; every other member (observer,
   * engineer project writer, admin) gets the fixed 403 schedules/owner-only.
   */
  #requireOwner(scheduleRow, actorId, action) {
    const membership = this.#accessible(scheduleRow, actorId);
    if (scheduleRow.owner_user_id !== actorId) {
      fail('schedules/owner-only', `only the schedule owner may ${action}`, 403, { scheduleId: scheduleRow.id });
    }
    return membership;
  }

  /**
   * Conservative stop-control barrier projection for a manual admission. It
   * mirrors the global/project/workspace rows the delivery projection reports
   * and additionally fails closed for an account-scoped gate that could cover
   * the schedule owner in this workspace. Task/agent-scoped gates cannot be
   * known before a prompt exists and remain enforced by the prompt_runs DB
   * triggers at materialization/claim time. A store without the optional
   * runtime projection table (direct service use only) has no barrier rows.
   */
  #stopControlBarrier(row) {
    if (!row || typeof row.workspace_id !== 'string' || !row.workspace_id) return false;
    let accountId = null;
    try {
      accountId = this.db.prepare('SELECT id FROM shall_accounts WHERE user_id = ?').get(row.owner_user_id)?.id ?? null;
    } catch { accountId = null; }
    try {
      const hit = this.db.prepare(`SELECT 1 AS hit FROM stop_control_gates g
        WHERE g.scope_type = 'global'
           OR (g.scope_type = 'project' AND g.scope_id = ?)
           OR (g.scope_type = 'workspace' AND g.scope_id = ?)
           OR (g.scope_type = 'account' AND (
                (g.scope_id = ? AND ? IS NOT NULL)
                OR EXISTS (SELECT 1 FROM shall_account_memberships am
                           JOIN workspaces w ON w.org_id = am.organization_id
                           WHERE am.account_id = g.scope_id AND am.status = 'active' AND w.id = ?)
                OR (g.scope_id = ? AND EXISTS (
                      SELECT 1 FROM org_members om JOIN workspaces w ON w.org_id = om.org_id
                      WHERE om.user_id = ? AND w.id = ?))
              ))
        LIMIT 1`).get(
        row.project_id ?? '', row.workspace_id,
        accountId, accountId, row.workspace_id,
        `acc_${row.owner_user_id}`, row.owner_user_id, row.workspace_id,
      );
      return Boolean(hit);
    } catch (error) {
      if (/no such table:\s*stop_control_gates/i.test(String(error?.message ?? ''))) return false;
      throw error;
    }
  }

  #runNowResult(schedule, occurrence, run, idempotent) {
    return {
      scheduleId: schedule.id,
      occurrenceId: occurrence.id,
      runId: run.id,
      attempt: run.attempt,
      status: run.status,
      requiresApproval: Boolean(run.requires_approval),
      queuedAt: run.queued_at,
      idempotent: Boolean(idempotent),
      executorInvoked: false,
      // Deliberately not the full ledger view: omit idempotency_key, raw
      // caller reason and any free-text run.error from this admission reply.
      run: {
        id: run.id, scheduleId: run.schedule_id, occurrenceId: run.occurrence_id,
        attempt: run.attempt, status: run.status, requiresApproval: Boolean(run.requires_approval),
        queuedAt: run.queued_at, startedAt: run.started_at ?? null, finishedAt: run.finished_at ?? null,
      },
      occurrence: this.#occurrenceView(occurrence),
    };
  }

  #scopeForInput(input, actorId) {
    const projectId = typeof input.projectId === 'string' && input.projectId.trim() ? input.projectId.trim() : null;
    let workspaceId = typeof input.workspaceId === 'string' && input.workspaceId.trim() ? input.workspaceId.trim() : null;
    if (projectId) {
      const project = this.db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(projectId);
      if (!project) fail('schedules/project-not-found', 'project not found', 404, { projectId });
      if (workspaceId && workspaceId !== project.workspace_id) {
        fail('schedules/workspace-project-mismatch', 'workspaceId does not match the workspace of the named project', 409, { workspaceId, projectId });
      }
      workspaceId = project.workspace_id;
    }
    if (!workspaceId) fail('schedules/workspace-required', 'workspaceId or projectId is required', 400, { field: 'workspaceId' });
    const membership = this.#membership(actorId, workspaceId, projectId);
    if (!membership) fail('schedules/workspace-not-found', 'workspace not found for this actor', 404, { workspaceId });
    return { workspaceId, projectId, membership };
  }

  #parsed(row) {
    return {
      recurrence: parseJsonOr(row.recurrence_json, null),
      quietHours: row.quiet_hours_json ? parseJsonOr(row.quiet_hours_json, null) : null,
    };
  }

  #statusOf(row, nowMs) {
    if (row.deleted_at) return 'deleted';
    if (row.state === 'paused') return 'paused';
    if (row.expires_at && nowMs >= Date.parse(row.expires_at)) return 'expired';
    return 'active';
  }

  #occurrenceView(row) {
    return {
      id: row.id, scheduleId: row.schedule_id, nominalAt: row.nominal_at, scheduledFor: row.scheduled_for,
      status: row.status, catchUp: Boolean(row.catch_up), createdAt: row.created_at,
      updatedAt: row.updated_at, completedAt: row.completed_at ?? null,
    };
  }

  #runView(row) {
    return {
      id: row.id, scheduleId: row.schedule_id, occurrenceId: row.occurrence_id, attempt: row.attempt,
      status: row.status, idempotencyKey: row.idempotency_key, catchUp: Boolean(row.catch_up),
      requiresApproval: Boolean(row.requires_approval), queuedAt: row.queued_at,
      startedAt: row.started_at ?? null, finishedAt: row.finished_at ?? null, error: row.error ?? null,
    };
  }

  #eventView(row) {
    return {
      id: row.id, scheduleId: row.schedule_id, occurrenceId: row.occurrence_id ?? null,
      runId: row.run_id ?? null, type: row.type, actorUserId: row.actor_user_id ?? null,
      detail: parseJsonOr(row.detail_json, {}), createdAt: row.created_at,
    };
  }

  #event(schedule, type, detail = {}, actorId = null, occurrenceId = null, runId = null, at = null) {
    const id = this.#newId('sevt');
    const createdAt = at ?? iso(this.#clockMs());
    const payload = { scheduleId: schedule.id, workspaceId: schedule.workspace_id, ...detail };
    this.db.prepare(`INSERT INTO schedule_events (id, schedule_id, occurrence_id, run_id, type, actor_user_id, detail_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, schedule.id, occurrenceId, runId, type, actorId ?? null, JSON.stringify(payload), createdAt);
    this.db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(id, createdAt, schedule.tenant_id, actorId ?? null, schedule.project_id ?? null,
        `${SCHEDULE_AUDIT_PREFIX}${type}`, JSON.stringify(payload));
    return id;
  }

  /** Next `count` occurrences (from an inclusive effective-time floor), respecting owner skips. */
  #upcomingSlots(row, fromMs, count) {
    const parsed = this.#parsed(row);
    const rows = this.db.prepare('SELECT id, nominal_at, scheduled_for, status, catch_up FROM schedule_occurrences WHERE schedule_id = ?').all(row.id);
    const byId = new Map(rows.map((entry) => [entry.id, entry]));
    // Only an explicit owner skip suppresses a future grid slot. Rows that were
    // cancelled by a rule edit can be reinstated when the current rule yields
    // the same occurrence id again.
    const skipIds = new Set(rows.filter((entry) => entry.status === 'skipped').map((entry) => entry.id));
    const startsAtMs = Date.parse(row.starts_at);
    const expiresAtMs = row.expires_at ? Date.parse(row.expires_at) : null;
    const { slots } = enumerateOccurrenceSlots({
      timeZone: row.timezone, recurrence: parsed.recurrence, startsAtMs, expiresAtMs,
      quietHours: parsed.quietHours, notBeforeMs: fromMs, count, scheduleId: row.id, skipIds,
    });
    return slots.map((slot) => {
      const existing = byId.get(slot.occurrenceId);
      return {
        ...slot,
        persistedStatus: existing?.status ?? null,
        catchUp: existing ? Boolean(existing.catch_up) : false,
      };
    });
  }

  #view(row, nowMs) {
    const parsed = this.#parsed(row);
    const status = this.#statusOf(row, nowMs);
    return {
      id: row.id, ownerUserId: row.owner_user_id, tenantId: row.tenant_id,
      workspaceId: row.workspace_id, projectId: row.project_id ?? null,
      title: row.title, instructions: row.instructions ?? null,
      timezone: row.timezone, recurrence: parsed.recurrence,
      startsAt: row.starts_at, expiresAt: row.expires_at ?? null,
      quietHours: parsed.quietHours,
      actionSafety: row.action_safety, overlapPolicy: row.overlap_policy,
      failurePolicy: row.failure_policy, failureMaxRetries: row.failure_max_retries,
      retryPolicy: this.#retryPolicyFor(row.id),
      missedRunPolicy: row.missed_run_policy, state: row.state,
      status,
      pausedAt: row.paused_at ?? null, pausedBy: row.paused_by ?? null, pauseReason: row.pause_reason ?? null,
      revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at,
      deletedAt: row.deleted_at ?? null, deletedBy: row.deleted_by ?? null,
      nextOccurrences: status === 'deleted' ? [] : this.#upcomingSlots(row, nowMs, SCHEDULE_PENDING_AHEAD),
    };
  }

  #insertOccurrenceIfMissing(scheduleId, slot, nowIso) {
    const existing = this.db.prepare('SELECT id, status FROM schedule_occurrences WHERE id = ?').get(slot.occurrenceId);
    if (existing) return existing;
    // UNIQUE(schedule_id, nominal_at) is shared with manual run-now rows (id in
    // the `occ_now_` namespace). A legacy/fallback collision must never throw
    // and wedge tick(): adopt the row that already owns this grid instant.
    const atInstant = this.db.prepare('SELECT id, status FROM schedule_occurrences WHERE schedule_id = ? AND nominal_at = ?')
      .get(scheduleId, slot.nominalAt);
    if (atInstant) return atInstant;
    this.db.prepare(`INSERT INTO schedule_occurrences
        (id, schedule_id, nominal_at, scheduled_for, status, catch_up, created_at, updated_at, completed_at)
        VALUES (?, ?, ?, ?, 'pending', 0, ?, ?, NULL)`)
      .run(slot.occurrenceId, scheduleId, slot.nominalAt, slot.scheduledFor, nowIso, nowIso);
    return { id: slot.occurrenceId, status: 'pending' };
  }

  /** Persist the next 3 upcoming occurrences (materializing pending rows idempotently). */
  #ensureUpcoming(row, nowMs) {
    if (!row || row.deleted_at) return [];
    const nowIso = iso(nowMs);
    const slots = this.#upcomingSlots(row, nowMs, SCHEDULE_PENDING_AHEAD);
    for (const slot of slots) {
      const existing = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ?').get(slot.occurrenceId);
      if (!existing) {
        this.#insertOccurrenceIfMissing(row.id, slot, nowIso);
        continue;
      }
      if (existing.status === 'pending' && existing.scheduled_for !== slot.scheduledFor) {
        this.db.prepare('UPDATE schedule_occurrences SET scheduled_for = ?, updated_at = ? WHERE id = ? AND status = ?')
          .run(slot.scheduledFor, nowIso, existing.id, 'pending');
      } else if (existing.status === 'cancelled') {
        // A rule edit cancelled this pending row; a later edit made the same
        // grid slot valid again. Reinstating is a forward status transition.
        this.db.prepare(`UPDATE schedule_occurrences SET status = 'pending', scheduled_for = ?, catch_up = 0,
            completed_at = NULL, updated_at = ? WHERE id = ? AND status = 'cancelled'`)
          .run(slot.scheduledFor, nowIso, existing.id);
        this.#event(row, 'reinstated', { occurrenceId: existing.id, scheduledFor: slot.scheduledFor }, null, existing.id, null, nowIso);
      }
    }
    return slots;
  }

  #reconcilePending(row, nowMs) {
    const nowIso = iso(nowMs);
    const pending = this.db.prepare("SELECT id, scheduled_for FROM schedule_occurrences WHERE schedule_id = ? AND status = 'pending'").all(row.id);
    const keep = new Set(this.#upcomingSlots(row, nowMs, SCHEDULE_PENDING_AHEAD).map((slot) => slot.occurrenceId));
    for (const entry of pending) {
      if (keep.has(entry.id)) continue;
      this.db.prepare(`UPDATE schedule_occurrences SET status = 'cancelled', completed_at = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'`).run(nowIso, nowIso, entry.id);
      this.#event(row, 'cancelled', { reason: 'rescheduled', scheduledFor: entry.scheduled_for }, null, entry.id, null, nowIso);
    }
  }

  // ----- create / read ---------------------------------------------------------------

  create(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'schedule input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    const { workspaceId, projectId, membership } = this.#scopeForInput(input, actorId);
    const requestKey = input.idempotencyKey === undefined || input.idempotencyKey === null
      ? null : textField(input.idempotencyKey, 'idempotencyKey', { max: 160 });
    if (requestKey) {
      const existing = this.db.prepare('SELECT * FROM schedules WHERE owner_user_id = ? AND request_key = ?').get(actorId, requestKey);
      if (existing) return { ...this.#view(existing, nowMs), deduplicated: true };
    }
    const title = textField(input.title, 'title', { required: true, max: 200 });
    const instructions = input.instructions === undefined || input.instructions === null
      ? null : textField(input.instructions, 'instructions', { max: 8000 });
    const timezone = timeZoneField(input.timezone);
    const startsAtMs = input.startsAt === undefined || input.startsAt === null ? nowMs : instantField(input.startsAt, 'startsAt', { required: true });
    const expiresAtMs = instantField(input.expiresAt, 'expiresAt');
    if (expiresAtMs != null && expiresAtMs <= startsAtMs) {
      fail('schedules/invalid-input', 'expiresAt must be after startsAt', 400, { field: 'expiresAt' });
    }
    const recurrence = normalizeRecurrenceRule(input.recurrence, startsAtMs, timezone);
    const quietHours = normalizeQuietHours(input.quietHours) ?? null;
    const actionSafety = enumField(input.actionSafety, 'actionSafety', SCHEDULE_ACTION_SAFETY, 'safe');
    const overlapPolicy = enumField(input.overlapPolicy, 'overlapPolicy', SCHEDULE_OVERLAP_POLICIES, 'skip');
    const failurePolicy = enumField(input.failurePolicy, 'failurePolicy', SCHEDULE_FAILURE_POLICIES, 'retry');
    const failureMaxRetries = input.failureMaxRetries === undefined || input.failureMaxRetries === null ? 1 : input.failureMaxRetries;
    if (!Number.isInteger(failureMaxRetries) || failureMaxRetries < 0 || failureMaxRetries > 10) {
      fail('schedules/invalid-input', 'failureMaxRetries must be an integer between 0 and 10', 400, { field: 'failureMaxRetries' });
    }
    // S-03: optional per-schedule backoff/jitter/budget/breaker override.
    const retryPolicyOverride = this.#retryPolicyInput(input.retryPolicy);
    const missedRunPolicy = enumField(input.missedRunPolicy, 'missedRunPolicy', SCHEDULE_MISSED_RUN_POLICIES, 'catch_up_once');
    if (actionSafety === 'external_write' && overlapPolicy === 'replace') {
      fail('schedules/unsafe-policy', 'overlapPolicy "replace" is only allowed for safe tasks', 400, { field: 'overlapPolicy' });
    }
    const scheduleId = this.#newId('sched');
    return this.#transaction(() => {
      this.db.prepare(`INSERT INTO schedules
          (id, owner_user_id, tenant_id, workspace_id, project_id, title, instructions, timezone, recurrence_json,
           starts_at, expires_at, quiet_hours_json, action_safety, overlap_policy, failure_policy,
           failure_max_retries, missed_run_policy, state, revision, request_key, created_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?)`)
        .run(scheduleId, actorId, membership.tenant_id, workspaceId, projectId, title, instructions, timezone,
          JSON.stringify(recurrence), iso(startsAtMs), expiresAtMs == null ? null : iso(expiresAtMs),
          quietHours == null ? null : JSON.stringify(quietHours), actionSafety, overlapPolicy, failurePolicy,
          failureMaxRetries, missedRunPolicy, requestKey, actorId, nowIso, nowIso);
      const row = this.#row(scheduleId);
      this.#event(row, 'created', {
        revision: 1, title, timezone, actionSafety, overlapPolicy, missedRunPolicy,
        startsAt: row.starts_at, expiresAt: row.expires_at ?? null,
      }, actorId, null, null, nowIso);
      if (retryPolicyOverride) {
        this.#event(row, SCHEDULE_RETRY_EVENTS.policySet, { policy: retryPolicyOverride }, actorId, null, null, nowIso);
      }
      this.#ensureUpcoming(row, nowMs);
      return { ...this.#view(this.#row(scheduleId), nowMs), deduplicated: false };
    });
  }

  /** Read one schedule (including soft-deleted history) for an authorized member. */
  get(input = {}) {
    const actorId = idField(input.actorId, 'actorId');
    const row = this.#requireSchedule(input.scheduleId);
    this.#accessible(row, actorId);
    return this.#view(row, this.#clockMs());
  }

  list(input = {}) {
    const actorId = idField(input.actorId, 'actorId');
    const nowMs = this.#clockMs();
    const stateFilter = input.state === undefined || input.state === null || input.state === ''
      ? null : String(input.state);
    const allowedStates = new Set([...SCHEDULE_STATUSES, 'all']);
    if (stateFilter && !allowedStates.has(stateFilter)) {
      fail('schedules/invalid-input', `state must be one of ${[...allowedStates].join(', ')}`, 400, { field: 'state' });
    }
    const includeDeleted = input.includeDeleted === true || stateFilter === 'deleted';
    let workspaceId = typeof input.workspaceId === 'string' && input.workspaceId.trim() ? input.workspaceId.trim() : null;
    let projectId = typeof input.projectId === 'string' && input.projectId.trim() ? input.projectId.trim() : null;
    if (projectId && !workspaceId) {
      const project = this.db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(projectId);
      if (!project) fail('schedules/project-not-found', 'project not found', 404, { projectId });
      workspaceId = project.workspace_id;
    }
    if (workspaceId) {
      const membership = this.#membership(actorId, workspaceId, projectId);
      if (!membership) fail('schedules/workspace-not-found', 'workspace not found for this actor', 404, { workspaceId });
    }
    const rows = this.db.prepare('SELECT * FROM schedules ORDER BY updated_at DESC, id ASC').all();
    const items = [];
    for (const row of rows) {
      if (row.deleted_at && !includeDeleted) continue;
      if (workspaceId && row.workspace_id !== workspaceId) continue;
      if (projectId && (row.project_id ?? null) !== projectId) continue;
      if (input.ownerUserId != null && row.owner_user_id !== input.ownerUserId) continue;
      const status = this.#statusOf(row, nowMs);
      if (stateFilter && stateFilter !== 'all' && status !== stateFilter) continue;
      if (!includeDeleted && status === 'deleted') continue;
      if (!this.#membership(actorId, row.workspace_id, row.project_id ?? null)) continue;
      items.push(this.#view(row, nowMs));
    }
    return { items, total: items.length };
  }

  /** Stateless next-N preview for a proposed rule; same validation as create. */
  preview(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'preview input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    this.#scopeForInput(input, actorId);
    const nowMs = this.#clockMs();
    const timezone = timeZoneField(input.timezone);
    const startsAtMs = input.startsAt === undefined || input.startsAt === null ? nowMs : instantField(input.startsAt, 'startsAt', { required: true });
    const expiresAtMs = instantField(input.expiresAt, 'expiresAt');
    if (expiresAtMs != null && expiresAtMs <= startsAtMs) {
      fail('schedules/invalid-input', 'expiresAt must be after startsAt', 400, { field: 'expiresAt' });
    }
    const recurrence = normalizeRecurrenceRule(input.recurrence, startsAtMs, timezone);
    const quietHours = normalizeQuietHours(input.quietHours) ?? null;
    const fromMs = input.from === undefined || input.from === null ? nowMs : instantField(input.from, 'from', { required: true });
    const count = input.count === undefined || input.count === null ? SCHEDULE_DEFAULT_PREVIEW_COUNT : input.count;
    if (!Number.isInteger(count) || count < 1 || count > SCHEDULE_MAX_PREVIEW_COUNT) {
      fail('schedules/invalid-input', `count must be an integer between 1 and ${SCHEDULE_MAX_PREVIEW_COUNT}`, 400, { field: 'count' });
    }
    const { slots, truncated } = enumerateOccurrenceSlots({
      timeZone: timezone, recurrence, startsAtMs, expiresAtMs, quietHours,
      notBeforeMs: fromMs, count,
    });
    return { timezone, from: iso(fromMs), count, occurrences: slots, truncated };
  }

  // ----- update / state transitions ------------------------------------------------

  #checkExpectedRevision(row, expectedRevision) {
    if (expectedRevision === undefined || expectedRevision === null) return;
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) {
      fail('schedules/invalid-input', 'expectedRevision must be a positive integer', 400, { field: 'expectedRevision' });
    }
    if (row.revision !== expectedRevision) {
      fail('schedules/stale-revision', 'the schedule changed since it was read', 409, {
        expectedRevision, revision: row.revision,
      });
    }
  }

  update(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'update input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    const row = this.#requireSchedule(input.scheduleId);
    this.#requireOwner(row, actorId, 'update a schedule');
    if (row.deleted_at) fail('schedules/deleted', 'a deleted schedule cannot be updated', 409, { scheduleId: row.id });
    this.#checkExpectedRevision(row, input.expectedRevision);
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    const has = (key) => hasOwn(input, key) && input[key] !== undefined;
    const updatable = ['title', 'instructions', 'timezone', 'recurrence', 'startsAt', 'expiresAt', 'quietHours',
      'actionSafety', 'overlapPolicy', 'failurePolicy', 'failureMaxRetries', 'retryPolicy', 'missedRunPolicy'];
    if (!updatable.some(has)) fail('schedules/invalid-input', 'no updatable field was provided', 400);
    const parsed = this.#parsed(row);
    const title = has('title') ? textField(input.title, 'title', { required: true, max: 200 }) : row.title;
    const instructions = has('instructions')
      ? (input.instructions === null ? null : textField(input.instructions, 'instructions', { max: 8000 }))
      : (row.instructions ?? null);
    const timezone = has('timezone') ? timeZoneField(input.timezone) : row.timezone;
    const startsAtMs = has('startsAt') ? instantField(input.startsAt, 'startsAt', { required: true }) : Date.parse(row.starts_at);
    const expiresAtMs = has('expiresAt')
      ? instantField(input.expiresAt, 'expiresAt') : (row.expires_at ? Date.parse(row.expires_at) : null);
    if (expiresAtMs != null && expiresAtMs <= startsAtMs) {
      fail('schedules/invalid-input', 'expiresAt must be after startsAt', 400, { field: 'expiresAt' });
    }
    const quietHours = has('quietHours') ? (normalizeQuietHours(input.quietHours) ?? null) : parsed.quietHours;
    const recurrence = has('recurrence')
      ? normalizeRecurrenceRule(input.recurrence, startsAtMs, timezone)
      : parsed.recurrence;
    // If only startsAt/timezone changed, the stored normalized rule is already
    // explicit (hour/minute/day defaults are stored), so it is reused as-is.
    const actionSafety = has('actionSafety') ? enumField(input.actionSafety, 'actionSafety', SCHEDULE_ACTION_SAFETY, 'safe') : row.action_safety;
    const overlapPolicy = has('overlapPolicy') ? enumField(input.overlapPolicy, 'overlapPolicy', SCHEDULE_OVERLAP_POLICIES, 'skip') : row.overlap_policy;
    const failurePolicy = has('failurePolicy') ? enumField(input.failurePolicy, 'failurePolicy', SCHEDULE_FAILURE_POLICIES, 'retry') : row.failure_policy;
    const failureMaxRetries = has('failureMaxRetries')
      ? input.failureMaxRetries : row.failure_max_retries;
    if (!Number.isInteger(failureMaxRetries) || failureMaxRetries < 0 || failureMaxRetries > 10) {
      fail('schedules/invalid-input', 'failureMaxRetries must be an integer between 0 and 10', 400, { field: 'failureMaxRetries' });
    }
    // A later `retryPolicy: null` resets to the service-level default.
    const retryPolicyUpdate = has('retryPolicy')
      ? (input.retryPolicy === null ? this.retryPolicy : this.#retryPolicyInput(input.retryPolicy))
      : undefined;
    const missedRunPolicy = has('missedRunPolicy')
      ? enumField(input.missedRunPolicy, 'missedRunPolicy', SCHEDULE_MISSED_RUN_POLICIES, 'catch_up_once')
      : row.missed_run_policy;
    if (actionSafety === 'external_write' && overlapPolicy === 'replace') {
      fail('schedules/unsafe-policy', 'overlapPolicy "replace" is only allowed for safe tasks', 400, { field: 'overlapPolicy' });
    }
    const shapeChanged = timezone !== row.timezone
      || !jsonEqual(recurrence, parsed.recurrence)
      || startsAtMs !== Date.parse(row.starts_at)
      || expiresAtMs !== (row.expires_at ? Date.parse(row.expires_at) : null)
      || !jsonEqual(quietHours, parsed.quietHours);
    return this.#transaction(() => {
      const result = this.db.prepare(`UPDATE schedules SET title = ?, instructions = ?, timezone = ?, recurrence_json = ?,
          starts_at = ?, expires_at = ?, quiet_hours_json = ?, action_safety = ?, overlap_policy = ?,
          failure_policy = ?, failure_max_retries = ?, missed_run_policy = ?, revision = revision + 1, updated_at = ?
        WHERE id = ? AND revision = ?`)
        .run(title, instructions, timezone, JSON.stringify(recurrence), iso(startsAtMs),
          expiresAtMs == null ? null : iso(expiresAtMs), quietHours == null ? null : JSON.stringify(quietHours),
          actionSafety, overlapPolicy, failurePolicy, failureMaxRetries, missedRunPolicy, nowIso, row.id, row.revision);
      if (Number(result.changes) !== 1) {
        fail('schedules/stale-revision', 'the schedule changed since it was read', 409, { scheduleId: row.id });
      }
      let updated = this.#row(row.id);
      if (shapeChanged) this.#reconcilePending(updated, nowMs);
      updated = this.#row(row.id);
      if (retryPolicyUpdate) {
        this.#event(updated, SCHEDULE_RETRY_EVENTS.policySet, { policy: retryPolicyUpdate }, actorId, null, null, nowIso);
      }
      // A waiting retry belongs to the old rule/policy/action class: cancel it
      // so a paused/retargeted/approval-required schedule can never burn through
      // a stale backoff or auto-replay under a changed safety class.
      if (shapeChanged || actionSafety !== row.action_safety
        || failurePolicy !== row.failure_policy
        || failureMaxRetries !== row.failure_max_retries) {
        this.#cancelPendingRetries(updated, 'schedule_changed', actorId, nowIso);
      }
      this.#ensureUpcoming(updated, nowMs);
      this.#event(updated, 'updated', {
        revision: updated.revision,
        changed: updatable.filter(has),
        ruleChanged: shapeChanged,
      }, actorId, null, null, nowIso);
      return this.#view(this.#row(row.id), nowMs);
    });
  }

  pause(input = {}) {
    const actorId = idField(input.actorId, 'actorId');
    const row = this.#requireSchedule(input.scheduleId);
    this.#requireOwner(row, actorId, 'pause a schedule');
    if (row.deleted_at) fail('schedules/deleted', 'a deleted schedule cannot be paused', 409, { scheduleId: row.id });
    this.#checkExpectedRevision(row, input.expectedRevision);
    const reason = input.reason === undefined || input.reason === null ? null : textField(input.reason, 'reason', { max: 500 });
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    if (row.state === 'paused') return this.#view(row, nowMs); // idempotent
    return this.#transaction(() => {
      const result = this.db.prepare(`UPDATE schedules SET state = 'paused', paused_at = ?, paused_by = ?, pause_reason = ?,
          revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ? AND state = 'active'`)
        .run(nowIso, actorId, reason, nowIso, row.id, row.revision);
      if (Number(result.changes) !== 1) fail('schedules/stale-revision', 'the schedule changed since it was read', 409, { scheduleId: row.id });
      const updated = this.#row(row.id);
      this.#event(updated, 'paused', { revision: updated.revision, reason }, actorId, null, null, nowIso);
      // S-03: pause cancels waiting retries (they never resume automatically).
      // Ordinary queued runs keep the existing pause/resume freeze semantics.
      this.#cancelPendingRetries(updated, 'paused', actorId, nowIso);
      return this.#view(updated, nowMs);
    });
  }

  resume(input = {}) {
    const actorId = idField(input.actorId, 'actorId');
    const row = this.#requireSchedule(input.scheduleId);
    this.#requireOwner(row, actorId, 'resume a schedule');
    if (row.deleted_at) fail('schedules/deleted', 'a deleted schedule cannot be resumed', 409, { scheduleId: row.id });
    this.#checkExpectedRevision(row, input.expectedRevision);
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    if (row.state === 'active') return this.#view(row, nowMs); // idempotent
    return this.#transaction(() => {
      const result = this.db.prepare(`UPDATE schedules SET state = 'active', paused_at = NULL, paused_by = NULL,
          pause_reason = NULL, revision = revision + 1, updated_at = ? WHERE id = ? AND revision = ? AND state = 'paused'`)
        .run(nowIso, row.id, row.revision);
      if (Number(result.changes) !== 1) fail('schedules/stale-revision', 'the schedule changed since it was read', 409, { scheduleId: row.id });
      let updated = this.#row(row.id);
      // Occurrences that became due while paused are recorded as missed: resume
      // never replays paused backlog and never consumes a catch-up.
      const dueWhilePaused = this.db.prepare(`SELECT * FROM schedule_occurrences
        WHERE schedule_id = ? AND status = 'pending' AND scheduled_for <= ? ORDER BY scheduled_for ASC`).all(updated.id, nowIso);
      for (const occurrence of dueWhilePaused) {
        this.db.prepare(`UPDATE schedule_occurrences SET status = 'missed', completed_at = ?, updated_at = ?
          WHERE id = ? AND status = 'pending'`).run(nowIso, nowIso, occurrence.id);
        this.#event(updated, 'missed', { reason: 'paused', scheduledFor: occurrence.scheduled_for }, actorId, occurrence.id, null, nowIso);
      }
      this.#ensureUpcoming(updated, nowMs);
      this.#event(this.#row(row.id), 'resumed', { revision: updated.revision }, actorId, null, null, nowIso);
      updated = this.#row(row.id);
      return this.#view(updated, nowMs);
    });
  }

  /** Skip exactly one occurrence (by its unique occurrenceId). Idempotent. */
  skip(input = {}) {
    const actorId = idField(input.actorId, 'actorId');
    const row = this.#requireSchedule(input.scheduleId);
    this.#requireOwner(row, actorId, 'skip an occurrence of a schedule');
    if (row.deleted_at) fail('schedules/deleted', 'a deleted schedule cannot skip an occurrence', 409, { scheduleId: row.id });
    this.#checkExpectedRevision(row, input.expectedRevision);
    const occurrenceId = idField(input.occurrenceId, 'occurrenceId', { max: 200 });
    const occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ? AND schedule_id = ?').get(occurrenceId, row.id);
    if (!occurrence) fail('schedules/occurrence-not-found', 'occurrence not found for this schedule', 404, { occurrenceId });
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    if (occurrence.status === 'skipped') {
      return { schedule: this.#view(row, nowMs), occurrence: this.#occurrenceView(occurrence) };
    }
    if (!['pending', 'queued'].includes(occurrence.status)) {
      fail('schedules/occurrence-not-skippable', `occurrence in status "${occurrence.status}" cannot be skipped`, 409, {
        occurrenceId, status: occurrence.status,
      });
    }
    return this.#transaction(() => {
      if (occurrence.status === 'queued') {
        const queuedRuns = this.db.prepare(`SELECT id, attempt FROM schedule_runs
          WHERE occurrence_id = ? AND status = 'queued'`).all(occurrenceId);
        for (const queuedRun of queuedRuns) {
          if (this.#retryGateForRun(queuedRun.id)) {
            this.#event(row, SCHEDULE_RETRY_EVENTS.cancelled, {
              runId: queuedRun.id, attempt: queuedRun.attempt, reason: 'occurrence_skipped_by_owner',
            }, actorId, occurrenceId, queuedRun.id, nowIso);
          }
        }
        this.db.prepare(`UPDATE schedule_runs SET status = 'cancelled', finished_at = ?, error = ?
          WHERE occurrence_id = ? AND status = 'queued'`).run(nowIso, 'occurrence skipped by owner', occurrenceId);
      }
      this.db.prepare(`UPDATE schedule_occurrences SET status = 'skipped', completed_at = ?, updated_at = ?
        WHERE id = ? AND status = ?`).run(nowIso, nowIso, occurrenceId, occurrence.status);
      const updatedOccurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ?').get(occurrenceId);
      const updatedSchedule = this.#row(row.id);
      this.#ensureUpcoming(updatedSchedule, nowMs);
      this.#event(updatedSchedule, 'skipped', {
        occurrenceId, nominalAt: occurrence.nominal_at, scheduledFor: occurrence.scheduled_for,
        previousStatus: occurrence.status,
      }, actorId, occurrenceId, null, nowIso);
      return { schedule: this.#view(this.#row(row.id), nowMs), occurrence: this.#occurrenceView(updatedOccurrence) };
    });
  }

  delete(input = {}) {
    const actorId = idField(input.actorId, 'actorId');
    const row = this.#requireSchedule(input.scheduleId);
    this.#requireOwner(row, actorId, 'delete a schedule');
    this.#checkExpectedRevision(row, input.expectedRevision);
    const nowMs = this.#clockMs();
    if (row.deleted_at) return this.#view(row, nowMs); // idempotent
    const nowIso = iso(nowMs);
    const reason = input.reason === undefined || input.reason === null ? null : textField(input.reason, 'reason', { max: 500 });
    return this.#transaction(() => {
      const result = this.db.prepare(`UPDATE schedules SET deleted_at = ?, deleted_by = ?, revision = revision + 1, updated_at = ?
        WHERE id = ? AND revision = ? AND deleted_at IS NULL`).run(nowIso, actorId, nowIso, row.id, row.revision);
      if (Number(result.changes) !== 1) fail('schedules/stale-revision', 'the schedule changed since it was read', 409, { scheduleId: row.id });
      const updated = this.#row(row.id);
      const cancellable = this.db.prepare(`SELECT * FROM schedule_occurrences
        WHERE schedule_id = ? AND status IN ('pending', 'queued') ORDER BY scheduled_for ASC`).all(row.id);
      for (const occurrence of cancellable) {
        const queuedRuns = this.db.prepare(`SELECT id, attempt FROM schedule_runs
          WHERE occurrence_id = ? AND status = 'queued'`).all(occurrence.id);
        for (const queuedRun of queuedRuns) {
          if (this.#retryGateForRun(queuedRun.id)) {
            this.#event(updated, SCHEDULE_RETRY_EVENTS.cancelled, {
              runId: queuedRun.id, attempt: queuedRun.attempt, reason: 'schedule_deleted',
            }, actorId, occurrence.id, queuedRun.id, nowIso);
          }
        }
        this.db.prepare(`UPDATE schedule_runs SET status = 'cancelled', finished_at = ?, error = ?
          WHERE occurrence_id = ? AND status = 'queued'`).run(nowIso, 'schedule deleted', occurrence.id);
        this.db.prepare(`UPDATE schedule_occurrences SET status = 'cancelled', completed_at = ?, updated_at = ?
          WHERE id = ? AND status IN ('pending', 'queued')`).run(nowIso, nowIso, occurrence.id);
        this.#event(updated, 'cancelled', { reason: 'schedule_deleted', nominalAt: occurrence.nominal_at }, actorId, occurrence.id, null, nowIso);
      }
      this.#event(updated, 'deleted', { revision: updated.revision, reason, cancelledOccurrences: cancellable.length }, actorId, null, null, nowIso);
      return this.#view(this.#row(row.id), nowMs);
    });
  }

  /**
   * Append-only events + occurrence/run ledgers. Without a `query` (the legacy
   * call and `GET .../history` with no query string) the full ledger arrays are
   * returned exactly as before. With a non-empty `query` the same data is
   * returned as a bounded, cursor-paged read: each of events/occurrences/runs
   * carries at most `limit` items in the legacy order (keyset, never OFFSET),
   * with per-ledger `total`/`returned`/`hasMore`, plus an opaque `nextCursor`
   * while any ledger has more. Read-only: SELECT only, no clock side effects.
   */
  history(input = {}) {
    const actorId = idField(input.actorId, 'actorId');
    const row = this.#requireSchedule(input.scheduleId);
    this.#accessible(row, actorId);
    const nowMs = this.#clockMs();
    if (input.query !== undefined && input.query !== null) {
      const pageQuery = parseScheduleHistoryQuery(input.query);
      if (pageQuery) return this.#historyPage(row, pageQuery, nowMs);
    }
    const events = this.db.prepare('SELECT * FROM schedule_events WHERE schedule_id = ? ORDER BY created_at ASC, rowid ASC').all(row.id).map((entry) => this.#eventView(entry));
    const occurrences = this.db.prepare('SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY nominal_at ASC, rowid ASC').all(row.id).map((entry) => this.#occurrenceView(entry));
    const runs = this.db.prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY queued_at ASC, rowid ASC').all(row.id).map((entry) => this.#runView(entry));
    return {
      scheduleId: row.id, status: this.#statusOf(row, nowMs), revision: row.revision,
      events, occurrences, runs,
    };
  }

  /**
   * One bounded history page. Strict keyset walk per ledger: the cursor stores
   * the last `[sortValue, rowid]` returned for that ledger (or null => start
   * from the beginning). `limit + 1` probe rows decide `hasMore`; the page is
   * then sliced to exactly `limit` rows so a page never exceeds the bound.
   */
  #historyPage(row, { limit, cursor }, nowMs) {
    const readPage = (ledger, table, sortColumn, view) => {
      const total = Number(this.db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE schedule_id = ?`).get(row.id)?.n ?? 0);
      const state = cursor ? cursor[SCHEDULE_HISTORY_CURSOR_LETTERS[ledger]] : null;
      const probe = limit + 1;
      const rows = state === null
        ? this.db.prepare(`SELECT rowid AS _cursor_rowid, * FROM ${table} WHERE schedule_id = ?
            ORDER BY ${sortColumn} ASC, rowid ASC LIMIT ?`).all(row.id, probe)
        : this.db.prepare(`SELECT rowid AS _cursor_rowid, * FROM ${table} WHERE schedule_id = ?
            AND (${sortColumn} > ? OR (${sortColumn} = ? AND rowid > ?))
            ORDER BY ${sortColumn} ASC, rowid ASC LIMIT ?`).all(row.id, state[0], state[0], state[1], probe);
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const last = pageRows.length > 0
        ? [pageRows[pageRows.length - 1][sortColumn], Number(pageRows[pageRows.length - 1]._cursor_rowid)]
        : state;
      return {
        ledger: { total, returned: pageRows.length, hasMore, items: pageRows.map((entry) => view(entry)) },
        state: last,
      };
    };

    const events = readPage('events', 'schedule_events', 'created_at', (entry) => this.#eventView(entry));
    const occurrences = readPage('occurrences', 'schedule_occurrences', 'nominal_at', (entry) => this.#occurrenceView(entry));
    const runs = readPage('runs', 'schedule_runs', 'queued_at', (entry) => this.#runView(entry));
    const hasMore = events.ledger.hasMore || occurrences.ledger.hasMore || runs.ledger.hasMore;
    return {
      readOnly: true,
      scheduleId: row.id, status: this.#statusOf(row, nowMs), revision: row.revision,
      generatedAt: iso(nowMs), limit,
      events: events.ledger, occurrences: occurrences.ledger, runs: runs.ledger,
      nextCursor: hasMore ? encodeScheduleHistoryCursor({
        events: events.state, occurrences: occurrences.state, runs: runs.state,
      }) : null,
    };
  }

  /**
   * Read-only delivery projection for one schedule (owner-scoped read via the
   * same workspace/project w58 membership check as get()/history()).
   *
   * It answers: which queued schedule_runs exist right now and which known
   * conditions would keep the opt-in ScheduleExecutor from claiming them? It
   * NEVER ticks, claims, approves, inserts, updates, deletes, calls a provider
   * or opens a socket; the SQL below is SELECT-only and the injected clock
   * supplies generatedAt.
   *
   * `executorEnabled` and `executorTimerActive` are server-derived status
   * inputs from createApp (autoRunSchedules and the schedule tick timer). They
   * cannot be supplied by an HTTP client: the route passes only the schedule
   * id, the verified actor and the query string.
   *
   * Blocker vocabulary (SCHEDULE_DELIVERY_BLOCKER_CODES):
   *  - executor_disabled: autoRunSchedules / SHALL_SCHEDULE_EXECUTOR is not on.
   *  - executor_timer_inactive: executor opt-in is on but the runtime's
   *    schedule tick timer is not running.
   *  - approval_required: run.requires_approval=1 or actionSafety=external_write
   *    WITHOUT a valid consumed owner approval bound to this exact run/plan
   *    (see scheduleApproval.js; a consumed approval whose plan still matches
   *    the current schedule AND whose expires_at is after now is not reported
   *    as approval_required. An expired consumed approval is reported again
   *    until the executor tick cancels that queued run).
   *  - schedule_deleted / schedule_paused / schedule_expired.
   *  - no_project_target: the executor would claim and fail the run (workspace-
   *    only schedules fail closed).
   *  - destination_archived: the project/workspace destination is archived.
   *  - stop_control_barrier: a global, workspace or project stop-control gate
   *    covers the schedule destination (task/agent/account-scoped gates are
   *    evaluated by the prompt trigger at claim time and are not predicted).
   *
   * An empty blockerCodes list is not a guarantee of execution: it says only
   * that none of these server-derived conditions was observed.
   *
   * queuedRuns.items is the oldest `limit` queued runs (queued_at, rowid ASC);
   * queuedRuns.truncated is true when more queued runs exist. blockerCounts
   * counts the codes of those returned items only, with a zero entry for every
   * code in the fixed vocabulary.
   */
  delivery(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'delivery input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    const row = this.#requireSchedule(input.scheduleId);
    this.#accessible(row, actorId);
    const { limit } = parseScheduleDeliveryQuery(input.query);
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    const executorEnabled = input.executorEnabled === true;
    const executorTimerActive = input.executorTimerActive === undefined
      ? executorEnabled : input.executorTimerActive === true;

    const counts = { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 };
    for (const entry of this.db.prepare('SELECT status, COUNT(*) AS count FROM schedule_runs WHERE schedule_id = ? GROUP BY status').all(row.id)) {
      if (hasOwn(counts, entry.status)) counts[entry.status] = Number(entry.count) || 0;
    }
    const total = counts.queued;
    const queued = total > 0
      ? this.db.prepare(`SELECT * FROM schedule_runs WHERE schedule_id = ? AND status = 'queued'
          ORDER BY queued_at ASC, rowid ASC LIMIT ?`).all(row.id, limit)
      : [];

    let destinationArchived = false;
    if (typeof row.project_id === 'string' && row.project_id) {
      destinationArchived = promptDestinationArchiveState(this.db, {
        projectId: row.project_id, actorId: row.owner_user_id ?? row.created_by ?? null,
      }).archived === true;
    }
    let stopControlBarrier = false;
    try {
      stopControlBarrier = Boolean(this.db.prepare(`SELECT 1 AS hit FROM stop_control_gates
        WHERE scope_type = 'global'
           OR (scope_type = 'project' AND scope_id = ?)
           OR (scope_type = 'workspace' AND scope_id = ?) LIMIT 1`)
        .get(row.project_id ?? '', row.workspace_id ?? ''));
    } catch { stopControlBarrier = false; /* optional runtime projection table */ }

    const blockerCounts = {};
    for (const code of SCHEDULE_DELIVERY_BLOCKER_CODES) blockerCounts[code] = 0;
    const items = queued.map((run) => {
      const blockerCodes = [];
      if (!executorEnabled) blockerCodes.push('executor_disabled');
      else if (!executorTimerActive) blockerCodes.push('executor_timer_inactive');
      // S-03: a queued retry with a persisted nextRetryAt in the future is
      // waiting on exponential backoff; the executor will not claim it early.
      const retryGate = this.#retryGateForRun(run.id);
      const nextRetryAt = retryGate?.nextRetryAt ?? null;
      if (retryGate && retryGate.nextRetryAtMs > nowMs) blockerCodes.push('retry_backoff');
      // S-01: a registered live owner approval for this exact grid run is
      // approval-settled even before the executor claim consumes it (the claim
      // and the deterministic consumed marker share one transaction).
      const approvalSettled = Number(run.requires_approval) === 1
        && scheduleRunApprovalReadiness(this.db, run, row, nowMs).valid === true;
      if ((Number(run.requires_approval) === 1 || row.action_safety === 'external_write') && !approvalSettled) blockerCodes.push('approval_required');
      if (row.deleted_at) blockerCodes.push('schedule_deleted');
      if (row.state !== 'active') blockerCodes.push('schedule_paused');
      if (row.expires_at && nowMs >= Date.parse(row.expires_at)) blockerCodes.push('schedule_expired');
      if (!row.project_id) blockerCodes.push('no_project_target');
      if (destinationArchived) blockerCodes.push('destination_archived');
      if (stopControlBarrier) blockerCodes.push('stop_control_barrier');
      for (const code of blockerCodes) blockerCounts[code] += 1;
      return {
        runId: run.id, occurrenceId: run.occurrence_id, attempt: run.attempt,
        catchUp: Boolean(run.catch_up), requiresApproval: Boolean(run.requires_approval),
        queuedAt: run.queued_at, nextRetryAt, blockerCodes, blocked: blockerCodes.length > 0,
      };
    });

    return {
      readOnly: true,
      advisory: 'Read-only projection of queued schedule runs and known blockers; it does not dispatch, approve or change anything. A run with no listed blocker may still be deferred at tick time.',
      scheduleId: row.id, status: this.#statusOf(row, nowMs), revision: row.revision,
      generatedAt: nowIso,
      executor: { enabled: executorEnabled, timerActive: executorTimerActive, optInEnv: 'SHALL_SCHEDULE_EXECUTOR' },
      counts,
      queuedRuns: { total, limit, returned: items.length, truncated: total > items.length, items },
      blockerCounts,
    };
  }

  // ----- deterministic tick: materialize due occurrences ----------------------------

  /**
   * Materialize all due occurrences at `now` (or the injected clock).
   * Idempotent: re-running at the same instant creates no new occurrence or run.
   */
  tick(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'tick input must be an object');
    const nowMs = input.now === undefined || input.now === null ? this.#clockMs() : instantField(input.now, 'now', { required: true });
    const nowIso = iso(nowMs);
    return this.#transaction(() => {
      const summary = {
        now: nowIso, schedules: 0, scanned: 0, due: 0, queued: 0, missed: 0, expired: 0,
        skippedOverlap: 0, superseded: 0, catchUps: 0, runsQueued: 0, truncated: 0,
        failed: 0, failures: [],
      };
      const schedules = this.db.prepare(`SELECT * FROM schedules
        WHERE deleted_at IS NULL AND state = 'active' ORDER BY updated_at ASC, id ASC`).all();
      summary.schedules = schedules.length;
      for (const schedule of schedules) {
        const counters = { ...summary, failures: summary.failures.length };
        this.db.exec('SAVEPOINT schedule_tick');
        try {
          this.#tickSchedule(schedule, nowMs, nowIso, summary);
          this.db.exec('RELEASE SAVEPOINT schedule_tick');
        } catch (error) {
          try {
            this.db.exec('ROLLBACK TO SAVEPOINT schedule_tick');
            this.db.exec('RELEASE SAVEPOINT schedule_tick');
          } catch { throw error; }
          // Restore the counters this schedule partially advanced before it
          // failed, then record the failure and keep ticking the remaining
          // schedules. One bad schedule must not wedge the whole queue.
          for (const key of Object.keys(summary)) {
            if (key !== 'now' && key !== 'failures') summary[key] = counters[key];
          }
          summary.failed = counters.failed + 1;
          summary.failures.push({
            scheduleId: schedule.id,
            code: typeof error?.code === 'string' ? error.code : 'schedules/tick_failed',
          });
        }
      }
      return summary;
    });
  }

  #tickSchedule(schedule, nowMs, nowIso, summary) {
    const parsed = this.#parsed(schedule);
    const startsAtMs = Date.parse(schedule.starts_at);
    const expiresAtMs = schedule.expires_at ? Date.parse(schedule.expires_at) : null;
    // Manual run-now occurrences use synthetic nominal instants and must not
    // move the recurrence-grid scan watermark (id NOT GLOB excludes only the
    // `occ_now_...` admission namespace; grid ids are `occ_<hex32>`).
    const last = this.db.prepare(`SELECT MAX(nominal_at) AS max_nominal FROM schedule_occurrences
      WHERE schedule_id = ? AND id NOT GLOB 'occ_now_*'`).get(schedule.id);
    const scanFromMs = last?.max_nominal ? Date.parse(last.max_nominal) : startsAtMs;
    // Find any not-yet-ledgered occurrences with nominal <= now (a long sleep
    // can pass more than the 3 pre-materialized pending occurrences).
    const scan = enumerateOccurrenceSlots({
      timeZone: schedule.timezone, recurrence: parsed.recurrence, startsAtMs, expiresAtMs,
      quietHours: parsed.quietHours, notBeforeMs: scanFromMs, nominalMaxMs: nowMs,
      count: SCHEDULE_MAX_MISSED_SCAN, scheduleId: schedule.id,
    });
    if (scan.truncated) {
      summary.truncated += 1;
      this.#event(schedule, 'scan_truncated', { limit: SCHEDULE_MAX_MISSED_SCAN }, null, null, null, nowIso);
    }
    for (const slot of scan.slots) {
      this.#insertOccurrenceIfMissing(schedule.id, slot, nowIso);
      summary.scanned += 1;
    }
    const dueRows = this.db.prepare(`SELECT * FROM schedule_occurrences
      WHERE schedule_id = ? AND status = 'pending' AND scheduled_for <= ?
      ORDER BY scheduled_for ASC, nominal_at ASC`).all(schedule.id, nowIso);
    summary.due += dueRows.length;
    const expiredNow = expiresAtMs != null && nowMs >= expiresAtMs;
    const lateCutoff = nowMs - this.lateGraceMs;
    const missedRows = [];
    const onTimeRows = [];
    for (const occurrence of dueRows) {
      const scheduledMs = Date.parse(occurrence.scheduled_for);
      if (expiredNow || (expiresAtMs != null && (scheduledMs >= expiresAtMs || Date.parse(occurrence.nominal_at) >= expiresAtMs))) {
        this.#markExpired(schedule, occurrence, nowIso, summary);
        continue;
      }
      if (scheduledMs < lateCutoff) missedRows.push(occurrence);
      else onTimeRows.push(occurrence);
    }
    let catchUpRow = null;
    if (missedRows.length > 0) {
      if (schedule.action_safety === 'safe' && schedule.missed_run_policy === 'catch_up_once') {
        catchUpRow = missedRows[missedRows.length - 1];
        for (const occurrence of missedRows.slice(0, -1)) {
          this.#markMissed(schedule, occurrence, nowIso, summary, 'missed_backlog');
        }
      } else {
        const reason = schedule.action_safety === 'external_write' ? 'external_write_backlog' : 'missed_run_policy';
        for (const occurrence of missedRows) this.#markMissed(schedule, occurrence, nowIso, summary, reason);
      }
    }
    const eligible = catchUpRow ? [catchUpRow, ...onTimeRows] : onTimeRows;
    for (const occurrence of eligible) {
      this.#queueDueOccurrence(schedule, occurrence, occurrence === catchUpRow, nowIso, summary);
    }
    this.#ensureUpcoming(this.#row(schedule.id), nowMs);
  }

  #markMissed(schedule, occurrence, nowIso, summary, reason) {
    this.db.prepare(`UPDATE schedule_occurrences SET status = 'missed', completed_at = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'`).run(nowIso, nowIso, occurrence.id);
    this.#event(schedule, 'missed', {
      reason, nominalAt: occurrence.nominal_at, scheduledFor: occurrence.scheduled_for,
    }, null, occurrence.id, null, nowIso);
    summary.missed += 1;
  }

  #markExpired(schedule, occurrence, nowIso, summary) {
    this.db.prepare(`UPDATE schedule_occurrences SET status = 'expired', completed_at = ?, updated_at = ?
      WHERE id = ? AND status = 'pending'`).run(nowIso, nowIso, occurrence.id);
    this.#event(schedule, 'expired', {
      nominalAt: occurrence.nominal_at, scheduledFor: occurrence.scheduled_for,
    }, null, occurrence.id, null, nowIso);
    summary.expired += 1;
  }

  #queueDueOccurrence(schedule, occurrence, catchUp, nowIso, summary) {
    const open = this.db.prepare(`SELECT id, status FROM schedule_occurrences
      WHERE schedule_id = ? AND status IN ('queued', 'running') AND id <> ?`).all(schedule.id, occurrence.id);
    if (open.length > 0) {
      if (schedule.overlap_policy === 'skip') {
        this.db.prepare(`UPDATE schedule_occurrences SET status = 'skipped_overlap', completed_at = ?, updated_at = ?
          WHERE id = ? AND status = 'pending'`).run(nowIso, nowIso, occurrence.id);
        this.#event(schedule, 'overlap_skipped', {
          policy: 'skip', blockingOccurrenceIds: open.map((entry) => entry.id),
          nominalAt: occurrence.nominal_at, catchUp: Boolean(catchUp),
        }, null, occurrence.id, null, nowIso);
        summary.skippedOverlap += 1;
        return;
      }
      if (schedule.overlap_policy === 'replace') {
        for (const blocking of open) {
          const replacedRuns = this.db.prepare(`SELECT id, attempt FROM schedule_runs
            WHERE occurrence_id = ? AND status = 'queued'`).all(blocking.id);
          for (const replacedRun of replacedRuns) {
            if (this.#retryGateForRun(replacedRun.id)) {
              this.#event(schedule, SCHEDULE_RETRY_EVENTS.cancelled, {
                runId: replacedRun.id, attempt: replacedRun.attempt, reason: 'superseded',
              }, null, blocking.id, replacedRun.id, nowIso);
            }
          }
          this.db.prepare(`UPDATE schedule_runs SET status = 'cancelled', finished_at = ?, error = ?
            WHERE occurrence_id = ? AND status IN ('queued', 'running')`)
            .run(nowIso, 'superseded by overlap policy', blocking.id);
          this.db.prepare(`UPDATE schedule_occurrences SET status = 'superseded', completed_at = ?, updated_at = ?
            WHERE id = ? AND status IN ('queued', 'running')`).run(nowIso, nowIso, blocking.id);
          this.#event(schedule, 'superseded', {
            policy: 'replace', byOccurrenceId: occurrence.id, previousStatus: blocking.status,
          }, null, blocking.id, null, nowIso);
          summary.superseded += 1;
        }
      }
    }
    this.db.prepare(`UPDATE schedule_occurrences SET status = 'queued', catch_up = ?, completed_at = NULL, updated_at = ?
      WHERE id = ? AND status = 'pending'`).run(catchUp ? 1 : 0, nowIso, occurrence.id);
    const maxAttempt = this.db.prepare('SELECT MAX(attempt) AS max_attempt FROM schedule_runs WHERE occurrence_id = ?').get(occurrence.id)?.max_attempt ?? 0;
    const attempt = Number(maxAttempt) + 1;
    const runId = this.#newId('srun');
    const requiresApproval = schedule.action_safety === 'external_write' ? 1 : 0;
    this.db.prepare(`INSERT INTO schedule_runs
        (id, schedule_id, occurrence_id, attempt, status, idempotency_key, catch_up, requires_approval, queued_at)
        VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`)
      .run(runId, schedule.id, occurrence.id, attempt, `${occurrence.id}:attempt:${attempt}`,
        catchUp ? 1 : 0, requiresApproval, nowIso);
    this.#event(schedule, 'queued', {
      runId, attempt, catchUp: Boolean(catchUp), requiresApproval: Boolean(requiresApproval),
      nominalAt: occurrence.nominal_at, scheduledFor: occurrence.scheduled_for,
    }, null, occurrence.id, runId, nowIso);
    summary.queued += 1;
    summary.runsQueued += 1;
    if (catchUp) summary.catchUps += 1;
  }

  // ----- executor-facing ledger transitions (not exposed over HTTP) ----------------

  /** queued run -> running. Idempotent while running; rejects stale/terminal states. */
  beginRun(input = {}) {
    const runId = idField(input.runId, 'runId');
    const nowMs = input.now === undefined || input.now === null ? this.#clockMs() : instantField(input.now, 'now', { required: true });
    const nowIso = iso(nowMs);
    return this.#transaction(() => {
      const run = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(runId);
      if (!run) fail('schedules/run-not-found', 'run not found', 404, { runId });
      const occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ?').get(run.occurrence_id);
      if (!occurrence) fail('schedules/integrity', 'run occurrence is missing', 500, { runId });
      const schedule = this.#row(run.schedule_id);
      if (!schedule || schedule.deleted_at) {
        fail('schedules/schedule-not-active', 'the schedule is deleted; queued runs cannot start', 409, { scheduleId: run.schedule_id });
      }
      if (schedule.state !== 'active') {
        fail('schedules/schedule-not-active', 'the schedule is paused; queued runs cannot start until it is resumed', 409, {
          scheduleId: run.schedule_id, state: schedule.state,
        });
      }
      if (run.status === 'running') return { run: this.#runView(run), occurrence: this.#occurrenceView(occurrence) };
      if (run.status !== 'queued') {
        fail('schedules/invalid-run-transition', `a run in status "${run.status}" cannot start`, 409, { runId, status: run.status });
      }
      if (occurrence.status !== 'queued') {
        fail('schedules/invalid-run-transition', `an occurrence in status "${occurrence.status}" cannot start`, 409, { occurrenceId: occurrence.id, status: occurrence.status });
      }
      // S-03: a retry attempt carries a persisted nextRetryAt gate. No caller
      // (executor, direct service call, restart recovery) can start it early.
      const retryGate = this.#retryGateForRun(runId);
      if (retryGate && retryGate.nextRetryAtMs > nowMs) {
        fail('schedules/retry-not-due', 'this retry is gated until its persisted nextRetryAt', 409, {
          runId, attempt: run.attempt, nextRetryAt: retryGate.nextRetryAt,
        });
      }
      const updated = this.db.prepare(`UPDATE schedule_runs SET status = 'running', started_at = ?
        WHERE id = ? AND status = 'queued'`).run(nowIso, runId);
      if (Number(updated.changes) !== 1) fail('schedules/invalid-run-transition', 'run could not be started', 409, { runId });
      this.db.prepare(`UPDATE schedule_occurrences SET status = 'running', completed_at = NULL, updated_at = ?
        WHERE id = ? AND status = 'queued'`).run(nowIso, occurrence.id);
      this.#event(schedule, 'run_started', { runId, attempt: run.attempt }, null, occurrence.id, runId, nowIso);
      return {
        run: this.#runView(this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(runId)),
        occurrence: this.#occurrenceView(this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ?').get(occurrence.id)),
      };
    });
  }

  /**
   * S-03 failure-policy decision for one failed attempt of a 'retry' schedule.
   *
   * Never throws for classification/budget outcomes: it records an audit event
   * and leaves the occurrence in the terminal 'failed' state (dead letter) or
   * creates the next queued attempt with a persisted `nextRetryAt` gate.
   *
   * Order (each step fails CLOSED, never auto-retries):
   *   1. external_write / a run that required approval -> retry_suppressed
   *   2. deleted / paused schedule -> retry_suppressed
   *   3. auth / approval / validation / permanent classification -> dead letter
   *   4. per-occurrence attempt budget (failureMaxRetries) -> retries_exhausted
   *   5. circuit breaker OPEN -> dead letter (cooldown)
   *   6. half-open probe failure -> re-open breaker + dead letter
   *   7. closed breaker at threshold -> open breaker + dead letter
   *   8. per-schedule/window retry budget -> dead letter
   *   9. otherwise queue attempt N+1 gated at now + exponential/jitter/Retry-After
   */
  #applyFailureRetryPolicy(schedule, run, occurrence, errorText, nowMs, nowIso) {
    const policy = this.#retryPolicyFor(schedule.id);
    const classification = classifyScheduleFailure(errorText ?? 'failed', { nowMs });
    const baseDetail = {
      runId: run.id, attempt: run.attempt,
      classification: classification.classification, retryable: classification.retryable,
    };
    const deadLetter = (reason, extra = {}) => this.#event(schedule, SCHEDULE_RETRY_EVENTS.deadLettered, {
      ...baseDetail, reason, ...extra,
    }, null, occurrence.id, run.id, nowIso);

    if (schedule.action_safety === 'external_write' || Number(run.requires_approval) === 1) {
      // Never auto-replay an external side effect after a failure, and never
      // create an unapproved retry for a run that needed approval (w742 F4:
      // the schedule may have been edited to safe after the approved run was
      // admitted). The S-01 per-run approval binds run + attempt, so it can
      // never authorize a retry attempt either.
      const reason = schedule.action_safety === 'external_write' ? 'external_write' : 'approval_required';
      this.#event(schedule, SCHEDULE_RETRY_EVENTS.suppressed, {
        runId: run.id, attempt: run.attempt, reason,
      }, null, occurrence.id, run.id, nowIso);
      deadLetter(reason);
      return;
    }
    if (schedule.deleted_at || schedule.state !== 'active') {
      // Pause/delete freezes retries too; a deleted schedule never resurrects work.
      this.#event(schedule, SCHEDULE_RETRY_EVENTS.suppressed, {
        runId: run.id, attempt: run.attempt, reason: schedule.deleted_at ? 'deleted' : 'paused',
      }, null, occurrence.id, run.id, nowIso);
      return;
    }
    if (!classification.retryable) {
      const reason = retryDeadLetterReasonForClassification(classification.classification);
      this.#event(schedule, SCHEDULE_RETRY_EVENTS.suppressed, {
        runId: run.id, attempt: run.attempt, reason, classification: classification.classification,
      }, null, occurrence.id, run.id, nowIso);
      deadLetter(reason);
      return;
    }
    if (run.attempt > schedule.failure_max_retries) {
      // Legacy event kept for existing operators/tests; dead-letter is the
      // canonical terminal record.
      this.#event(schedule, SCHEDULE_RETRY_EVENTS.exhausted, {
        runId: run.id, attempt: run.attempt,
      }, null, occurrence.id, run.id, nowIso);
      deadLetter('attempts_exhausted', { maxAttempts: schedule.failure_max_retries + 1 });
      return;
    }

    const breaker = this.#circuitState(schedule.id, nowMs);
    if (breaker.state === 'open') {
      deadLetter('circuit_breaker_open', {
        openedUntil: breaker.openedUntil, consecutiveFailures: breaker.consecutiveFailures,
      });
      return;
    }
    if (breaker.state === 'half_open') {
      const wasProbe = this.db.prepare(`SELECT 1 AS hit FROM schedule_events WHERE run_id = ? AND type = ? LIMIT 1`)
        .get(run.id, SCHEDULE_RETRY_EVENTS.breakerHalfOpen);
      if (wasProbe) {
        // The single half-open probe failed: re-open the breaker for another
        // cooldown and dead-letter this occurrence (no new attempt now).
        const openedUntil = iso(nowMs + policy.circuitBreakerCooldownMs);
        this.#event(schedule, SCHEDULE_RETRY_EVENTS.breakerOpened, {
          consecutiveFailures: breaker.consecutiveFailures, openedUntil,
          cooldownMs: policy.circuitBreakerCooldownMs, reopened: true,
        }, null, occurrence.id, run.id, nowIso);
        deadLetter('circuit_breaker_open', {
          openedUntil, consecutiveFailures: breaker.consecutiveFailures, reopened: true,
        });
        return;
      }
    } else if (breaker.consecutiveFailures >= policy.circuitBreakerThreshold) {
      const openedUntil = iso(nowMs + policy.circuitBreakerCooldownMs);
      this.#event(schedule, SCHEDULE_RETRY_EVENTS.breakerOpened, {
        consecutiveFailures: breaker.consecutiveFailures, openedUntil,
        cooldownMs: policy.circuitBreakerCooldownMs,
      }, null, occurrence.id, run.id, nowIso);
      deadLetter('circuit_breaker_open', {
        openedUntil, consecutiveFailures: breaker.consecutiveFailures,
      });
      return;
    }

    const budget = this.#retryBudget(schedule.id, nowMs, policy);
    if (budget.used >= policy.maxRetriesPerWindow) {
      deadLetter('retry_budget_exhausted', {
        retriesInWindow: budget.used, maxRetriesPerWindow: policy.maxRetriesPerWindow,
        windowMs: policy.windowMs, windowStart: budget.windowStart,
      });
      return;
    }

    const computed = computeRetryDelayMs({
      failedAttempt: run.attempt, policy, rng: this.retryRandom,
      retryAfterMs: classification.retryAfterMs,
    });
    const nextRetryAt = iso(nowMs + computed.delayMs);
    const attempt = run.attempt + 1;
    const retryRunId = this.#newId('srun');
    this.db.prepare(`INSERT INTO schedule_runs
        (id, schedule_id, occurrence_id, attempt, status, idempotency_key, catch_up, requires_approval, queued_at)
        VALUES (?, ?, ?, ?, 'queued', ?, ?, 0, ?)`)
      .run(retryRunId, schedule.id, occurrence.id, attempt, `${occurrence.id}:attempt:${attempt}`,
        occurrence.catch_up ?? 0, nowIso);
    this.db.prepare(`UPDATE schedule_occurrences SET status = 'queued', completed_at = NULL, updated_at = ?
      WHERE id = ? AND status = 'failed'`).run(nowIso, occurrence.id);
    this.#event(schedule, SCHEDULE_RETRY_EVENTS.queued, {
      runId: retryRunId, attempt, nextRetryAt,
    }, null, occurrence.id, retryRunId, nowIso);
    this.#event(schedule, SCHEDULE_RETRY_EVENTS.scheduled, {
      failedRunId: run.id, retryRunId, attempt, failedAttempt: run.attempt,
      delayMs: computed.delayMs, nextRetryAt,
      exponentialMs: computed.exponentialMs, jitterRatio: policy.jitterRatio,
      classification: classification.classification, retryAfterMs: computed.retryAfterMs,
      cappedByMaxDelay: computed.cappedByMaxDelay,
    }, null, occurrence.id, retryRunId, nowIso);
    if (breaker.state === 'half_open') {
      this.#event(schedule, SCHEDULE_RETRY_EVENTS.breakerHalfOpen, {
        probeRunId: retryRunId, attempt, openedUntil: breaker.openedUntil ?? null,
      }, null, occurrence.id, retryRunId, nowIso);
    }
  }

  /**
   * running run -> succeeded | failed | cancelled (cancelled also accepts queued).
   * Applies failurePolicy on 'failed'. Idempotent for the same terminal status.
   */
  finishRun(input = {}) {
    const runId = idField(input.runId, 'runId');
    const status = enumField(input.status, 'status', ['succeeded', 'failed', 'cancelled']);
    const nowMs = input.now === undefined || input.now === null ? this.#clockMs() : instantField(input.now, 'now', { required: true });
    const nowIso = iso(nowMs);
    const errorText = input.error === undefined || input.error === null ? null : textField(String(input.error), 'error', { max: 2000 });
    return this.#transaction(() => {
      const run = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(runId);
      if (!run) fail('schedules/run-not-found', 'run not found', 404, { runId });
      let occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ?').get(run.occurrence_id);
      if (run.status === status) return { run: this.#runView(run), occurrence: this.#occurrenceView(occurrence) };
      if (['succeeded', 'failed', 'cancelled'].includes(run.status)) {
        fail('schedules/invalid-run-transition', `a run in status "${run.status}" cannot become "${status}"`, 409, { runId, status: run.status });
      }
      if (['succeeded', 'failed'].includes(status) && run.status !== 'running') {
        fail('schedules/invalid-run-transition', `a ${status} run must first be running`, 409, { runId, status: run.status });
      }
      const schedule = this.#row(run.schedule_id);
      this.db.prepare(`UPDATE schedule_runs SET status = ?, finished_at = ?, error = ?
        WHERE id = ? AND status = ?`).run(status, nowIso, status === 'failed' ? (errorText ?? 'failed') : null, runId, run.status);
      if (status === 'cancelled') {
        this.db.prepare(`UPDATE schedule_occurrences SET status = 'cancelled', completed_at = ?, updated_at = ?
          WHERE id = ? AND status IN ('queued', 'running')`).run(nowIso, nowIso, occurrence.id);
        this.#event(schedule, 'run_cancelled', { runId, attempt: run.attempt }, null, occurrence.id, runId, nowIso);
        if (this.#retryGateForRun(runId)) {
          // Executor-driven cancellation of a waiting retry (schedule expiry,
          // stale rule, explicit cancel): record it in the retry audit trail.
          this.#event(schedule, SCHEDULE_RETRY_EVENTS.cancelled, {
            runId, attempt: run.attempt, reason: this.#retryCancelReason(errorText),
          }, null, occurrence.id, runId, nowIso);
        }
      } else if (status === 'succeeded') {
        this.db.prepare(`UPDATE schedule_occurrences SET status = 'succeeded', completed_at = ?, updated_at = ?
          WHERE id = ? AND status = 'running'`).run(nowIso, nowIso, occurrence.id);
        this.#event(schedule, 'run_succeeded', { runId, attempt: run.attempt }, null, occurrence.id, runId, nowIso);
        const breaker = this.#circuitState(schedule.id, nowMs);
        if (breaker.state !== 'closed') {
          // A successful attempt (including a manual-recovery probe) closes an
          // open/half-open breaker so future failures may retry again.
          this.#event(schedule, SCHEDULE_RETRY_EVENTS.breakerClosed, {
            previousState: breaker.state, runId, attempt: run.attempt,
          }, null, occurrence.id, runId, nowIso);
        }
      } else {
        this.db.prepare(`UPDATE schedule_occurrences SET status = 'failed', completed_at = ?, updated_at = ?
          WHERE id = ? AND status = 'running'`).run(nowIso, nowIso, occurrence.id);
        this.#event(schedule, 'run_failed', { runId, attempt: run.attempt, error: errorText ?? 'failed' }, null, occurrence.id, runId, nowIso);
        if (schedule.failure_policy === 'retry') {
          this.#applyFailureRetryPolicy(schedule, run, occurrence, errorText, nowMs, nowIso);
        } else if (schedule.failure_policy === 'pause' && !schedule.deleted_at) {
          const paused = this.db.prepare(`UPDATE schedules SET state = 'paused', paused_at = ?, paused_by = NULL,
              pause_reason = 'failure_policy', revision = revision + 1, updated_at = ?
            WHERE id = ? AND state = 'active'`).run(nowIso, nowIso, schedule.id);
          if (Number(paused.changes) === 1) {
            const pausedRow = this.#row(schedule.id);
            this.#event(pausedRow, 'paused', {
              revision: pausedRow.revision, reason: 'failure_policy', failedRunId: runId,
            }, null, occurrence.id, runId, nowIso);
          }
        }
      }
      occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ?').get(run.occurrence_id);
      return {
        run: this.#runView(this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(runId)),
        occurrence: this.#occurrenceView(occurrence),
      };
    });
  }

  /**
   * True when `ms` is a nominal instant produced by the schedule's recurrence
   * grid (materialized or not). Manual run-now nominals must stay off this
   * infinite set so a later tick can never hit the shared
   * UNIQUE(schedule_id, nominal_at) constraint with a grid slot.
   */
  #isRecurrenceNominal(row, parsed, ms) {
    const recurrence = parsed?.recurrence;
    if (!recurrence || !SCHEDULE_FREQUENCIES.includes(recurrence.freq)) return false;
    const startsAtMs = Date.parse(row.starts_at);
    if (!Number.isFinite(startsAtMs) || ms < startsAtMs) return false;
    const expiresAtMs = row.expires_at ? Date.parse(row.expires_at) : null;
    if (expiresAtMs != null && ms >= expiresAtMs) return false;
    if (recurrence.freq === 'hourly') {
      const stepMs = recurrence.interval * HOUR_MS;
      return stepMs > 0 && (ms - startsAtMs) % stepMs === 0;
    }
    // Daily/weekly/monthly grid slots are minute-aligned local wall times.
    if (ms % 60_000 !== 0) return false;
    const { slots } = enumerateOccurrenceSlots({
      timeZone: row.timezone, recurrence, startsAtMs, expiresAtMs,
      quietHours: parsed.quietHours, notBeforeMs: ms - 3 * DAY_MS,
      nominalMaxMs: ms, count: 8, scheduleId: row.id,
    });
    return slots.some((slot) => Date.parse(slot.nominalAt) === ms);
  }

  // ----- explicit owner manual run-now admission --------------------------------

  /**
   * Shared admissibility checks for a manual run-now intent (used by runNow and
   * requestRunNowApproval): project target, archived destination, stop-control
   * barrier and the overlap policy. `current` is the freshly re-read row inside
   * the write transaction. Never writes.
   */
  #assertManualRunTarget(current) {
    if (!current.project_id) {
      fail('schedules/no-project-target', 'run-now requires a project target', 409, { scheduleId: current.id });
    }
    const project = this.db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(current.project_id);
    if (!project || project.workspace_id !== current.workspace_id) {
      fail('schedules/project-target-invalid', 'schedule target project is missing or outside the schedule workspace', 409, { scheduleId: current.id });
    }
    const destination = promptDestinationArchiveState(this.db, {
      projectId: current.project_id, actorId: current.owner_user_id,
    });
    if (destination.archived) {
      fail('schedules/destination-archived', 'the schedule destination is archived; restore it before run-now', 409, {
        scheduleId: current.id, reason: destination.reason ?? null,
      });
    }
    if (this.#stopControlBarrier(current)) {
      fail('schedules/stop-control-barrier', 'a stop-control barrier covers the schedule destination', 409, { scheduleId: current.id });
    }
    const open = this.db.prepare(`SELECT id FROM schedule_occurrences
      WHERE schedule_id = ? AND status IN ('queued', 'running') ORDER BY rowid ASC LIMIT 1`).get(current.id);
    if (open && current.overlap_policy !== 'queue') {
      fail('schedules/overlap-active', 'another run of this schedule is queued or running; a manual run-now will not skip, replace or overlap it', 409, {
        scheduleId: current.id, blockingOccurrenceId: open.id,
      });
    }
  }

  /**
   * Owner-only APPROVAL REQUEST for one explicit manual run-now intent.
   *
   * It creates exactly ONE pending ApprovalService row (kind `schedule.run_now`,
   * scope `project` = the schedule's own project) whose payload_hash binds the
   * current schedule snapshot (ids, owner, action safety, revision and the
   * sha256 of the exact prompt text/title). It does NOT queue, approve,
   * execute or consume anything: the owner must separately decide it through
   * the existing POST /api/v1/approvals/:id/decide route.
   *
   * Refusals (fixed codes, all 409, no approval row created): the same
   * admissibility checks as runNow (deleted, paused, expired, no/invalid
   * project, archived destination, stop-control barrier, overlap-active) plus
   * `schedules/approval-not-required` for a safe schedule (no approval needed)
   * and `schedules/owner-only` (403) for any other actor.
   * `schedules/approval-unavailable` (503) means no ApprovalService is wired.
   *
   * ttlMs is optional, an integer between 60s and 24h (default 24h).
   */
  requestRunNowApproval(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'approval request input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    const scheduleId = idField(input.scheduleId, 'scheduleId');
    let ttlMs = SCHEDULE_RUN_APPROVAL_DEFAULT_TTL_MS;
    if (input.ttlMs !== undefined && input.ttlMs !== null) {
      if (!Number.isInteger(input.ttlMs)
        || input.ttlMs < SCHEDULE_RUN_APPROVAL_MIN_TTL_MS || input.ttlMs > SCHEDULE_RUN_APPROVAL_MAX_TTL_MS) {
        fail('schedules/invalid-input', `ttlMs must be an integer between ${SCHEDULE_RUN_APPROVAL_MIN_TTL_MS} and ${SCHEDULE_RUN_APPROVAL_MAX_TTL_MS}`, 400, { field: 'ttlMs' });
      }
      ttlMs = input.ttlMs;
    }
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    const row = this.#requireSchedule(scheduleId);
    this.#accessible(row, actorId);
    if (row.owner_user_id !== actorId) {
      fail('schedules/owner-only', 'only the schedule owner may request a run-now approval', 403, { scheduleId: row.id });
    }
    return this.#transaction(() => {
      const current = this.#row(scheduleId);
      if (!current) fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      if (!this.#membership(actorId, current.workspace_id, current.project_id ?? null)) {
        fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      }
      if (current.owner_user_id !== actorId) {
        fail('schedules/owner-only', 'only the schedule owner may request a run-now approval', 403, { scheduleId: current.id });
      }
      if (current.deleted_at) fail('schedules/deleted', 'a deleted schedule cannot request a run-now approval', 409, { scheduleId: current.id });
      if (current.state !== 'active') fail('schedules/paused', 'a paused schedule cannot request a run-now approval', 409, { scheduleId: current.id, state: current.state });
      if (current.expires_at && nowMs >= Date.parse(current.expires_at)) {
        fail('schedules/expired', 'an expired schedule cannot request a run-now approval', 409, { scheduleId: current.id });
      }
      if (current.action_safety === 'safe') {
        fail('schedules/approval-not-required', 'a safe schedule does not require a run-now approval', 409, { scheduleId: current.id });
      }
      this.#assertManualRunTarget(current);
      if (!this.approvalService || typeof this.approvalService.request !== 'function') {
        fail('schedules/approval-unavailable', 'the approval store is not available', 503, { scheduleId: current.id });
      }
      const plan = scheduleRunApprovalPlan(current);
      const created = this.approvalService.request({
        kind: plan.kind, scope: plan.scope, scopeId: plan.scopeId,
        payload: plan.payload, requestedBy: actorId, ttlMs,
      });
      if (!created || typeof created.id !== 'string' || created.payloadHash !== plan.payloadHash) {
        fail('schedules/approval-unavailable', 'the approval request could not be created', 503, { scheduleId: current.id });
      }
      const approvalRow = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(created.id);
      if (!approvalRow || approvalRow.status !== 'pending') {
        fail('schedules/approval-unavailable', 'the approval request could not be created', 503, { scheduleId: current.id });
      }
      if (this.recordApprovalContext) {
        // w742 F5: content-free inbox context (schedule id/revision + hashes).
        // This is display-only and must never fail or change the request.
        try {
          this.recordApprovalContext({
            id: created.id, kind: approvalRow.kind, scope: approvalRow.scope,
            scopeId: approvalRow.scope_id, payloadHash: created.payloadHash,
            expiresAt: approvalRow.expires_at,
          }, {
            operationDetail: `Schedule run-now · schedule ${current.id} · revision ${current.revision}`,
          }, {
            scheduleId: current.id, revision: current.revision,
            promptSha256: plan.payload.promptSha256, titleSha256: plan.payload.titleSha256,
            expiresAt: approvalRow.expires_at,
          });
        } catch { /* additive display context; the approval request already succeeded */ }
      }
      this.#event(current, SCHEDULE_RUN_APPROVAL_REQUESTED_EVENT, {
        approvalId: created.id, payloadHash: created.payloadHash,
        expiresAt: approvalRow.expires_at, revision: current.revision,
      }, actorId, null, null, nowIso);
      return {
        approvalId: created.id, kind: approvalRow.kind, scope: approvalRow.scope,
        scopeId: approvalRow.scope_id, status: approvalRow.status,
        payloadHash: created.payloadHash, payload: plan.payload, expiresAt: approvalRow.expires_at,
      };
    });
  }

  // ----- S-01: owner approval for one already-queued grid run --------------------

  /**
   * Owner-only APPROVAL REQUEST for ONE specific queued grid-created run.
   *
   * The approval reuses the existing ApprovalService row format and the
   * existing owner-only `schedule.run_now` decision path:
   *   kind='schedule.run_now', scope='project', scope_id=schedule.project_id,
   *   requested_by = decided_by = schedule.owner_user_id,
   *   payload_hash = canonical v2 grid-run payload (run/occurrence/attempt +
   *   schedule snapshot + prompt/title hashes + action safety).
   *
   * It creates exactly ONE pending approval row (unless an identical outstanding
   * pending/approved request for this exact run already exists, in which case
   * that row is returned with `idempotent:true`) and ONE
   * `grid_run_approval_requested` schedule/audit event that registers the
   * approval for THIS run. It never approves, consumes, queues, ticks or
   * executes anything. The executor later consumes the approved row into the
   * deterministic `sevt_srac_<approvalId>` marker inside the same BEGIN IMMEDIATE
   * transaction that claims the run and materializes the prompt.
   *
   * Refusals (fixed codes, no approval row and no event written):
   *   schedules/deleted, schedules/paused, schedules/expired,
   *   schedules/run-not-found, schedules/run-not-queued,
   *   schedules/approval-not-required (run.requires_approval != 1),
   *   schedules/approval-not-applicable (manual run-now occurrence),
   *   schedules/no-project-target, schedules/project-target-invalid,
   *   schedules/destination-archived, schedules/stop-control-barrier,
   *   schedules/owner-only (403), schedules/approval-unavailable (503).
   */
  requestQueuedRunApproval(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'run approval request input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    const scheduleId = idField(input.scheduleId, 'scheduleId');
    const runId = idField(input.runId, 'runId');
    let ttlMs = SCHEDULE_RUN_APPROVAL_DEFAULT_TTL_MS;
    if (input.ttlMs !== undefined && input.ttlMs !== null) {
      if (!Number.isInteger(input.ttlMs)
        || input.ttlMs < SCHEDULE_RUN_APPROVAL_MIN_TTL_MS || input.ttlMs > SCHEDULE_RUN_APPROVAL_MAX_TTL_MS) {
        fail('schedules/invalid-input', `ttlMs must be an integer between ${SCHEDULE_RUN_APPROVAL_MIN_TTL_MS} and ${SCHEDULE_RUN_APPROVAL_MAX_TTL_MS}`, 400, { field: 'ttlMs' });
      }
      ttlMs = input.ttlMs;
    }
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    const row = this.#requireSchedule(scheduleId);
    this.#accessible(row, actorId);
    if (row.owner_user_id !== actorId) {
      fail('schedules/owner-only', 'only the schedule owner may request an approval for a queued run', 403, { scheduleId: row.id });
    }
    return this.#transaction(() => {
      const current = this.#row(scheduleId);
      if (!current) fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      if (!this.#membership(actorId, current.workspace_id, current.project_id ?? null)) {
        fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      }
      if (current.owner_user_id !== actorId) {
        fail('schedules/owner-only', 'only the schedule owner may request an approval for a queued run', 403, { scheduleId: current.id });
      }
      if (current.deleted_at) fail('schedules/deleted', 'a deleted schedule cannot request a run approval', 409, { scheduleId: current.id });
      if (current.state !== 'active') fail('schedules/paused', 'a paused schedule cannot request a run approval', 409, { scheduleId: current.id, state: current.state });
      if (current.expires_at && nowMs >= Date.parse(current.expires_at)) {
        fail('schedules/expired', 'an expired schedule cannot request a run approval', 409, { scheduleId: current.id });
      }
      const run = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ? AND schedule_id = ?').get(runId, current.id);
      if (!run) fail('schedules/run-not-found', 'schedule run not found for this schedule', 404, { scheduleId: current.id, runId });
      const occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ? AND schedule_id = ?')
        .get(run.occurrence_id, current.id);
      if (!occurrence) fail('schedules/integrity', 'run occurrence is missing', 500, { runId });
      if (run.status !== 'queued' || occurrence.status !== 'queued') {
        fail('schedules/run-not-queued', 'only a queued run can request an approval', 409, { runId, status: run.status });
      }
      if (isRunNowOccurrenceId(occurrence.id)) {
        fail('schedules/approval-not-applicable', 'a manual run-now admission uses the schedule-level approval request without runId', 409, { scheduleId: current.id, runId });
      }
      if (Number(run.requires_approval) !== 1) {
        fail('schedules/approval-not-required', 'this run does not require an approval', 409, { scheduleId: current.id, runId });
      }
      if (!current.project_id) {
        fail('schedules/no-project-target', 'a run approval requires a project target', 409, { scheduleId: current.id });
      }
      const project = this.db.prepare('SELECT id, workspace_id FROM projects WHERE id = ?').get(current.project_id);
      if (!project || project.workspace_id !== current.workspace_id) {
        fail('schedules/project-target-invalid', 'schedule target project is missing or outside the schedule workspace', 409, { scheduleId: current.id });
      }
      const destination = promptDestinationArchiveState(this.db, {
        projectId: current.project_id, actorId: current.owner_user_id,
      });
      if (destination.archived) {
        fail('schedules/destination-archived', 'the schedule destination is archived; restore it before requesting a run approval', 409, {
          scheduleId: current.id, reason: destination.reason ?? null,
        });
      }
      if (this.#stopControlBarrier(current)) {
        fail('schedules/stop-control-barrier', 'a stop-control barrier covers the schedule destination', 409, { scheduleId: current.id });
      }
      const payload = scheduleGridRunApprovalPayload(current, run);
      const payloadHash = scheduleGridRunApprovalPayloadHash(current, run);
      const result = (approvalRow, idempotent) => ({
        approvalId: approvalRow.id, kind: approvalRow.kind, scope: approvalRow.scope,
        scopeId: approvalRow.scope_id, status: approvalRow.status,
        payloadHash, payload, expiresAt: approvalRow.expires_at,
        scheduleId: current.id, runId: run.id, occurrenceId: run.occurrence_id,
        attempt: run.attempt, revision: current.revision, idempotent,
      });
      const outstanding = scheduleGridRunApprovalOutstandingRequest(this.db, run, current, nowMs);
      if (outstanding) {
        // A repeated request for the SAME live plan/run returns the same row;
        // it never creates a second pending/approved approval for this run.
        return result(outstanding.approval, true);
      }
      if (!this.approvalService || typeof this.approvalService.request !== 'function') {
        fail('schedules/approval-unavailable', 'the approval store is not available', 503, { scheduleId: current.id });
      }
      const plan = scheduleGridRunApprovalPlan(current, run);
      const created = this.approvalService.request({
        kind: plan.kind, scope: plan.scope, scopeId: plan.scopeId,
        payload: plan.payload, requestedBy: actorId, ttlMs,
      });
      if (!created || typeof created.id !== 'string' || created.payloadHash !== plan.payloadHash) {
        fail('schedules/approval-unavailable', 'the approval request could not be created', 503, { scheduleId: current.id });
      }
      const approvalRow = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(created.id);
      if (!approvalRow || approvalRow.status !== 'pending') {
        fail('schedules/approval-unavailable', 'the approval request could not be created', 503, { scheduleId: current.id });
      }
      if (this.recordApprovalContext) {
        // Content-free inbox context: schedule/run ids, revision and hashes only.
        // Display-only; never an authority, and never allowed to fail the request.
        try {
          this.recordApprovalContext({
            id: created.id, kind: approvalRow.kind, scope: approvalRow.scope,
            scopeId: approvalRow.scope_id, payloadHash: created.payloadHash,
            expiresAt: approvalRow.expires_at,
          }, {
            operationDetail: `Scheduled run approval · schedule ${current.id} · run ${run.id} · revision ${current.revision}`,
          }, {
            scheduleId: current.id, runId: run.id, occurrenceId: run.occurrence_id,
            attempt: run.attempt, revision: current.revision,
            promptSha256: plan.payload.promptSha256, titleSha256: plan.payload.titleSha256,
            expiresAt: approvalRow.expires_at,
          });
        } catch { /* additive display context; the approval request already succeeded */ }
      }
      this.#event(current, SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT, {
        mode: SCHEDULE_GRID_RUN_APPROVAL_MODE,
        approvalId: created.id, approvalPayloadHash: created.payloadHash,
        runId: run.id, occurrenceId: run.occurrence_id, attempt: run.attempt,
        revision: current.revision, expiresAt: approvalRow.expires_at,
        promptSha256: plan.payload.promptSha256, titleSha256: plan.payload.titleSha256,
      }, actorId, run.occurrence_id, run.id, nowIso);
      return result(approvalRow, false);
    });
  }

  /**
   * Executor-facing: consume the registered live owner approval for ONE queued
   * grid run into the deterministic `sevt_srac_<approvalId>` marker (the same
   * consumed-state ledger the manual path uses), inside the caller's BEGIN
   * IMMEDIATE transaction. The ScheduleExecutor calls this immediately before
   * beginRun + prompt materialization, so consumption, claim and prompt are one
   * atomic transaction (a rollback refunds the approval; a commit makes it
   * permanently single-use via the marker PRIMARY KEY).
   *
   * Never approves anything and never uses an approval not registered for this
   * exact run/schedule/revision/attempt/prompt by requestQueuedRunApproval.
   * Returns {consumed:true, approvalId, approvalPayloadHash, markerId} or
   * {consumed:false, reason} without writing.
   */
  consumeQueuedRunApproval(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'run approval consume input must be an object');
    const runId = idField(input.runId, 'runId');
    const nowMs = input.now === undefined || input.now === null ? this.#clockMs() : instantField(input.now, 'now', { required: true });
    const nowIso = iso(nowMs);
    return this.#transaction(() => {
      const run = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(runId);
      if (!run) return { consumed: false, reason: 'run-not-found' };
      const schedule = this.#row(run.schedule_id);
      if (!schedule) return { consumed: false, reason: 'schedule-not-found' };
      if (run.status !== 'queued') return { consumed: false, reason: 'run-not-queued' };
      if (schedule.deleted_at) return { consumed: false, reason: 'schedule-deleted' };
      if (schedule.state !== 'active') return { consumed: false, reason: 'schedule-not-active' };
      if (schedule.expires_at && nowMs >= Date.parse(schedule.expires_at)) return { consumed: false, reason: 'schedule-expired' };
      if (Number(run.requires_approval) !== 1) return { consumed: false, reason: 'approval-not-required' };
      const occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ? AND schedule_id = ?')
        .get(run.occurrence_id, schedule.id);
      if (!occurrence) return { consumed: false, reason: 'occurrence-missing' };
      if (occurrence.status !== 'queued') return { consumed: false, reason: 'occurrence-not-queued' };
      // One consumption marker per run: if this run already has any consumed
      // marker, the consumed-state reader decides validity; never add another.
      const existing = this.db.prepare('SELECT id FROM schedule_events WHERE run_id = ? AND type = ? LIMIT 1')
        .get(run.id, SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT);
      if (existing) return { consumed: false, reason: 'already-consumed' };
      const live = scheduleGridRunApprovalLiveApproval(this.db, run, schedule, nowMs);
      if (!live) return { consumed: false, reason: 'no-live-approved-run-approval' };
      const markerId = scheduleRunApprovalMarkerId(live.approval.id);
      if (!markerId) return { consumed: false, reason: 'approval-invalid-id' };
      const detail = {
        mode: SCHEDULE_GRID_RUN_APPROVAL_MODE,
        scheduleId: schedule.id, workspaceId: schedule.workspace_id,
        occurrenceId: run.occurrence_id, runId: run.id, attempt: run.attempt,
        approvalId: live.approval.id, approvalPayloadHash: live.approvalPayloadHash,
        revision: schedule.revision, consumedAt: nowIso,
      };
      this.db.prepare(`INSERT INTO schedule_events
          (id, schedule_id, occurrence_id, run_id, type, actor_user_id, detail_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(markerId, schedule.id, run.occurrence_id, run.id, SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT,
          null, JSON.stringify(detail), nowIso);
      this.db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
          VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(markerId, nowIso, schedule.tenant_id, null, schedule.project_id ?? null,
          `schedule.${SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT}`, JSON.stringify(detail));
      return { consumed: true, approvalId: live.approval.id, approvalPayloadHash: live.approvalPayloadHash, markerId };
    });
  }

  /**
   * Owner-only REVOKE of one unconsumed grid-run approval. The owner who
   * requested it may withdraw a pending or approved approval before the
   * executor consumes it; the approvals row is moved to the existing inert
   * `invalidated` status (the schema has no `revoked` value) and schedule +
   * approval audit events are appended. A consumed approval can never be
   * revoked (409 schedules/approval-consumed): the run already claimed it.
   * Repeated revoke (or revoking an already rejected/expired approval) is an
   * idempotent 200 with `revoked:false`.
   */
  revokeRunApproval(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'run approval revoke input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    const scheduleId = idField(input.scheduleId, 'scheduleId');
    const runId = idField(input.runId, 'runId');
    const approvalId = input.approvalId;
    if (!isScheduleRunApprovalId(approvalId)) {
      fail('schedules/approval-invalid', 'approvalId is not a schedule approval id', 409, { scheduleId, runId });
    }
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    const row = this.#requireSchedule(scheduleId);
    this.#accessible(row, actorId);
    if (row.owner_user_id !== actorId) {
      fail('schedules/owner-only', 'only the schedule owner may revoke a run approval', 403, { scheduleId: row.id });
    }
    return this.#transaction(() => {
      const current = this.#row(scheduleId);
      if (!current) fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      if (!this.#membership(actorId, current.workspace_id, current.project_id ?? null)) {
        fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      }
      if (current.owner_user_id !== actorId) {
        fail('schedules/owner-only', 'only the schedule owner may revoke a run approval', 403, { scheduleId: current.id });
      }
      const run = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ? AND schedule_id = ?').get(runId, current.id);
      if (!run) fail('schedules/run-not-found', 'schedule run not found for this schedule', 404, { scheduleId: current.id, runId });
      const registration = this.db.prepare(`SELECT id, detail_json FROM schedule_events
          WHERE schedule_id = ? AND run_id = ? AND type = ?
            AND json_extract(detail_json, '$.approvalId') = ?
          ORDER BY rowid DESC LIMIT 1`)
        .get(current.id, run.id, SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT, approvalId);
      if (!registration) {
        fail('schedules/approval-invalid', 'this approval was not requested for this queued run', 409, { scheduleId: current.id, runId, approvalId });
      }
      let regDetail;
      try { regDetail = JSON.parse(registration.detail_json ?? '{}'); } catch { regDetail = null; }
      if (!regDetail || regDetail.mode !== SCHEDULE_GRID_RUN_APPROVAL_MODE
        || regDetail.approvalId !== approvalId || regDetail.runId !== run.id
        || regDetail.occurrenceId !== run.occurrence_id || regDetail.attempt !== run.attempt) {
        fail('schedules/approval-invalid', 'this approval was not requested for this exact run', 409, { scheduleId: current.id, runId, approvalId });
      }
      const approval = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
      if (!approval || approval.kind !== SCHEDULE_RUN_APPROVAL_KIND || approval.scope !== SCHEDULE_RUN_APPROVAL_SCOPE
        || approval.scope_id !== current.project_id || approval.requested_by !== current.owner_user_id) {
        fail('schedules/approval-invalid', 'the approval is not a valid owner approval for this queued run', 409, { scheduleId: current.id, runId, approvalId });
      }
      if (this.db.prepare('SELECT id FROM schedule_events WHERE id = ?').get(scheduleRunApprovalMarkerId(approvalId))) {
        fail('schedules/approval-consumed', 'this approval was already consumed by its run and cannot be revoked', 409, { scheduleId: current.id, runId, approvalId });
      }
      const base = {
        approvalId, scheduleId: current.id, runId: run.id, occurrenceId: run.occurrence_id,
        attempt: run.attempt, idempotent: false, revoked: false,
      };
      if (approval.status === 'pending' || approval.status === 'approved') {
        const updated = this.db.prepare(`UPDATE approvals SET status = 'invalidated'
          WHERE id = ? AND status IN ('pending', 'approved')`).run(approvalId);
        if (Number(updated.changes) !== 1) {
          fail('schedules/approval-invalid', 'the approval state changed before it could be revoked', 409, { scheduleId: current.id, runId, approvalId });
        }
        this.#event(current, SCHEDULE_GRID_RUN_APPROVAL_REVOKED_EVENT, {
          mode: SCHEDULE_GRID_RUN_APPROVAL_MODE, approvalId,
          runId: run.id, occurrenceId: run.occurrence_id, attempt: run.attempt,
          revision: current.revision, previousStatus: approval.status,
        }, actorId, run.occurrence_id, run.id, nowIso);
        this.db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(`ae_${randomBytes(8).toString('hex')}`, nowIso, current.tenant_id, actorId, current.project_id ?? null,
            'approval.revoked', JSON.stringify({
              id: approvalId, kind: approval.kind, scheduleId: current.id, runId: run.id,
              revokedBy: actorId, previousStatus: approval.status,
            }));
        return { ...base, status: 'invalidated', revoked: true, revokedAt: nowIso };
      }
      if (approval.status === 'invalidated' || approval.status === 'rejected' || approval.status === 'expired') {
        return { ...base, status: approval.status, revoked: false, idempotent: true };
      }
      fail('schedules/approval-invalid', 'the approval cannot be revoked in its current state', 409, {
        scheduleId: current.id, runId, approvalId, status: approval.status,
      });
    });
  }

  // ----- S-03: read-only retry observability + explicit owner manual recovery ---

  /**
   * Read-only S-03 observability projection for one schedule: effective retry
   * policy, circuit breaker state, rolling retry budget, waiting retry
   * attempts, dead letters and retry event counters. Never ticks or writes.
   */
  retryStatus(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'retryStatus input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    const row = this.#requireSchedule(input.scheduleId);
    this.#accessible(row, actorId);
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    const policy = this.#retryPolicyFor(row.id);
    const breaker = this.#circuitState(row.id, nowMs);
    const budget = this.#retryBudget(row.id, nowMs, policy);
    const counterTypes = [...new Set(Object.values(SCHEDULE_RETRY_EVENTS))];
    const counters = {};
    for (const type of counterTypes) counters[type] = 0;
    const placeholders = counterTypes.map(() => '?').join(', ');
    for (const entry of this.db.prepare(`SELECT type, COUNT(*) AS n FROM schedule_events
      WHERE schedule_id = ? AND type IN (${placeholders}) GROUP BY type`).all(row.id, ...counterTypes)) {
      if (hasOwn(counters, entry.type)) counters[entry.type] = Number(entry.n) || 0;
    }
    const pendingRetries = this.db.prepare(`SELECT r.id AS run_id, r.occurrence_id, r.attempt, r.queued_at, e.detail_json
      FROM schedule_runs r JOIN schedule_events e ON e.run_id = r.id AND e.type = ?
      WHERE r.schedule_id = ? AND r.status = 'queued' ORDER BY r.rowid ASC`)
      .all(SCHEDULE_RETRY_EVENTS.scheduled, row.id).map((entry) => {
        let detail = {};
        try { detail = JSON.parse(entry.detail_json ?? '{}') ?? {}; } catch { detail = {}; }
        const nextMs = typeof detail.nextRetryAt === 'string' ? Date.parse(detail.nextRetryAt) : NaN;
        return {
          runId: entry.run_id, occurrenceId: entry.occurrence_id, attempt: entry.attempt,
          queuedAt: entry.queued_at, nextRetryAt: detail.nextRetryAt ?? null,
          delayMs: detail.delayMs ?? null, classification: detail.classification ?? null,
          due: Number.isFinite(nextMs) && nextMs <= nowMs,
        };
      });
    const deadLetterTotal = counters[SCHEDULE_RETRY_EVENTS.deadLettered] ?? 0;
    const deadLetters = this.db.prepare(`SELECT occurrence_id, run_id, detail_json, created_at FROM schedule_events
      WHERE schedule_id = ? AND type = ? ORDER BY rowid DESC LIMIT 20`)
      .all(row.id, SCHEDULE_RETRY_EVENTS.deadLettered).map((entry) => {
        let detail = {};
        try { detail = JSON.parse(entry.detail_json ?? '{}') ?? {}; } catch { detail = {}; }
        return {
          occurrenceId: entry.occurrence_id ?? null, runId: entry.run_id ?? null,
          attempt: detail.attempt ?? null, reason: detail.reason ?? null,
          classification: detail.classification ?? null, createdAt: entry.created_at,
        };
      });
    return {
      readOnly: true, scheduleId: row.id, generatedAt: nowIso, policy,
      circuit: {
        state: breaker.state, openedUntil: breaker.openedUntil,
        consecutiveFailures: breaker.consecutiveFailures,
        opens: counters[SCHEDULE_RETRY_EVENTS.breakerOpened] ?? 0,
      },
      budget: {
        windowMs: policy.windowMs, maxRetriesPerWindow: policy.maxRetriesPerWindow,
        usedInWindow: budget.used, remainingInWindow: budget.remaining, windowStart: budget.windowStart,
      },
      pendingRetries,
      deadLetters: {
        total: deadLetterTotal, limit: 20, returned: deadLetters.length,
        truncated: deadLetterTotal > deadLetters.length, items: deadLetters,
      },
      counters,
    };
  }

  /**
   * Owner-only EXPLICIT manual recovery for one terminal failed occurrence.
   *
   * It does NOT tick or execute anything: it queues exactly ONE new attempt on
   * the SAME occurrence (attempt = max+1). It is owner-authorized, active/
   * unexpired-schedule, overlap/archived-destination/stop-control checked via
   * the same admissibility rule as run-now, and it refuses an occurrence that
   * is not currently in the terminal 'failed' state (idempotent by state).
   *
   * Approval-required operations stay suspended: if the schedule is
   * external_write or the last attempt required approval, the recovered run
   * stores requires_approval=1 and can only execute after the S-01 per-run
   * owner approval is requested, approved and consumed. A manual run-now
   * occurrence with approval cannot be recovered in place (run-now uses the
   * schedule-level approval without a runId) and must be re-admitted with a
   * fresh run-now approval.
   */
  recoverOccurrence(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'retry recovery input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    const scheduleId = idField(input.scheduleId, 'scheduleId');
    const occurrenceIdInput = input.occurrenceId === undefined || input.occurrenceId === null
      ? null : idField(input.occurrenceId, 'occurrenceId', { max: 200 });
    const runIdInput = input.runId === undefined || input.runId === null
      ? null : idField(input.runId, 'runId');
    if (!occurrenceIdInput && !runIdInput) {
      fail('schedules/invalid-input', 'occurrenceId or runId is required', 400, { field: 'occurrenceId' });
    }
    if (occurrenceIdInput && runIdInput) {
      fail('schedules/invalid-input', 'provide only one of occurrenceId and runId', 400, { field: 'occurrenceId' });
    }
    const reason = input.reason === undefined || input.reason === null
      ? null : textField(input.reason, 'reason', { max: 500 });
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    const row = this.#requireSchedule(scheduleId);
    this.#accessible(row, actorId);
    if (row.owner_user_id !== actorId) {
      fail('schedules/owner-only', 'only the schedule owner may recover a failed occurrence', 403, { scheduleId: row.id });
    }
    return this.#transaction(() => {
      const current = this.#row(scheduleId);
      if (!current) fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      if (!this.#membership(actorId, current.workspace_id, current.project_id ?? null)) {
        fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      }
      if (current.owner_user_id !== actorId) {
        fail('schedules/owner-only', 'only the schedule owner may recover a failed occurrence', 403, { scheduleId: current.id });
      }
      if (current.deleted_at) fail('schedules/deleted', 'a deleted schedule cannot recover an occurrence', 409, { scheduleId: current.id });
      if (current.state !== 'active') {
        fail('schedules/paused', 'a paused schedule cannot recover an occurrence', 409, { scheduleId: current.id, state: current.state });
      }
      if (current.expires_at && nowMs >= Date.parse(current.expires_at)) {
        fail('schedules/expired', 'an expired schedule cannot recover an occurrence', 409, { scheduleId: current.id });
      }
      let occurrence = null;
      if (occurrenceIdInput) {
        occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ? AND schedule_id = ?')
          .get(occurrenceIdInput, current.id) ?? null;
      } else {
        const referenced = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ? AND schedule_id = ?')
          .get(runIdInput, current.id) ?? null;
        if (referenced) {
          occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ? AND schedule_id = ?')
            .get(referenced.occurrence_id, current.id) ?? null;
        }
      }
      if (!occurrence) fail('schedules/occurrence-not-found', 'occurrence not found for this schedule', 404, { scheduleId: current.id });
      if (occurrence.status !== 'failed') {
        fail('schedules/occurrence-not-failed', 'only a failed occurrence can be manually recovered', 409, {
          occurrenceId: occurrence.id, status: occurrence.status,
        });
      }
      const latest = this.db.prepare(`SELECT * FROM schedule_runs WHERE occurrence_id = ?
        ORDER BY attempt DESC, rowid DESC LIMIT 1`).get(occurrence.id);
      if (!latest || latest.status !== 'failed') {
        fail('schedules/occurrence-not-failed', 'the occurrence has no terminal failed attempt to recover from', 409, {
          occurrenceId: occurrence.id,
        });
      }
      const approvalBound = current.action_safety === 'external_write' || Number(latest.requires_approval) === 1;
      if (approvalBound && isRunNowOccurrenceId(occurrence.id)) {
        fail('schedules/approval-required', 'a manual run-now occurrence with approval cannot be recovered in place; admit a new run-now with a fresh owner approval', 409, {
          scheduleId: current.id, occurrenceId: occurrence.id,
        });
      }
      this.#assertManualRunTarget(current);
      const nextAttempt = Number(this.db.prepare('SELECT MAX(attempt) AS max_attempt FROM schedule_runs WHERE occurrence_id = ?')
        .get(occurrence.id)?.max_attempt ?? 0) + 1;
      const requiresApproval = approvalBound ? 1 : 0;
      const runId = this.#newId('srun');
      this.db.prepare(`INSERT INTO schedule_runs
          (id, schedule_id, occurrence_id, attempt, status, idempotency_key, catch_up, requires_approval, queued_at)
          VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?)`)
        .run(runId, current.id, occurrence.id, nextAttempt, `${occurrence.id}:attempt:${nextAttempt}`,
          occurrence.catch_up ?? 0, requiresApproval, nowIso);
      this.db.prepare(`UPDATE schedule_occurrences SET status = 'queued', completed_at = NULL, updated_at = ?
        WHERE id = ? AND status = 'failed'`).run(nowIso, occurrence.id);
      this.#event(current, SCHEDULE_RETRY_EVENTS.recovered, {
        runId, attempt: nextAttempt, previousRunId: latest.id,
        ...(reason ? { reason } : {}), requiresApproval: Boolean(requiresApproval), manual: true,
      }, actorId, occurrence.id, runId, nowIso);
      return {
        scheduleId: current.id, occurrenceId: occurrence.id, runId, attempt: nextAttempt,
        status: 'queued', requiresApproval: Boolean(requiresApproval), recovered: true,
        previousRunId: latest.id, manual: true,
      };
    });
  }

  /**
   * Owner-only manual run-now admission. It does NOT dispatch, tick, kick or
   * call any provider/executor. In one BEGIN IMMEDIATE transaction it inserts
   * ONE synthetic manual occurrence (id in the `occ_now_` namespace) and ONE
   * queued schedule_runs row with the same deterministic idempotency key the
   * executor would use for a grid run: `<occurrenceId>:attempt:1`.
   *
   * actionSafety 'safe' (no approvalId): requires_approval=0 (unchanged path).
   * actionSafety 'external_write': an explicit `approvalId` of a live owner
   * approval (kind schedule.run_now, scope project = this schedule's project,
   * requested_by = decided_by = schedule.owner_user_id, status approved,
   * unexpired, payload_hash = current plan hash) is REQUIRED. It is validated
   * against the CURRENT schedule snapshot (revision + prompt hash) and consumed
   * EXACTLY ONCE by inserting the deterministic schedule_events row
   * `sevt_srac_<approvalId>` in the SAME transaction as the run. Successful
   * admission stores requires_approval=1; the approval is never auto-created
   * or auto-approved, and the ScheduleExecutor still needs its existing
   * opt-in to consume (see scheduleApproval.js / scheduleExecutor.js).
   *
   * Refusals (fixed codes, all 409 with no ledger write):
   *   schedules/deleted, schedules/paused, schedules/expired,
   *   schedules/no-project-target, schedules/project-target-invalid,
   *   schedules/destination-archived, schedules/stop-control-barrier,
   *   schedules/approval-required (non-safe without an approvalId),
   *   schedules/approval-not-required (approvalId on a safe schedule),
   *   schedules/approval-invalid, schedules/approval-expired,
   *   schedules/approval-plan-mismatch, schedules/approval-consumed,
   *   schedules/overlap-active (an open queued/running occurrence exists and
   *     overlapPolicy is not "queue" — a manual admission never cancels or
   *     supersedes existing work).
   *
   * Identity: the actor is re-checked against the persisted owner_user_id and
   * workspace membership inside the transaction. A non-owner member is 403
   * `schedules/owner-only` (no existence leak for non-members: 404 first).
   *
   * Dedupe: an explicit idempotencyKey (or the HTTP Idempotency-Key header
   * mapped to it) hashes to a deterministic occurrence id; without one the
   * implicit key is the 60s UTC window of the injected clock. A repeated call
   * with the same key returns the existing run with `idempotent: true` and
   * performs no insert/update. With an approvalId, an idempotent replay is
   * only honoured for the run that the same approval consumed. Any new run
   * (another key) with an already-consumed approval is refused
   * `schedules/approval-consumed`. The returned view carries only bounded ids,
   * statuses and timestamps — never instructions, prompts or caller reason.
   */
  runNow(input = {}) {
    if (!isRecord(input)) fail('schedules/invalid-input', 'run-now input must be an object');
    const actorId = idField(input.actorId, 'actorId');
    const scheduleId = idField(input.scheduleId, 'scheduleId');
    const idempotencyKey = input.idempotencyKey === undefined || input.idempotencyKey === null
      ? null : textField(input.idempotencyKey, 'idempotencyKey', { max: SCHEDULE_RUN_NOW_MAX_IDEMPOTENCY_KEY });
    const reason = input.reason === undefined || input.reason === null
      ? null : textField(input.reason, 'reason', { max: SCHEDULE_RUN_NOW_MAX_REASON });
    const approvalId = input.approvalId === undefined || input.approvalId === null
      ? null : textField(input.approvalId, 'approvalId', { max: 80 });
    if (approvalId !== null && !isScheduleRunApprovalId(approvalId)) {
      fail('schedules/approval-invalid', 'approvalId is not a schedule run-now approval id', 409, { scheduleId });
    }
    const nowMs = this.#clockMs();
    const nowIso = iso(nowMs);
    const row = this.#requireSchedule(scheduleId);
    this.#accessible(row, actorId);
    if (row.owner_user_id !== actorId) {
      fail('schedules/owner-only', 'only the schedule owner may admit a manual run-now', 403, { scheduleId: row.id });
    }
    const admissionKey = idempotencyKey != null
      ? `idempotency:${idempotencyKey}`
      : `window:${Math.floor(nowMs / SCHEDULE_RUN_NOW_WINDOW_MS)}`;
    const occurrenceId = runNowOccurrenceIdFor(scheduleId, admissionKey);
    return this.#transaction(() => {
      // Re-read inside BEGIN IMMEDIATE: another connection may have changed the
      // owner/membership/schedule or admitted the same key since the check above.
      const current = this.#row(scheduleId);
      if (!current) fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      if (!this.#membership(actorId, current.workspace_id, current.project_id ?? null)) {
        fail('schedules/not-found', 'schedule not found', 404, { scheduleId });
      }
      if (current.owner_user_id !== actorId) {
        fail('schedules/owner-only', 'only the schedule owner may admit a manual run-now', 403, { scheduleId: current.id });
      }
      const existingOccurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ? AND schedule_id = ?')
        .get(occurrenceId, scheduleId);
      if (existingOccurrence) {
        if (!isRunNowOccurrenceId(existingOccurrence.id)) {
          fail('schedules/integrity', 'run-now admission id does not identify a manual occurrence', 500, { scheduleId });
        }
        const existingRun = this.db.prepare(`SELECT * FROM schedule_runs WHERE occurrence_id = ?
          ORDER BY attempt DESC, rowid DESC LIMIT 1`).get(occurrenceId);
        if (!existingRun) {
          fail('schedules/integrity', 'the admitted manual occurrence has no run row', 500, { scheduleId, occurrenceId });
        }
        if (approvalId !== null) {
          // An idempotent replay is only honoured for the exact run that this
          // same single-use approval consumed. Presenting it with any other
          // existing admission key is a reuse attempt, not a replay.
          const marker = this.db.prepare('SELECT id, run_id FROM schedule_events WHERE id = ?')
            .get(scheduleRunApprovalMarkerId(approvalId));
          if (!marker || marker.run_id !== existingRun.id) {
            fail('schedules/approval-consumed', 'this approval was already consumed and does not belong to the run for that idempotency key', 409, { scheduleId: current.id });
          }
        }
        return this.#runNowResult(current, existingOccurrence, existingRun, true);
      }
      if (current.deleted_at) {
        fail('schedules/deleted', 'a deleted schedule cannot admit a manual run-now', 409, { scheduleId: current.id });
      }
      if (current.state !== 'active') {
        fail('schedules/paused', 'a paused schedule cannot admit a manual run-now', 409, { scheduleId: current.id, state: current.state });
      }
      if (current.expires_at && nowMs >= Date.parse(current.expires_at)) {
        fail('schedules/expired', 'an expired schedule cannot admit a manual run-now', 409, { scheduleId: current.id });
      }
      if (current.action_safety !== 'safe') {
        if (approvalId === null) {
          fail('schedules/approval-required', 'approval-required / external-write schedules require an explicit owner approvalId for a manual run-now', 409, { scheduleId: current.id });
        }
      } else if (approvalId !== null) {
        fail('schedules/approval-not-required', 'a safe schedule run-now does not accept an approval', 409, { scheduleId: current.id });
      }
      let approval = null;
      if (approvalId !== null) {
        // Consume-once: the deterministic marker id is the PRIMARY KEY of one
        // schedule_events row written below, in this same transaction. An
        // existing marker means this exact approval already authorized a
        // queued run and can never authorize another - checked BEFORE the
        // overlap/stop/paused gates so a reuse attempt always reports
        // schedules/approval-consumed, never a state-dependent blocker.
        const markerId = scheduleRunApprovalMarkerId(approvalId);
        const consumed = this.db.prepare('SELECT id FROM schedule_events WHERE id = ?').get(markerId);
        if (consumed) {
          fail('schedules/approval-consumed', 'this approval was already consumed; a new owner approval is required', 409, { scheduleId: current.id });
        }
        approval = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId) ?? null;
        const refusal = scheduleRunApprovalRefusal(approval, current, nowMs);
        if (refusal) fail(refusal.code, refusal.message, 409, { scheduleId: current.id });
      }
      this.#assertManualRunTarget(current);
      // `nominal_at` has a UNIQUE(schedule_id, nominal_at) constraint shared
      // with the recurrence grid. Start at the admission instant and step 1ms
      // until the instant is neither a grid nominal (materialized or not) nor
      // owned by an existing row. Picking a future grid boundary would let a
      // later tick collide and wedge the whole tick transaction.
      const parsed = this.#parsed(current);
      let nominalMs = nowMs;
      while (this.#isRecurrenceNominal(current, parsed, nominalMs)
        || this.db.prepare('SELECT 1 AS hit FROM schedule_occurrences WHERE schedule_id = ? AND nominal_at = ?')
          .get(current.id, iso(nominalMs))) nominalMs += 1;
      this.db.prepare(`INSERT INTO schedule_occurrences
          (id, schedule_id, nominal_at, scheduled_for, status, catch_up, created_at, updated_at, completed_at)
          VALUES (?, ?, ?, ?, 'queued', 0, ?, ?, NULL)`)
        .run(occurrenceId, current.id, iso(nominalMs), nowIso, nowIso, nowIso);
      const runId = this.#newId('srun');
      const requiresApproval = approval ? 1 : 0;
      this.db.prepare(`INSERT INTO schedule_runs
          (id, schedule_id, occurrence_id, attempt, status, idempotency_key, catch_up, requires_approval, queued_at)
          VALUES (?, ?, ?, 1, 'queued', ?, 0, ?, ?)`)
        .run(runId, current.id, occurrenceId, `${occurrenceId}:attempt:1`, requiresApproval, nowIso);
      this.#event(current, 'run_now_queued', {
        runId, attempt: 1, catchUp: false, requiresApproval: Boolean(requiresApproval),
        nominalAt: iso(nominalMs), scheduledFor: nowIso, manual: true,
        ...(reason ? { reason } : {}),
        ...(approval ? { approvalId: approval.id, approvalPayloadHash: approval.payload_hash } : {}),
      }, actorId, occurrenceId, runId, nowIso);
      if (approval) {
        // The single-use consumption marker: deterministic PRIMARY KEY derived
        // from the approval id, inserted atomically with the queued run and
        // mirrored into audit_events. Its existence is the consumed state.
        const markerId = scheduleRunApprovalMarkerId(approval.id);
        const detail = {
          scheduleId: current.id, workspaceId: current.workspace_id,
          occurrenceId, runId, approvalId: approval.id, approvalPayloadHash: approval.payload_hash,
          revision: current.revision, consumedAt: nowIso,
        };
        this.db.prepare(`INSERT INTO schedule_events
            (id, schedule_id, occurrence_id, run_id, type, actor_user_id, detail_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
          .run(markerId, current.id, occurrenceId, runId, SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT, actorId, JSON.stringify(detail), nowIso);
        this.db.prepare(`INSERT INTO audit_events (id, ts, tenant_id, user_id, project_id, action, payload_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .run(markerId, nowIso, current.tenant_id, actorId, current.project_id ?? null,
            `schedule.${SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT}`, JSON.stringify(detail));
      }
      const occurrence = this.db.prepare('SELECT * FROM schedule_occurrences WHERE id = ?').get(occurrenceId);
      const run = this.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(runId);
      return this.#runNowResult(current, occurrence, run, false);
    });
  }
}

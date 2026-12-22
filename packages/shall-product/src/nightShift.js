/**
 * V7 C1 — deterministic, in-memory Night Shift planner and controller.
 *
 * This is the pure C1 slice for bounded unattended overnight operation. It
 * decides WHAT may run WHEN and NEVER performs the work itself:
 *   - no network, no provider calls, no subprocesses, no OS signals, no timers,
 *     no filesystem access, no randomness, no spend;
 *   - every instant comes from the injected `clock` (no wall-clock fallback is
 *     used when a clock is supplied) and the same call sequence always
 *     serializes byte-for-byte identically;
 *   - a host adapter executes returned `dispatchNext()` decisions, reports
 *     outcomes through `reportResult()`, and persists `serialize()` output.
 *
 * Safety model (enforced by construction and exercised by tests):
 *   1. Explicit opt-in: `start()` requires `explicitStart: true`, an authorized
 *      actor, a complete configuration (selected projects, allowed tools,
 *      local window + timezone, max spend, max retries, parallelism,
 *      notification exceptions and stop rules), a complete host-readiness
 *      check and the exact `previewDigest` produced by `preview()`.
 *   2. Default-forbidden action categories (production mutations, purchases,
 *      publication, irreversible deletes, external messaging, account changes,
 *      privilege escalation) are never planned or dispatched. Configuration
 *      can add forbidden categories; it cannot remove these defaults.
 *   3. A task never dispatches unless its project is selected, every tool it
 *      asks for is allowed, it has a bounded maximum spend ceiling, its
 *      dependencies have succeeded, any approval is bound to the task digest
 *      and unexpired, a parallelism slot is free, no in-flight task shares a
 *      write scope and the session budget can reserve the estimated maximum
 *      synchronously before dispatch (reservations are atomic in one JS turn).
 *   4. Unknown actual cost is never zero: it is recorded as unresolved and
 *      blocks further paid dispatch until an authorized resolution arrives.
 *   5. Approval-needed tasks wait in `waiting_approval`; independent eligible
 *      tasks keep running. Approvals are single-use, digest-bound and can
 *      expire. Rejection or a failed dependency skips dependants.
 *   6. Window expiry stops dispatch and emits `checkpoint_requested` signals
 *      for in-flight tasks without killing them; they may still report a
 *      result. Expired sessions never dispatch late.
 *   7. `stop()` persists the stop flag (through the optional synchronous
 *      `persist` durability hook) BEFORE any checkpoint signal is emitted.
 *      Once stopped, dispatch and retries are blocked. Resuming requires
 *      `explicitReauthorize: true`, an authorized actor and a reconciliation
 *      of every in-flight task. A restored active session with in-flight
 *      tasks must reconcile after restart before any new dispatch.
 *   8. Quiet hours suppress non-exception notifications into a digest queue;
 *      notifications are deterministic, deduplicated and content-light.
 *
 * Timezone handling uses the runtime `Intl.DateTimeFormat` database; the local
 * window is the next occurrence of the configured wall-clock start/end around
 * the current instant (so an overnight window may already be in progress or
 * may be scheduled for later today).
 *
 * State is one JSON-serializable object, versioned by `NIGHT_SHIFT_SCHEMA`,
 * with a SHA-256 integrity envelope produced by a dependency-free pure-JS
 * digest (`nightShiftSha256`). `serialize()` output restores with
 * `NightShiftController.restore()`; tampered state is rejected.
 */

export const NIGHT_SHIFT_SCHEMA = 'shall.nightShift.state.v1';
export const NIGHT_SHIFT_PREVIEW_SCHEMA = 'shall.nightShift.preview.v1';
export const NIGHT_SHIFT_PLAN_SCHEMA = 'shall.nightShift.plan.v1';
export const NIGHT_SHIFT_CONFIRMATION_SCHEMA = 'shall.nightShift.confirmation.v1';

export const NIGHT_SHIFT_SESSION_STATUSES = Object.freeze([
  'active', 'stopped', 'expired', 'completed',
]);

export const NIGHT_SHIFT_TASK_STATUSES = Object.freeze([
  'pending', 'waiting_approval', 'blocked', 'in_flight',
  'succeeded', 'failed', 'skipped', 'cancelled',
]);

/** Action categories that are hard-forbidden by default (cannot be removed). */
export const NIGHT_SHIFT_FORBIDDEN_CATEGORIES = Object.freeze([
  'production_mutation',
  'purchase',
  'publication',
  'irreversible_delete',
  'external_messaging',
  'account_change',
  'privilege_escalation',
]);

/** Local / reversible action categories. */
export const NIGHT_SHIFT_SAFE_CATEGORIES = Object.freeze([
  'read_only',
  'local_analysis',
  'local_edit',
  'test',
  'build',
  'research',
  'documentation',
  'verification',
]);

export const NIGHT_SHIFT_ACTION_CATEGORIES = Object.freeze([
  ...NIGHT_SHIFT_SAFE_CATEGORIES,
  ...NIGHT_SHIFT_FORBIDDEN_CATEGORIES,
]);

export const NIGHT_SHIFT_SIGNAL_KINDS = Object.freeze(['checkpoint_requested']);
export const NIGHT_SHIFT_APPROVAL_DECISIONS = Object.freeze(['approved', 'rejected']);
export const NIGHT_SHIFT_RECONCILIATION_OUTCOMES = Object.freeze([
  'succeeded', 'failed', 'requeue', 'cancelled',
]);
export const NIGHT_SHIFT_COST_BASES = Object.freeze(['fixed', 'variable', 'unknown']);

export const NIGHT_SHIFT_DEFAULT_REQUIRED_HOST_CHECKS = Object.freeze([
  'awake', 'power', 'disk', 'runtime',
]);

export const NIGHT_SHIFT_DEFAULTS = Object.freeze({
  hostReadinessMaxAgeMs: 15 * 60 * 1000,
  defaultPriority: 100,
  defaultSessionId: 'ns-0001',
});

const MAX_ID = 128;
const MAX_TITLE = 200;
const MAX_REASON = 500;
const MAX_SCOPE = 256;
const TASK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const LOCAL_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

export class NightShiftError extends Error {
  constructor(code, message, details = {}) {
    super(`${code}: ${message}`);
    this.name = 'NightShiftError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details = {}) {
  throw new NightShiftError(code, message, details);
}

const isPlain = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

export function nightShiftStableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map((item) => nightShiftStableStringify(item === undefined ? null : item)).join(',')}]`;
  const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${nightShiftStableStringify(value[key])}`).join(',')}}`;
}

// ---------------------------------------------------------------------------------------
// Pure-JS SHA-256 (no built-in hash import) used for plan, digest and integrity.
// ---------------------------------------------------------------------------------------
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const encoder = new TextEncoder();

export function nightShiftSha256(text) {
  if (typeof text !== 'string') fail('nightshift/invalid-argument', 'nightShiftSha256 expects a string');
  const bytes = encoder.encode(text);
  const bitLength = bytes.length * 8;
  const padded = (((bytes.length + 9 + 63) >> 6) << 6);
  const data = new Uint8Array(padded);
  data.set(bytes);
  data[bytes.length] = 0x80;
  const view = new DataView(data.buffer);
  view.setUint32(padded - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded - 4, bitLength >>> 0);
  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);
  const rotr = (value, bits) => (value >>> bits) | (value << (32 - bits));
  for (let offset = 0; offset < padded; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = hash;
    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0; hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0; hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0; hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0; hash[7] = (hash[7] + h) >>> 0;
  }
  return [...hash].map((value) => value.toString(16).padStart(8, '0')).join('');
}

// ---------------------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------------------
function assertPlain(value, code, label) {
  if (!isPlain(value)) fail(code, `${label} must be a plain object`);
  return value;
}

function assertKeys(value, allowed, code, label) {
  assertPlain(value, code, label);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) fail(code, `${label} has unknown field: ${key}`);
  }
  return value;
}

function requireText(value, label, max, code = 'nightshift/invalid-argument') {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    fail(code, `${label} must be a non-empty string of at most ${max} characters`);
  }
  return value.trim();
}

function optionalText(value, label, max, code = 'nightshift/invalid-argument') {
  if (value == null) return null;
  if (typeof value !== 'string' || value.length > max) fail(code, `${label} must be text of at most ${max} characters`);
  const trimmed = value.trim();
  return trimmed || null;
}

function requireInteger(value, label, min, max, code = 'nightshift/invalid-argument') {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    fail(code, `${label} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function toMs(value, label, code = 'nightshift/invalid-argument') {
  let ms;
  if (typeof value === 'number' && Number.isFinite(value)) ms = value;
  else if (value instanceof Date) ms = value.getTime();
  else if (typeof value === 'string' && value.trim() !== '') ms = Date.parse(value);
  else fail(code, `${label} must be an ISO timestamp or epoch milliseconds`);
  if (!Number.isFinite(ms)) fail(code, `${label} is not a valid timestamp`);
  return ms;
}

function toIso(value, label, code = 'nightshift/invalid-argument') {
  return new Date(toMs(value, label, code)).toISOString();
}

function isIsoString(value) {
  return typeof value === 'string' && value.length >= 20 && Number.isFinite(Date.parse(value))
    && new Date(Date.parse(value)).toISOString() === value;
}

function normalizeStringArray(value, label, { maxItems = 256, maxLength = MAX_SCOPE, allowEmpty = true, code = 'nightshift/invalid-config' } = {}) {
  if (!Array.isArray(value)) fail(code, `${label} must be an array`);
  if (value.length > maxItems) fail(code, `${label} must contain at most ${maxItems} entries`);
  if (!allowEmpty && value.length === 0) fail(code, `${label} must not be empty`);
  const seen = new Set();
  const out = [];
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim() || item.length > maxLength) {
      fail(code, `${label} entries must be non-empty strings of at most ${maxLength} characters`);
    }
    const trimmed = item.trim();
    if (seen.has(trimmed)) fail(code, `${label} contains a duplicate: ${trimmed}`);
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

// ---------------------------------------------------------------------------------------
// Timezone / window helpers
// ---------------------------------------------------------------------------------------
const formatterCache = new Map();

function assertTimeZone(timeZone, code = 'nightshift/invalid-config') {
  if (typeof timeZone !== 'string' || !timeZone.trim()) fail(code, 'timezone must be a non-empty IANA timezone string');
  try {
    // Intl validates the timezone name; cache only valid formatters.
    const formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatterCache.set(timeZone, formatter);
    return timeZone;
  } catch {
    fail(code, `unknown timezone: ${timeZone}`);
  }
}

function partsInTimeZone(ms, timeZone) {
  let formatter = formatterCache.get(timeZone);
  if (!formatter) {
    assertTimeZone(timeZone);
    formatter = formatterCache.get(timeZone);
  }
  const out = {};
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type !== 'literal') out[part.type] = Number(part.value);
  }
  return {
    year: out.year, month: out.month, day: out.day,
    hour: out.hour % 24, minute: out.minute, second: out.second,
  };
}

const pad2 = (value) => String(value).padStart(2, '0');
const iso = (ms) => new Date(ms).toISOString();

function parseLocalTime(value, label, code) {
  if (typeof value !== 'string' || !LOCAL_TIME_RE.test(value)) fail(code, `${label} must be HH:MM (24-hour local time)`);
  const [hour, minute] = value.split(':').map(Number);
  return { hour, minute, minutes: hour * 60 + minute };
}

/**
 * Convert a local wall-clock date/time in an IANA timezone to the epoch ms of
 * that instant. Handles DST offsets by fixed-point iteration and rejects local
 * times that do not exist (spring-forward gaps).
 */
function localWallTimeToUtcMs(year, month, day, hour, minute, timeZone) {
  const target = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = target;
  for (let i = 0; i < 4; i += 1) {
    const p = partsInTimeZone(guess, timeZone);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const delta = asUtc - target;
    if (delta === 0) return guess;
    guess -= delta;
  }
  const check = (candidate) => {
    const p = partsInTimeZone(candidate, timeZone);
    return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
  };
  if (check(guess)) return guess;
  // A DST gap: search deterministically for an instant that reads as the target wall time.
  for (let step = -180; step <= 180; step += 1) {
    const candidate = target + step * 60000;
    if (check(candidate)) return candidate;
  }
  fail('nightshift/invalid-config', `local time ${pad2(hour)}:${pad2(minute)} on ${year}-${pad2(month)}-${pad2(day)} does not exist in ${timeZone}`);
}

function addDays(year, month, day, delta) {
  const date = new Date(Date.UTC(year, month - 1, day + delta));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function normalizeWindow(raw, { code = 'nightshift/invalid-config', label = 'window', defaultTimezone = null } = {}) {
  assertKeys(raw, ['timezone', 'startLocal', 'endLocal'], code, label);
  const timeZone = raw.timezone == null && defaultTimezone ? defaultTimezone : raw.timezone;
  if (raw.timezone == null && !defaultTimezone) fail(code, `${label}.timezone is required`);
  assertTimeZone(timeZone, code);
  const start = parseLocalTime(raw.startLocal, `${label}.startLocal`, code);
  const end = parseLocalTime(raw.endLocal, `${label}.endLocal`, code);
  if (start.minutes === end.minutes) fail(code, `${label} startLocal and endLocal must differ`);
  return { timezone: timeZone, startLocal: raw.startLocal, endLocal: raw.endLocal };
}

/**
 * Resolve the current or next local window occurrence around `nowMs`.
 * Returns epoch-ms fields in `_ms` plus their ISO strings.
 */
function resolveWindow(nowMs, window, expiresAtIso) {
  const timeZone = window.timezone;
  const start = parseLocalTime(window.startLocal, 'window.startLocal', 'nightshift/invalid-config');
  const end = parseLocalTime(window.endLocal, 'window.endLocal', 'nightshift/invalid-config');
  const nowLocal = partsInTimeZone(nowMs, timeZone);
  const candidates = [];
  for (const offset of [-1, 0, 1]) {
    const startDate = addDays(nowLocal.year, nowLocal.month, nowLocal.day, offset);
    const startMs = localWallTimeToUtcMs(startDate.year, startDate.month, startDate.day, start.hour, start.minute, timeZone);
    const endDate = end.minutes <= start.minutes
      ? addDays(startDate.year, startDate.month, startDate.day, 1)
      : startDate;
    const endMs = localWallTimeToUtcMs(endDate.year, endDate.month, endDate.day, end.hour, end.minute, timeZone);
    candidates.push({ startMs, endMs });
  }
  const containing = candidates.find((item) => nowMs >= item.startMs && nowMs < item.endMs);
  const upcoming = candidates
    .filter((item) => item.startMs > nowMs)
    .sort((a, b) => a.startMs - b.startMs)[0];
  const selected = containing ?? upcoming;
  if (!selected) fail('nightshift/invalid-window', 'could not resolve a local window for the supplied time');
  const expiresMs = expiresAtIso == null ? null : Date.parse(expiresAtIso);
  let expiryMs = selected.endMs;
  let expiryReason = 'window_end';
  if (expiresMs != null && expiresMs < selected.endMs) {
    expiryMs = expiresMs;
    expiryReason = 'expires_at';
  }
  let phase;
  if (nowMs >= expiryMs) phase = 'expired';
  else if (nowMs < selected.startMs) phase = 'before_window';
  else phase = 'open';
  return {
    timezone: timeZone,
    startLocal: window.startLocal,
    endLocal: window.endLocal,
    startAt: iso(selected.startMs),
    endAt: iso(selected.endMs),
    expiryAt: iso(expiryMs),
    expiryReason,
    phase,
    startMs: selected.startMs,
    endMs: selected.endMs,
    expiryMs,
  };
}

function publicWindow(window) {
  return {
    timezone: window.timezone,
    startLocal: window.startLocal,
    endLocal: window.endLocal,
    startAt: window.startAt,
    endAt: window.endAt,
    expiryAt: window.expiryAt,
    expiryReason: window.expiryReason,
  };
}

function isQuietAt(nowMs, quietHours) {
  if (!quietHours) return false;
  const parts = partsInTimeZone(nowMs, quietHours.timezone);
  const minutes = parts.hour * 60 + parts.minute;
  const start = parseLocalTime(quietHours.startLocal, 'quietHours.startLocal', 'nightshift/invalid-config').minutes;
  const end = parseLocalTime(quietHours.endLocal, 'quietHours.endLocal', 'nightshift/invalid-config').minutes;
  if (start < end) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}

// ---------------------------------------------------------------------------------------
// Config / task / host normalization
// ---------------------------------------------------------------------------------------
const CONFIG_KEYS = [
  'sessionId', 'ownerId', 'workspaceId', 'selectedProjects', 'allowedTools', 'window',
  'maxSpendMinor', 'currency', 'maxRetries', 'maxParallelism', 'notificationExceptions',
  'quietHours', 'stopRules', 'expiresAt', 'hostRequirements', 'toolCategories', 'forbiddenCategories',
];
const STOP_RULE_KEYS = ['maxConsecutiveFailures', 'maxTotalFailures', 'stopOnAnyFailure'];
const HOST_REQUIREMENT_KEYS = ['requiredChecks', 'maxAgeMs'];
const TASK_SPEC_KEYS = [
  'id', 'title', 'projectId', 'category', 'tools', 'dependencies', 'writeScopes',
  'estimatedMaxMinor', 'requiresApproval', 'priority', 'costBasis',
];

function normalizeStopRules(raw) {
  const code = 'nightshift/invalid-config';
  assertKeys(raw, STOP_RULE_KEYS, code, 'stopRules');
  const out = {
    maxConsecutiveFailures: null,
    maxTotalFailures: null,
    stopOnAnyFailure: false,
  };
  for (const key of ['maxConsecutiveFailures', 'maxTotalFailures']) {
    if (raw[key] != null) out[key] = requireInteger(raw[key], `stopRules.${key}`, 1, 1_000_000, code);
  }
  if (raw.stopOnAnyFailure != null) {
    if (typeof raw.stopOnAnyFailure !== 'boolean') fail(code, 'stopRules.stopOnAnyFailure must be a boolean');
    out.stopOnAnyFailure = raw.stopOnAnyFailure;
  }
  if (out.maxConsecutiveFailures == null && out.maxTotalFailures == null && out.stopOnAnyFailure !== true) {
    fail('nightshift/stop-rules-required', 'stopRules must declare at least one stop rule (maxConsecutiveFailures, maxTotalFailures or stopOnAnyFailure)');
  }
  return out;
}

function normalizeHostRequirements(raw) {
  const code = 'nightshift/invalid-config';
  if (raw == null) {
    return {
      requiredChecks: [...NIGHT_SHIFT_DEFAULT_REQUIRED_HOST_CHECKS],
      maxAgeMs: NIGHT_SHIFT_DEFAULTS.hostReadinessMaxAgeMs,
    };
  }
  assertKeys(raw, HOST_REQUIREMENT_KEYS, code, 'hostRequirements');
  const requiredChecks = raw.requiredChecks == null
    ? [...NIGHT_SHIFT_DEFAULT_REQUIRED_HOST_CHECKS]
    : normalizeStringArray(raw.requiredChecks, 'hostRequirements.requiredChecks', { maxItems: 64, maxLength: 80, code });
  const maxAgeMs = raw.maxAgeMs == null
    ? NIGHT_SHIFT_DEFAULTS.hostReadinessMaxAgeMs
    : requireInteger(raw.maxAgeMs, 'hostRequirements.maxAgeMs', 1000, 24 * 60 * 60 * 1000, code);
  return { requiredChecks, maxAgeMs };
}

function normalizeConfig(raw) {
  const code = 'nightshift/invalid-config';
  assertKeys(raw, CONFIG_KEYS, code, 'config');

  const ownerId = requireText(raw.ownerId, 'ownerId', MAX_ID, code);
  const workspaceId = requireText(raw.workspaceId, 'workspaceId', MAX_ID, code);
  let sessionId = NIGHT_SHIFT_DEFAULTS.defaultSessionId;
  if (raw.sessionId != null) {
    if (typeof raw.sessionId !== 'string' || !SESSION_ID_RE.test(raw.sessionId)) fail(code, 'sessionId must match [A-Za-z0-9][A-Za-z0-9._:-]{0,127}');
    sessionId = raw.sessionId;
  }

  if (raw.selectedProjects === undefined) fail(code, 'selectedProjects is required');
  const selectedProjects = normalizeStringArray(raw.selectedProjects, 'selectedProjects', { allowEmpty: false, maxItems: 128, code });
  if (raw.allowedTools === undefined) fail(code, 'allowedTools is required');
  const allowedTools = normalizeStringArray(raw.allowedTools, 'allowedTools', { allowEmpty: true, maxItems: 256, code });
  if (raw.window === undefined) fail(code, 'window is required');
  const window = normalizeWindow(raw.window);

  if (raw.maxSpendMinor === undefined) fail('nightshift/max-spend-required', 'maxSpendMinor is required (0 means no additional paid spend)');
  const maxSpendMinor = requireInteger(raw.maxSpendMinor, 'maxSpendMinor', 0, Number.MAX_SAFE_INTEGER, code);
  if (raw.currency === undefined) fail('nightshift/currency-required', 'currency is required');
  if (typeof raw.currency !== 'string' || !CURRENCY_RE.test(raw.currency)) fail(code, 'currency must be a 3-letter uppercase code');

  if (raw.maxRetries === undefined) fail(code, 'maxRetries is required');
  const maxRetries = requireInteger(raw.maxRetries, 'maxRetries', 0, 100, code);
  if (raw.maxParallelism === undefined) fail(code, 'maxParallelism is required');
  const maxParallelism = requireInteger(raw.maxParallelism, 'maxParallelism', 1, 64, code);
  if (raw.notificationExceptions === undefined) fail('nightshift/notification-exceptions-required', 'notificationExceptions is required');
  const notificationExceptions = normalizeStringArray(raw.notificationExceptions, 'notificationExceptions', { allowEmpty: true, maxItems: 128, maxLength: 80, code });

  let quietHours = null;
  if (raw.quietHours != null) {
    assertKeys(raw.quietHours, ['timezone', 'startLocal', 'endLocal'], code, 'quietHours');
    quietHours = normalizeWindow(raw.quietHours, { label: 'quietHours', defaultTimezone: window.timezone });
  }
  if (raw.stopRules === undefined) fail('nightshift/stop-rules-required', 'stopRules is required');
  const stopRules = normalizeStopRules(raw.stopRules);

  let expiresAt = null;
  if (raw.expiresAt != null) expiresAt = toIso(raw.expiresAt, 'expiresAt', code);
  const hostRequirements = normalizeHostRequirements(raw.hostRequirements);

  let additions = [];
  if (raw.forbiddenCategories != null) {
    additions = normalizeStringArray(raw.forbiddenCategories, 'forbiddenCategories', { allowEmpty: true, maxItems: 32, maxLength: 80, code });
    for (const category of additions) {
      if (!NIGHT_SHIFT_ACTION_CATEGORIES.includes(category)) fail(code, `forbiddenCategories contains an unknown category: ${category}`);
    }
  }
  // Defaults can only be narrowed in the safe direction: extra forbidden categories are added.
  const forbiddenCategories = [...NIGHT_SHIFT_FORBIDDEN_CATEGORIES];
  for (const category of additions) if (!forbiddenCategories.includes(category)) forbiddenCategories.push(category);

  let toolCategories = {};
  if (raw.toolCategories != null) {
    assertPlain(raw.toolCategories, code, 'toolCategories');
    for (const [tool, category] of Object.entries(raw.toolCategories)) {
      if (!tool.trim() || tool.length > MAX_SCOPE) fail(code, 'toolCategories keys must be non-empty tool names');
      if (!NIGHT_SHIFT_ACTION_CATEGORIES.includes(category)) fail(code, `toolCategories.${tool} has an unknown category`);
      toolCategories[tool] = category;
    }
  }

  return {
    sessionId,
    ownerId,
    workspaceId,
    selectedProjects,
    allowedTools,
    window,
    maxSpendMinor,
    currency: raw.currency,
    maxRetries,
    maxParallelism,
    notificationExceptions,
    quietHours,
    stopRules,
    expiresAt,
    hostRequirements,
    toolCategories,
    forbiddenCategories,
  };
}

function normalizeTaskSpec(raw, index) {
  const code = 'nightshift/invalid-task';
  assertKeys(raw, TASK_SPEC_KEYS, code, `task[${index}]`);
  if (typeof raw.id !== 'string' || !TASK_ID_RE.test(raw.id)) fail(code, `task[${index}].id must match [A-Za-z0-9][A-Za-z0-9._:-]{0,127}`);
  const title = raw.title == null ? raw.id : requireText(raw.title, `task ${raw.id} title`, MAX_TITLE, code);
  const projectId = requireText(raw.projectId, `task ${raw.id} projectId`, MAX_ID, code);
  if (!NIGHT_SHIFT_ACTION_CATEGORIES.includes(raw.category)) {
    fail(code, `task ${raw.id} category must be one of: ${NIGHT_SHIFT_ACTION_CATEGORIES.join(', ')}`);
  }
  const tools = raw.tools == null ? [] : normalizeStringArray(raw.tools, `task ${raw.id} tools`, { allowEmpty: true, maxItems: 64, code });
  const dependencies = raw.dependencies == null ? [] : normalizeStringArray(raw.dependencies, `task ${raw.id} dependencies`, { allowEmpty: true, maxItems: 64, maxLength: MAX_ID, code });
  const writeScopes = raw.writeScopes == null ? [] : normalizeStringArray(raw.writeScopes, `task ${raw.id} writeScopes`, { allowEmpty: true, maxItems: 64, maxLength: MAX_SCOPE, code });

  let estimatedMaxMinor = null;
  if (raw.estimatedMaxMinor !== undefined && raw.estimatedMaxMinor !== null) {
    estimatedMaxMinor = requireInteger(raw.estimatedMaxMinor, `task ${raw.id} estimatedMaxMinor`, 0, Number.MAX_SAFE_INTEGER, code);
  }
  let requiresApproval = false;
  if (raw.requiresApproval !== undefined) {
    if (typeof raw.requiresApproval !== 'boolean') fail(code, `task ${raw.id} requiresApproval must be a boolean`);
    requiresApproval = raw.requiresApproval;
  }
  let priority = NIGHT_SHIFT_DEFAULTS.defaultPriority;
  if (raw.priority !== undefined) priority = requireInteger(raw.priority, `task ${raw.id} priority`, -1_000_000, 1_000_000, code);
  const costBasis = raw.costBasis == null ? 'fixed' : raw.costBasis;
  if (!NIGHT_SHIFT_COST_BASES.includes(costBasis)) fail(code, `task ${raw.id} costBasis must be one of: ${NIGHT_SHIFT_COST_BASES.join(', ')}`);

  return {
    id: raw.id,
    title,
    projectId,
    category: raw.category,
    tools,
    dependencies,
    writeScopes,
    estimatedMaxMinor,
    requiresApproval,
    priority,
    costBasis,
    order: index,
  };
}

function taskDigest(spec) {
  return nightShiftSha256(nightShiftStableStringify(spec));
}

function detectDependencyCycles(specs) {
  const byId = new Map(specs.map((spec) => [spec.id, spec]));
  const state = new Map(); // 0 = visiting, 1 = done
  const visit = (id, trail) => {
    if (state.get(id) === 1) return;
    if (state.get(id) === 0) fail('nightshift/dependency-cycle', `dependency cycle detected: ${[...trail, id].join(' -> ')}`);
    state.set(id, 0);
    for (const dep of byId.get(id).dependencies) visit(dep, [...trail, id]);
    state.set(id, 1);
  };
  for (const spec of specs) visit(spec.id, []);
}

function normalizeTaskList(rawTasks, config) {
  const code = 'nightshift/invalid-task';
  if (!Array.isArray(rawTasks)) fail(code, 'tasks must be an array');
  if (rawTasks.length > 10_000) fail(code, 'tasks must contain at most 10000 entries');
  const specs = rawTasks.map((raw, index) => normalizeTaskSpec(raw, index));
  const ids = new Set();
  for (const spec of specs) {
    if (ids.has(spec.id)) fail('nightshift/duplicate-task-id', `duplicate task id: ${spec.id}`);
    ids.add(spec.id);
  }
  for (const spec of specs) {
    for (const dep of spec.dependencies) {
      if (dep === spec.id) fail('nightshift/dependency-cycle', `task ${spec.id} depends on itself`);
      if (!ids.has(dep)) fail('nightshift/unknown-dependency', `task ${spec.id} depends on unknown task ${dep}`);
    }
  }
  detectDependencyCycles(specs);
  const selected = new Set(config.selectedProjects);
  const includedSpecs = [];
  const excluded = [];
  for (const spec of specs) {
    if (selected.has(spec.projectId)) includedSpecs.push(spec);
    else excluded.push({ id: spec.id, projectId: spec.projectId, reason: 'project_not_selected' });
  }
  return { specs: includedSpecs, excluded };
}

function computePlanEntries(specs, excluded, config) {
  const excludedIds = new Set(excluded.map((item) => item.id));
  const forbidden = new Set(config.forbiddenCategories);
  const allowedTools = new Set(config.allowedTools);
  const entries = specs.map((spec) => ({
    spec,
    digest: taskDigest(spec),
    status: 'pending',
    blockedReasons: [],
  }));
  const byId = new Map(entries.map((entry) => [entry.spec.id, entry]));

  for (const entry of entries) {
    const spec = entry.spec;
    const reasons = entry.blockedReasons;
    if (forbidden.has(spec.category)) reasons.push(`forbidden_category:${spec.category}`);
    for (const tool of spec.tools) {
      if (!allowedTools.has(tool)) reasons.push(`tool_not_allowed:${tool}`);
      const toolCategory = config.toolCategories[tool];
      if (toolCategory && forbidden.has(toolCategory)) reasons.push(`forbidden_tool:${tool}:${toolCategory}`);
    }
    if (spec.costBasis === 'unknown') reasons.push('unknown_cost');
    if (spec.estimatedMaxMinor == null) reasons.push('unbounded_cost');
    else if (spec.estimatedMaxMinor > config.maxSpendMinor) reasons.push('exceeds_session_budget');
    for (const dep of spec.dependencies) {
      if (excludedIds.has(dep)) reasons.push(`dependency_outside_selection:${dep}`);
    }
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const entry of entries) {
      if (entry.blockedReasons.length === 0) continue;
      for (const dep of entry.spec.dependencies) {
        const target = byId.get(dep);
        if (!target || target.blockedReasons.length === 0) continue;
        const reason = `dependency_blocked:${dep}`;
        if (!entry.blockedReasons.includes(reason)) {
          entry.blockedReasons.push(reason);
          changed = true;
        }
      }
    }
  }

  for (const entry of entries) {
    if (entry.blockedReasons.length > 0) entry.status = 'blocked';
    else if (entry.spec.requiresApproval) entry.status = 'waiting_approval';
    else entry.status = 'pending';
  }
  return { entries, byId };
}

function sortedEntries(entries) {
  return [...entries].sort((a, b) => a.spec.priority - b.spec.priority || a.spec.order - b.spec.order);
}

function planCounts(entries, excluded) {
  const counts = {
    total: entries.length + excluded.length,
    selected: entries.length,
    excluded: excluded.length,
    pending: 0,
    waitingApproval: 0,
    blocked: 0,
  };
  for (const entry of entries) {
    if (entry.status === 'pending') counts.pending += 1;
    else if (entry.status === 'waiting_approval') counts.waitingApproval += 1;
    else if (entry.status === 'blocked') counts.blocked += 1;
  }
  return counts;
}

const HOST_READINESS_KEYS = ['checkedAt', 'hostId', 'checks'];
const HOST_CHECK_KEYS = ['name', 'ok', 'detail'];

function evaluateHostReadiness(raw, { atMs, config }) {
  const code = 'nightshift/invalid-host-readiness';
  const blockers = [];
  const empty = {
    provided: false,
    ready: false,
    checkedAt: null,
    hostId: null,
    checks: [],
    blockers: ['host_readiness_required'],
  };
  if (raw == null) return empty;
  assertKeys(raw, HOST_READINESS_KEYS, code, 'hostReadiness');
  if (!Array.isArray(raw.checks)) fail(code, 'hostReadiness.checks must be an array');
  if (raw.checks.length > 128) fail(code, 'hostReadiness.checks has too many entries');
  const seen = new Set();
  const checks = [];
  for (const check of raw.checks) {
    assertKeys(check, HOST_CHECK_KEYS, code, 'hostReadiness check');
    const name = requireText(check.name, 'hostReadiness check name', 80, code);
    if (seen.has(name)) fail(code, `duplicate host readiness check: ${name}`);
    seen.add(name);
    if (typeof check.ok !== 'boolean') fail(code, `hostReadiness check ${name} ok must be a boolean`);
    const detail = optionalText(check.detail, `hostReadiness check ${name} detail`, 300, code);
    checks.push({ name, ok: check.ok, detail });
  }
  checks.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  let hostId = null;
  if (raw.hostId != null) hostId = requireText(raw.hostId, 'hostReadiness.hostId', MAX_ID, code);

  let checkedAt = null;
  if (raw.checkedAt == null) {
    blockers.push('host_readiness_timestamp_required');
  } else {
    const checkedMs = toMs(raw.checkedAt, 'hostReadiness.checkedAt', code);
    checkedAt = iso(checkedMs);
    if (checkedMs > atMs) blockers.push('host_readiness_from_future');
    else if (atMs - checkedMs > config.hostRequirements.maxAgeMs) blockers.push('host_readiness_stale');
  }
  const byName = new Map(checks.map((check) => [check.name, check]));
  for (const required of config.hostRequirements.requiredChecks) {
    const check = byName.get(required);
    if (!check) blockers.push(`host_check_missing:${required}`);
    else if (!check.ok) blockers.push(`host_check_failed:${required}`);
  }
  return {
    provided: true,
    ready: blockers.length === 0,
    checkedAt,
    hostId,
    checks,
    blockers,
  };
}

function planView(entries, excluded, config) {
  const counts = planCounts(entries, excluded);
  let estimatedMaxSpendMinor = 0;
  for (const entry of entries) {
    if (entry.status === 'blocked') continue;
    if (entry.spec.estimatedMaxMinor != null) estimatedMaxSpendMinor += entry.spec.estimatedMaxMinor;
  }
  return {
    digest: null, // filled by caller (depends on window)
    order: sortedEntries(entries).map((entry) => entry.spec.id),
    tasks: sortedEntries(entries).map((entry) => ({
      id: entry.spec.id,
      title: entry.spec.title,
      projectId: entry.spec.projectId,
      category: entry.spec.category,
      tools: [...entry.spec.tools],
      dependencies: [...entry.spec.dependencies],
      writeScopes: [...entry.spec.writeScopes],
      estimatedMaxMinor: entry.spec.estimatedMaxMinor,
      requiresApproval: entry.spec.requiresApproval,
      priority: entry.spec.priority,
      costBasis: entry.spec.costBasis,
      digest: entry.digest,
      status: entry.status,
      blockedReasons: [...entry.blockedReasons],
    })),
    counts,
    estimatedMaxSpendMinor,
    maxSpendMinor: config.maxSpendMinor,
    currency: config.currency,
    withinBudget: estimatedMaxSpendMinor <= config.maxSpendMinor,
    excluded: clone(excluded),
  };
}

function prepareConfirmation({ config: rawConfig, tasks: rawTasks, hostReadiness }, atMs) {
  const config = normalizeConfig(rawConfig);
  const { specs, excluded } = normalizeTaskList(rawTasks, config);
  const windowMs = resolveWindow(atMs, config.window, config.expiresAt);
  const window = publicWindow(windowMs);
  const host = evaluateHostReadiness(hostReadiness, { atMs, config });
  const { entries } = computePlanEntries(specs, excluded, config);
  const plan = planView(entries, excluded, config);

  const blockers = [];
  if (windowMs.phase === 'expired') blockers.push('window_expired');
  if (windowMs.expiryMs <= windowMs.startMs) blockers.push('expiry_before_window_start');
  blockers.push(...host.blockers);
  const counts = plan.counts;
  if (counts.selected === 0 || counts.pending + counts.waitingApproval === 0) blockers.push('no_runnable_tasks');

  const warnings = [];
  if (!plan.withinBudget) warnings.push('estimated_max_spend_exceeds_budget');
  if (counts.waitingApproval > 0) warnings.push('approvals_required');
  if (counts.blocked > 0) warnings.push('tasks_blocked');
  if (counts.excluded > 0) warnings.push('tasks_excluded_by_project_selection');
  if (counts.pending === 0 && counts.waitingApproval > 0) warnings.push('all_runnable_tasks_require_approval');

  const planDigest = nightShiftSha256(nightShiftStableStringify({
    schema: NIGHT_SHIFT_PLAN_SCHEMA,
    config,
    window,
    tasks: specs,
    excluded,
  }));
  plan.digest = planDigest;

  const confirmation = {
    schema: NIGHT_SHIFT_CONFIRMATION_SCHEMA,
    planDigest,
    config,
    window,
    hostReadiness: { checkedAt: host.checkedAt, hostId: host.hostId, checks: host.checks },
    tasks: specs,
    excluded,
  };
  const previewDigest = nightShiftSha256(nightShiftStableStringify(confirmation));
  const preview = {
    schema: NIGHT_SHIFT_PREVIEW_SCHEMA,
    at: iso(atMs),
    ready: blockers.length === 0,
    blockers,
    warnings,
    previewDigest,
    window: { ...window, phase: windowMs.phase },
    hostReadiness: clone(host),
    plan,
    config: clone(config),
  };
  return { preview, config, specs, excluded, entries, windowMs, window, host };
}

// ---------------------------------------------------------------------------------------
// State views
// ---------------------------------------------------------------------------------------
function budgetView(state) {
  const { currency, maxSpendMinor, spentMinor, reservedMinor } = state.budget;
  const committedMinor = spentMinor + reservedMinor;
  return {
    currency,
    maxSpendMinor,
    spentMinor,
    reservedMinor,
    committedMinor,
    remainingMinor: Math.max(0, maxSpendMinor - committedMinor),
    overBudget: committedMinor > maxSpendMinor,
    unknownCosts: state.budget.unknownCosts.map((entry) => ({ ...entry })),
  };
}

function taskCounts(tasks) {
  const counts = {
    pending: 0, waitingApproval: 0, blocked: 0, inFlight: 0,
    succeeded: 0, failed: 0, skipped: 0, cancelled: 0,
  };
  for (const task of tasks) {
    if (task.status === 'waiting_approval') counts.waitingApproval += 1;
    else if (task.status === 'in_flight') counts.inFlight += 1;
    else counts[task.status] += 1;
  }
  return counts;
}

function taskSummary(task) {
  return {
    id: task.id,
    title: task.title,
    projectId: task.projectId,
    category: task.category,
    tools: [...task.tools],
    dependencies: [...task.dependencies],
    writeScopes: [...task.writeScopes],
    estimatedMaxMinor: task.estimatedMaxMinor,
    requiresApproval: task.requiresApproval,
    priority: task.priority,
    status: task.status,
    blockedReasons: [...task.blockedReasons],
    attempts: task.attempts,
    digest: task.digest,
    approval: task.approval ? clone(task.approval) : null,
    currentReservationMinor: task.currentReservationMinor,
    dispatchedAt: task.dispatchedAt,
    completedAt: task.completedAt,
    failedAt: task.failedAt,
    checkpointRequestedAt: task.checkpointRequestedAt,
    checkpointReason: task.checkpointReason,
    skipReason: task.skipReason,
    lastDispatchId: task.lastDispatchId,
    lastError: task.lastError,
  };
}

function dispatchPayload(task) {
  return {
    id: task.id,
    title: task.title,
    projectId: task.projectId,
    category: task.category,
    tools: [...task.tools],
    dependencies: [...task.dependencies],
    writeScopes: [...task.writeScopes],
    estimatedMaxMinor: task.estimatedMaxMinor,
    requiresApproval: task.requiresApproval,
    priority: task.priority,
    digest: task.digest,
    attempt: task.attempts,
  };
}

function buildTaskState(entry, atMs) {
  const spec = entry.spec;
  const approvalNeeded = entry.status === 'waiting_approval';
  return {
    ...clone(spec),
    digest: entry.digest,
    status: entry.status,
    blockedReasons: [...entry.blockedReasons],
    attempts: 0,
    approval: approvalNeeded
      ? { required: true, status: 'pending', digest: entry.digest, requestedAt: iso(atMs) }
      : null,
    currentReservationMinor: null,
    dispatchedAt: null,
    lastDispatchId: null,
    lastFailureAt: null,
    lastError: null,
    completedAt: null,
    failedAt: null,
    skippedAt: null,
    skipReason: null,
    cancelledAt: null,
    checkpointRequestedAt: null,
    checkpointEpoch: null,
    checkpointReason: null,
  };
}

function freshApprovalRequest(task, atMs) {
  return {
    required: true,
    status: 'pending',
    digest: task.digest,
    requestedAt: iso(atMs),
  };
}

const STATE_KEYS = [
  'schema', 'revision', 'counters', 'session', 'excluded', 'tasks', 'budget', 'stop', 'expiry',
  'pendingReconciliation', 'failureStats', 'notifications', 'signals', 'audit', 'checkpointEpoch',
];
const STATE_COUNTER_KEYS = ['event', 'signal', 'dispatch', 'approval', 'unknown', 'notification'];
const STORED_WINDOW_KEYS = ['timezone', 'startLocal', 'endLocal', 'startAt', 'endAt', 'expiryAt', 'expiryReason'];
const SESSION_KEYS = [
  'id', 'ownerId', 'workspaceId', 'status', 'config', 'window', 'planDigest', 'previewDigest',
  'startedAt', 'startedBy', 'explicitStart', 'hostReadiness', 'completedAt',
];
const APPROVAL_FIELDS = [
  'required', 'status', 'digest', 'requestedAt', 'approvalId', 'decidedBy', 'decidedAt',
  'expiresAt', 'reason', 'consumedAt', 'consumedAttempt',
];

function validateRestoredState(state) {
  const code = 'nightshift/invalid-state';
  assertKeys(state, STATE_KEYS, code, 'state');
  if (state.schema !== NIGHT_SHIFT_SCHEMA) fail(code, 'unsupported Night Shift state schema');
  if (!Number.isSafeInteger(state.revision) || state.revision < 0) fail(code, 'revision must be a non-negative integer');
  if (!isPlain(state.counters)) fail(code, 'counters is invalid');
  for (const key of STATE_COUNTER_KEYS) {
    if (!Number.isSafeInteger(state.counters[key]) || state.counters[key] < 0) fail(code, `counter ${key} is invalid`);
  }
  if (!Number.isSafeInteger(state.checkpointEpoch) || state.checkpointEpoch < 0) fail(code, 'checkpointEpoch is invalid');
  if (!isPlain(state.session)) fail(code, 'session is invalid');
  assertKeys(state.session, SESSION_KEYS, code, 'session');
  if (typeof state.session.id !== 'string' || !state.session.id) fail(code, 'session id is invalid');
  if (!NIGHT_SHIFT_SESSION_STATUSES.includes(state.session.status)) fail(code, 'session status is invalid');
  if (state.session.explicitStart !== true) fail(code, 'session must record an explicit start');
  if (!isPlain(state.session.config)) fail(code, 'session config is invalid');
  if (!isPlain(state.session.window)) fail(code, 'session window is invalid');
  assertKeys(state.session.window, STORED_WINDOW_KEYS, code, 'session window');
  for (const field of ['startAt', 'endAt', 'expiryAt']) {
    if (!isIsoString(state.session.window[field])) fail(code, `session window ${field} is invalid`);
  }
  if (!isIsoString(state.session.startedAt)) fail(code, 'session startedAt is invalid');
  if (!Number.isSafeInteger(state.session.config.maxSpendMinor)) fail(code, 'session config maxSpendMinor is invalid');
  if (!Number.isSafeInteger(state.session.config.maxRetries)) fail(code, 'session config maxRetries is invalid');
  if (!Number.isSafeInteger(state.session.config.maxParallelism) || state.session.config.maxParallelism < 1) fail(code, 'session config maxParallelism is invalid');
  if (!Array.isArray(state.session.config.allowedTools)) fail(code, 'session config allowedTools is invalid');

  if (!isPlain(state.budget)) fail(code, 'budget is invalid');
  for (const field of ['maxSpendMinor', 'spentMinor', 'reservedMinor']) {
    if (!Number.isSafeInteger(state.budget[field]) || state.budget[field] < 0) fail(code, `budget ${field} is invalid`);
  }
  if (state.budget.currency !== state.session.config.currency) fail(code, 'budget currency does not match config');
  if (state.budget.maxSpendMinor !== state.session.config.maxSpendMinor) fail(code, 'budget cap does not match config');
  if (!Array.isArray(state.budget.unknownCosts)) fail(code, 'budget unknownCosts is invalid');

  if (!Array.isArray(state.tasks)) fail(code, 'tasks is invalid');
  const ids = new Set();
  let reservedFromTasks = 0;
  for (const task of state.tasks) {
    if (!isPlain(task)) fail(code, 'task is invalid');
    if (typeof task.id !== 'string' || ids.has(task.id)) fail(code, 'task id is invalid or duplicated');
    ids.add(task.id);
    if (!NIGHT_SHIFT_TASK_STATUSES.includes(task.status)) fail(code, `task ${task.id} status is invalid`);
    if (!NIGHT_SHIFT_ACTION_CATEGORIES.includes(task.category)) fail(code, `task ${task.id} category is invalid`);
    if (!Array.isArray(task.tools) || !Array.isArray(task.dependencies) || !Array.isArray(task.writeScopes)) fail(code, `task ${task.id} lists are invalid`);
    if (!Array.isArray(task.blockedReasons)) fail(code, `task ${task.id} blockedReasons is invalid`);
    if (!Number.isSafeInteger(task.attempts) || task.attempts < 0) fail(code, `task ${task.id} attempts is invalid`);
    if (typeof task.digest !== 'string' || task.digest.length !== 64) fail(code, `task ${task.id} digest is invalid`);
    if (task.status === 'in_flight') {
      if (!Number.isSafeInteger(task.currentReservationMinor) || task.currentReservationMinor < 0) fail(code, `task ${task.id} in_flight without a reservation`);
      reservedFromTasks += task.currentReservationMinor;
    } else if (task.currentReservationMinor !== null) {
      fail(code, `task ${task.id} holds a reservation outside in_flight`);
    }
    if (task.approval != null) {
      if (!isPlain(task.approval)) fail(code, `task ${task.id} approval is invalid`);
      for (const key of Object.keys(task.approval)) if (!APPROVAL_FIELDS.includes(key)) fail(code, `task ${task.id} approval has unknown field ${key}`);
    }
  }
  if (reservedFromTasks !== state.budget.reservedMinor) fail(code, 'reserved budget does not equal sum of in-flight reservations');

  for (const key of ['failureStats', 'notifications']) if (!isPlain(state[key])) fail(code, `${key} is invalid`);
  if (!Number.isSafeInteger(state.failureStats.consecutiveFailures) || state.failureStats.consecutiveFailures < 0) fail(code, 'failureStats.consecutiveFailures is invalid');
  if (!Number.isSafeInteger(state.failureStats.totalFailures) || state.failureStats.totalFailures < 0) fail(code, 'failureStats.totalFailures is invalid');
  if (!Array.isArray(state.notifications.delivered) || !Array.isArray(state.notifications.digestQueue)) fail(code, 'notifications lists are invalid');
  for (const [key, value] of Object.entries(state.budget.unknownCosts)) {
    if (!isPlain(value) || typeof value.id !== 'string' || typeof value.taskId !== 'string' || typeof value.resolved !== 'boolean') fail(code, `unknownCosts[${key}] is invalid`);
    if (!value.resolved && value.amountMinor !== null) fail(code, 'unresolved unknown cost must have null amountMinor');
    if (value.resolved && !Number.isSafeInteger(value.amountMinor)) fail(code, 'resolved unknown cost must carry an amountMinor');
  }
  if (!Array.isArray(state.signals)) fail(code, 'signals is invalid');
  for (const signal of state.signals) {
    if (!isPlain(signal) || typeof signal.id !== 'string' || !NIGHT_SHIFT_SIGNAL_KINDS.includes(signal.kind) || typeof signal.taskId !== 'string') fail(code, 'signal is invalid');
  }
  if (!Array.isArray(state.audit)) fail(code, 'audit is invalid');
  state.audit.forEach((event, index) => {
    if (!isPlain(event) || typeof event.id !== 'string' || typeof event.type !== 'string' || !isIsoString(event.at) || event.seq !== index + 1) {
      fail(code, 'audit record is invalid');
    }
  });
  if (!Array.isArray(state.excluded)) fail(code, 'excluded is invalid');
  if (state.stop != null) {
    if (!isPlain(state.stop) || typeof state.stop.active !== 'boolean' || typeof state.stop.at !== 'string') fail(code, 'stop is invalid');
  }
  if (state.expiry != null) {
    if (!isPlain(state.expiry) || !isIsoString(state.expiry.expiredAt) || !isIsoString(state.expiry.detectedAt)) fail(code, 'expiry is invalid');
  }
  if (state.pendingReconciliation != null) {
    if (!isPlain(state.pendingReconciliation) || state.pendingReconciliation.reason !== 'restart' || !Array.isArray(state.pendingReconciliation.taskIds)) {
      fail(code, 'pendingReconciliation is invalid');
    }
  }
}

// ---------------------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------------------
export class NightShiftController {
  #clock;
  #authorizedActors;
  #persist;
  #state = null;

  constructor(options = {}) {
    assertKeys(options, ['clock', 'authorizedActors', 'persist'], 'nightshift/invalid-argument', 'options');
    if (options.clock != null && typeof options.clock !== 'function') fail('nightshift/invalid-argument', 'clock must be a function');
    if (options.persist != null && typeof options.persist !== 'function') fail('nightshift/invalid-argument', 'persist must be a synchronous function');
    const actors = options.authorizedActors ?? ['owner'];
    if (!Array.isArray(actors) || actors.length === 0 || actors.some((actor) => typeof actor !== 'string' || !actor.trim())) {
      fail('nightshift/invalid-argument', 'authorizedActors must be a non-empty array of non-empty strings');
    }
    this.#clock = options.clock ?? (() => Date.now());
    this.#authorizedActors = new Set(actors);
    this.#persist = options.persist ?? null;
  }

  #nowMs() {
    let raw;
    try { raw = this.#clock(); } catch { fail('nightshift/invalid-argument', 'clock threw an error'); }
    return toMs(raw, 'clock', 'nightshift/invalid-argument');
  }

  #assertActor(actor) {
    if (typeof actor !== 'string' || !this.#authorizedActors.has(actor)) fail('nightshift/actor-not-authorized', `actor ${JSON.stringify(actor ?? null)} is not authorized`);
    return actor;
  }

  #requireState() {
    if (!this.#state) fail('nightshift/not-started', 'Night Shift has not been started');
    return this.#state;
  }

  #audit(type, atMs, fields = {}) {
    const state = this.#state;
    state.counters.event += 1;
    const record = {
      id: `evt-${String(state.counters.event).padStart(6, '0')}`,
      seq: state.audit.length + 1,
      type,
      at: iso(atMs),
      ...clone(fields),
    };
    state.audit.push(record);
    return record;
  }

  #persistBeforeSignals(phase) {
    if (!this.#persist) return;
    try {
      this.#persist(this.serialize(), { phase });
    } catch (error) {
      fail('nightshift/persist-failed', `durability barrier failed before emitting ${phase} signals: ${error?.message ?? String(error)}`, { phase });
    }
  }

  #findTask(taskId) {
    if (typeof taskId !== 'string') fail('nightshift/invalid-argument', 'taskId must be a string');
    const task = this.#state.tasks.find((item) => item.id === taskId);
    if (!task) fail('nightshift/task-not-found', `task not found: ${taskId}`);
    return task;
  }

  // ---------------------------------------------------------------- preview / start
  preview(input = {}) {
    assertKeys(input, ['config', 'tasks', 'hostReadiness'], 'nightshift/invalid-argument', 'preview input');
    return prepareConfirmation(input, this.#nowMs()).preview;
  }

  start(input = {}) {
    assertKeys(input, ['config', 'tasks', 'hostReadiness', 'previewDigest', 'explicitStart', 'actor'], 'nightshift/invalid-argument', 'start input');
    if (this.#state) fail('nightshift/already-started', 'this controller already has a session; restore a new controller for another shift');
    if (input.explicitStart !== true) fail('nightshift/explicit-start-required', 'start requires explicitStart: true');
    this.#assertActor(input.actor);
    if (typeof input.previewDigest !== 'string' || input.previewDigest.length === 0) {
      fail('nightshift/preview-digest-required', 'start requires the previewDigest from preview()');
    }

    const atMs = this.#nowMs();
    const prepared = prepareConfirmation(input, atMs);
    const { preview, config, excluded, entries, windowMs, host } = prepared;
    if (preview.previewDigest !== input.previewDigest) {
      fail('nightshift/preview-mismatch', 'confirmed previewDigest does not match the current plan; preview again and reconfirm', {
        expected: preview.previewDigest,
        received: input.previewDigest,
      });
    }
    if (!preview.ready) {
      fail('nightshift/not-ready', `preview is not ready: ${preview.blockers.join(', ')}`, { blockers: preview.blockers });
    }

    const state = {
      schema: NIGHT_SHIFT_SCHEMA,
      revision: 1,
      counters: { event: 0, signal: 0, dispatch: 0, approval: 0, unknown: 0, notification: 0 },
      session: {
        id: config.sessionId,
        ownerId: config.ownerId,
        workspaceId: config.workspaceId,
        status: 'active',
        config: clone(config),
        window: publicWindow(windowMs),
        planDigest: preview.plan.digest,
        previewDigest: preview.previewDigest,
        startedAt: iso(atMs),
        startedBy: input.actor,
        explicitStart: true,
        hostReadiness: { checkedAt: host.checkedAt, hostId: host.hostId, checks: clone(host.checks) },
      },
      excluded: clone(excluded),
      tasks: entries.map((entry) => buildTaskState(entry, atMs)),
      budget: {
        currency: config.currency,
        maxSpendMinor: config.maxSpendMinor,
        spentMinor: 0,
        reservedMinor: 0,
        unknownCosts: [],
      },
      stop: null,
      expiry: null,
      pendingReconciliation: null,
      failureStats: { consecutiveFailures: 0, totalFailures: 0 },
      notifications: { delivered: [], digestQueue: [] },
      signals: [],
      audit: [],
      checkpointEpoch: 0,
    };
    this.#state = state;
    this.#audit('started', atMs, {
      actor: input.actor,
      previewDigest: preview.previewDigest,
      planDigest: preview.plan.digest,
    });
    return this.status();
  }

  // ---------------------------------------------------------------- views
  status() {
    const atMs = this.#nowMs();
    if (!this.#state) return { started: false, at: iso(atMs), status: 'idle' };
    const state = this.#state;
    const window = state.session.window;
    let phase = 'open';
    if (atMs >= Date.parse(window.expiryAt)) phase = 'expired';
    else if (atMs < Date.parse(window.startAt)) phase = 'before_window';
    const inFlight = state.tasks.filter((task) => task.status === 'in_flight').length;
    let blockedReason = null;
    if (state.session.status !== 'active') blockedReason = state.session.status;
    else if (state.pendingReconciliation) blockedReason = 'reconciliation_required';
    else if (phase === 'before_window') blockedReason = 'outside_window';
    else if (phase === 'expired') blockedReason = 'expired';
    else if (inFlight >= state.session.config.maxParallelism) blockedReason = 'parallelism_limit';
    const pendingApprovals = state.tasks.filter((task) => task.status === 'waiting_approval').map((task) => ({
      taskId: task.id,
      title: task.title,
      projectId: task.projectId,
      category: task.category,
      tools: [...task.tools],
      estimatedMaxMinor: task.estimatedMaxMinor,
      digest: task.digest,
      requestedAt: task.approval?.requestedAt ?? null,
      status: task.approval?.status ?? 'pending',
    }));
    return {
      started: true,
      at: iso(atMs),
      sessionId: state.session.id,
      status: state.session.status,
      window: { ...window, phase },
      dispatchOpen: blockedReason === null,
      dispatchBlockedReason: blockedReason,
      budget: budgetView(state),
      failureStats: clone(state.failureStats),
      counts: taskCounts(state.tasks),
      tasks: state.tasks.map(taskSummary),
      pendingApprovals,
      stop: clone(state.stop),
      expiry: clone(state.expiry),
      pendingReconciliation: clone(state.pendingReconciliation),
      notificationCounts: {
        delivered: state.notifications.delivered.length,
        digestQueued: state.notifications.digestQueue.length,
      },
      revision: state.revision,
    };
  }

  budget() {
    return budgetView(this.#requireState());
  }

  pendingApprovals() {
    this.#requireState();
    return this.status().pendingApprovals;
  }

  auditLog() {
    this.#requireState();
    return clone(this.#state.audit);
  }

  signals() {
    this.#requireState();
    return clone(this.#state.signals);
  }

  notifications() {
    this.#requireState();
    return clone(this.#state.notifications);
  }

  task(taskId) {
    this.#requireState();
    return taskSummary(this.#findTask(taskId));
  }

  // ---------------------------------------------------------------- time / expiry
  #expire(atMs) {
    const state = this.#state;
    const window = state.session.window;
    state.session.status = 'expired';
    state.checkpointEpoch += 1;
    const epoch = state.checkpointEpoch;
    for (const task of state.tasks) {
      if (task.status !== 'in_flight') continue;
      task.checkpointRequestedAt = iso(atMs);
      task.checkpointEpoch = epoch;
      task.checkpointReason = 'expiry';
    }
    state.expiry = {
      expiredAt: window.expiryAt,
      detectedAt: iso(atMs),
      reason: window.expiryReason,
      epoch,
      signalsEmittedAt: null,
    };
    this.#audit('expired', atMs, { reason: window.expiryReason });
    state.revision += 1;
  }

  #emitCheckpointSignals(epoch, atMs, reason) {
    const state = this.#state;
    const fresh = [];
    for (const task of state.tasks) {
      if (task.status !== 'in_flight' || task.checkpointEpoch !== epoch) continue;
      if (state.signals.some((signal) => signal.epoch === epoch && signal.taskId === task.id && signal.kind === 'checkpoint_requested')) continue;
      state.counters.signal += 1;
      const signal = {
        id: `sig-${String(state.counters.signal).padStart(6, '0')}`,
        kind: 'checkpoint_requested',
        taskId: task.id,
        epoch,
        reason,
        at: iso(atMs),
      };
      state.signals.push(signal);
      fresh.push(clone(signal));
    }
    if (fresh.length > 0) state.revision += 1;
    return fresh;
  }

  /** Persist and emit the expiry checkpoint batch (idempotent, retried on tick if persistence failed). */
  #materializeExpiry(atMs) {
    const state = this.#state;
    let expiredNow = false;
    if (state.session.status === 'active' && atMs >= Date.parse(state.session.window.expiryAt)) {
      this.#expire(atMs);
      expiredNow = true;
    }
    if (state.session.status === 'expired' && state.expiry && state.expiry.signalsEmittedAt == null) {
      this.#persistBeforeSignals('expiry');
      const signals = this.#emitCheckpointSignals(state.expiry.epoch, atMs, 'expired');
      state.expiry.signalsEmittedAt = iso(atMs);
      return { expiredNow, expired: true, signals };
    }
    return { expiredNow, expired: state.session.status === 'expired', signals: [] };
  }

  #propagateSkips(atMs) {
    const state = this.#state;
    const byId = new Map(state.tasks.map((task) => [task.id, task]));
    const terminalBad = new Set(['failed', 'skipped', 'blocked', 'cancelled']);
    let changed = true;
    while (changed) {
      changed = false;
      for (const task of state.tasks) {
        if (task.status !== 'pending' && task.status !== 'waiting_approval') continue;
        for (const depId of task.dependencies) {
          const dep = byId.get(depId);
          if (!dep) continue;
          if (terminalBad.has(dep.status)) {
            task.status = 'skipped';
            task.skippedAt = iso(atMs);
            task.skipReason = `dependency_${dep.status}:${depId}`;
            this.#audit('task_skipped', atMs, { taskId: task.id, reason: task.skipReason });
            state.revision += 1;
            changed = true;
            break;
          }
        }
      }
    }
  }

  #maybeComplete(atMs) {
    const state = this.#state;
    if (state.session.status !== 'active') return false;
    const stillOpen = state.tasks.some((task) => task.status === 'pending' || task.status === 'waiting_approval' || task.status === 'in_flight');
    if (stillOpen) return false;
    state.session.status = 'completed';
    state.session.completedAt = iso(atMs);
    this.#audit('completed', atMs, {});
    state.revision += 1;
    return true;
  }

  #evaluateStopRules(atMs) {
    const state = this.#state;
    if (state.session.status !== 'active') return { triggered: false, signals: [] };
    const rules = state.session.config.stopRules;
    const stats = state.failureStats;
    let rule = null;
    if (rules.stopOnAnyFailure === true && stats.totalFailures >= 1) rule = 'stop_on_any_failure';
    else if (rules.maxTotalFailures != null && stats.totalFailures >= rules.maxTotalFailures) rule = 'max_total_failures';
    else if (rules.maxConsecutiveFailures != null && stats.consecutiveFailures >= rules.maxConsecutiveFailures) rule = 'max_consecutive_failures';
    if (!rule) return { triggered: false, signals: [] };
    return { triggered: true, rule, ...this.#applyStopRuleStop(rule, atMs) };
  }

  #applyStopRuleStop(rule, atMs) {
    const state = this.#state;
    state.session.status = 'stopped';
    state.checkpointEpoch += 1;
    const epoch = state.checkpointEpoch;
    for (const task of state.tasks) {
      if (task.status !== 'in_flight') continue;
      task.checkpointRequestedAt = iso(atMs);
      task.checkpointEpoch = epoch;
      task.checkpointReason = 'stop_rule';
    }
    state.stop = {
      active: true,
      source: 'stop_rule',
      rule,
      reason: `stop_rule:${rule}`,
      actor: 'system',
      at: iso(atMs),
      epoch,
      signaledAt: null,
    };
    this.#audit('stop_requested', atMs, { source: 'stop_rule', rule });
    state.revision += 1;
    this.#persistBeforeSignals('stop_rule');
    const signals = this.#emitCheckpointSignals(epoch, atMs, 'stop_rule');
    state.stop.signaledAt = iso(atMs);
    this.#audit('stop_signaled', atMs, { source: 'stop_rule', signalCount: signals.length });
    return { signals };
  }

  /** Materialize clock-driven transitions (expiry) and derived skips/completion. */
  tick() {
    const state = this.#requireState();
    const atMs = this.#nowMs();
    const expiry = this.#materializeExpiry(atMs);
    this.#propagateSkips(atMs);
    this.#maybeComplete(atMs);
    return {
      at: iso(atMs),
      status: state.session.status,
      windowOpen: atMs >= Date.parse(state.session.window.startAt) && atMs < Date.parse(state.session.window.expiryAt),
      expired: expiry.expired,
      statusChangedToExpired: expiry.expiredNow,
      signals: expiry.signals,
      counts: taskCounts(state.tasks),
      budget: budgetView(state),
      revision: state.revision,
    };
  }

  // ---------------------------------------------------------------- dispatch
  dispatchNext() {
    const state = this.#requireState();
    const atMs = this.#nowMs();
    this.#materializeExpiry(atMs);
    this.#propagateSkips(atMs);
    this.#maybeComplete(atMs);

    const no = (reason, extra = {}) => ({ dispatched: false, reason, at: iso(atMs), ...extra });
    if (state.session.status !== 'active') return no(state.session.status);
    if (state.pendingReconciliation) return no('reconciliation_required', { taskIds: [...state.pendingReconciliation.taskIds] });

    const window = state.session.window;
    if (atMs < Date.parse(window.startAt)) return no('outside_window', { windowStartAt: window.startAt });
    if (atMs >= Date.parse(window.expiryAt)) {
      // Defensive: #materializeExpiry above should have transitioned already.
      this.#materializeExpiry(atMs);
      return no('expired');
    }

    const config = state.session.config;
    const inFlight = state.tasks.filter((task) => task.status === 'in_flight');
    if (inFlight.length >= config.maxParallelism) return no('parallelism_limit', { maxParallelism: config.maxParallelism });

    const ordered = [...state.tasks].sort((a, b) => a.priority - b.priority || a.order - b.order);
    const byId = new Map(state.tasks.map((task) => [task.id, task]));
    const seen = { waitingApproval: 0, budgetCap: false, unknownCost: false, writeScopeBusy: false, retryExhausted: false };
    const unresolvedUnknown = state.budget.unknownCosts.some((entry) => !entry.resolved);

    for (const task of ordered) {
      if (task.status === 'waiting_approval') {
        seen.waitingApproval += 1;
        continue;
      }
      if (task.status !== 'pending') continue;

      if (task.attempts > config.maxRetries) {
        task.status = 'failed';
        task.failedAt = iso(atMs);
        task.lastError = 'retry_limit_exceeded';
        this.#audit('task_failed', atMs, { taskId: task.id, reason: 'retry_limit_exceeded' });
        state.revision += 1;
        seen.retryExhausted = true;
        continue;
      }

      let depsSatisfied = true;
      for (const depId of task.dependencies) {
        const dep = byId.get(depId);
        if (!dep || dep.status !== 'succeeded') { depsSatisfied = false; break; }
      }
      if (!depsSatisfied) continue;

      if (task.requiresApproval) {
        const approval = task.approval;
        if (!approval || approval.status !== 'approved' || approval.digest !== task.digest) {
          // Should not be reachable for a pending task, but fail closed.
          task.status = 'waiting_approval';
          task.approval = freshApprovalRequest(task, atMs);
          this.#audit('approval_requested', atMs, { taskId: task.id });
          state.revision += 1;
          seen.waitingApproval += 1;
          continue;
        }
        if (approval.expiresAt != null && atMs >= Date.parse(approval.expiresAt)) {
          task.approval = freshApprovalRequest(task, atMs);
          task.status = 'waiting_approval';
          this.#audit('approval_expired', atMs, { taskId: task.id });
          state.revision += 1;
          seen.waitingApproval += 1;
          continue;
        }
      }

      if (task.writeScopes.some((scope) => inFlight.some((active) => active.writeScopes.includes(scope)))) {
        seen.writeScopeBusy = true;
        continue;
      }

      if (task.estimatedMaxMinor == null) {
        task.status = 'blocked';
        if (!task.blockedReasons.includes('unbounded_cost')) task.blockedReasons.push('unbounded_cost');
        state.revision += 1;
        continue;
      }
      if (task.estimatedMaxMinor > 0 && unresolvedUnknown) {
        seen.unknownCost = true;
        continue;
      }
      if (state.budget.spentMinor + state.budget.reservedMinor + task.estimatedMaxMinor > config.maxSpendMinor) {
        seen.budgetCap = true;
        continue;
      }

      // ---- atomic dispatch: check + reserve happen in this single synchronous turn ----
      state.counters.dispatch += 1;
      const dispatchId = `dsp-${String(state.counters.dispatch).padStart(6, '0')}`;
      task.status = 'in_flight';
      task.attempts += 1;
      task.currentReservationMinor = task.estimatedMaxMinor;
      task.dispatchedAt = iso(atMs);
      task.lastDispatchId = dispatchId;
      task.checkpointRequestedAt = null;
      task.checkpointEpoch = null;
      task.checkpointReason = null;
      if (task.approval && task.approval.status === 'approved') {
        task.approval.status = 'consumed';
        task.approval.consumedAt = iso(atMs);
        task.approval.consumedAttempt = task.attempts;
      }
      state.budget.reservedMinor += task.estimatedMaxMinor;
      this.#audit('dispatch', atMs, {
        taskId: task.id,
        dispatchId,
        attempt: task.attempts,
        reservationMinor: task.estimatedMaxMinor,
      });
      state.revision += 1;
      return {
        dispatched: true,
        at: iso(atMs),
        dispatchId,
        taskId: task.id,
        attempt: task.attempts,
        reservationMinor: task.estimatedMaxMinor,
        budget: budgetView(state),
        task: dispatchPayload(task),
      };
    }

    if (seen.budgetCap) return no('budget_cap', { budget: budgetView(state) });
    if (seen.unknownCost) return no('unknown_cost_unresolved');
    if (seen.writeScopeBusy) return no('write_scope_busy');
    if (seen.waitingApproval > 0) return no('waiting_approval', { waitingApproval: seen.waitingApproval });
    if (seen.retryExhausted) return no('no_ready_tasks');
    return no('no_ready_tasks');
  }

  // ---------------------------------------------------------------- outcomes / approvals
  reportResult(taskId, input = {}) {
    const state = this.#requireState();
    assertKeys(input, ['outcome', 'actualCostMinor', 'retryable', 'error'], 'nightshift/invalid-argument', 'report');
    if (input.outcome !== 'succeeded' && input.outcome !== 'failed') fail('nightshift/invalid-argument', "outcome must be 'succeeded' or 'failed'");
    if (input.retryable != null && typeof input.retryable !== 'boolean') fail('nightshift/invalid-argument', 'retryable must be a boolean');
    const task = this.#findTask(taskId);
    if (task.status !== 'in_flight') fail('nightshift/task-not-in-flight', `task ${taskId} is not in_flight`);
    const atMs = this.#nowMs();

    // Validate everything BEFORE mutating the budget, so a malformed report
    // cannot leave a reservation released without an outcome.
    let actual = null;
    if (input.actualCostMinor != null) {
      actual = requireInteger(input.actualCostMinor, 'actualCostMinor', 0, Number.MAX_SAFE_INTEGER, 'nightshift/invalid-argument');
    }
    if (input.error != null && typeof input.error !== 'string') fail('nightshift/invalid-argument', 'error must be text');

    const reservation = task.currentReservationMinor;
    state.budget.reservedMinor -= reservation;
    if (state.budget.reservedMinor < 0) state.budget.reservedMinor = 0;
    task.currentReservationMinor = null;

    let actualKnown = false;
    if (actual != null) {
      state.budget.spentMinor += actual;
      actualKnown = true;
    } else {
      // Unknown is NEVER zero: record an unresolved cost that blocks further paid dispatch.
      state.counters.unknown += 1;
      const entry = {
        id: `unk-${String(state.counters.unknown).padStart(6, '0')}`,
        taskId: task.id,
        at: iso(atMs),
        amountMinor: null,
        reservationMinor: reservation,
        resolved: false,
        resolvedAt: null,
      };
      state.budget.unknownCosts.push(entry);
      this.#audit('unknown_cost_recorded', atMs, { taskId: task.id, unknownId: entry.id });
      actualKnown = false;
    }

    let retryScheduled = false;
    let finalFailure = false;
    if (input.outcome === 'succeeded') {
      task.status = 'succeeded';
      task.completedAt = iso(atMs);
      state.failureStats.consecutiveFailures = 0;
      this.#audit('task_succeeded', atMs, { taskId: task.id, attempt: task.attempts, actualKnown });
    } else {
      state.failureStats.consecutiveFailures += 1;
      state.failureStats.totalFailures += 1;
      task.lastFailureAt = iso(atMs);
      task.lastError = input.error == null ? null : String(input.error).slice(0, MAX_REASON);
      const canRetry = input.retryable !== false
        && task.attempts <= state.session.config.maxRetries
        && state.session.status !== 'expired';
      if (canRetry) {
        retryScheduled = true;
        if (task.requiresApproval) {
          task.status = 'waiting_approval';
          task.approval = freshApprovalRequest(task, atMs);
        } else {
          task.status = 'pending';
        }
        task.checkpointRequestedAt = null;
        task.checkpointEpoch = null;
        task.checkpointReason = null;
        this.#audit('task_failed', atMs, { taskId: task.id, attempt: task.attempts, retryScheduled: true, actualKnown });
      } else {
        finalFailure = true;
        task.status = 'failed';
        task.failedAt = iso(atMs);
        this.#audit('task_failed', atMs, { taskId: task.id, attempt: task.attempts, retryScheduled: false, actualKnown });
      }
    }
    state.revision += 1;

    // A task settled by reportResult resolves its own pending restart reconciliation entry.
    if (state.pendingReconciliation) {
      state.pendingReconciliation.taskIds = state.pendingReconciliation.taskIds.filter((id) => id !== task.id);
      if (state.pendingReconciliation.taskIds.length === 0) state.pendingReconciliation = null;
    }

    this.#propagateSkips(atMs);
    let stopResult = { triggered: false, signals: [] };
    if (input.outcome === 'failed') stopResult = this.#evaluateStopRules(atMs);
    if (!stopResult.triggered) this.#maybeComplete(atMs);

    return {
      taskId: task.id,
      outcome: input.outcome,
      taskStatus: task.status,
      attempts: task.attempts,
      retryScheduled,
      finalFailure,
      actualKnown,
      stopTriggered: stopResult.triggered,
      stopRule: stopResult.rule ?? null,
      signals: stopResult.signals ?? [],
      budget: budgetView(state),
      at: iso(atMs),
    };
  }

  decideApproval(taskId, input = {}) {
    const state = this.#requireState();
    assertKeys(input, ['actor', 'decision', 'digest', 'expiresAt', 'reason'], 'nightshift/invalid-argument', 'approval decision');
    this.#assertActor(input.actor);
    if (!NIGHT_SHIFT_APPROVAL_DECISIONS.includes(input.decision)) fail('nightshift/invalid-argument', 'decision must be approved or rejected');
    const task = this.#findTask(taskId);
    if (!task.requiresApproval) fail('nightshift/approval-not-required', `task ${taskId} does not require approval`);
    if (task.status !== 'waiting_approval') fail('nightshift/invalid-task-state', `task ${taskId} is not waiting for approval`);
    if (typeof input.digest !== 'string' || input.digest !== task.digest) {
      fail('nightshift/approval-digest-mismatch', 'approval digest does not match the exact task definition');
    }
    const atMs = this.#nowMs();

    if (input.decision === 'approved') {
      let expiresAt = null;
      if (input.expiresAt != null) {
        expiresAt = toIso(input.expiresAt, 'expiresAt', 'nightshift/invalid-argument');
        if (Date.parse(expiresAt) <= atMs) fail('nightshift/invalid-approval', 'approval expiresAt must be in the future');
      }
      state.counters.approval += 1;
      task.approval = {
        required: true,
        status: 'approved',
        digest: task.digest,
        approvalId: `apr-${String(state.counters.approval).padStart(6, '0')}`,
        requestedAt: task.approval?.requestedAt ?? iso(atMs),
        decidedBy: input.actor,
        decidedAt: iso(atMs),
        expiresAt,
      };
      task.status = 'pending';
      this.#audit('approval_granted', atMs, { taskId: task.id, approvalId: task.approval.approvalId, expiresAt });
    } else {
      task.approval = {
        required: true,
        status: 'rejected',
        digest: task.digest,
        requestedAt: task.approval?.requestedAt ?? iso(atMs),
        decidedBy: input.actor,
        decidedAt: iso(atMs),
        reason: optionalText(input.reason, 'reason', MAX_REASON, 'nightshift/invalid-argument'),
      };
      task.status = 'blocked';
      if (!task.blockedReasons.includes('approval_rejected')) task.blockedReasons.push('approval_rejected');
      this.#audit('approval_rejected', atMs, { taskId: task.id, reason: task.approval.reason });
      this.#propagateSkips(atMs);
      this.#maybeComplete(atMs);
    }
    state.revision += 1;
    return { task: taskSummary(task), at: iso(atMs) };
  }

  resolveUnknownCost(unknownId, input = {}) {
    const state = this.#requireState();
    assertKeys(input, ['actor', 'actualCostMinor'], 'nightshift/invalid-argument', 'unknown-cost resolution');
    this.#assertActor(input.actor);
    if (typeof unknownId !== 'string') fail('nightshift/invalid-argument', 'unknownId must be a string');
    const entry = state.budget.unknownCosts.find((item) => item.id === unknownId);
    if (!entry) fail('nightshift/unknown-cost-not-found', `unknown cost not found: ${unknownId}`);
    if (entry.resolved) fail('nightshift/invalid-state', `unknown cost ${unknownId} is already resolved`);
    const actual = requireInteger(input.actualCostMinor, 'actualCostMinor', 0, Number.MAX_SAFE_INTEGER, 'nightshift/invalid-argument');
    const atMs = this.#nowMs();
    entry.amountMinor = actual;
    entry.resolved = true;
    entry.resolvedAt = iso(atMs);
    state.budget.spentMinor += actual;
    state.revision += 1;
    this.#audit('unknown_cost_resolved', atMs, { unknownId, taskId: entry.taskId, amountMinor: actual });
    return { unknownId, taskId: entry.taskId, amountMinor: actual, budget: budgetView(state) };
  }

  // ---------------------------------------------------------------- stop / resume / reconciliation
  stop(input = {}) {
    const state = this.#requireState();
    assertKeys(input, ['actor', 'reason'], 'nightshift/invalid-argument', 'stop input');
    this.#assertActor(input.actor);
    const reason = input.reason == null ? 'owner_requested' : requireText(input.reason, 'reason', MAX_REASON);
    const atMs = this.#nowMs();

    if (state.session.status === 'expired' || state.session.status === 'completed') {
      return { changed: false, status: state.session.status, stop: clone(state.stop), signals: [], at: iso(atMs) };
    }
    if (state.stop && state.stop.active) {
      if (state.stop.signaledAt != null) {
        return { changed: false, status: state.session.status, stop: clone(state.stop), signals: [], at: iso(atMs) };
      }
      // A previous persist barrier failed: retry persist then emit, never emit before persist.
      this.#persistBeforeSignals('stop');
      const signals = this.#emitCheckpointSignals(state.stop.epoch, atMs, 'stop');
      state.stop.signaledAt = iso(atMs);
      this.#audit('stop_signaled', atMs, { source: state.stop.source, signalCount: signals.length });
      return { changed: true, status: state.session.status, stop: clone(state.stop), signals, at: iso(atMs) };
    }

    state.session.status = 'stopped';
    state.checkpointEpoch += 1;
    const epoch = state.checkpointEpoch;
    for (const task of state.tasks) {
      if (task.status !== 'in_flight') continue;
      task.checkpointRequestedAt = iso(atMs);
      task.checkpointEpoch = epoch;
      task.checkpointReason = 'stop';
    }
    state.stop = {
      active: true,
      source: 'owner',
      reason,
      actor: input.actor,
      at: iso(atMs),
      epoch,
      signaledAt: null,
    };
    this.#audit('stop_requested', atMs, { reason, actor: input.actor });
    state.revision += 1;
    this.#persistBeforeSignals('stop');
    const signals = this.#emitCheckpointSignals(epoch, atMs, 'stop');
    state.stop.signaledAt = iso(atMs);
    this.#audit('stop_signaled', atMs, { source: 'owner', signalCount: signals.length });
    return { changed: true, status: state.session.status, stop: clone(state.stop), signals, at: iso(atMs) };
  }

  #validateReconciliationEntries(entries, expectedTasks) {
    if (!Array.isArray(entries)) fail('nightshift/reconciliation-required', 'reconciliation must be an array covering every in-flight task');
    const expectedIds = new Set(expectedTasks.map((task) => task.id));
    const seen = new Set();
    for (const entry of entries) {
      assertKeys(entry, ['taskId', 'outcome', 'actualCostMinor'], 'nightshift/invalid-reconciliation', 'reconciliation entry');
      if (typeof entry.taskId !== 'string' || !expectedIds.has(entry.taskId)) {
        fail('nightshift/invalid-reconciliation', `reconciliation entry references a task that is not in-flight: ${String(entry.taskId)}`);
      }
      if (seen.has(entry.taskId)) fail('nightshift/invalid-reconciliation', `duplicate reconciliation entry for ${entry.taskId}`);
      seen.add(entry.taskId);
      if (!NIGHT_SHIFT_RECONCILIATION_OUTCOMES.includes(entry.outcome)) {
        fail('nightshift/invalid-reconciliation', `invalid reconciliation outcome for ${entry.taskId}`);
      }
      if (!Number.isSafeInteger(entry.actualCostMinor) || entry.actualCostMinor < 0) {
        fail('nightshift/invalid-reconciliation', `reconciliation entry for ${entry.taskId} must carry a non-negative integer actualCostMinor`);
      }
    }
    const missing = expectedTasks.filter((task) => !seen.has(task.id)).map((task) => task.id);
    if (missing.length > 0) fail('nightshift/reconciliation-incomplete', `reconciliation is missing in-flight tasks: ${missing.join(', ')}`, { missing });
  }

  /** Settle one in-flight task from an explicit reconciliation outcome (cost is always known here). */
  #settleReconciledTask(task, entry, atMs, via) {
    const state = this.#state;
    const reservation = task.currentReservationMinor;
    state.budget.reservedMinor -= reservation;
    if (state.budget.reservedMinor < 0) state.budget.reservedMinor = 0;
    state.budget.spentMinor += entry.actualCostMinor;
    task.currentReservationMinor = null;
    task.checkpointRequestedAt = null;
    task.checkpointEpoch = null;
    task.checkpointReason = null;

    if (entry.outcome === 'succeeded') {
      task.status = 'succeeded';
      task.completedAt = iso(atMs);
      state.failureStats.consecutiveFailures = 0;
      this.#audit('task_succeeded', atMs, { taskId: task.id, attempt: task.attempts, via, actualKnown: true });
    } else if (entry.outcome === 'failed') {
      state.failureStats.consecutiveFailures += 1;
      state.failureStats.totalFailures += 1;
      task.lastFailureAt = iso(atMs);
      if (task.attempts <= state.session.config.maxRetries && state.session.status !== 'expired') {
        if (task.requiresApproval) {
          task.status = 'waiting_approval';
          task.approval = freshApprovalRequest(task, atMs);
        } else {
          task.status = 'pending';
        }
      } else {
        task.status = 'failed';
        task.failedAt = iso(atMs);
      }
      this.#audit('task_failed', atMs, { taskId: task.id, attempt: task.attempts, via, retryScheduled: task.status === 'pending' || task.status === 'waiting_approval' });
    } else if (entry.outcome === 'requeue') {
      if (task.requiresApproval) {
        task.status = 'waiting_approval';
        task.approval = freshApprovalRequest(task, atMs);
      } else {
        task.status = 'pending';
      }
      this.#audit('task_requeued', atMs, { taskId: task.id, attempt: task.attempts, via });
    } else {
      task.status = 'cancelled';
      task.cancelledAt = iso(atMs);
      this.#audit('task_cancelled', atMs, { taskId: task.id, attempt: task.attempts, via });
    }
    state.revision += 1;
  }

  resume(input = {}) {
    const state = this.#requireState();
    assertKeys(input, ['actor', 'explicitReauthorize', 'reconciliation'], 'nightshift/invalid-argument', 'resume input');
    if (state.session.status !== 'stopped') fail('nightshift/not-stopped', `cannot resume: session status is ${state.session.status}`);
    this.#assertActor(input.actor);
    if (input.explicitReauthorize !== true) fail('nightshift/reauthorization-required', 'resume requires explicitReauthorize: true');
    if (!Array.isArray(input.reconciliation)) fail('nightshift/reconciliation-required', 'resume requires a reconciliation array for in-flight tasks');
    const atMs = this.#nowMs();
    const inFlight = state.tasks.filter((task) => task.status === 'in_flight');
    this.#validateReconciliationEntries(input.reconciliation, inFlight);

    const byTask = new Map(inFlight.map((task) => [task.id, task]));
    for (const entry of input.reconciliation) this.#settleReconciledTask(byTask.get(entry.taskId), entry, atMs, 'resume');

    // Lift the stop flag only after the explicit reauthorization + reconciliation passed.
    state.stop.active = false;
    state.stop.liftedAt = iso(atMs);
    state.stop.liftedBy = input.actor;
    state.stop.reauthorized = true;
    state.pendingReconciliation = null;
    this.#propagateSkips(atMs);
    // Explicit reauthorization rebaselines the stop-rule failure counters so a
    // max-consecutive/total failure stop can actually be resumed; the previous
    // totals stay recorded on the stop record for the audit trail.
    state.stop.resumeBaseline = { ...state.failureStats };
    state.failureStats = { consecutiveFailures: 0, totalFailures: 0 };

    if (atMs >= Date.parse(state.session.window.expiryAt)) {
      if (state.session.status === 'active') this.#expire(atMs);
      else {
        state.session.status = 'expired';
        state.expiry = { expiredAt: state.session.window.expiryAt, detectedAt: iso(atMs), reason: state.session.window.expiryReason, epoch: state.checkpointEpoch, signalsEmittedAt: iso(atMs) };
      }
      this.#audit('resume_expired', atMs, { actor: input.actor });
      state.revision += 1;
      const signals = state.expiry?.signalsEmittedAt == null ? this.#materializeExpiry(atMs).signals : [];
      return {
        resumed: false,
        reason: 'window_expired',
        status: 'expired',
        at: iso(atMs),
        stop: clone(state.stop),
        signals,
        budget: budgetView(state),
      };
    }

    state.session.status = 'active';
    this.#audit('resumed', atMs, { actor: input.actor, reconciled: input.reconciliation.length });
    state.revision += 1;
    const stopResult = this.#evaluateStopRules(atMs);
    if (!stopResult.triggered) this.#maybeComplete(atMs);
    return {
      resumed: true,
      status: state.session.status,
      at: iso(atMs),
      stop: clone(state.stop),
      stopTriggered: stopResult.triggered,
      stopRule: stopResult.rule ?? null,
      signals: stopResult.signals ?? [],
      budget: budgetView(state),
      counts: taskCounts(state.tasks),
    };
  }

  /**
   * Reconcile in-flight tasks after a controller restart (restore sets
   * `pendingReconciliation`). No dispatch is possible until every listed
   * in-flight task is settled.
   */
  reconcile(input = {}) {
    const state = this.#requireState();
    assertKeys(input, ['actor', 'outcomes'], 'nightshift/invalid-argument', 'reconcile input');
    this.#assertActor(input.actor);
    const pending = state.pendingReconciliation;
    if (!pending) fail('nightshift/reconciliation-not-required', 'no restart reconciliation is pending');
    if (!Array.isArray(input.outcomes)) fail('nightshift/reconciliation-required', 'outcomes must be an array covering every in-flight task');
    const expected = state.tasks.filter((task) => task.status === 'in_flight' && pending.taskIds.includes(task.id));
    this.#validateReconciliationEntries(input.outcomes, expected);
    const atMs = this.#nowMs();
    const byTask = new Map(expected.map((task) => [task.id, task]));
    for (const entry of input.outcomes) this.#settleReconciledTask(byTask.get(entry.taskId), entry, atMs, 'reconcile');
    state.pendingReconciliation = null;
    this.#propagateSkips(atMs);
    this.#maybeComplete(atMs);
    let stopResult = { triggered: false, signals: [] };
    if (state.session.status === 'active' && input.outcomes.some((entry) => entry.outcome === 'failed')) {
      stopResult = this.#evaluateStopRules(atMs);
    }
    this.#audit('reconciled', atMs, { actor: input.actor, count: input.outcomes.length });
    state.revision += 1;
    return {
      reconciled: true,
      at: iso(atMs),
      count: input.outcomes.length,
      status: state.session.status,
      stopTriggered: stopResult.triggered,
      stopRule: stopResult.rule ?? null,
      signals: stopResult.signals ?? [],
      budget: budgetView(state),
      counts: taskCounts(state.tasks),
    };
  }

  // ---------------------------------------------------------------- notifications
  notify(input = {}) {
    const state = this.#requireState();
    assertKeys(input, ['kind', 'dedupeKey', 'summary'], 'nightshift/invalid-argument', 'notification');
    const kind = requireText(input.kind, 'kind', 80);
    let dedupeKey = null;
    if (input.dedupeKey != null) dedupeKey = requireText(input.dedupeKey, 'dedupeKey', 200);
    const summary = optionalText(input.summary, 'summary', MAX_REASON);
    const atMs = this.#nowMs();
    const config = state.session.config;

    if (dedupeKey != null) {
      const duplicate = [...state.notifications.delivered, ...state.notifications.digestQueue].some((entry) => entry.dedupeKey === dedupeKey);
      if (duplicate) {
        return { deliver: false, suppressed: false, reason: 'duplicate', deduplicated: true, queuedForDigest: false, notification: null };
      }
    }
    const quiet = isQuietAt(atMs, config.quietHours);
    const isException = config.notificationExceptions.includes(kind);
    state.counters.notification += 1;
    const entry = {
      id: `ntf-${String(state.counters.notification).padStart(6, '0')}`,
      kind,
      dedupeKey,
      summary,
      at: iso(atMs),
    };
    if (quiet && !isException) {
      state.notifications.digestQueue.push({ ...entry, queuedForDigest: true });
      this.#audit('notification_suppressed', atMs, { kind, notificationId: entry.id });
      state.revision += 1;
      return {
        deliver: false,
        suppressed: true,
        reason: 'quiet_hours',
        deduplicated: false,
        queuedForDigest: true,
        notification: clone(entry),
      };
    }
    state.notifications.delivered.push({ ...entry, queuedForDigest: false });
    this.#audit('notification_delivered', atMs, { kind, notificationId: entry.id });
    state.revision += 1;
    return {
      deliver: true,
      suppressed: false,
      reason: null,
      deduplicated: false,
      queuedForDigest: false,
      notification: clone(entry),
    };
  }

  // ---------------------------------------------------------------- durability
  exportState() {
    if (!this.#state) return null;
    const body = clone(this.#state);
    return { ...body, integrity: `sha256:${nightShiftSha256(nightShiftStableStringify(body))}` };
  }

  serialize() {
    this.#requireState();
    return nightShiftStableStringify(this.exportState());
  }

  static restore(input, options = {}) {
    let envelope = input;
    if (typeof envelope === 'string') {
      try { envelope = JSON.parse(envelope); } catch { fail('nightshift/invalid-state', 'state is not valid JSON'); }
    }
    if (!isPlain(envelope) || typeof envelope.integrity !== 'string') fail('nightshift/invalid-state', 'state integrity envelope is missing');
    if (!envelope.integrity.startsWith('sha256:')) fail('nightshift/invalid-state', 'state integrity must use sha256');
    const { integrity, ...body } = envelope;
    const expected = `sha256:${nightShiftSha256(nightShiftStableStringify(body))}`;
    if (integrity !== expected) fail('nightshift/invalid-state', 'state integrity check failed (tampered or corrupted state)');
    validateRestoredState(body);
    const controller = new NightShiftController(options);
    controller.#state = clone(body);

    // A fresh process that restores an active session with in-flight tasks may
    // not dispatch anything until those attempts are reconciled.
    const restored = controller.#state;
    if (restored.session.status === 'active' && restored.pendingReconciliation == null
      && restored.tasks.some((task) => task.status === 'in_flight')) {
      const atMs = controller.#nowMs();
      restored.pendingReconciliation = {
        reason: 'restart',
        taskIds: restored.tasks.filter((task) => task.status === 'in_flight').map((task) => task.id),
        at: iso(atMs),
      };
      controller.#audit('reconciliation_required', atMs, { taskIds: restored.pendingReconciliation.taskIds });
      restored.revision += 1;
    }
    return controller;
  }
}

export function createNightShiftController(options = {}) {
  return new NightShiftController(options);
}

/** Pure standalone preview helper for callers that only need the read-only plan view. */
export function previewNightShift(input, options = {}) {
  assertKeys(input, ['config', 'tasks', 'hostReadiness'], 'nightshift/invalid-argument', 'preview input');
  return new NightShiftController(options).preview(input);
}

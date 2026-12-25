// V7 D1 follow-up — owner-only, GET-only read-only morning-report +
// notification-plan projection.
//
// Registered from registerMissionControlRoutes (the existing app.js
// composition point) so app.js stays byte-for-byte unchanged. The central auth
// gate still runs first for this /api/v1/v7/* path: signed-out -> 401
// auth/not-signed-in, signed-in non-owner -> 403 authz/route-not-wired, the
// instance owner is admitted. No other HTTP method is registered, so an owner
// POST/PUT/PATCH/DELETE falls through to Hono's 404.
//
// Nothing is sent, persisted or mutated: the handler only reads the existing
// owner-scoped Mission Control snapshot and runs the pure builders. Query input
// is an allow-list of bounded options; malformed / repeated / unknown query
// parameters receive a fixed 400 code and a fixed message (raw values are
// never echoed).
import { v7OrchestrationErrorStatus } from './v7Orchestration.js';
import {
  MISSION_CONTROL_NOTIFICATION_PLAN_LIMITS,
} from '../../../packages/shall-product/src/missionControlNotificationPlan.js';

export const MISSION_CONTROL_NOTIFICATION_PLAN_PATH = '/api/v1/v7/notification-plan';

const ALLOWED_QUERY_KEYS = Object.freeze([
  'limit', 'timezone', 'since', 'until', 'windowMs', 'quietHours', 'dedupeWindowMs',
]);
const ALLOWED_QUERY = new Set(ALLOWED_QUERY_KEYS);

function bad(code, message) {
  return { ok: false, code, message };
}

function parseIsoTime(value) {
  if (typeof value !== 'string' || value.length > 40) return null;
  // Require an explicit timezone (Z or ±HH:MM) when a time is present so the
  // projection never depends on the server process's local timezone.
  if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) {
    return null;
  }
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function validTimeZone(value) {
  if (typeof value !== 'string') return null;
  const timeZone = value.trim();
  if (!timeZone || timeZone.length > 64) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone }).format(0);
  } catch {
    return null;
  }
  return timeZone;
}

/**
 * Strict allow-list query parser. Returns `{ ok:true, options }` on success or
 * `{ ok:false, code, message }` where code/message are fixed literals.
 * `rawUrl` may be absolute (c.req.url) or path-relative.
 */
export function parseMissionControlNotificationPlanQuery(rawUrl) {
  let params;
  try {
    params = new URL(String(rawUrl), 'http://localhost').searchParams;
  } catch {
    return bad('missionControlNotificationPlan/invalid-query', 'query string is not valid');
  }
  const seen = new Set();
  for (const key of params.keys()) {
    if (!ALLOWED_QUERY.has(key)) {
      return bad('missionControlNotificationPlan/unknown-query', 'unknown query parameter');
    }
    if (seen.has(key)) {
      return bad('missionControlNotificationPlan/duplicate-query', 'query parameters must not repeat');
    }
    seen.add(key);
  }

  const limits = MISSION_CONTROL_NOTIFICATION_PLAN_LIMITS;
  const options = {};

  if (seen.has('limit')) {
    const raw = params.get('limit');
    if (!/^[1-9]\d?$/.test(raw ?? '')) {
      return bad(
        'missionControlNotificationPlan/invalid-limit',
        `limit must be an integer from 1 to ${limits.maxLimit}`,
      );
    }
    const limit = Number(raw);
    if (limit < 1 || limit > limits.maxLimit) {
      return bad(
        'missionControlNotificationPlan/invalid-limit',
        `limit must be an integer from 1 to ${limits.maxLimit}`,
      );
    }
    options.limit = limit;
  }

  if (seen.has('timezone')) {
    const raw = params.get('timezone');
    const timeZone = validTimeZone(raw);
    if (timeZone === null) {
      return bad(
        'missionControlNotificationPlan/invalid-timezone',
        'timezone must be a valid IANA time zone',
      );
    }
    options.timezone = timeZone;
  }

  const hasSince = seen.has('since');
  const hasUntil = seen.has('until');
  if (seen.has('windowMs') && (hasSince || hasUntil)) {
    return bad(
      'missionControlNotificationPlan/invalid-window',
      'windowMs cannot be combined with since or until',
    );
  }
  if (seen.has('windowMs')) {
    const raw = params.get('windowMs');
    if (!/^(?:0|[1-9]\d*)$/.test(raw ?? '')) {
      return bad(
        'missionControlNotificationPlan/invalid-window',
        `windowMs must be an integer from 0 to ${limits.maxWindowMs}`,
      );
    }
    const windowMs = Number(raw);
    if (!Number.isSafeInteger(windowMs) || windowMs > limits.maxWindowMs) {
      return bad(
        'missionControlNotificationPlan/invalid-window',
        `windowMs must be an integer from 0 to ${limits.maxWindowMs}`,
      );
    }
    options.windowMs = windowMs;
  }

  let sinceMs = null;
  let untilMs = null;
  if (hasSince) {
    sinceMs = parseIsoTime(params.get('since'));
    if (sinceMs === null) {
      return bad(
        'missionControlNotificationPlan/invalid-window',
        'since must be an ISO-8601 date/time with an explicit timezone',
      );
    }
    options.since = sinceMs;
  }
  if (hasUntil) {
    untilMs = parseIsoTime(params.get('until'));
    if (untilMs === null) {
      return bad(
        'missionControlNotificationPlan/invalid-window',
        'until must be an ISO-8601 date/time with an explicit timezone',
      );
    }
    options.until = untilMs;
  }
  if (sinceMs !== null && untilMs !== null) {
    const span = Date.parse(untilMs) - Date.parse(sinceMs);
    if (span < 0 || span > limits.maxWindowMs) {
      return bad(
        'missionControlNotificationPlan/invalid-window',
        `the report window must be between 0 and ${limits.maxWindowMs} ms`,
      );
    }
  }

  if (seen.has('quietHours')) {
    const raw = params.get('quietHours');
    const match = /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/.exec(raw ?? '');
    if (!match) {
      return bad(
        'missionControlNotificationPlan/invalid-quiet-hours',
        'quietHours must be HH:MM-HH:MM (24-hour)',
      );
    }
    options.quietHours = {
      enabled: true,
      start: `${match[1]}:${match[2]}`,
      end: `${match[3]}:${match[4]}`,
    };
  }

  if (seen.has('dedupeWindowMs')) {
    const raw = params.get('dedupeWindowMs');
    if (!/^(?:0|[1-9]\d*)$/.test(raw ?? '')) {
      return bad(
        'missionControlNotificationPlan/invalid-dedupe-window',
        `dedupeWindowMs must be an integer from 0 to ${limits.maxDedupeWindowMs}`,
      );
    }
    const dedupeWindowMs = Number(raw);
    if (!Number.isSafeInteger(dedupeWindowMs) || dedupeWindowMs > limits.maxDedupeWindowMs) {
      return bad(
        'missionControlNotificationPlan/invalid-dedupe-window',
        `dedupeWindowMs must be an integer from 0 to ${limits.maxDedupeWindowMs}`,
      );
    }
    options.dedupeWindowMs = dedupeWindowMs;
  }

  return { ok: true, options };
}

/**
 * Register the GET-only read-only projection route. Called from
 * registerMissionControlRoutes (the existing app.js composition point).
 */
export function registerMissionControlNotificationPlanRoute(app, { orchestration } = {}) {
  if (!app || typeof app.get !== 'function') throw new TypeError('app.get is required');
  if (!orchestration || typeof orchestration.notificationPlan !== 'function') {
    throw new TypeError('orchestration.notificationPlan is required');
  }

  app.get(MISSION_CONTROL_NOTIFICATION_PLAN_PATH, (c) => {
    c.header('cache-control', 'no-store');
    const parsed = parseMissionControlNotificationPlanQuery(c.req.url);
    if (!parsed.ok) {
      return c.json({ error: parsed.message, code: parsed.code }, 400);
    }
    try {
      return c.json(orchestration.notificationPlan(parsed.options));
    } catch (error) {
      const code = typeof error?.code === 'string'
        ? error.code : 'missionControlNotificationPlan/unavailable';
      const status = v7OrchestrationErrorStatus(error);
      const message = code.startsWith('missionControlNotificationPlan/') && typeof error?.message === 'string'
        ? error.message
        : 'notification plan projection unavailable';
      return c.json({ error: message, code }, Number.isInteger(status) ? status : 500);
    }
  });
}

// V6.4 §9 — pure native-notification policy for Shall Control Center.
//
// This module answers one question: may a notification be surfaced, where,
// and with what minimal payload? It is deliberately pure — no filesystem,
// network, timers, child processes, OS permission APIs or platform calls. The
// host reads the OS authorization state, performs the actual notification
// presentation, and supplies a synchronous authorization-recheck hook; this
// module only applies the documented policy and returns plain JSON data.
//
// Security / privacy boundaries (honest):
//   - Notification payloads are built ONLY from generic, per-event-type copy
//     constants and opaque identifiers. Event input accepts NO title, body,
//     summary, path, URL or other free-form content; unknown fields are
//     rejected and identifiers must match a bounded token grammar.
//   - Identifier opacity is a caller contract: the token grammar rejects
//     whitespace/prose and long strings, but cannot prove an identifier does
//     not encode sensitive data. Producers MUST mint random/prefixed opaque
//     ids; never put names, paths, message text or secrets into an id.
//   - This module is NOT the authorization authority. Delivery, digest and
//     action calls require a synchronous `authorize(context)` hook and fail
//     closed (missing/false/throwing hook => no delivery / rejected action).
//     The host must re-check against its live principal/session state.
//   - Serialization is strict canonical JSON; it is integrity-checked only by
//     schema validation, not signed or authenticated.
//
// Determinism: every "now" is supplied by the caller as a canonical UTC ISO
// timestamp; identifiers are derived with SHA-256; no wall-clock or locale
// state is read. Quiet hours are evaluated through `Intl.DateTimeFormat` with
// an explicit IANA time zone (the one ambient data source: the runtime's
// time-zone database), including daylight-saving transitions.

import { createHash } from 'node:crypto';

export class NotificationPolicyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'NotificationPolicyError';
    this.code = code;
  }
}

const fail = (code, message) => {
  throw new NotificationPolicyError(code, message);
};

export const NOTIFICATION_PREFERENCES_SCHEMA = 'shall-notification-preferences';
export const NOTIFICATION_STATE_SCHEMA = 'shall-notification-state';
export const NOTIFICATION_SCHEMA_VERSION = 1;

/** Delivery channels. `digest` is a batched channel that supersedes immediate `desktop`. */
export const NOTIFICATION_CHANNELS = Object.freeze(['in_app', 'desktop', 'digest']);

/** The event types covered by the policy (lead-mandated minimum set). */
export const NOTIFICATION_EVENT_TYPES = Object.freeze([
  'completed_work',
  'blocked',
  'provider_exhaustion',
  'handoff',
  'review_request',
  'failed_build',
  'important_remote_event',
  'recovery',
]);

/** Preference layers, from broadest to most specific: built-in -> user -> workspace -> project -> agent. */
export const NOTIFICATION_SCOPE_KINDS = Object.freeze(['user', 'workspace', 'project', 'agent']);

/** Host-reported OS permission states (a superset of macOS UNAuthorizationStatus naming). */
export const NOTIFICATION_PERMISSION_STATES = Object.freeze([
  'not_determined',
  'authorized',
  'denied',
  'restricted',
  'provisional',
]);

export const NOTIFICATION_ACTION_KINDS = Object.freeze([
  'open',
  'dismiss',
  'acknowledge',
  'accept',
  'decline',
  'approve',
  'request_changes',
  'retry',
]);

export const NOTIFICATION_PERMISSION_MESSAGES = Object.freeze({
  not_determined: 'Desktop notifications have not been enabled yet.',
  authorized: 'Desktop notifications are allowed.',
  denied: 'Desktop notifications are off. Enable them in System Settings.',
  restricted: 'Desktop notifications are unavailable on this device.',
  provisional: 'Desktop notifications are delivered quietly.',
});

export const NOTIFICATION_LIMITS = Object.freeze({
  opaqueIdChars: 128,
  authEpochChars: 64,
  maxPreferencesBytes: 64 * 1024,
  maxStateBytes: 512 * 1024,
  maxScopes: 100,
  maxNotifications: 200,
  maxGroups: 200,
  maxActions: 1000,
  maxDigestItems: 500,
  maxEventIds: 20,
  minDigestWindowMinutes: 1,
  maxDigestWindowMinutes: 1440,
  permissionRequestCooldownMs: 24 * 60 * 60 * 1000,
});

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const SCOPE_RANK = new Map(NOTIFICATION_SCOPE_KINDS.map((kind, index) => [kind, index]));

function freezeChannels(inApp, desktop, digest) {
  return Object.freeze({ in_app: inApp, desktop, digest });
}

function makeEventProfile(def) {
  return Object.freeze({
    channels: freezeChannels(
      def.channels?.[0] ?? true,
      def.channels?.[1] ?? true,
      def.channels?.[2] ?? false,
    ),
    maxAgeMs: def.maxAgeMs,
    ttlMs: def.ttlMs,
    actionTtlMs: def.actionTtlMs,
    dedupeWindowMs: def.dedupeWindowMs,
    groupWindowMs: def.groupWindowMs,
    actions: Object.freeze([...def.actions]),
    copy: Object.freeze({ title: def.title, body: def.body }),
    // Lock-screen text is intentionally title-only: no ids, counts, names or
    // any detail that would disclose private context on a locked display.
    lockScreen: Object.freeze({ title: def.title, body: '' }),
  });
}

export const NOTIFICATION_EVENT_PROFILES = Object.freeze({
  completed_work: makeEventProfile({
    maxAgeMs: 30 * MINUTE, ttlMs: 24 * HOUR, actionTtlMs: 2 * HOUR,
    dedupeWindowMs: 10 * MINUTE, groupWindowMs: 15 * MINUTE,
    actions: ['open', 'dismiss'],
    title: 'Work completed',
    body: 'Open Shall Control Center to view details.',
  }),
  blocked: makeEventProfile({
    maxAgeMs: 60 * MINUTE, ttlMs: 24 * HOUR, actionTtlMs: 2 * HOUR,
    dedupeWindowMs: 10 * MINUTE, groupWindowMs: 15 * MINUTE,
    actions: ['open', 'dismiss', 'acknowledge'],
    title: 'Work is blocked',
    body: 'Open Shall Control Center to review.',
  }),
  provider_exhaustion: makeEventProfile({
    maxAgeMs: 15 * MINUTE, ttlMs: 4 * HOUR, actionTtlMs: 60 * MINUTE,
    dedupeWindowMs: 5 * MINUTE, groupWindowMs: 15 * MINUTE,
    actions: ['open', 'dismiss', 'retry'],
    title: 'Provider limit reached',
    body: 'Open Shall Control Center to view options.',
  }),
  handoff: makeEventProfile({
    maxAgeMs: 60 * MINUTE, ttlMs: 24 * HOUR, actionTtlMs: 4 * HOUR,
    dedupeWindowMs: 10 * MINUTE, groupWindowMs: 15 * MINUTE,
    actions: ['open', 'dismiss', 'accept', 'decline'],
    title: 'Handoff needs attention',
    body: 'Open Shall Control Center to review.',
  }),
  review_request: makeEventProfile({
    maxAgeMs: 120 * MINUTE, ttlMs: 48 * HOUR, actionTtlMs: 24 * HOUR,
    dedupeWindowMs: 15 * MINUTE, groupWindowMs: 30 * MINUTE,
    actions: ['open', 'dismiss', 'approve', 'request_changes'],
    title: 'Review requested',
    body: 'Open Shall Control Center to review.',
  }),
  failed_build: makeEventProfile({
    maxAgeMs: 30 * MINUTE, ttlMs: 24 * HOUR, actionTtlMs: 2 * HOUR,
    dedupeWindowMs: 10 * MINUTE, groupWindowMs: 15 * MINUTE,
    actions: ['open', 'dismiss', 'retry'],
    title: 'Build failed',
    body: 'Open Shall Control Center for details.',
  }),
  important_remote_event: makeEventProfile({
    maxAgeMs: 15 * MINUTE, ttlMs: 4 * HOUR, actionTtlMs: 60 * MINUTE,
    dedupeWindowMs: 5 * MINUTE, groupWindowMs: 15 * MINUTE,
    actions: ['open', 'dismiss'],
    title: 'Remote activity',
    body: 'Open Shall Control Center to review.',
  }),
  recovery: makeEventProfile({
    maxAgeMs: 60 * MINUTE, ttlMs: 4 * HOUR, actionTtlMs: 60 * MINUTE,
    dedupeWindowMs: 10 * MINUTE, groupWindowMs: 15 * MINUTE,
    actions: ['open', 'dismiss'],
    title: 'Recovery complete',
    body: 'Open Shall Control Center to review.',
  }),
});

/** Generic in-app copy by event type. Never derived from event content. */
export const NOTIFICATION_EVENT_COPY = Object.freeze(Object.fromEntries(
  NOTIFICATION_EVENT_TYPES.map((type) => [type, NOTIFICATION_EVENT_PROFILES[type].copy]),
));

/** Minimal lock-screen copy by event type (title only, empty body). */
export const NOTIFICATION_LOCK_SCREEN_COPY = Object.freeze(Object.fromEntries(
  NOTIFICATION_EVENT_TYPES.map((type) => [type, NOTIFICATION_EVENT_PROFILES[type].lockScreen]),
));

/** Generic digest copy; produced from counts only. */
export const NOTIFICATION_DIGEST_COPY = Object.freeze({
  title: (count) => (count === 1 ? '1 update ready' : `${count} updates ready`),
  body: 'Open Shall Control Center to review.',
});

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const OPAQUE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const CLOCK_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const HOOK_CODE_RE = /^[a-z][a-z0-9_]{0,63}$/;
const STATUS_VALUES = Object.freeze(['active', 'dismissed', 'acted']);

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function shortKey(key) {
  return JSON.stringify(String(key)).slice(0, 64);
}

function assertObject(value, code, label) {
  if (!isPlainObject(value)) fail(code, `${label} must be a plain JSON object`);
  return value;
}

function assertExactKeys(value, required, optional, code, label) {
  assertObject(value, code, label);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(code, `${label} has unexpected field ${shortKey(key)}`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail(code, `${label} is missing field "${key}"`);
  }
  return value;
}

function isInt(value, min, max) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Deterministic opaque notification id derived from account, auth epoch and event id. */
function notificationIdFor(accountId, authEpoch, eventId) {
  return `ntf_${sha256Hex(`${accountId}\u0000${authEpoch}\u0000${eventId}`).slice(0, 32)}`;
}

function actionIdFor(notificationId, kind) {
  return `act_${sha256Hex(`${notificationId}\u0000${kind}`).slice(0, 24)}`;
}

function groupIdFor(accountId, authEpoch, type, groupKey, bucket) {
  return `grp_${sha256Hex(`${accountId}\u0000${authEpoch}\u0000${type}\u0000${groupKey}\u0000${bucket}`).slice(0, 24)}`;
}

function digestItemIdFor(notificationId) {
  return `dig_${sha256Hex(`digest-item\u0000${notificationId}`).slice(0, 24)}`;
}

function digestIdFor(accountId, authEpoch, workspaceId, itemIds) {
  return `dgt_${sha256Hex([accountId, authEpoch, workspaceId, ...itemIds].join('\u0000')).slice(0, 24)}`;
}

/** True for the bounded opaque-token grammar used by every identifier. */
export function isOpaqueId(value, maxChars = NOTIFICATION_LIMITS.opaqueIdChars) {
  return typeof value === 'string'
    && value.length > 0
    && value.length <= maxChars
    && OPAQUE_ID_RE.test(value);
}

function assertOpaque(value, code, label, maxChars = NOTIFICATION_LIMITS.opaqueIdChars) {
  if (!isOpaqueId(value, maxChars)) {
    fail(code, `${label} must be an opaque identifier (1-${maxChars} chars, letters/digits/._:- only, no whitespace or prose)`);
  }
  return value;
}

function nullableOpaque(value, code, label, maxChars = NOTIFICATION_LIMITS.opaqueIdChars) {
  if (value === null || value === undefined) return null;
  return assertOpaque(value, code, label, maxChars);
}

function assertTimestamp(value, code, label) {
  if (typeof value !== 'string') fail(code, `${label} must be a canonical UTC ISO timestamp`);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) {
    fail(code, `${label} must be a canonical UTC ISO timestamp (YYYY-MM-DDTHH:mm:ss.sssZ)`);
  }
  return ms;
}

function assertTimeZone(value, code, label) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 80) {
    fail(code, `${label} must be an IANA time-zone name`);
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
  } catch {
    fail(code, `${label} must be an IANA time-zone name`);
  }
  return value;
}

function globalMinuteOfDay(ms, timeZone) {
  // hourCycle h23 + en-GB avoids the "24:00" form some locales use.
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  let hour = 0;
  let minute = 0;
  for (const part of formatter.formatToParts(new Date(ms))) {
    if (part.type === 'hour') hour = Number(part.value) % 24;
    if (part.type === 'minute') minute = Number(part.value);
  }
  return hour * 60 + minute;
}

function clockToMinutes(clock) {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

// ---------------------------------------------------------------------------
// Preferences: validation, canonical serialization, layered resolution
// ---------------------------------------------------------------------------

function normalizeChannelOverrides(value, code, label) {
  assertObject(value, code, label);
  const keys = Object.keys(value);
  for (const key of keys) {
    if (!NOTIFICATION_CHANNELS.includes(key)) fail(code, `${label} has unknown channel ${shortKey(key)}`);
  }
  if (keys.length === 0) fail(code, `${label} must set at least one channel`);
  const out = {};
  for (const channel of NOTIFICATION_CHANNELS) {
    if (Object.hasOwn(value, channel)) {
      if (typeof value[channel] !== 'boolean') fail(code, `${label}.${channel} must be a boolean`);
      out[channel] = value[channel];
    }
  }
  return out;
}

function normalizeQuietHours(value, code) {
  assertExactKeys(value, ['enabled', 'start', 'end', 'timeZone'], ['bypassEventTypes'], code, 'quietHours');
  if (typeof value.enabled !== 'boolean') fail(code, 'quietHours.enabled must be a boolean');
  for (const field of ['start', 'end']) {
    if (typeof value[field] !== 'string' || !CLOCK_RE.test(value[field])) {
      fail(code, `quietHours.${field} must be HH:MM (00:00-23:59)`);
    }
  }
  if (value.enabled && value.start === value.end) {
    fail(code, 'quietHours.start and quietHours.end must differ when quiet hours are enabled');
  }
  assertTimeZone(value.timeZone, code, 'quietHours.timeZone');
  const rawBypass = value.bypassEventTypes === undefined ? [] : value.bypassEventTypes;
  if (!Array.isArray(rawBypass) || rawBypass.length > NOTIFICATION_EVENT_TYPES.length) {
    fail(code, 'quietHours.bypassEventTypes must be a bounded array of event types');
  }
  const bypass = [];
  for (const type of rawBypass) {
    if (typeof type !== 'string' || !NOTIFICATION_EVENT_TYPES.includes(type)) {
      fail(code, 'quietHours.bypassEventTypes contains an unknown event type');
    }
    if (bypass.includes(type)) fail(code, 'quietHours.bypassEventTypes contains a duplicate');
    bypass.push(type);
  }
  bypass.sort((a, b) => NOTIFICATION_EVENT_TYPES.indexOf(a) - NOTIFICATION_EVENT_TYPES.indexOf(b));
  return {
    enabled: value.enabled,
    start: value.start,
    end: value.end,
    timeZone: value.timeZone,
    bypassEventTypes: bypass,
  };
}

function normalizeDigest(value, code) {
  assertExactKeys(value, ['windowMinutes'], [], code, 'digest');
  if (!isInt(value.windowMinutes, NOTIFICATION_LIMITS.minDigestWindowMinutes, NOTIFICATION_LIMITS.maxDigestWindowMinutes)) {
    fail(code, `digest.windowMinutes must be an integer between ${NOTIFICATION_LIMITS.minDigestWindowMinutes} and ${NOTIFICATION_LIMITS.maxDigestWindowMinutes}`);
  }
  return { windowMinutes: value.windowMinutes };
}

function normalizeScopes(value, code) {
  if (!Array.isArray(value)) fail(code, 'scopes must be an array');
  if (value.length > NOTIFICATION_LIMITS.maxScopes) fail(code, `scopes is limited to ${NOTIFICATION_LIMITS.maxScopes} entries`);
  const seen = new Set();
  const out = [];
  for (let index = 0; index < value.length; index += 1) {
    const raw = value[index];
    const label = `scopes[${index}]`;
    assertExactKeys(raw, ['scope', 'scopeId'], ['channels', 'events'], code, label);
    if (!NOTIFICATION_SCOPE_KINDS.includes(raw.scope)) fail(code, `${label}.scope must be one of ${NOTIFICATION_SCOPE_KINDS.join('/')}`);
    assertOpaque(raw.scopeId, code, `${label}.scopeId`);
    const hasChannels = Object.hasOwn(raw, 'channels');
    const hasEvents = Object.hasOwn(raw, 'events');
    if (!hasChannels && !hasEvents) fail(code, `${label} must set channels and/or events`);
    const key = `${raw.scope}:${raw.scopeId}`;
    if (seen.has(key)) fail(code, `${label} duplicates scope ${raw.scope}:${raw.scopeId}`);
    seen.add(key);

    const entry = { scope: raw.scope, scopeId: raw.scopeId };
    if (hasChannels) entry.channels = normalizeChannelOverrides(raw.channels, code, `${label}.channels`);
    if (hasEvents) {
      assertObject(raw.events, code, `${label}.events`);
      const present = Object.keys(raw.events);
      if (present.length === 0) fail(code, `${label}.events must set at least one event type`);
      for (const type of present) {
        if (!NOTIFICATION_EVENT_TYPES.includes(type)) fail(code, `${label}.events has unknown event type ${shortKey(type)}`);
      }
      const events = {};
      for (const type of NOTIFICATION_EVENT_TYPES) {
        if (!Object.hasOwn(raw.events, type)) continue;
        const eventLabel = `${label}.events.${type}`;
        assertExactKeys(raw.events[type], ['channels'], [], code, eventLabel);
        events[type] = { channels: normalizeChannelOverrides(raw.events[type].channels, code, `${eventLabel}.channels`) };
      }
      entry.events = events;
    }
    out.push(entry);
  }
  out.sort((a, b) => (SCOPE_RANK.get(a.scope) - SCOPE_RANK.get(b.scope))
    || (a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0));
  return out;
}

/**
 * Strictly validate and normalize a notification-preferences document. Unknown
 * fields and non-canonical shapes are rejected (throw NotificationPolicyError
 * with code `invalid_preferences`). Returns a fresh plain JSON object in
 * canonical key order; the input is never mutated.
 */
export function validatePreferences(preferences) {
  const code = 'invalid_preferences';
  assertExactKeys(
    preferences,
    ['schema', 'schemaVersion', 'revision', 'updatedAt', 'quietHours', 'digest', 'scopes'],
    [],
    code,
    'preferences',
  );
  if (preferences.schema !== NOTIFICATION_PREFERENCES_SCHEMA) fail(code, `preferences.schema must be "${NOTIFICATION_PREFERENCES_SCHEMA}"`);
  if (preferences.schemaVersion !== NOTIFICATION_SCHEMA_VERSION) fail(code, `preferences.schemaVersion must be ${NOTIFICATION_SCHEMA_VERSION}`);
  if (!isInt(preferences.revision, 0, 2_147_483_647)) fail(code, 'preferences.revision must be a non-negative integer');
  assertTimestamp(preferences.updatedAt, code, 'preferences.updatedAt');
  return {
    schema: NOTIFICATION_PREFERENCES_SCHEMA,
    schemaVersion: NOTIFICATION_SCHEMA_VERSION,
    revision: preferences.revision,
    updatedAt: preferences.updatedAt,
    quietHours: normalizeQuietHours(preferences.quietHours, code),
    digest: normalizeDigest(preferences.digest, code),
    scopes: normalizeScopes(preferences.scopes, code),
  };
}

/** Default preferences: immediate in-app + desktop, digest off, quiet hours off, no scope overrides. */
export function createDefaultPreferences({ updatedAt, revision = 1 } = {}) {
  if (updatedAt === undefined) fail('invalid_preferences', 'createDefaultPreferences requires updatedAt (canonical UTC ISO) for determinism');
  return validatePreferences({
    schema: NOTIFICATION_PREFERENCES_SCHEMA,
    schemaVersion: NOTIFICATION_SCHEMA_VERSION,
    revision,
    updatedAt,
    quietHours: { enabled: false, start: '22:00', end: '07:00', timeZone: 'UTC', bypassEventTypes: [] },
    digest: { windowMinutes: 60 },
    scopes: [],
  });
}

/** Canonical JSON serialization (validated first; deterministic key + scope order). */
export function serializePreferences(preferences) {
  const normalized = validatePreferences(preferences);
  const text = JSON.stringify(normalized);
  if (Buffer.byteLength(text, 'utf8') > NOTIFICATION_LIMITS.maxPreferencesBytes) {
    fail('payload_too_large', `serialized preferences exceed ${NOTIFICATION_LIMITS.maxPreferencesBytes} bytes`);
  }
  return text;
}

export function deserializePreferences(text) {
  if (typeof text !== 'string') fail('invalid_preferences', 'serialized preferences must be a string');
  if (Buffer.byteLength(text, 'utf8') > NOTIFICATION_LIMITS.maxPreferencesBytes) {
    fail('payload_too_large', `serialized preferences exceed ${NOTIFICATION_LIMITS.maxPreferencesBytes} bytes`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('invalid_preferences', 'serialized preferences are not valid JSON');
  }
  return validatePreferences(parsed);
}

/**
 * Resolve the effective per-event-type channel matrix for one recipient scope.
 * Layering is least-specific -> most-specific: built-in defaults, then `user`
 * (matched by accountId), `workspace`, `project`, `agent`. Within a scope entry
 * `channels` applies first and `events[type].channels` overrides it.
 */
export function resolveNotificationPolicy(preferences, scopeIds) {
  const prefs = validatePreferences(preferences);
  const code = 'invalid_argument';
  assertExactKeys(scopeIds, ['accountId', 'workspaceId'], ['projectId', 'agentId'], code, 'scopeIds');
  const accountId = assertOpaque(scopeIds.accountId, code, 'scopeIds.accountId');
  const workspaceId = assertOpaque(scopeIds.workspaceId, code, 'scopeIds.workspaceId');
  const projectId = nullableOpaque(scopeIds.projectId, code, 'scopeIds.projectId');
  const agentId = nullableOpaque(scopeIds.agentId, code, 'scopeIds.agentId');
  const target = { user: accountId, workspace: workspaceId, project: projectId, agent: agentId };

  const channelsByType = {};
  for (const type of NOTIFICATION_EVENT_TYPES) {
    const defaults = NOTIFICATION_EVENT_PROFILES[type].channels;
    channelsByType[type] = { in_app: defaults.in_app, desktop: defaults.desktop, digest: defaults.digest };
  }

  const matchedScopes = [];
  for (const kind of NOTIFICATION_SCOPE_KINDS) {
    const scopeId = target[kind];
    if (scopeId === null || scopeId === undefined) continue;
    for (const entry of prefs.scopes) {
      if (entry.scope !== kind || entry.scopeId !== scopeId) continue;
      matchedScopes.push({ scope: entry.scope, scopeId: entry.scopeId });
      if (entry.channels) {
        for (const type of NOTIFICATION_EVENT_TYPES) {
          for (const channel of NOTIFICATION_CHANNELS) {
            if (Object.hasOwn(entry.channels, channel)) channelsByType[type][channel] = entry.channels[channel];
          }
        }
      }
      if (entry.events) {
        for (const type of NOTIFICATION_EVENT_TYPES) {
          const override = entry.events[type];
          if (!override) continue;
          for (const channel of NOTIFICATION_CHANNELS) {
            if (Object.hasOwn(override.channels, channel)) channelsByType[type][channel] = override.channels[channel];
          }
        }
      }
    }
  }

  return {
    scopeIds: { accountId, workspaceId, projectId, agentId },
    channelsByType,
    quietHours: {
      enabled: prefs.quietHours.enabled,
      start: prefs.quietHours.start,
      end: prefs.quietHours.end,
      timeZone: prefs.quietHours.timeZone,
      bypassEventTypes: [...prefs.quietHours.bypassEventTypes],
    },
    digest: { windowMinutes: prefs.digest.windowMinutes },
    matchedScopes,
  };
}

// ---------------------------------------------------------------------------
// Quiet hours (explicit IANA time zone; DST-correct through Intl)
// ---------------------------------------------------------------------------

/** Local wall-clock minute of day (0-1439) for a canonical UTC instant in an IANA zone. */
export function localMinuteOfDay(now, timeZone) {
  const ms = assertTimestamp(now, 'invalid_now', 'now');
  assertTimeZone(timeZone, 'invalid_argument', 'timeZone');
  return globalMinuteOfDay(ms, timeZone);
}

/**
 * Whether a canonical UTC instant falls inside the quiet-hours window.
 * Windows may cross midnight (start > end). Start is inclusive, end exclusive.
 */
export function isWithinQuietHours(now, quietHours) {
  const ms = assertTimestamp(now, 'invalid_now', 'now');
  const qh = normalizeQuietHours(quietHours, 'invalid_quiet_hours');
  if (!qh.enabled) return false;
  const minute = globalMinuteOfDay(ms, qh.timeZone);
  const start = clockToMinutes(qh.start);
  const end = clockToMinutes(qh.end);
  if (start > end) return minute >= start || minute < end;
  return minute >= start && minute < end;
}

// ---------------------------------------------------------------------------
// OS permission / opt-in evaluation
// ---------------------------------------------------------------------------

/**
 * Evaluate desktop-notification permission without touching the OS.
 * The host supplies the observed permission state, the user's Shall opt-in,
 * and (if it has asked before) when it last requested permission.
 *   - opt-in is required regardless of OS permission;
 *   - a not-determined permission may be requested only after opt-in and
 *     outside the re-ask cooldown;
 *   - a denied permission is never auto-re-asked: direct the user to System
 *     Settings instead; restricted is terminal here.
 */
export function evaluatePermission({ permission, optIn = false, now, lastRequestedAt = null, cooldownMs = NOTIFICATION_LIMITS.permissionRequestCooldownMs } = {}) {
  const code = 'invalid_argument';
  if (typeof permission !== 'string' || !NOTIFICATION_PERMISSION_STATES.includes(permission)) {
    fail('invalid_permission_state', `permission must be one of ${NOTIFICATION_PERMISSION_STATES.join('/')}`);
  }
  if (typeof optIn !== 'boolean') fail(code, 'optIn must be a boolean');
  const nowMs = assertTimestamp(now, 'invalid_now', 'now');
  let lastMs = null;
  if (lastRequestedAt !== null) lastMs = assertTimestamp(lastRequestedAt, code, 'lastRequestedAt');
  if (!Number.isSafeInteger(cooldownMs) || cooldownMs < 0) fail(code, 'cooldownMs must be a non-negative safe integer');

  const base = { permission, optIn, desktopAllowed: false, shouldRequest: false, action: 'none', reason: '', nextRequestAllowedAt: null };

  if (optIn !== true) {
    return { ...base, action: 'enable_opt_in', reason: 'opt_in_required' };
  }
  if (permission === 'authorized') return { ...base, desktopAllowed: true, reason: 'authorized' };
  if (permission === 'provisional') return { ...base, desktopAllowed: true, reason: 'provisional' };
  if (permission === 'denied') return { ...base, action: 'open_system_settings', reason: 'permission_denied' };
  if (permission === 'restricted') return { ...base, reason: 'permission_restricted' };

  // permission === 'not_determined'
  if (lastMs !== null && nowMs - lastMs < cooldownMs) {
    return {
      ...base,
      action: 'wait',
      reason: 'permission_request_cooldown',
      nextRequestAllowedAt: new Date(lastMs + cooldownMs).toISOString(),
    };
  }
  return { ...base, shouldRequest: true, action: 'request_permission', reason: 'permission_not_determined' };
}

// ---------------------------------------------------------------------------
// Event and state validation
// ---------------------------------------------------------------------------

/**
 * Strictly validate a notification *signal*. It deliberately carries only
 * opaque identifiers and one of the eight event types — never a title, body,
 * summary, path, URL, name or any other free-form content.
 */
export function validateNotificationEvent(event) {
  const code = 'invalid_event';
  assertExactKeys(
    event,
    ['id', 'type', 'occurredAt', 'accountId', 'workspaceId'],
    ['projectId', 'agentId', 'resourceId', 'dedupeKey', 'groupKey'],
    code,
    'event',
  );
  assertOpaque(event.id, code, 'event.id');
  if (typeof event.type !== 'string' || !NOTIFICATION_EVENT_TYPES.includes(event.type)) {
    fail(code, `event.type must be one of ${NOTIFICATION_EVENT_TYPES.join(', ')}`);
  }
  assertTimestamp(event.occurredAt, code, 'event.occurredAt');
  assertOpaque(event.accountId, code, 'event.accountId');
  assertOpaque(event.workspaceId, code, 'event.workspaceId');
  return {
    id: event.id,
    type: event.type,
    occurredAt: event.occurredAt,
    accountId: event.accountId,
    workspaceId: event.workspaceId,
    projectId: nullableOpaque(event.projectId, code, 'event.projectId'),
    agentId: nullableOpaque(event.agentId, code, 'event.agentId'),
    resourceId: nullableOpaque(event.resourceId, code, 'event.resourceId'),
    dedupeKey: nullableOpaque(event.dedupeKey, code, 'event.dedupeKey'),
    groupKey: nullableOpaque(event.groupKey, code, 'event.groupKey'),
  };
}

function normalizeNotificationRecord(record, index) {
  const code = 'invalid_state';
  const label = `notifications[${index}]`;
  assertExactKeys(
    record,
    [
      'id', 'eventId', 'type', 'workspaceId', 'projectId', 'agentId', 'resourceId', 'dedupeKey',
      'groupId', 'version', 'count', 'status', 'createdAt', 'updatedAt', 'occurredAt', 'expiresAt', 'eventIds',
    ],
    [],
    code,
    label,
  );
  assertOpaque(record.id, code, `${label}.id`);
  assertOpaque(record.eventId, code, `${label}.eventId`);
  if (typeof record.type !== 'string' || !NOTIFICATION_EVENT_TYPES.includes(record.type)) fail(code, `${label}.type is not a known event type`);
  assertOpaque(record.workspaceId, code, `${label}.workspaceId`);
  nullableOpaque(record.projectId, code, `${label}.projectId`);
  nullableOpaque(record.agentId, code, `${label}.agentId`);
  nullableOpaque(record.resourceId, code, `${label}.resourceId`);
  nullableOpaque(record.dedupeKey, code, `${label}.dedupeKey`);
  assertOpaque(record.groupId, code, `${label}.groupId`);
  if (!isInt(record.version, 1, Number.MAX_SAFE_INTEGER)) fail(code, `${label}.version must be a positive integer`);
  if (!isInt(record.count, 1, Number.MAX_SAFE_INTEGER)) fail(code, `${label}.count must be a positive integer`);
  if (!STATUS_VALUES.includes(record.status)) fail(code, `${label}.status must be one of ${STATUS_VALUES.join('/')}`);
  const createdAt = assertTimestamp(record.createdAt, code, `${label}.createdAt`);
  const updatedAt = assertTimestamp(record.updatedAt, code, `${label}.updatedAt`);
  const occurredAt = assertTimestamp(record.occurredAt, code, `${label}.occurredAt`);
  const expiresAt = assertTimestamp(record.expiresAt, code, `${label}.expiresAt`);
  if (updatedAt < createdAt) fail(code, `${label}.updatedAt precedes createdAt`);
  if (occurredAt > createdAt) fail(code, `${label}.occurredAt is later than createdAt`);
  if (expiresAt < createdAt) fail(code, `${label}.expiresAt precedes createdAt`);
  if (!Array.isArray(record.eventIds) || record.eventIds.length === 0 || record.eventIds.length > NOTIFICATION_LIMITS.maxEventIds) {
    fail(code, `${label}.eventIds must hold 1-${NOTIFICATION_LIMITS.maxEventIds} opaque ids`);
  }
  const eventIds = record.eventIds.map((id, eventIndex) => assertOpaque(id, code, `${label}.eventIds[${eventIndex}]`));
  if (new Set(eventIds).size !== eventIds.length) fail(code, `${label}.eventIds contains a duplicate`);
  return {
    id: record.id,
    eventId: record.eventId,
    type: record.type,
    workspaceId: record.workspaceId,
    projectId: record.projectId ?? null,
    agentId: record.agentId ?? null,
    resourceId: record.resourceId ?? null,
    dedupeKey: record.dedupeKey ?? null,
    groupId: record.groupId,
    version: record.version,
    count: record.count,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    occurredAt: record.occurredAt,
    expiresAt: record.expiresAt,
    eventIds,
  };
}

function normalizeGroupRecord(record, index) {
  const code = 'invalid_state';
  const label = `groups[${index}]`;
  assertExactKeys(
    record,
    ['id', 'type', 'groupKey', 'workspaceId', 'projectId', 'agentId', 'notificationId', 'createdAt', 'updatedAt', 'expiresAt'],
    [],
    code,
    label,
  );
  assertOpaque(record.id, code, `${label}.id`);
  if (typeof record.type !== 'string' || !NOTIFICATION_EVENT_TYPES.includes(record.type)) fail(code, `${label}.type is not a known event type`);
  assertOpaque(record.groupKey, code, `${label}.groupKey`);
  assertOpaque(record.workspaceId, code, `${label}.workspaceId`);
  nullableOpaque(record.projectId, code, `${label}.projectId`);
  nullableOpaque(record.agentId, code, `${label}.agentId`);
  assertOpaque(record.notificationId, code, `${label}.notificationId`);
  const createdAt = assertTimestamp(record.createdAt, code, `${label}.createdAt`);
  const updatedAt = assertTimestamp(record.updatedAt, code, `${label}.updatedAt`);
  const expiresAt = assertTimestamp(record.expiresAt, code, `${label}.expiresAt`);
  if (updatedAt < createdAt) fail(code, `${label}.updatedAt precedes createdAt`);
  if (expiresAt < createdAt) fail(code, `${label}.expiresAt precedes createdAt`);
  return {
    id: record.id,
    type: record.type,
    groupKey: record.groupKey,
    workspaceId: record.workspaceId,
    projectId: record.projectId ?? null,
    agentId: record.agentId ?? null,
    notificationId: record.notificationId,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    expiresAt: record.expiresAt,
  };
}

function normalizeDigestItem(record, index) {
  const code = 'invalid_state';
  const label = `digestItems[${index}]`;
  assertExactKeys(
    record,
    ['id', 'notificationId', 'eventId', 'type', 'workspaceId', 'projectId', 'agentId', 'queuedAt', 'dueAt'],
    [],
    code,
    label,
  );
  assertOpaque(record.id, code, `${label}.id`);
  assertOpaque(record.notificationId, code, `${label}.notificationId`);
  assertOpaque(record.eventId, code, `${label}.eventId`);
  if (typeof record.type !== 'string' || !NOTIFICATION_EVENT_TYPES.includes(record.type)) fail(code, `${label}.type is not a known event type`);
  assertOpaque(record.workspaceId, code, `${label}.workspaceId`);
  nullableOpaque(record.projectId, code, `${label}.projectId`);
  nullableOpaque(record.agentId, code, `${label}.agentId`);
  const queuedAt = assertTimestamp(record.queuedAt, code, `${label}.queuedAt`);
  const dueAt = assertTimestamp(record.dueAt, code, `${label}.dueAt`);
  if (dueAt < queuedAt) fail(code, `${label}.dueAt precedes queuedAt`);
  return {
    id: record.id,
    notificationId: record.notificationId,
    eventId: record.eventId,
    type: record.type,
    workspaceId: record.workspaceId,
    projectId: record.projectId ?? null,
    agentId: record.agentId ?? null,
    queuedAt: record.queuedAt,
    dueAt: record.dueAt,
  };
}

function normalizeActionRecord(record, index) {
  const code = 'invalid_state';
  const label = `actions[${index}]`;
  assertExactKeys(
    record,
    ['id', 'notificationId', 'kind', 'createdAt', 'expiresAt', 'consumedAt'],
    [],
    code,
    label,
  );
  assertOpaque(record.id, code, `${label}.id`);
  assertOpaque(record.notificationId, code, `${label}.notificationId`);
  if (typeof record.kind !== 'string' || !NOTIFICATION_ACTION_KINDS.includes(record.kind)) {
    fail(code, `${label}.kind is not a supported notification action`);
  }
  const createdAt = assertTimestamp(record.createdAt, code, `${label}.createdAt`);
  const expiresAt = assertTimestamp(record.expiresAt, code, `${label}.expiresAt`);
  if (expiresAt < createdAt) fail(code, `${label}.expiresAt precedes createdAt`);
  if (record.consumedAt !== null) assertTimestamp(record.consumedAt, code, `${label}.consumedAt`);
  return {
    id: record.id,
    notificationId: record.notificationId,
    kind: record.kind,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
    consumedAt: record.consumedAt,
  };
}

/**
 * Strictly validate a notification-evaluator state document. Schema, bounds,
 * timestamps, enums, derived action ids and cross references are all checked
 * (throw NotificationPolicyError code `invalid_state`). Returns a fresh plain
 * JSON clone; the input is never mutated.
 */
export function validateNotificationState(state) {
  const code = 'invalid_state';
  assertExactKeys(
    state,
    ['schema', 'schemaVersion', 'accountId', 'authEpoch', 'switchedAt', 'notifications', 'groups', 'digestItems', 'actions'],
    [],
    code,
    'state',
  );
  if (state.schema !== NOTIFICATION_STATE_SCHEMA) fail(code, `state.schema must be "${NOTIFICATION_STATE_SCHEMA}"`);
  if (state.schemaVersion !== NOTIFICATION_SCHEMA_VERSION) fail(code, `state.schemaVersion must be ${NOTIFICATION_SCHEMA_VERSION}`);
  assertOpaque(state.accountId, code, 'state.accountId');
  assertOpaque(state.authEpoch, code, 'state.authEpoch', NOTIFICATION_LIMITS.authEpochChars);
  if (state.switchedAt !== null) assertTimestamp(state.switchedAt, code, 'state.switchedAt');

  if (!Array.isArray(state.notifications) || state.notifications.length > NOTIFICATION_LIMITS.maxNotifications) {
    fail(code, `state.notifications must be an array of at most ${NOTIFICATION_LIMITS.maxNotifications}`);
  }
  if (!Array.isArray(state.groups) || state.groups.length > NOTIFICATION_LIMITS.maxGroups) {
    fail(code, `state.groups must be an array of at most ${NOTIFICATION_LIMITS.maxGroups}`);
  }
  if (!Array.isArray(state.digestItems) || state.digestItems.length > NOTIFICATION_LIMITS.maxDigestItems) {
    fail(code, `state.digestItems must be an array of at most ${NOTIFICATION_LIMITS.maxDigestItems}`);
  }
  if (!Array.isArray(state.actions) || state.actions.length > NOTIFICATION_LIMITS.maxActions) {
    fail(code, `state.actions must be an array of at most ${NOTIFICATION_LIMITS.maxActions}`);
  }

  const notifications = state.notifications.map(normalizeNotificationRecord);
  const groups = state.groups.map(normalizeGroupRecord);
  const digestItems = state.digestItems.map(normalizeDigestItem);
  const actions = state.actions.map(normalizeActionRecord);

  const byId = new Map();
  for (const notification of notifications) {
    if (byId.has(notification.id)) fail(code, `duplicate notification id ${notification.id}`);
    byId.set(notification.id, notification);
  }
  const groupIds = new Set();
  for (const group of groups) {
    if (groupIds.has(group.id)) fail(code, `duplicate group id ${group.id}`);
    groupIds.add(group.id);
    const notification = byId.get(group.notificationId);
    if (!notification) fail(code, `group ${group.id} references an unknown notification`);
    if (notification.type !== group.type) fail(code, `group ${group.id} type does not match its notification`);
    if (notification.workspaceId !== group.workspaceId) fail(code, `group ${group.id} workspace does not match its notification`);
    if (notification.projectId !== group.projectId) fail(code, `group ${group.id} project does not match its notification`);
    if (notification.agentId !== group.agentId) fail(code, `group ${group.id} agent does not match its notification`);
  }
  const digestIds = new Set();
  for (const item of digestItems) {
    if (digestIds.has(item.id)) fail(code, `duplicate digest item id ${item.id}`);
    digestIds.add(item.id);
    if (item.id !== digestItemIdFor(item.notificationId)) fail(code, `digest item ${item.id} is not derived from its notification id`);
    const notification = byId.get(item.notificationId);
    if (!notification) fail(code, `digest item ${item.id} references an unknown notification`);
    if (notification.type !== item.type || notification.eventId !== item.eventId) {
      fail(code, `digest item ${item.id} does not match its notification`);
    }
  }
  const actionIds = new Set();
  for (const action of actions) {
    if (actionIds.has(action.id)) fail(code, `duplicate action id ${action.id}`);
    actionIds.add(action.id);
    const notification = byId.get(action.notificationId);
    if (!notification) fail(code, `action ${action.id} references an unknown notification`);
    if (!NOTIFICATION_EVENT_PROFILES[notification.type].actions.includes(action.kind)) {
      fail(code, `action ${action.id} kind is not allowed for ${notification.type}`);
    }
    if (action.id !== actionIdFor(action.notificationId, action.kind)) {
      fail(code, `action ${action.id} is not derived from its notification id and kind`);
    }
  }

  return {
    schema: NOTIFICATION_STATE_SCHEMA,
    schemaVersion: NOTIFICATION_SCHEMA_VERSION,
    accountId: state.accountId,
    authEpoch: state.authEpoch,
    switchedAt: state.switchedAt,
    notifications,
    groups,
    digestItems,
    actions,
  };
}

/** Create an empty evaluator state bound to one account + auth epoch. */
export function createNotificationState({ accountId, authEpoch } = {}) {
  const code = 'invalid_argument';
  const state = {
    schema: NOTIFICATION_STATE_SCHEMA,
    schemaVersion: NOTIFICATION_SCHEMA_VERSION,
    accountId: assertOpaque(accountId, code, 'accountId'),
    authEpoch: assertOpaque(authEpoch, code, 'authEpoch', NOTIFICATION_LIMITS.authEpochChars),
    switchedAt: null,
    notifications: [],
    groups: [],
    digestItems: [],
    actions: [],
  };
  return state;
}

/** Canonical JSON serialization of evaluator state (validated first). */
export function serializeNotificationState(state) {
  const normalized = validateNotificationState(state);
  const text = JSON.stringify(normalized);
  if (Buffer.byteLength(text, 'utf8') > NOTIFICATION_LIMITS.maxStateBytes) {
    fail('payload_too_large', `serialized notification state exceeds ${NOTIFICATION_LIMITS.maxStateBytes} bytes`);
  }
  return text;
}

export function deserializeNotificationState(text) {
  if (typeof text !== 'string') fail('invalid_state', 'serialized notification state must be a string');
  if (Buffer.byteLength(text, 'utf8') > NOTIFICATION_LIMITS.maxStateBytes) {
    fail('payload_too_large', `serialized notification state exceeds ${NOTIFICATION_LIMITS.maxStateBytes} bytes`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail('invalid_state', 'serialized notification state is not valid JSON');
  }
  return validateNotificationState(parsed);
}

// ---------------------------------------------------------------------------
// Authorization recheck hook
// ---------------------------------------------------------------------------

function normalizeAuthorizationResult(raw) {
  if (raw && typeof raw.then === 'function') {
    // Attach a no-op rejection handler so a rejected async hook cannot surface
    // as an unhandled rejection while we fail closed synchronously.
    try { raw.then(() => {}, () => {}); } catch { /* ignore thenable errors */ }
    fail('async_authorization_not_supported', 'authorize must be synchronous and return a decision, not a Promise');
  }
  if (raw === true) return { allowed: true, code: 'allowed' };
  if (raw === false) return { allowed: false, code: 'authorization_denied' };
  if (raw && typeof raw === 'object') {
    if (raw.allowed === true) {
      return { allowed: true, code: typeof raw.code === 'string' && HOOK_CODE_RE.test(raw.code) ? raw.code : 'allowed' };
    }
    if (raw.allowed === false) {
      return { allowed: false, code: typeof raw.code === 'string' && HOOK_CODE_RE.test(raw.code) ? raw.code : 'authorization_denied' };
    }
  }
  return { allowed: false, code: 'authorization_denied' };
}

function runAuthorizationHook(authorize, context) {
  if (typeof authorize !== 'function') {
    fail('authorization_required', 'a synchronous authorize(context) recheck hook is required; deny by default');
  }
  let raw;
  try {
    raw = authorize(Object.freeze({ ...context }));
  } catch {
    // Fail closed; never surface a hook error message (it may contain private data).
    return { allowed: false, code: 'authorization_error' };
  }
  return normalizeAuthorizationResult(raw);
}

// ---------------------------------------------------------------------------
// Bounds
// ---------------------------------------------------------------------------

function enforceStateBounds(state) {
  while (state.notifications.length > NOTIFICATION_LIMITS.maxNotifications) {
    const removed = state.notifications.shift();
    state.groups = state.groups.filter((group) => group.notificationId !== removed.id);
    state.digestItems = state.digestItems.filter((item) => item.notificationId !== removed.id);
    state.actions = state.actions.filter((action) => action.notificationId !== removed.id);
  }
  while (state.actions.length > NOTIFICATION_LIMITS.maxActions) {
    const consumedIndex = state.actions.findIndex((action) => action.consumedAt !== null);
    state.actions.splice(consumedIndex >= 0 ? consumedIndex : 0, 1);
  }
  while (state.groups.length > NOTIFICATION_LIMITS.maxGroups) state.groups.shift();
  while (state.digestItems.length > NOTIFICATION_LIMITS.maxDigestItems) state.digestItems.shift();
  return state;
}

function actionDescriptors(actions) {
  return actions.map((action) => ({ id: action.id, kind: action.kind, expiresAt: action.expiresAt }));
}

/**
 * Evaluate one notification event against preferences, permission/opt-in, the
 * quiet-hours window, dedupe/group windows and an authorization recheck hook.
 * Pure: `state` is not mutated; the returned `state` is the next state (or an
 * equal clone on rejection).
 *
 * Decision `code` is one of:
 *   accepted | grouped | duplicate | muted | stale_event | event_in_future |
 *   account_mismatch | authorization_required (thrown) | <hook code> |
 *   authorization_denied | authorization_error
 *
 * Accepted deliveries:
 *   - in_app: generic copy + opaque resource refs + action descriptors.
 *   - desktop: generic title-only lock-screen copy + action descriptors; no
 *     resource ids, no counts, no free-form content.
 *   - digest: queued (not delivered); `digestQueued` is the queue item.
 * Channel semantics: `digest: true` supersedes immediate `desktop` for that
 * event type (in-app is still immediate); quiet hours suppress desktop unless
 * the type is in quietHours.bypassEventTypes; desktop also requires opt-in and
 * an `authorized`/`provisional` OS permission.
 */
export function evaluateNotification(stateInput, params = {}) {
  const state = validateNotificationState(stateInput);
  const {
    event: rawEvent,
    preferences: rawPreferences,
    permission,
    optIn = false,
    now,
    authorize,
    lastRequestedAt = null,
  } = params;

  const event = validateNotificationEvent(rawEvent);
  const nowMs = assertTimestamp(now, 'invalid_now', 'now');
  const permissionEval = evaluatePermission({ permission, optIn, now, lastRequestedAt });
  const policy = resolveNotificationPolicy(rawPreferences, {
    accountId: event.accountId,
    workspaceId: event.workspaceId,
    projectId: event.projectId,
    agentId: event.agentId,
  });
  const profile = NOTIFICATION_EVENT_PROFILES[event.type];
  const effective = policy.channelsByType[event.type];

  const makeResult = (overrides = {}) => ({
    ok: false,
    code: 'rejected',
    state,
    notification: null,
    actions: [],
    deliveries: [],
    digestQueued: null,
    suppressed: [],
    duplicateOf: null,
    grouped: false,
    groupId: null,
    permission: permissionEval,
    authorization: null,
    ...overrides,
  });

  if (state.accountId !== event.accountId) return makeResult({ code: 'account_mismatch' });

  const occurredMs = Date.parse(event.occurredAt);
  if (occurredMs > nowMs) return makeResult({ code: 'event_in_future' });
  if (nowMs - occurredMs > profile.maxAgeMs) return makeResult({ code: 'stale_event' });

  if (!effective.in_app && !effective.desktop && !effective.digest) {
    return makeResult({
      code: 'muted',
      suppressed: NOTIFICATION_CHANNELS.map((channel) => ({ channel, reason: 'muted' })),
    });
  }

  const authz = runAuthorizationHook(authorize, {
    phase: 'delivery',
    accountId: state.accountId,
    authEpoch: state.authEpoch,
    eventId: event.id,
    eventType: event.type,
    workspaceId: event.workspaceId,
    projectId: event.projectId,
    agentId: event.agentId,
    resourceId: event.resourceId,
    occurredAt: event.occurredAt,
  });
  if (!authz.allowed) return makeResult({ code: authz.code, authorization: authz });

  // Idempotency: an event id may be used exactly once.
  const sameEvent = state.notifications.find((notification) => notification.eventId === event.id);
  if (sameEvent) {
    return makeResult({ code: 'duplicate', duplicateOf: sameEvent.id, authorization: authz });
  }

  // Semantic dedupe: same type + opaque dedupeKey inside its window.
  if (event.dedupeKey !== null) {
    for (let index = state.notifications.length - 1; index >= 0; index -= 1) {
      const candidate = state.notifications[index];
      if (candidate.type !== event.type || candidate.dedupeKey !== event.dedupeKey) continue;
      if (candidate.status !== 'active') continue;
      const createdMs = Date.parse(candidate.createdAt);
      if (nowMs >= createdMs && nowMs <= Date.parse(candidate.expiresAt) && nowMs - createdMs <= profile.dedupeWindowMs) {
        return makeResult({ code: 'duplicate', duplicateOf: candidate.id, authorization: authz });
      }
    }
  }

  // Grouping: same type + group key inside the same fixed epoch-aligned bucket.
  const bucket = Math.floor(nowMs / profile.groupWindowMs);
  const groupKey = event.groupKey ?? event.resourceId ?? event.dedupeKey ?? event.id;
  const groupId = groupIdFor(state.accountId, state.authEpoch, event.type, groupKey, bucket);
  const existingGroup = state.groups.find((group) => group.id === groupId);
  if (existingGroup) {
    const notificationIndex = state.notifications.findIndex((notification) => notification.id === existingGroup.notificationId);
    if (notificationIndex >= 0) {
      const existing = state.notifications[notificationIndex];
      if (existing.status === 'active' && nowMs >= Date.parse(existing.createdAt) && nowMs <= Date.parse(existing.expiresAt)) {
        const candidateExpiry = Math.max(Date.parse(existing.expiresAt), occurredMs + profile.ttlMs);
        const updated = {
          ...existing,
          version: existing.version + 1,
          count: existing.count + 1,
          updatedAt: now,
          expiresAt: new Date(candidateExpiry).toISOString(),
          eventIds: [...existing.eventIds, event.id].slice(-NOTIFICATION_LIMITS.maxEventIds),
        };
        state.notifications[notificationIndex] = updated;
        const groupIndex = state.groups.findIndex((group) => group.id === groupId);
        state.groups[groupIndex] = { ...existingGroup, updatedAt: now, expiresAt: updated.expiresAt };
        const suppressed = NOTIFICATION_CHANNELS
          .map((channel) => ({ channel, reason: effective[channel] ? 'grouped' : 'muted' }))
          .filter((entry) => entry.reason !== 'muted');
        return makeResult({
          ok: true,
          code: 'grouped',
          state,
          notification: updated,
          actions: actionDescriptors(
            state.actions.filter((action) => action.notificationId === existing.id),
          ),
          suppressed,
          grouped: true,
          groupId,
          authorization: authz,
        });
      }
    }
  }

  const notificationId = notificationIdFor(state.accountId, state.authEpoch, event.id);
  if (state.notifications.some((notification) => notification.id === notificationId)) {
    return makeResult({ code: 'duplicate', duplicateOf: notificationId, authorization: authz });
  }

  const expiresAtMs = occurredMs + profile.ttlMs;
  const expiresAt = new Date(expiresAtMs).toISOString();
  const record = {
    id: notificationId,
    eventId: event.id,
    type: event.type,
    workspaceId: event.workspaceId,
    projectId: event.projectId,
    agentId: event.agentId,
    resourceId: event.resourceId,
    dedupeKey: event.dedupeKey,
    groupId,
    version: 1,
    count: 1,
    status: 'active',
    createdAt: now,
    updatedAt: now,
    occurredAt: event.occurredAt,
    expiresAt,
    eventIds: [event.id],
  };
  const actionExpiresAt = new Date(Math.min(nowMs + profile.actionTtlMs, expiresAtMs)).toISOString();
  const actionRecords = profile.actions.map((kind) => ({
    id: actionIdFor(notificationId, kind),
    notificationId,
    kind,
    createdAt: now,
    expiresAt: actionExpiresAt,
    consumedAt: null,
  }));
  const descriptors = actionDescriptors(actionRecords);

  const deliveries = [];
  const suppressed = [];

  if (effective.in_app) {
    deliveries.push({
      channel: 'in_app',
      notificationId,
      type: event.type,
      version: 1,
      count: 1,
      createdAt: now,
      expiresAt,
      copy: { title: profile.copy.title, body: profile.copy.body },
      actions: descriptors,
      resource: {
        workspaceId: event.workspaceId,
        projectId: event.projectId,
        agentId: event.agentId,
        resourceId: event.resourceId,
      },
    });
  } else {
    suppressed.push({ channel: 'in_app', reason: 'muted' });
  }

  let digestQueued = null;
  if (effective.digest) {
    digestQueued = {
      id: digestItemIdFor(notificationId),
      notificationId,
      eventId: event.id,
      type: event.type,
      workspaceId: event.workspaceId,
      projectId: event.projectId,
      agentId: event.agentId,
      queuedAt: now,
      dueAt: new Date(nowMs + policy.digest.windowMinutes * MINUTE).toISOString(),
    };
  } else {
    suppressed.push({ channel: 'digest', reason: 'muted' });
  }

  if (!effective.desktop) {
    suppressed.push({ channel: 'desktop', reason: 'muted' });
  } else if (effective.digest) {
    suppressed.push({ channel: 'desktop', reason: 'digest' });
  } else if (
    policy.quietHours.enabled
    && !policy.quietHours.bypassEventTypes.includes(event.type)
    && isWithinQuietHours(now, policy.quietHours)
  ) {
    suppressed.push({ channel: 'desktop', reason: 'quiet_hours' });
  } else if (!permissionEval.desktopAllowed) {
    suppressed.push({ channel: 'desktop', reason: permissionEval.reason });
  } else {
    deliveries.push({
      channel: 'desktop',
      notificationId,
      type: event.type,
      version: 1,
      count: 1,
      createdAt: now,
      expiresAt,
      // Lock-screen payload: title-only generic copy + opaque notification and
      // action ids. No resource ids, counts, names or free-form content.
      copy: { title: profile.lockScreen.title, body: profile.lockScreen.body },
      actions: descriptors.map(({ id, kind }) => ({ id, kind })),
    });
  }
  suppressed.sort(
    (a, b) => NOTIFICATION_CHANNELS.indexOf(a.channel) - NOTIFICATION_CHANNELS.indexOf(b.channel),
  );

  state.notifications.push(record);
  state.actions.push(...actionRecords);
  state.groups = state.groups.filter((group) => group.id !== groupId);
  state.groups.push({
    id: groupId,
    type: event.type,
    groupKey,
    workspaceId: event.workspaceId,
    projectId: event.projectId,
    agentId: event.agentId,
    notificationId,
    createdAt: now,
    updatedAt: now,
    expiresAt,
  });
  if (digestQueued) state.digestItems.push(digestQueued);
  enforceStateBounds(state);

  return makeResult({
    ok: true,
    code: 'accepted',
    state,
    notification: record,
    actions: descriptors,
    deliveries,
    digestQueued,
    suppressed,
    groupId,
    authorization: authz,
  });
}

/**
 * Flush due digest items. Re-checks authorization for every due notification
 * and drops items that are expired, inactive, unauthorized or fail their hook.
 * Returns deterministic per-workspace digest summaries built only from generic
 * copy + counts + opaque ids. Does not read or change OS permission state: a
 * host that surfaces digests as desktop notifications must still apply
 * evaluatePermission (digest items themselves are not permission-gated here).
 */
export function flushDigest(stateInput, { now, authorize } = {}) {
  const state = validateNotificationState(stateInput);
  const nowMs = assertTimestamp(now, 'invalid_now', 'now');
  if (typeof authorize !== 'function') fail('authorization_required', 'a synchronous authorize(context) recheck hook is required; deny by default');

  const due = [];
  const remaining = [];
  for (const item of state.digestItems) {
    if (Date.parse(item.dueAt) <= nowMs) due.push(item);
    else remaining.push(item);
  }
  state.digestItems = remaining;

  const suppressed = [];
  const authorized = [];
  for (const item of due) {
    const notification = state.notifications.find((candidate) => candidate.id === item.notificationId);
    if (!notification) {
      suppressed.push({ digestItemId: item.id, notificationId: item.notificationId, reason: 'notification_not_found' });
      continue;
    }
    if (notification.status !== 'active') {
      suppressed.push({ digestItemId: item.id, notificationId: item.notificationId, reason: 'notification_inactive' });
      continue;
    }
    if (nowMs > Date.parse(notification.expiresAt)) {
      suppressed.push({ digestItemId: item.id, notificationId: item.notificationId, reason: 'notification_expired' });
      continue;
    }
    const authz = runAuthorizationHook(authorize, {
      phase: 'digest',
      accountId: state.accountId,
      authEpoch: state.authEpoch,
      notificationId: notification.id,
      eventId: notification.eventId,
      eventType: notification.type,
      workspaceId: notification.workspaceId,
      projectId: notification.projectId,
      agentId: notification.agentId,
      resourceId: notification.resourceId,
      notificationVersion: notification.version,
    });
    if (!authz.allowed) {
      suppressed.push({ digestItemId: item.id, notificationId: item.notificationId, reason: authz.code });
      continue;
    }
    authorized.push({ item, notification });
  }

  const byWorkspace = new Map();
  for (const entry of authorized) {
    const key = entry.notification.workspaceId;
    if (!byWorkspace.has(key)) byWorkspace.set(key, []);
    byWorkspace.get(key).push(entry);
  }
  const digests = [];
  for (const workspaceId of [...byWorkspace.keys()].sort()) {
    const entries = byWorkspace.get(workspaceId);
    const countsByType = {};
    let count = 0;
    const notificationIds = [];
    const itemIds = [];
    for (const type of NOTIFICATION_EVENT_TYPES) {
      const matching = entries.filter((entry) => entry.notification.type === type);
      if (matching.length === 0) continue;
      const typeCount = matching.reduce((sum, entry) => sum + entry.notification.count, 0);
      countsByType[type] = typeCount;
      count += typeCount;
    }
    for (const entry of entries) {
      if (!notificationIds.includes(entry.notification.id)) notificationIds.push(entry.notification.id);
      itemIds.push(entry.item.id);
    }
    digests.push({
      id: digestIdFor(state.accountId, state.authEpoch, workspaceId, itemIds),
      accountId: state.accountId,
      authEpoch: state.authEpoch,
      workspaceId,
      count,
      countsByType,
      notificationIds,
      itemIds,
      createdAt: now,
      copy: { title: NOTIFICATION_DIGEST_COPY.title(count), body: NOTIFICATION_DIGEST_COPY.body },
    });
  }

  return { state, digests, suppressed };
}

/**
 * Request a user action from an active notification. The request names the
 * exact notification snapshot (notificationVersion) and the opaque actionId.
 * Rechecks account, auth epoch, existence, replay, staleness (version/expiry),
 * notification status, and calls the synchronous authorize hook (phase
 * `action`) before consuming the action. Denials return `{ ok:false, code }`
 * with an unchanged state.
 *
 * Denial codes: account_mismatch | epoch_mismatch | notification_not_found |
 * action_not_found | action_already_used | stale_notification |
 * notification_expired | action_expired | notification_inactive | hook code
 * (authorization_denied / authorization_error by default).
 * Success: `{ ok:true, code:'action_allowed', effect:'acted'|'dismissed' }`.
 * A successful action bumps the notification version and status; all other
 * snapshots/actions for it become stale.
 */
export function requestAction(stateInput, request = {}) {
  const state = validateNotificationState(stateInput);
  const code = 'invalid_action_request';
  assertExactKeys(
    request,
    ['accountId', 'authEpoch', 'notificationId', 'actionId', 'notificationVersion', 'now'],
    ['authorize'],
    code,
    'action request',
  );
  assertOpaque(request.accountId, code, 'request.accountId');
  assertOpaque(request.authEpoch, code, 'request.authEpoch', NOTIFICATION_LIMITS.authEpochChars);
  assertOpaque(request.notificationId, code, 'request.notificationId');
  assertOpaque(request.actionId, code, 'request.actionId');
  if (!isInt(request.notificationVersion, 1, Number.MAX_SAFE_INTEGER)) {
    fail(code, 'request.notificationVersion must be a positive integer');
  }
  const nowMs = assertTimestamp(request.now, 'invalid_now', 'request.now');

  const result = (overrides = {}) => ({
    ok: false,
    code: 'rejected',
    state,
    notification: null,
    action: null,
    authorization: null,
    effect: null,
    ...overrides,
  });

  if (request.accountId !== state.accountId) return result({ code: 'account_mismatch' });
  if (request.authEpoch !== state.authEpoch) return result({ code: 'epoch_mismatch' });

  const notification = state.notifications.find((candidate) => candidate.id === request.notificationId);
  if (!notification) return result({ code: 'notification_not_found' });
  const actionIndex = state.actions.findIndex(
    (candidate) => candidate.id === request.actionId && candidate.notificationId === notification.id,
  );
  if (actionIndex < 0) return result({ code: 'action_not_found' });
  const action = state.actions[actionIndex];
  if (action.consumedAt !== null) return result({ code: 'action_already_used', notification });
  if (notification.version !== request.notificationVersion) {
    return result({ code: 'stale_notification', notification });
  }
  if (nowMs < Date.parse(notification.createdAt)) return result({ code: 'stale_notification', notification });
  if (nowMs > Date.parse(notification.expiresAt)) return result({ code: 'notification_expired', notification });
  if (nowMs > Date.parse(action.expiresAt)) return result({ code: 'action_expired', notification, action });
  if (notification.status !== 'active') return result({ code: 'notification_inactive', notification, action });

  const authz = runAuthorizationHook(request.authorize, {
    phase: 'action',
    accountId: state.accountId,
    authEpoch: state.authEpoch,
    notificationId: notification.id,
    eventId: notification.eventId,
    eventType: notification.type,
    workspaceId: notification.workspaceId,
    projectId: notification.projectId,
    agentId: notification.agentId,
    resourceId: notification.resourceId,
    notificationVersion: notification.version,
    actionId: action.id,
    actionKind: action.kind,
  });
  if (!authz.allowed) return result({ code: authz.code, notification, action, authorization: authz });

  const next = state;
  next.actions[actionIndex] = { ...action, consumedAt: request.now };
  const updated = {
    ...notification,
    status: action.kind === 'dismiss' ? 'dismissed' : 'acted',
    version: notification.version + 1,
    updatedAt: request.now,
  };
  const notificationIndex = next.notifications.findIndex((candidate) => candidate.id === notification.id);
  next.notifications[notificationIndex] = updated;
  return result({
    ok: true,
    code: 'action_allowed',
    state: next,
    notification: updated,
    action: { id: action.id, kind: action.kind },
    authorization: authz,
    effect: updated.status,
  });
}

/**
 * Account switch / auth epoch rotation: clear every notification, group,
 * digest queue entry and action belonging to the previous account/session.
 * Returns the ids the host should withdraw from the desktop center. Same
 * account + same epoch is a no-op; a different account or a bumped authEpoch
 * always clears. Old-account events/actions are then rejected with
 * account_mismatch / epoch_mismatch.
 */
export function switchAccount(stateInput, { accountId, authEpoch, now } = {}) {
  const state = validateNotificationState(stateInput);
  const code = 'invalid_argument';
  assertOpaque(accountId, code, 'accountId');
  assertOpaque(authEpoch, code, 'authEpoch', NOTIFICATION_LIMITS.authEpochChars);
  assertTimestamp(now, 'invalid_now', 'now');

  if (state.accountId === accountId && state.authEpoch === authEpoch) {
    return {
      state,
      changed: false,
      cleared: { notifications: 0, groups: 0, digestItems: 0, actions: 0, notificationIds: [] },
    };
  }
  const cleared = {
    notifications: state.notifications.length,
    groups: state.groups.length,
    digestItems: state.digestItems.length,
    actions: state.actions.length,
    notificationIds: state.notifications.map((notification) => notification.id),
  };
  const next = createNotificationState({ accountId, authEpoch });
  next.switchedAt = now;
  return { state: next, changed: true, cleared };
}

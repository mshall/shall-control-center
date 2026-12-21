import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  NotificationPolicyError,
  NOTIFICATION_PREFERENCES_SCHEMA,
  NOTIFICATION_STATE_SCHEMA,
  NOTIFICATION_SCHEMA_VERSION,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_SCOPE_KINDS,
  NOTIFICATION_PERMISSION_STATES,
  NOTIFICATION_ACTION_KINDS,
  NOTIFICATION_PERMISSION_MESSAGES,
  NOTIFICATION_EVENT_PROFILES,
  NOTIFICATION_EVENT_COPY,
  NOTIFICATION_LOCK_SCREEN_COPY,
  NOTIFICATION_DIGEST_COPY,
  NOTIFICATION_LIMITS,
  isOpaqueId,
  createDefaultPreferences,
  validatePreferences,
  serializePreferences,
  deserializePreferences,
  resolveNotificationPolicy,
  validateNotificationEvent,
  validateNotificationState,
  createNotificationState,
  serializeNotificationState,
  deserializeNotificationState,
  localMinuteOfDay,
  isWithinQuietHours,
  evaluatePermission,
  evaluateNotification,
  flushDigest,
  requestAction,
  switchAccount,
} from '../src/notificationPolicy.js';

const ACCOUNT = 'acct_a';
const EPOCH = 'epoch_1';
const WORKSPACE = 'ws_a';
const T0 = '2026-12-21T18:00:00.000Z';
const T0_MS = Date.parse(T0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const at = (ms) => new Date(T0_MS + ms).toISOString();

const allowAll = () => true;
const DEFAULTS = createDefaultPreferences({ updatedAt: T0 });

function expectCode(code) {
  return (error) => {
    assert.ok(error instanceof NotificationPolicyError, `expected NotificationPolicyError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, `expected code ${code}, got ${error.code}: ${error.message}`);
    return true;
  };
}
function assertCode(fn, code) {
  assert.throws(fn, expectCode(code));
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

function makePrefs({ scopes = [], quietHours = {}, digest = {} } = {}) {
  return validatePreferences({
    schema: NOTIFICATION_PREFERENCES_SCHEMA,
    schemaVersion: NOTIFICATION_SCHEMA_VERSION,
    revision: 1,
    updatedAt: T0,
    quietHours: { enabled: false, start: '22:00', end: '07:00', timeZone: 'UTC', bypassEventTypes: [], ...quietHours },
    digest: { windowMinutes: 60, ...digest },
    scopes,
  });
}

function freshState(accountId = ACCOUNT, authEpoch = EPOCH) {
  return createNotificationState({ accountId, authEpoch });
}

function eventOf(id, overrides = {}) {
  return { id, type: 'completed_work', occurredAt: T0, accountId: ACCOUNT, workspaceId: WORKSPACE, ...overrides };
}

function runEval(state, event, options = {}) {
  const {
    preferences = DEFAULTS,
    permission = 'authorized',
    optIn = true,
    now = T0,
    authorize = allowAll,
    lastRequestedAt = null,
  } = options;
  return evaluateNotification(state, { event, preferences, permission, optIn, now, authorize, lastRequestedAt });
}

function actionOf(accepted, kind) {
  const inApp = accepted.deliveries.find((delivery) => delivery.channel === 'in_app');
  return inApp.actions.find((action) => action.kind === kind);
}

function actionRequest(state, accepted, kind, options = {}) {
  return requestAction(state, {
    accountId: options.accountId ?? ACCOUNT,
    authEpoch: options.authEpoch ?? EPOCH,
    notificationId: options.notificationId ?? accepted.notification.id,
    actionId: options.actionId ?? actionOf(accepted, kind).id,
    notificationVersion: options.notificationVersion ?? accepted.notification.version,
    now: options.now ?? T0,
    authorize: options.authorize ?? allowAll,
  });
}

function acceptedEvent(overrides = {}, options = {}) {
  const state = options.state ?? freshState();
  const accepted = runEval(state, eventOf('evt_1', overrides), options);
  assert.equal(accepted.ok, true, `expected accepted, got ${accepted.code}`);
  return accepted;
}

// ---------------------------------------------------------------------------
// Catalogue, copy and content-free payloads
// ---------------------------------------------------------------------------

test('event-type catalogue covers the required eight and defaults to immediate in-app + desktop', () => {
  assert.deepEqual([...NOTIFICATION_EVENT_TYPES], [
    'completed_work', 'blocked', 'provider_exhaustion', 'handoff',
    'review_request', 'failed_build', 'important_remote_event', 'recovery',
  ]);
  assert.deepEqual([...NOTIFICATION_CHANNELS], ['in_app', 'desktop', 'digest']);
  assert.deepEqual([...NOTIFICATION_SCOPE_KINDS], ['user', 'workspace', 'project', 'agent']);
  assert.deepEqual([...NOTIFICATION_PERMISSION_STATES], ['not_determined', 'authorized', 'denied', 'restricted', 'provisional']);
  for (const type of NOTIFICATION_EVENT_TYPES) {
    const profile = NOTIFICATION_EVENT_PROFILES[type];
    assert.equal(Object.isFrozen(profile), true);
    assert.equal(Object.isFrozen(profile.channels), true);
    assert.equal(Object.isFrozen(profile.actions), true);
    assert.deepEqual({ ...profile.channels }, { in_app: true, desktop: true, digest: false });
    assert.ok(profile.actions.length > 0);
    for (const kind of profile.actions) assert.ok(NOTIFICATION_ACTION_KINDS.includes(kind));
    assert.equal(typeof profile.copy.title, 'string');
    assert.ok(profile.copy.title.length > 0);
    assert.equal(profile.lockScreen.title, profile.copy.title);
    assert.equal(profile.lockScreen.body, '');
    assert.equal(NOTIFICATION_EVENT_COPY[type].title, profile.copy.title);
    assert.equal(NOTIFICATION_LOCK_SCREEN_COPY[type].body, '');
    assert.ok(profile.maxAgeMs > 0 && profile.ttlMs > 0 && profile.actionTtlMs > 0);
    assert.ok(profile.dedupeWindowMs > 0 && profile.groupWindowMs > 0);
    // Copy is generic: it never interpolates identifiers or content.
    assert.doesNotMatch(JSON.stringify(profile.copy), /ws_|acct_|ntf_|act_|title:/);
  }
  assert.equal(NOTIFICATION_DIGEST_COPY.title(1), '1 update ready');
  assert.equal(NOTIFICATION_DIGEST_COPY.title(4), '4 updates ready');
  assert.ok(Object.values(NOTIFICATION_PERMISSION_MESSAGES).every((message) => typeof message === 'string' && message.length > 0));
});

test('every event type evaluates with generic copy and no content-bearing fields', () => {
  for (const [index, type] of NOTIFICATION_EVENT_TYPES.entries()) {
    const result = runEval(freshState(), eventOf(`evt_all_${index}`, { type }));
    assert.equal(result.ok, true);
    assert.equal(result.code, 'accepted');
    const inApp = result.deliveries.find((delivery) => delivery.channel === 'in_app');
    const desktop = result.deliveries.find((delivery) => delivery.channel === 'desktop');
    assert.deepEqual(inApp.copy, { ...NOTIFICATION_EVENT_PROFILES[type].copy });
    assert.deepEqual(desktop.copy, { ...NOTIFICATION_EVENT_PROFILES[type].lockScreen });
    assert.equal(desktop.copy.body, '');
    assert.equal(Object.hasOwn(result.notification, 'title'), false);
    assert.equal(Object.hasOwn(result.notification, 'body'), false);
    assert.equal(Object.hasOwn(result.notification, 'summary'), false);
    assert.doesNotMatch(JSON.stringify(result.notification), /"title"|"body"|"summary"/);
    assert.doesNotThrow(() => validateNotificationState(result.state));
    assert.equal(actionOf(result, 'open').kind, 'open');
  }
});

// ---------------------------------------------------------------------------
// Preferences validation and serialization
// ---------------------------------------------------------------------------

test('default preferences are canonical, deterministic and round-trip through JSON', () => {
  const prefs = createDefaultPreferences({ updatedAt: T0 });
  assert.deepEqual(prefs, validatePreferences(prefs));
  assert.deepEqual(Object.keys(prefs), ['schema', 'schemaVersion', 'revision', 'updatedAt', 'quietHours', 'digest', 'scopes']);
  assert.equal(prefs.schema, NOTIFICATION_PREFERENCES_SCHEMA);
  assert.equal(prefs.schemaVersion, NOTIFICATION_SCHEMA_VERSION);
  assert.equal(prefs.revision, 1);
  assert.equal(prefs.quietHours.enabled, false);
  assert.deepEqual(prefs.scopes, []);
  const text = serializePreferences(prefs);
  assert.equal(text, serializePreferences(validatePreferences(prefs)));
  assert.deepEqual(deserializePreferences(text), prefs);
  assert.equal(serializePreferences(deserializePreferences(text)), text);
  assertCode(() => createDefaultPreferences(), 'invalid_preferences');
  assertCode(() => createDefaultPreferences({ updatedAt: 'not-a-date' }), 'invalid_preferences');
});

test('preference canonicalization sorts scopes and normalizes optional bypassEventTypes', () => {
  const entryA = { scope: 'agent', scopeId: 'agent_1', channels: { desktop: false } };
  const entryB = { scope: 'user', scopeId: 'acct_a', channels: { digest: true } };
  const forward = makePrefs({ scopes: [entryA, entryB] });
  const reversed = validatePreferences({
    ...makePrefs({ scopes: [entryB, entryA] }),
    // deliberately wrong order in the raw document
    scopes: [entryA, entryB],
  });
  assert.deepEqual(forward.scopes.map((entry) => entry.scope), ['user', 'agent']);
  assert.equal(serializePreferences(forward), serializePreferences(reversed));
  // bypassEventTypes omitted -> normalized to [] and stable across a round trip.
  const raw = JSON.parse(serializePreferences(makePrefs()));
  delete raw.quietHours.bypassEventTypes;
  const normalized = validatePreferences(raw);
  assert.deepEqual(normalized.quietHours.bypassEventTypes, []);
  assert.deepEqual(deserializePreferences(serializePreferences(normalized)), normalized);
});

test('preference validation rejects malformed, unknown, oversized or privacy-smuggling shapes', () => {
  const base = JSON.parse(serializePreferences(makePrefs()));
  const mutate = (patch) => ({ ...structuredClone(base), ...patch });
  // Raw (unvalidated) scope candidates: build the document by hand so an
  // invalid entry throws inside validatePreferences, not during construction.
  const rawScopes = (scopes) => ({ ...structuredClone(base), scopes });
  const scope = (extra) => rawScopes([{ scope: 'user', scopeId: ACCOUNT, ...extra }]);

  const invalid = [
    mutate({ schema: 'other-schema' }),
    mutate({ schemaVersion: 2 }),
    mutate({ revision: -1 }),
    mutate({ updatedAt: '2026-12-21T18:00:00Z' }),
    mutate({ title: 'private title' }),
    mutate({ scopes: 'not-an-array' }),
    mutate({ quietHours: { ...base.quietHours, start: '24:00' } }),
    mutate({ quietHours: { ...base.quietHours, start: '7:00' } }),
    mutate({ quietHours: { ...base.quietHours, enabled: true, start: '07:00', end: '07:00' } }),
    mutate({ quietHours: { ...base.quietHours, timeZone: 'Mars/Phobos' } }),
    mutate({ quietHours: { ...base.quietHours, bypassEventTypes: ['not_a_type'] } }),
    mutate({ quietHours: { ...base.quietHours, bypassEventTypes: ['blocked', 'blocked'] } }),
    mutate({ digest: { windowMinutes: 0 } }),
    mutate({ digest: { windowMinutes: 1441 } }),
    mutate({ digest: { windowMinutes: 1.5 } }),
    mutate({ digest: { windowMinutes: 60, body: 'smuggled' } }),
    scope({ channels: { desktop: 'yes' } }),
    scope({ channels: { sms: true } }),
    scope({ channels: {} }),
    scope({ events: {} }),
    scope({ events: { not_event: { channels: { desktop: true } } } }),
    scope({ events: { blocked: { channels: { desktop: true }, title: 'secret' } } }),
    scope({ channels: { desktop: true }, extra: 'field' }),
    rawScopes([
      { scope: 'user', scopeId: ACCOUNT, channels: { desktop: true } },
      { scope: 'user', scopeId: ACCOUNT, channels: { desktop: false } },
    ]),
    rawScopes([{ scope: 'user', scopeId: 'has space', channels: { desktop: true } }]),
    rawScopes([{ scope: 'team', scopeId: 'team_1', channels: { desktop: true } }]),
    rawScopes([{ scope: 'user', scopeId: ACCOUNT }]),
  ];
  for (const candidate of invalid) assertCode(() => validatePreferences(candidate), 'invalid_preferences');

  assertCode(() => deserializePreferences('{not json'), 'invalid_preferences');
  assertCode(() => deserializePreferences('x'.repeat(NOTIFICATION_LIMITS.maxPreferencesBytes + 1)), 'payload_too_large');
  assertCode(() => deserializePreferences(null), 'invalid_preferences');
  assertCode(() => serializePreferences({ ...base, updatedAt: 'bad' }), 'invalid_preferences');
});

// ---------------------------------------------------------------------------
// Layered channel resolution: defaults -> user -> workspace -> project -> agent
// ---------------------------------------------------------------------------

test('layered scopes resolve broadest-to-narrowest with per-event overrides', () => {
  const prefs = makePrefs({
    scopes: [
      { scope: 'agent', scopeId: 'agent_1', events: { failed_build: { channels: { desktop: false, digest: true } } } },
      { scope: 'user', scopeId: ACCOUNT, channels: { desktop: false } },
      { scope: 'workspace', scopeId: WORKSPACE, channels: { desktop: true } },
      { scope: 'project', scopeId: 'proj_1', events: { failed_build: { channels: { desktop: true } } } },
      { scope: 'workspace', scopeId: 'ws_other', channels: { in_app: false, desktop: false, digest: true } },
    ],
  });

  const full = resolveNotificationPolicy(prefs, { accountId: ACCOUNT, workspaceId: WORKSPACE, projectId: 'proj_1', agentId: 'agent_1' });
  // user mutes desktop, workspace re-enables it -> workspace (more specific) wins
  assert.deepEqual(full.channelsByType.completed_work, { in_app: true, desktop: true, digest: false });
  // project enables failed_build desktop, agent (most specific) disables it and turns digest on
  assert.deepEqual(full.channelsByType.failed_build, { in_app: true, desktop: false, digest: true });
  assert.deepEqual(full.matchedScopes, [
    { scope: 'user', scopeId: ACCOUNT },
    { scope: 'workspace', scopeId: WORKSPACE },
    { scope: 'project', scopeId: 'proj_1' },
    { scope: 'agent', scopeId: 'agent_1' },
  ]);
  assert.deepEqual(full.scopeIds, { accountId: ACCOUNT, workspaceId: WORKSPACE, projectId: 'proj_1', agentId: 'agent_1' });

  // project + agent layers only apply when that scope is present
  const shallow = resolveNotificationPolicy(prefs, { accountId: ACCOUNT, workspaceId: WORKSPACE });
  assert.deepEqual(shallow.channelsByType.failed_build, { in_app: true, desktop: true, digest: false });
  assert.deepEqual(shallow.channelsByType.completed_work, { in_app: true, desktop: true, digest: false });
  assert.deepEqual(shallow.matchedScopes, [
    { scope: 'user', scopeId: ACCOUNT },
    { scope: 'workspace', scopeId: WORKSPACE },
  ]);

  // a non-matching workspace entry overrides only its own workspace
  const other = resolveNotificationPolicy(prefs, { accountId: ACCOUNT, workspaceId: 'ws_other' });
  assert.deepEqual(other.channelsByType.completed_work, { in_app: false, desktop: false, digest: true });
  assert.deepEqual(other.matchedScopes, [
    { scope: 'user', scopeId: ACCOUNT },
    { scope: 'workspace', scopeId: 'ws_other' },
  ]);

  // an ancestor's entry is ignored for an unrelated account
  const stranger = resolveNotificationPolicy(prefs, { accountId: 'acct_other', workspaceId: WORKSPACE });
  assert.deepEqual(stranger.channelsByType.completed_work, { in_app: true, desktop: true, digest: false });
  assert.deepEqual(stranger.matchedScopes, [{ scope: 'workspace', scopeId: WORKSPACE }]);
  assertCode(() => resolveNotificationPolicy(prefs, { accountId: 'bad id', workspaceId: WORKSPACE }), 'invalid_argument');
  assertCode(() => resolveNotificationPolicy(prefs, { accountId: ACCOUNT }), 'invalid_argument');
});

test('within one scope, event-specific channels override that scope default', () => {
  const prefs = makePrefs({
    scopes: [{
      scope: 'user',
      scopeId: ACCOUNT,
      channels: { digest: true, desktop: false },
      events: { blocked: { channels: { digest: false, desktop: true } } },
    }],
  });
  const resolved = resolveNotificationPolicy(prefs, { accountId: ACCOUNT, workspaceId: WORKSPACE });
  assert.deepEqual(resolved.channelsByType.completed_work, { in_app: true, desktop: false, digest: true });
  assert.deepEqual(resolved.channelsByType.blocked, { in_app: true, desktop: true, digest: false });
  assert.deepEqual(resolved.channelsByType.recovery, { in_app: true, desktop: false, digest: true });
});

// ---------------------------------------------------------------------------
// Quiet hours and IANA time zones
// ---------------------------------------------------------------------------

test('overnight quiet hours use the configured IANA time zone at exact boundaries', () => {
  const dubai = { enabled: true, start: '22:00', end: '07:00', timeZone: 'Asia/Dubai', bypassEventTypes: [] };
  assert.equal(isWithinQuietHours('2026-01-15T17:59:00.000Z', dubai), false); // 21:59 local
  assert.equal(isWithinQuietHours('2026-01-15T18:00:00.000Z', dubai), true); // 22:00 local (inclusive start)
  assert.equal(isWithinQuietHours('2026-01-16T02:59:00.000Z', dubai), true); // 06:59 local
  assert.equal(isWithinQuietHours('2026-01-16T03:00:00.000Z', dubai), false); // 07:00 local (exclusive end)
  assert.equal(localMinuteOfDay('2026-01-15T18:00:00.000Z', 'Asia/Dubai'), 22 * 60);
  assert.equal(localMinuteOfDay('2026-01-15T20:00:00.000Z', 'Asia/Dubai'), 0);
  // Same instant, different zone -> different answer.
  const utc = { ...dubai, timeZone: 'UTC' };
  assert.equal(isWithinQuietHours('2026-01-15T18:00:00.000Z', utc), false);
  assert.equal(isWithinQuietHours('2026-01-15T22:00:00.000Z', utc), true);
  // Overnight wrap is not symmetric around midnight: 10:00-11:00 is a normal same-day range.
  const morning = { enabled: true, start: '10:00', end: '11:00', timeZone: 'UTC', bypassEventTypes: [] };
  assert.equal(isWithinQuietHours('2026-01-15T09:59:59.999Z', morning), false);
  assert.equal(isWithinQuietHours('2026-01-15T10:00:00.000Z', morning), true);
  assert.equal(isWithinQuietHours('2026-01-15T10:59:59.999Z', morning), true);
  assert.equal(isWithinQuietHours('2026-01-15T11:00:00.000Z', morning), false);
});

test('quiet hours follow daylight-saving transitions and reject invalid zones', () => {
  // US DST begins 2026-03-08 at 02:00 local: 06:30Z is 01:30 EST, 07:30Z is 03:30 EDT.
  const dstWindow = { enabled: true, start: '01:00', end: '02:00', timeZone: 'America/New_York', bypassEventTypes: [] };
  assert.equal(isWithinQuietHours('2026-03-08T06:30:00.000Z', dstWindow), true);
  assert.equal(isWithinQuietHours('2026-03-08T07:30:00.000Z', dstWindow), false);
  assert.equal(localMinuteOfDay('2026-03-08T07:30:00.000Z', 'America/New_York'), 3 * 60 + 30);
  assert.equal(localMinuteOfDay('2026-03-08T06:30:00.000Z', 'America/New_York'), 60 + 30);

  assert.equal(isWithinQuietHours('2026-01-15T03:00:00.000Z', { enabled: false, start: '09:00', end: '17:00', timeZone: 'UTC', bypassEventTypes: [] }), false);
  assert.equal(isWithinQuietHours('2026-01-15T10:00:00.000Z', { enabled: false, start: '09:00', end: '17:00', timeZone: 'UTC', bypassEventTypes: [] }), false);

  assertCode(() => isWithinQuietHours('2026-01-15T10:00:00.000Z', { ...dstWindow, timeZone: 'Not/AZone' }), 'invalid_quiet_hours');
  assertCode(() => isWithinQuietHours('2026-01-15T10:00:00.000Z', { ...dstWindow, start: '7:00' }), 'invalid_quiet_hours');
  assertCode(() => isWithinQuietHours('2026-01-15T10:00:00.000Z', { ...dstWindow, enabled: true, start: '02:00', end: '02:00' }), 'invalid_quiet_hours');
  assertCode(() => localMinuteOfDay('not-a-time', 'UTC'), 'invalid_now');
  assertCode(() => localMinuteOfDay('2026-01-15T10:00:00.000Z', 'Not/AZone'), 'invalid_argument');
});

test('quiet hours suppress immediate desktop delivery, keep in-app, and honor bypass types', () => {
  const prefs = makePrefs({
    quietHours: { enabled: true, start: '22:00', end: '07:00', timeZone: 'Asia/Dubai', bypassEventTypes: ['failed_build'] },
  });
  const now = '2026-01-15T18:30:00.000Z'; // 22:30 in Dubai
  const quiet = runEval(freshState(), eventOf('evt_quiet', { occurredAt: now }), { preferences: prefs, now });
  assert.equal(quiet.code, 'accepted');
  assert.deepEqual(quiet.deliveries.map((delivery) => delivery.channel), ['in_app']);
  assert.deepEqual(quiet.suppressed, [
    { channel: 'desktop', reason: 'quiet_hours' },
    { channel: 'digest', reason: 'muted' },
  ]);
  assert.equal(quiet.state.notifications.length, 1);

  const bypass = runEval(freshState(), eventOf('evt_bypass', { type: 'failed_build', occurredAt: now }), { preferences: prefs, now });
  assert.equal(bypass.code, 'accepted');
  assert.deepEqual(bypass.deliveries.map((delivery) => delivery.channel), ['in_app', 'desktop']);

  // Outside the window the same preferences deliver desktop again.
  const daytime = '2026-01-16T07:00:00.000Z'; // 11:00 Dubai
  const awake = runEval(freshState(), eventOf('evt_awake', { occurredAt: daytime }), { preferences: prefs, now: daytime });
  assert.deepEqual(awake.deliveries.map((delivery) => delivery.channel), ['in_app', 'desktop']);
});

// ---------------------------------------------------------------------------
// Permission / opt-in states
// ---------------------------------------------------------------------------

test('permission gate: opt-in is required and OS states map to deterministic actions', () => {
  const withOptIn = (permission, extra = {}) => evaluatePermission({ permission, optIn: true, now: T0, ...extra });

  assert.deepEqual(withOptIn('authorized'), {
    permission: 'authorized', optIn: true, desktopAllowed: true, shouldRequest: false,
    action: 'none', reason: 'authorized', nextRequestAllowedAt: null,
  });
  assert.deepEqual(withOptIn('provisional'), {
    permission: 'provisional', optIn: true, desktopAllowed: true, shouldRequest: false,
    action: 'none', reason: 'provisional', nextRequestAllowedAt: null,
  });
  assert.deepEqual(withOptIn('denied'), {
    permission: 'denied', optIn: true, desktopAllowed: false, shouldRequest: false,
    action: 'open_system_settings', reason: 'permission_denied', nextRequestAllowedAt: null,
  });
  assert.deepEqual(withOptIn('restricted'), {
    permission: 'restricted', optIn: true, desktopAllowed: false, shouldRequest: false,
    action: 'none', reason: 'permission_restricted', nextRequestAllowedAt: null,
  });
  assert.deepEqual(withOptIn('not_determined'), {
    permission: 'not_determined', optIn: true, desktopAllowed: false, shouldRequest: true,
    action: 'request_permission', reason: 'permission_not_determined', nextRequestAllowedAt: null,
  });

  // No opt-in -> no desktop delivery and no OS prompt, even if the OS would allow it.
  for (const permission of NOTIFICATION_PERMISSION_STATES) {
    const denied = evaluatePermission({ permission, optIn: false, now: T0 });
    assert.equal(denied.desktopAllowed, false);
    assert.equal(denied.shouldRequest, false);
    assert.equal(denied.action, 'enable_opt_in');
    assert.equal(denied.reason, 'opt_in_required');
  }

  assertCode(() => evaluatePermission({ permission: 'maybe', optIn: true, now: T0 }), 'invalid_permission_state');
  assertCode(() => evaluatePermission({ permission: 'authorized', optIn: 'yes', now: T0 }), 'invalid_argument');
  assertCode(() => evaluatePermission({ permission: 'authorized', optIn: true, now: T0, lastRequestedAt: 'bad' }), 'invalid_argument');
  assertCode(() => evaluatePermission({ permission: 'authorized', optIn: true, now: 'bad' }), 'invalid_now');
});

test('a not-determined permission is requested once per cooldown; denial is never auto-retried', () => {
  const recent = evaluatePermission({ permission: 'not_determined', optIn: true, now: T0, lastRequestedAt: at(-30 * MINUTE), cooldownMs: HOUR });
  assert.equal(recent.shouldRequest, false);
  assert.equal(recent.action, 'wait');
  assert.equal(recent.reason, 'permission_request_cooldown');
  assert.equal(recent.nextRequestAllowedAt, at(30 * MINUTE));

  const due = evaluatePermission({ permission: 'not_determined', optIn: true, now: T0, lastRequestedAt: at(-HOUR), cooldownMs: HOUR });
  assert.equal(due.shouldRequest, true);
  assert.equal(due.action, 'request_permission');
  assert.equal(due.nextRequestAllowedAt, null);

  const defaultCooldownWait = evaluatePermission({ permission: 'not_determined', optIn: true, now: T0, lastRequestedAt: at(-23 * HOUR) });
  assert.equal(defaultCooldownWait.action, 'wait');
  const defaultCooldownDue = evaluatePermission({ permission: 'not_determined', optIn: true, now: T0, lastRequestedAt: at(-24 * HOUR) });
  assert.equal(defaultCooldownDue.action, 'request_permission');

  // Denied stays denied: only the user can change it in System Settings.
  const denied = evaluatePermission({ permission: 'denied', optIn: true, now: T0, lastRequestedAt: at(-48 * HOUR) });
  assert.equal(denied.shouldRequest, false);
  assert.equal(denied.action, 'open_system_settings');
});

test('evaluator gates desktop by opt-in and permission and returns the next permission action', () => {
  const denied = runEval(freshState(), eventOf('evt_denied'), { permission: 'denied', optIn: true });
  assert.equal(denied.code, 'accepted');
  assert.deepEqual(denied.deliveries.map((delivery) => delivery.channel), ['in_app']);
  assert.deepEqual(denied.suppressed, [
    { channel: 'desktop', reason: 'permission_denied' },
    { channel: 'digest', reason: 'muted' },
  ]);
  assert.equal(denied.permission.action, 'open_system_settings');
  assert.equal(denied.permission.shouldRequest, false);

  const notOptedIn = runEval(freshState(), eventOf('evt_optin'), { permission: 'authorized', optIn: false });
  assert.deepEqual(notOptedIn.deliveries.map((delivery) => delivery.channel), ['in_app']);
  assert.deepEqual(notOptedIn.suppressed, [
    { channel: 'desktop', reason: 'opt_in_required' },
    { channel: 'digest', reason: 'muted' },
  ]);
  assert.equal(notOptedIn.permission.action, 'enable_opt_in');

  const notDetermined = runEval(freshState(), eventOf('evt_notdet'), { permission: 'not_determined', optIn: true });
  assert.deepEqual(notDetermined.suppressed, [
    { channel: 'desktop', reason: 'permission_not_determined' },
    { channel: 'digest', reason: 'muted' },
  ]);
  assert.equal(notDetermined.permission.action, 'request_permission');
  assert.equal(notDetermined.permission.shouldRequest, true);

  const restricted = runEval(freshState(), eventOf('evt_restricted'), { permission: 'restricted', optIn: true });
  assert.deepEqual(restricted.suppressed, [
    { channel: 'desktop', reason: 'permission_restricted' },
    { channel: 'digest', reason: 'muted' },
  ]);
  assert.equal(restricted.permission.action, 'none');

  const provisional = runEval(freshState(), eventOf('evt_provisional'), { permission: 'provisional', optIn: true });
  assert.deepEqual(provisional.deliveries.map((delivery) => delivery.channel), ['in_app', 'desktop']);

  const coolingDown = runEval(freshState(), eventOf('evt_cooldown'), {
    permission: 'not_determined', optIn: true, lastRequestedAt: at(-10 * MINUTE),
  });
  assert.equal(coolingDown.permission.action, 'wait');
  assert.deepEqual(coolingDown.suppressed, [
    { channel: 'desktop', reason: 'permission_request_cooldown' },
    { channel: 'digest', reason: 'muted' },
  ]);
});

// ---------------------------------------------------------------------------
// Strict event validation + privacy (no free-form content)
// ---------------------------------------------------------------------------

test('event validation accepts only opaque identifiers and the eight event types', () => {
  const minimal = validateNotificationEvent(eventOf('evt_min'));
  assert.deepEqual(minimal, {
    id: 'evt_min', type: 'completed_work', occurredAt: T0, accountId: ACCOUNT, workspaceId: WORKSPACE,
    projectId: null, agentId: null, resourceId: null, dedupeKey: null, groupKey: null,
  });
  assert.equal(isOpaqueId('ntf_abc-123.x:y'), true);
  assert.equal(isOpaqueId('x'.repeat(NOTIFICATION_LIMITS.opaqueIdChars)), true);
  assert.equal(isOpaqueId('x'.repeat(NOTIFICATION_LIMITS.opaqueIdChars + 1)), false);
  for (const bad of ['', 'has space', 'slash/id', 'line\nbreak', null, 42, 'ünïcode']) assert.equal(isOpaqueId(bad), false);

  const badEvents = [
    { ...eventOf('evt_bad'), title: 'Secret merger plan' },
    { ...eventOf('evt_bad'), body: 'private body' },
    { ...eventOf('evt_bad'), summary: 'private summary' },
    { ...eventOf('evt_bad'), resourceId: 'the secret plan with spaces' },
    { ...eventOf('evt_bad'), id: 'evt bad' },
    { ...eventOf('evt_bad'), id: undefined },
    { ...eventOf('evt_bad'), type: 'marketing_ping' },
    { ...eventOf('evt_bad'), occurredAt: '2026-12-21T18:00:00Z' },
    { ...eventOf('evt_bad'), occurredAt: 'yesterday' },
    { ...eventOf('evt_bad'), projectId: 7 },
    { ...eventOf('evt_bad'), workspaceId: 'ws with space' },
    (() => { const copy = eventOf('evt_bad'); delete copy.accountId; return copy; })(),
  ];
  for (const candidate of badEvents) assertCode(() => validateNotificationEvent(candidate), 'invalid_event');
});

test('evaluator rejects content-bearing events, never mutates inputs, and accepts frozen inputs', () => {
  const state = deepFreeze(freshState());
  const prefs = deepFreeze(makePrefs());
  const before = JSON.stringify(state);
  const contentEvent = deepFreeze({ ...eventOf('evt_secret'), title: 'TOP SECRET TITLE', body: 'TOP SECRET BODY' });
  assertCode(() => evaluateNotification(state, {
    event: contentEvent, preferences: prefs, permission: 'authorized', optIn: true, now: T0, authorize: allowAll,
  }), 'invalid_event');
  assert.equal(JSON.stringify(state), before);

  const accepted = evaluateNotification(state, {
    event: deepFreeze(eventOf('evt_frozen')),
    preferences: prefs,
    permission: 'authorized',
    optIn: true,
    now: T0,
    authorize: allowAll,
  });
  assert.equal(accepted.code, 'accepted');
  assert.equal(JSON.stringify(state), before);
  assert.equal(state.notifications.length, 0);
  assert.equal(accepted.state.notifications.length, 1);

  // Determinism: the same inputs yield byte-identical results.
  const again = evaluateNotification(freshState(), {
    event: eventOf('evt_frozen'), preferences: makePrefs(), permission: 'authorized', optIn: true, now: T0, authorize: allowAll,
  });
  assert.equal(JSON.stringify(again), JSON.stringify(accepted));
});

test('lock-screen payload is title-only generic copy with opaque ids only; state carries no content fields', () => {
  const accepted = acceptedEvent({ workspaceId: WORKSPACE, projectId: 'proj_1', agentId: 'agent_1', resourceId: 'res_1' });
  const inApp = accepted.deliveries.find((delivery) => delivery.channel === 'in_app');
  const desktop = accepted.deliveries.find((delivery) => delivery.channel === 'desktop');

  assert.deepEqual(Object.keys(inApp).sort(), [
    'actions', 'channel', 'copy', 'count', 'createdAt', 'expiresAt', 'notificationId',
    'resource', 'type', 'version',
  ]);
  assert.deepEqual(Object.keys(desktop).sort(), [
    'actions', 'channel', 'copy', 'count', 'createdAt', 'expiresAt', 'notificationId', 'type', 'version',
  ]);
  assert.deepEqual(desktop.copy, { title: 'Work completed', body: '' });
  assert.equal(Object.hasOwn(desktop, 'resource'), false);
  // No workspace/project/agent/resource ids or content leak into the lockscreen payload.
  const desktopText = JSON.stringify({ copy: desktop.copy, actions: desktop.actions });
  for (const opaque of [WORKSPACE, 'proj_1', 'agent_1', 'res_1']) assert.equal(desktopText.includes(opaque), false);
  assert.ok(desktop.actions.every((action) => isOpaqueId(action.id) && Object.keys(action).sort().join(',') === 'id,kind'));
  // In-app copy is generic too (resource ids live only in the resource reference block).
  assert.doesNotMatch(JSON.stringify(inApp.copy), new RegExp(`${WORKSPACE}|proj_1|agent_1|res_1`));

  const stateText = serializeNotificationState(accepted.state);
  for (const forbidden of ['"title"', '"body"', '"summary"', '"content"', 'TOP SECRET']) {
    assert.equal(stateText.includes(forbidden), false, `state unexpectedly contains ${forbidden}`);
  }
  const notification = accepted.state.notifications[0];
  for (const forbidden of ['title', 'body', 'summary', 'content', 'path', 'url']) {
    assert.equal(Object.hasOwn(notification, forbidden), false);
  }
});

// ---------------------------------------------------------------------------
// Evaluator: accepted shape, dedupe, stale, authorization
// ---------------------------------------------------------------------------

test('accepted event records one notification and returns in-app + desktop deliveries', () => {
  const state = freshState();
  const accepted = runEval(state, eventOf('evt_1', { projectId: 'proj_1', agentId: 'agent_1', resourceId: 'res_1' }));
  assert.equal(accepted.ok, true);
  assert.equal(accepted.code, 'accepted');
  assert.deepEqual(accepted.deliveries.map((delivery) => delivery.channel), ['in_app', 'desktop']);
  assert.deepEqual(accepted.suppressed, [{ channel: 'digest', reason: 'muted' }]);
  assert.equal(accepted.duplicateOf, null);
  assert.equal(accepted.digestQueued, null);
  assert.deepEqual(accepted.authorization, { allowed: true, code: 'allowed' });
  assert.equal(accepted.permission.desktopAllowed, true);

  const notification = accepted.notification;
  assert.match(notification.id, /^ntf_[0-9a-f]{32}$/);
  assert.match(notification.groupId, /^grp_[0-9a-f]{24}$/);
  assert.equal(notification.eventId, 'evt_1');
  assert.equal(notification.type, 'completed_work');
  assert.equal(notification.version, 1);
  assert.equal(notification.count, 1);
  assert.equal(notification.status, 'active');
  assert.equal(notification.createdAt, T0);
  assert.equal(notification.updatedAt, T0);
  assert.equal(notification.occurredAt, T0);
  assert.equal(notification.expiresAt, at(24 * HOUR));
  assert.deepEqual(notification.eventIds, ['evt_1']);
  assert.equal(accepted.state.notifications.length, 1);
  assert.equal(accepted.state.groups.length, 1);
  assert.equal(accepted.state.actions.length, 2); // open + dismiss
  assert.ok(accepted.state.actions.every((action) => action.consumedAt === null));
  assert.equal(accepted.state.digestItems.length, 0);
  assert.doesNotThrow(() => validateNotificationState(accepted.state));
  // Input was not mutated.
  assert.equal(state.notifications.length, 0);
  assert.equal(state.groups.length, 0);
  // In-app delivery references the resource; desktop has the same opaque notification id.
  const inApp = accepted.deliveries.find((delivery) => delivery.channel === 'in_app');
  const desktop = accepted.deliveries.find((delivery) => delivery.channel === 'desktop');
  assert.equal(inApp.notificationId, notification.id);
  assert.equal(desktop.notificationId, notification.id);
  assert.deepEqual(inApp.resource, { workspaceId: WORKSPACE, projectId: 'proj_1', agentId: 'agent_1', resourceId: 'res_1' });
  assert.deepEqual(inApp.actions, accepted.state.actions.map(({ id, kind, expiresAt }) => ({ id, kind, expiresAt })));
  assert.deepEqual(accepted.actions, inApp.actions);
  assert.equal(accepted.actions[0].id, actionOf(accepted, 'open').id);
});

test('idempotent replay of an event id is a duplicate and never creates a second notification', () => {
  const first = acceptedEvent({ id: 'evt_idem' });
  const before = serializeNotificationState(first.state);
  const replay = runEval(first.state, eventOf('evt_idem'), { now: at(MINUTE) });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'duplicate');
  assert.equal(replay.duplicateOf, first.notification.id);
  assert.deepEqual(replay.deliveries, []);
  assert.equal(serializeNotificationState(replay.state), before);
  assert.equal(replay.state.notifications.length, 1);

  const otherAccount = runEval(first.state, eventOf('evt_other', { accountId: 'acct_b' }));
  assert.equal(otherAccount.code, 'account_mismatch');
  assert.equal(serializeNotificationState(otherAccount.state), before);
});

test('dedupeKey suppresses repeats only inside the type dedupe window and never across types', () => {
  const first = acceptedEvent({ id: 'evt_dedupe_1', dedupeKey: 'dedupe_a' });
  const inside = runEval(first.state, eventOf('evt_dedupe_2', { dedupeKey: 'dedupe_a', occurredAt: at(5 * MINUTE) }), { now: at(5 * MINUTE) });
  assert.equal(inside.ok, false);
  assert.equal(inside.code, 'duplicate');
  assert.equal(inside.duplicateOf, first.notification.id);
  assert.equal(inside.state.notifications.length, 1);

  // Same key but a different type is not a duplicate.
  const otherType = runEval(first.state, eventOf('evt_dedupe_blocked', { type: 'blocked', dedupeKey: 'dedupe_a', occurredAt: at(1 * MINUTE) }), { now: at(1 * MINUTE) });
  assert.equal(otherType.code, 'accepted');
  assert.equal(otherType.state.notifications.length, 2);

  // After the dedupe window AND a fresh group bucket, the same key notifies again.
  const laterNow = at(16 * MINUTE);
  const later = runEval(first.state, eventOf('evt_dedupe_3', { dedupeKey: 'dedupe_a', occurredAt: laterNow }), { now: laterNow });
  assert.equal(later.ok, true);
  assert.equal(later.code, 'accepted');
  assert.notEqual(later.notification.id, first.notification.id);
  assert.equal(later.state.notifications.length, 2);
  assert.doesNotThrow(() => validateNotificationState(later.state));
});

test('stale and future events are rejected without any state change', () => {
  const state = freshState();
  const before = serializeNotificationState(state);
  const stale = runEval(state, eventOf('evt_stale'), { now: at(30 * MINUTE + 1) });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, 'stale_event');
  assert.equal(serializeNotificationState(stale.state), before);
  assert.deepEqual(stale.deliveries, []);

  // Boundary: exactly maxAgeMs old is still accepted.
  const boundary = runEval(state, eventOf('evt_boundary'), { now: at(30 * MINUTE) });
  assert.equal(boundary.code, 'accepted');

  const future = runEval(state, eventOf('evt_future', { occurredAt: at(MINUTE) }), { now: T0 });
  assert.equal(future.code, 'event_in_future');
  assert.equal(serializeNotificationState(future.state), before);
});

test('muting all channels records nothing and skips the authorization hook', () => {
  const prefs = makePrefs({
    scopes: [{
      scope: 'user', scopeId: ACCOUNT,
      events: { completed_work: { channels: { in_app: false, desktop: false, digest: false } } },
    }],
  });
  let calls = 0;
  const muted = runEval(freshState(), eventOf('evt_muted'), { preferences: prefs, authorize: () => { calls += 1; return true; } });
  assert.equal(muted.ok, false);
  assert.equal(muted.code, 'muted');
  assert.equal(calls, 0);
  assert.deepEqual(muted.deliveries, []);
  assert.deepEqual(muted.suppressed, NOTIFICATION_CHANNELS.map((channel) => ({ channel, reason: 'muted' })));
  assert.equal(muted.state.notifications.length, 0);
  assert.equal(muted.state.actions.length, 0);
});

test('authorization recheck hook is mandatory, fails closed, and gets only opaque context', () => {
  const state = freshState();
  const before = JSON.stringify(state);
  const params = { preferences: DEFAULTS, permission: 'authorized', optIn: true, now: T0 };
  assertCode(() => evaluateNotification(state, { ...params, event: eventOf('evt_no_hook') }), 'authorization_required');

  for (const [hook, code] of [
    [() => false, 'authorization_denied'],
    [() => { throw new Error('include private detail?'); }, 'authorization_error'],
    [() => ({ allowed: false, code: 'revoked_by_owner' }), 'revoked_by_owner'],
    [() => 'yes', 'authorization_denied'],
    [() => 1, 'authorization_denied'],
    [() => null, 'authorization_denied'],
  ]) {
    const denied = evaluateNotification(state, { ...params, event: eventOf('evt_hook_denied'), authorize: hook });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, code);
    assert.equal(denied.authorization.allowed, false);
    assert.equal(JSON.stringify(denied.state), before);
    assert.equal(denied.state.notifications.length, 0);
    assert.deepEqual(denied.deliveries, []);
  }
  assertCode(() => evaluateNotification(state, { ...params, event: eventOf('evt_async_hook'), authorize: async () => true }), 'async_authorization_not_supported');

  let captured = null;
  let calls = 0;
  const allowed = evaluateNotification(state, {
    ...params,
    event: eventOf('evt_hook_allowed', { projectId: 'proj_1', agentId: 'agent_1', resourceId: 'res_1' }),
    authorize: (context) => { captured = context; calls += 1; return { allowed: true }; },
  });
  assert.equal(allowed.code, 'accepted');
  assert.equal(calls, 1);
  assert.equal(Object.isFrozen(captured), true);
  assert.equal(captured.phase, 'delivery');
  assert.equal(captured.accountId, ACCOUNT);
  assert.equal(captured.authEpoch, EPOCH);
  assert.equal(captured.eventId, 'evt_hook_allowed');
  assert.equal(captured.eventType, 'completed_work');
  assert.equal(captured.workspaceId, WORKSPACE);
  assert.equal(captured.projectId, 'proj_1');
  assert.equal(captured.agentId, 'agent_1');
  assert.equal(captured.resourceId, 'res_1');
  assert.equal(captured.occurredAt, T0);
  assert.deepEqual(allowed.authorization, { allowed: true, code: 'allowed' });
});

// ---------------------------------------------------------------------------
// Grouping
// ---------------------------------------------------------------------------

test('same-window events with the same group key coalesce into one notification', () => {
  const first = acceptedEvent({ id: 'evt_g1', resourceId: 'res_group' });
  const grouped = runEval(first.state, eventOf('evt_g2', { resourceId: 'res_group', occurredAt: at(MINUTE) }), { now: at(MINUTE) });
  assert.equal(grouped.ok, true);
  assert.equal(grouped.code, 'grouped');
  assert.equal(grouped.grouped, true);
  assert.equal(grouped.groupId, first.notification.groupId);
  assert.deepEqual(grouped.deliveries, []);
  assert.equal(grouped.digestQueued, null);
  assert.deepEqual(grouped.suppressed, [
    { channel: 'in_app', reason: 'grouped' },
    { channel: 'desktop', reason: 'grouped' },
  ]);
  assert.equal(grouped.state.notifications.length, 1);
  assert.equal(grouped.state.groups.length, 1);
  assert.equal(grouped.actions.length, 2);
  assert.equal(grouped.actions[0].id, actionOf(first, 'open').id);
  assert.ok(grouped.actions.every((action) => typeof action.expiresAt === 'string'));
  const notification = grouped.state.notifications[0];
  assert.equal(notification.id, first.notification.id);
  assert.equal(notification.count, 2);
  assert.equal(notification.version, 2);
  assert.deepEqual(notification.eventIds, ['evt_g1', 'evt_g2']);
  assert.equal(notification.updatedAt, at(MINUTE));
  assert.doesNotThrow(() => validateNotificationState(grouped.state));

  // The pre-grouping snapshot is now stale; the current version is still actionable.
  const staleAction = actionRequest(grouped.state, first, 'open', { now: at(2 * MINUTE) });
  assert.equal(staleAction.code, 'stale_notification');
  assert.equal(staleAction.ok, false);
  const current = {
    ...first,
    notification: grouped.notification,
  };
  const action = actionRequest(grouped.state, current, 'open', { now: at(2 * MINUTE) });
  assert.equal(action.code, 'action_allowed');

  // A different group key is a different notification.
  const other = runEval(grouped.state, eventOf('evt_g_other', { resourceId: 'res_other', occurredAt: at(2 * MINUTE) }), { now: at(2 * MINUTE) });
  assert.equal(other.code, 'accepted');
  assert.equal(other.state.notifications.length, 2);
  assert.notEqual(other.notification.id, notification.id);
});

test('groupKey is the fallback grouping basis and group buckets are epoch-aligned', () => {
  // 18:07Z and 18:16Z fall in different 15-minute buckets.
  const firstNow = '2026-12-21T18:07:00.000Z';
  const first = runEval(freshState(), eventOf('evt_bucket_1', { occurredAt: firstNow, groupKey: 'key_a' }), { now: firstNow });
  assert.equal(first.code, 'accepted');
  const inBucket = runEval(first.state, eventOf('evt_bucket_2', { occurredAt: firstNow, groupKey: 'key_a' }), { now: firstNow });
  assert.equal(inBucket.code, 'grouped');

  const boundaryNow = '2026-12-21T18:16:00.000Z';
  const nextBucket = runEval(first.state, eventOf('evt_bucket_3', { occurredAt: boundaryNow, groupKey: 'key_a' }), { now: boundaryNow });
  assert.equal(nextBucket.code, 'accepted');
  assert.equal(nextBucket.state.notifications.length, 2);
  assert.notEqual(nextBucket.notification.groupId, first.notification.groupId);
  assert.notEqual(nextBucket.notification.id, first.notification.id);
  const groupedAgain = runEval(nextBucket.state, eventOf('evt_bucket_4', { occurredAt: boundaryNow, groupKey: 'key_a' }), { now: boundaryNow });
  assert.equal(groupedAgain.code, 'grouped');
  assert.equal(groupedAgain.state.notifications.length, 2);
  assert.equal(groupedAgain.state.notifications[1].count, 2);
});

test('a dismissed notification is never resurrected by grouping', () => {
  const first = acceptedEvent({ id: 'evt_dismiss_1', resourceId: 'res_dismiss' });
  const dismissed = actionRequest(first.state, first, 'dismiss', { now: at(MINUTE) });
  assert.equal(dismissed.ok, true);
  assert.equal(dismissed.effect, 'dismissed');
  assert.equal(dismissed.notification.status, 'dismissed');
  assert.equal(dismissed.notification.version, 2);

  const next = runEval(dismissed.state, eventOf('evt_dismiss_2', { resourceId: 'res_dismiss', occurredAt: at(2 * MINUTE) }), { now: at(2 * MINUTE) });
  assert.equal(next.ok, true);
  assert.equal(next.code, 'accepted');
  assert.equal(next.grouped, false);
  assert.equal(next.state.notifications.length, 2);
  assert.notEqual(next.notification.id, first.notification.id);
  assert.equal(next.state.notifications[0].status, 'dismissed');
  assert.equal(dismissed.state.notifications.length, 1); // input state not mutated
  assert.doesNotThrow(() => validateNotificationState(next.state));
});

// ---------------------------------------------------------------------------
// Digest
// ---------------------------------------------------------------------------

test('digest channel queues instead of delivering desktop immediately and flushes when due', () => {
  const prefs = makePrefs({ scopes: [{ scope: 'user', scopeId: ACCOUNT, channels: { digest: true } }] });
  const accepted = runEval(freshState(), eventOf('evt_digest_1'), { preferences: prefs });
  assert.equal(accepted.code, 'accepted');
  assert.deepEqual(accepted.deliveries.map((delivery) => delivery.channel), ['in_app']);
  assert.deepEqual(accepted.suppressed, [{ channel: 'desktop', reason: 'digest' }]);
  assert.ok(accepted.digestQueued);
  assert.equal(accepted.digestQueued.notificationId, accepted.notification.id);
  assert.equal(accepted.digestQueued.queuedAt, T0);
  assert.equal(accepted.digestQueued.dueAt, at(60 * MINUTE));
  assert.equal(accepted.state.digestItems.length, 1);
  assert.doesNotThrow(() => validateNotificationState(accepted.state));

  const early = flushDigest(accepted.state, { now: at(59 * MINUTE), authorize: allowAll });
  assert.deepEqual(early.digests, []);
  assert.equal(early.state.digestItems.length, 1);

  const flushed = flushDigest(accepted.state, { now: at(60 * MINUTE), authorize: allowAll });
  assert.equal(flushed.state.digestItems.length, 0);
  assert.equal(flushed.digests.length, 1);
  const digest = flushed.digests[0];
  assert.match(digest.id, /^dgt_[0-9a-f]{24}$/);
  assert.equal(digest.accountId, ACCOUNT);
  assert.equal(digest.authEpoch, EPOCH);
  assert.equal(digest.workspaceId, WORKSPACE);
  assert.equal(digest.count, 1);
  assert.deepEqual(digest.countsByType, { completed_work: 1 });
  assert.deepEqual(digest.notificationIds, [accepted.notification.id]);
  assert.deepEqual(digest.copy, { title: '1 update ready', body: 'Open Shall Control Center to review.' });
  assert.equal(flushed.state.notifications.length, 1);
  assert.equal(accepted.state.digestItems.length, 1); // input state not mutated
  assert.doesNotThrow(() => validateNotificationState(flushed.state));

  // Deterministic summary id for identical input.
  const again = flushDigest(accepted.state, { now: at(60 * MINUTE), authorize: allowAll });
  assert.equal(JSON.stringify(again.digests), JSON.stringify(flushed.digests));
});

test('digest aggregates counts per workspace, type and grouped notification', () => {
  const prefs = makePrefs({ scopes: [{ scope: 'user', scopeId: ACCOUNT, channels: { digest: true } }] });
  let state = freshState();
  const first = runEval(state, eventOf('evt_d1', { resourceId: 'res_d1' }), { preferences: prefs });
  state = first.state;
  const failed = runEval(state, eventOf('evt_d2', { type: 'failed_build' }), { preferences: prefs });
  state = failed.state;
  const other = runEval(state, eventOf('evt_d3', { workspaceId: 'ws_b' }), { preferences: prefs });
  state = other.state;
  const grouped = runEval(state, eventOf('evt_d4', { resourceId: 'res_d1', occurredAt: at(MINUTE) }), { preferences: prefs, now: at(MINUTE) });
  assert.equal(grouped.code, 'grouped');
  state = grouped.state;
  assert.equal(state.digestItems.length, 3);
  assert.equal(state.notifications.find((n) => n.id === first.notification.id).count, 2);

  const flushed = flushDigest(state, { now: at(60 * MINUTE), authorize: allowAll });
  assert.equal(flushed.state.digestItems.length, 0);
  assert.deepEqual(flushed.digests.map((digest) => digest.workspaceId), ['ws_a', 'ws_b']);
  const wsA = flushed.digests[0];
  const wsB = flushed.digests[1];
  assert.equal(wsA.count, 3);
  assert.deepEqual(wsA.countsByType, { completed_work: 2, failed_build: 1 });
  assert.deepEqual(wsA.notificationIds, [first.notification.id, failed.notification.id]);
  assert.equal(wsA.copy.title, '3 updates ready');
  assert.equal(wsB.count, 1);
  assert.deepEqual(wsB.countsByType, { completed_work: 1 });
  assert.equal(wsB.copy.title, '1 update ready');
  assert.equal(new Set(flushed.digests.map((digest) => digest.id)).size, 2);
  assert.doesNotThrow(() => validateNotificationState(flushed.state));
});

test('digest flush re-checks authorization and drops expired, inactive or denied items', () => {
  const digestPrefs = makePrefs({ scopes: [{ scope: 'user', scopeId: ACCOUNT, channels: { digest: true } }] });

  const queued = runEval(freshState(), eventOf('evt_digest_auth'), { preferences: digestPrefs });
  assertCode(() => flushDigest(queued.state, { now: at(60 * MINUTE) }), 'authorization_required');

  const denied = flushDigest(queued.state, { now: at(60 * MINUTE), authorize: () => false });
  assert.deepEqual(denied.digests, []);
  assert.deepEqual(denied.suppressed, [{
    digestItemId: queued.digestQueued.id,
    notificationId: queued.notification.id,
    reason: 'authorization_denied',
  }]);
  assert.equal(denied.state.digestItems.length, 0);

  const errored = flushDigest(queued.state, { now: at(60 * MINUTE), authorize: () => { throw new Error('boom'); } });
  assert.equal(errored.suppressed[0].reason, 'authorization_error');
  assert.equal(errored.state.digestItems.length, 0);

  const custom = flushDigest(queued.state, { now: at(60 * MINUTE), authorize: () => ({ allowed: false, code: 'membership_revoked' }) });
  assert.equal(custom.suppressed[0].reason, 'membership_revoked');

  // Hook is re-invoked at flush time with the digest phase and only opaque ids.
  let digestContext = null;
  const allowed = flushDigest(queued.state, { now: at(60 * MINUTE), authorize: (context) => { digestContext = context; return true; } });
  assert.equal(allowed.digests.length, 1);
  assert.equal(digestContext.phase, 'digest');
  assert.equal(digestContext.notificationId, queued.notification.id);
  assert.equal(digestContext.eventId, 'evt_digest_auth');
  assert.equal(digestContext.eventType, 'completed_work');
  assert.equal(Object.isFrozen(digestContext), true);

  // Notification inactive (dismissed) before the digest is due.
  const dismissed = actionRequest(queued.state, queued, 'dismiss', { now: at(MINUTE) });
  const inactive = flushDigest(dismissed.state, { now: at(60 * MINUTE), authorize: allowAll });
  assert.deepEqual(inactive.digests, []);
  assert.deepEqual(inactive.suppressed.map((entry) => entry.reason), ['notification_inactive']);

  // Notification expired before the digest is due (provider_exhaustion ttl = 4h).
  const short = runEval(freshState(), eventOf('evt_digest_expired', { type: 'provider_exhaustion' }), { preferences: digestPrefs });
  assert.equal(short.code, 'accepted');
  const expired = flushDigest(short.state, { now: at(5 * HOUR), authorize: allowAll });
  assert.deepEqual(expired.digests, []);
  assert.deepEqual(expired.suppressed.map((entry) => entry.reason), ['notification_expired']);
  assert.equal(expired.state.digestItems.length, 0);
});

// ---------------------------------------------------------------------------
// Actions: staleness, replay and authorization recheck
// ---------------------------------------------------------------------------

test('action requests reject wrong account, epoch, notification, action and snapshot', () => {
  const accepted = acceptedEvent({ projectId: 'proj_1', agentId: 'agent_1', resourceId: 'res_1' });
  const state = accepted.state;
  let calls = 0;
  const countingAllow = () => { calls += 1; return true; };
  const now = at(5 * MINUTE);

  const cases = [
    [{ accountId: 'acct_b' }, 'account_mismatch'],
    [{ authEpoch: 'epoch_2' }, 'epoch_mismatch'],
    [{ notificationId: 'ntf_00000000000000000000000000000000' }, 'notification_not_found'],
    [{ actionId: 'act_000000000000000000000000' }, 'action_not_found'],
    [{ notificationVersion: 2 }, 'stale_notification'],
    [{ now: at(-MINUTE) }, 'stale_notification'],
  ];
  for (const [patch, code] of cases) {
    const denied = actionRequest(state, accepted, 'open', { now, authorize: countingAllow, ...patch });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, code);
    assert.equal(denied.state.notifications[0].status, 'active');
    assert.equal(denied.state.actions.find((action) => action.id === actionOf(accepted, 'open').id).consumedAt, null);
    assert.equal(serializeNotificationState(denied.state), serializeNotificationState(state));
  }
  assert.equal(calls, 0, 'hook must not run for structurally stale requests');

  let hookCalls = 0;
  for (const [hook, code] of [
    [() => false, 'authorization_denied'],
    [() => { throw new Error('auth backend unavailable'); }, 'authorization_error'],
    [() => ({ allowed: false, code: 'assignment_revoked' }), 'assignment_revoked'],
  ]) {
    const denied = actionRequest(state, accepted, 'open', {
      now, authorize: () => { hookCalls += 1; return hook(); },
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, code);
    assert.equal(denied.state.actions.find((action) => action.id === actionOf(accepted, 'open').id).consumedAt, null);
    assert.equal(denied.notification.status, 'active');
    assert.equal(serializeNotificationState(denied.state), serializeNotificationState(state));
  }
  assert.equal(hookCalls, 3);
  assertCode(() => requestAction(state, {
    accountId: ACCOUNT, authEpoch: EPOCH, notificationId: accepted.notification.id,
    actionId: actionOf(accepted, 'open').id, notificationVersion: 1, now,
  }), 'authorization_required');
  assertCode(() => requestAction(state, {
    accountId: ACCOUNT, authEpoch: EPOCH, notificationId: accepted.notification.id,
    actionId: actionOf(accepted, 'open').id, notificationVersion: 1, now, authorize: allowAll, title: 'secret',
  }), 'invalid_action_request');
});

test('successful action is single-use, bumps version, and rechecks authorization with opaque context', () => {
  const accepted = acceptedEvent({ projectId: 'proj_1', agentId: 'agent_1', resourceId: 'res_1' });
  const state = accepted.state;
  const openAction = actionOf(accepted, 'open');
  const dismissAction = actionOf(accepted, 'dismiss');
  const now = at(10 * MINUTE);
  let captured = null;
  const allowed = actionRequest(state, accepted, 'open', {
    now,
    authorize: (context) => { captured = context; return { allowed: true }; },
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.code, 'action_allowed');
  assert.equal(allowed.effect, 'acted');
  assert.equal(allowed.notification.status, 'acted');
  assert.equal(allowed.notification.version, 2);
  assert.equal(allowed.notification.updatedAt, now);
  assert.deepEqual(allowed.action, { id: openAction.id, kind: 'open' });
  assert.equal(allowed.state.actions.find((action) => action.id === openAction.id).consumedAt, now);
  assert.deepEqual(allowed.authorization, { allowed: true, code: 'allowed' });
  assert.doesNotThrow(() => validateNotificationState(allowed.state));
  assert.equal(Object.isFrozen(captured), true);
  assert.equal(captured.phase, 'action');
  assert.equal(captured.accountId, ACCOUNT);
  assert.equal(captured.authEpoch, EPOCH);
  assert.equal(captured.notificationId, accepted.notification.id);
  assert.equal(captured.eventId, 'evt_1');
  assert.equal(captured.eventType, 'completed_work');
  assert.equal(captured.workspaceId, WORKSPACE);
  assert.equal(captured.projectId, 'proj_1');
  assert.equal(captured.agentId, 'agent_1');
  assert.equal(captured.resourceId, 'res_1');
  assert.equal(captured.notificationVersion, 1);
  assert.equal(captured.actionId, openAction.id);
  assert.equal(captured.actionKind, 'open');

  // Replay of the same action is rejected as already used.
  const replay = actionRequest(allowed.state, accepted, 'open', { now: at(11 * MINUTE) });
  assert.equal(replay.ok, false);
  assert.equal(replay.code, 'action_already_used');
  assert.equal(serializeNotificationState(replay.state), serializeNotificationState(allowed.state));

  // Any other action bound to the previous snapshot is stale; the new snapshot sees an inactive notification.
  const oldSnapshot = actionRequest(allowed.state, accepted, 'dismiss', { now: at(11 * MINUTE) });
  assert.equal(oldSnapshot.code, 'stale_notification');
  const newSnapshot = actionRequest(allowed.state, accepted, 'dismiss', { now: at(11 * MINUTE), notificationVersion: 2 });
  assert.equal(newSnapshot.code, 'notification_inactive');
  // The consumed action id for dismiss was never used, so no other action bypasses the version guard.
  assert.equal(newSnapshot.state.actions.find((action) => action.id === dismissAction.id).consumedAt, null);
});

test('notification expiry and action expiry are rejected separately', () => {
  const accepted = acceptedEvent();
  const state = accepted.state;
  const actionExpired = actionRequest(state, accepted, 'open', { now: at(2 * HOUR + 1) });
  assert.equal(actionExpired.code, 'action_expired');
  assert.equal(actionExpired.ok, false);
  assert.equal(serializeNotificationState(actionExpired.state), serializeNotificationState(state));
  const notifyExpired = actionRequest(state, accepted, 'open', { now: at(24 * HOUR + 1) });
  assert.equal(notifyExpired.code, 'notification_expired');
  // At the exact boundary the action is still allowed.
  const boundary = actionRequest(state, accepted, 'open', { now: at(2 * HOUR) });
  assert.equal(boundary.code, 'action_allowed');

  const short = acceptedEvent({ type: 'provider_exhaustion' });
  const shortActionExpired = actionRequest(short.state, short, 'retry', { now: at(60 * MINUTE + 1) });
  assert.equal(shortActionExpired.code, 'action_expired');
  assert.equal(shortActionExpired.ok, false);
});

test('dismiss consumes the action, marks the notification dismissed and returns the next version', () => {
  const accepted = acceptedEvent();
  const dismissed = actionRequest(accepted.state, accepted, 'dismiss', { now: at(MINUTE) });
  assert.equal(dismissed.ok, true);
  assert.equal(dismissed.code, 'action_allowed');
  assert.equal(dismissed.effect, 'dismissed');
  assert.equal(dismissed.notification.status, 'dismissed');
  assert.equal(dismissed.notification.version, 2);
  assert.equal(accepted.notification.status, 'active'); // original snapshot untouched
  assert.doesNotThrow(() => validateNotificationState(dismissed.state));
});

// ---------------------------------------------------------------------------
// Account switch / auth epoch rotation
// ---------------------------------------------------------------------------

test('account switch clears every prior notification, group, digest item and action', () => {
  const digestPrefs = makePrefs({ scopes: [{ scope: 'user', scopeId: ACCOUNT, channels: { digest: true } }] });
  const accepted = runEval(freshState(), eventOf('evt_switch_1', { resourceId: 'res_switch' }), { preferences: digestPrefs });
  assert.equal(accepted.code, 'accepted');
  assert.equal(accepted.state.notifications.length, 1);
  assert.equal(accepted.state.groups.length, 1);
  assert.equal(accepted.state.digestItems.length, 1);
  assert.equal(accepted.state.actions.length, 2);

  const switched = switchAccount(accepted.state, { accountId: 'acct_b', authEpoch: 'epoch_2', now: at(5 * MINUTE) });
  assert.equal(switched.changed, true);
  assert.deepEqual(switched.cleared, {
    notifications: 1, groups: 1, digestItems: 1, actions: 2,
    notificationIds: [accepted.notification.id],
  });
  assert.equal(switched.state.accountId, 'acct_b');
  assert.equal(switched.state.authEpoch, 'epoch_2');
  assert.equal(switched.state.switchedAt, at(5 * MINUTE));
  assert.deepEqual(switched.state.notifications, []);
  assert.deepEqual(switched.state.groups, []);
  assert.deepEqual(switched.state.digestItems, []);
  assert.deepEqual(switched.state.actions, []);
  assert.equal(serializeNotificationState(switched.state).includes(accepted.notification.id), false);
  assert.doesNotThrow(() => validateNotificationState(switched.state));
  assert.equal(accepted.state.notifications.length, 1); // input untouched

  // Old-account operations cannot reach the cleared state.
  const oldEvent = runEval(switched.state, eventOf('evt_old_account'), { now: at(6 * MINUTE) });
  assert.equal(oldEvent.code, 'account_mismatch');
  assert.equal(oldEvent.state.notifications.length, 0);
  assert.equal(oldEvent.state.groups.length, 0);
  const oldAction = actionRequest(switched.state, accepted, 'open', { now: at(6 * MINUTE) });
  assert.equal(oldAction.code, 'account_mismatch');
  const oldEpoch = requestAction(switched.state, {
    accountId: 'acct_b', authEpoch: EPOCH, notificationId: accepted.notification.id,
    actionId: actionOf(accepted, 'open').id, notificationVersion: 1, now: at(6 * MINUTE), authorize: allowAll,
  });
  assert.equal(oldEpoch.code, 'epoch_mismatch');
  // An old queued digest cannot flush after the switch either (its queue is gone).
  const flushed = flushDigest(switched.state, { now: at(HOUR + 5 * MINUTE), authorize: allowAll });
  assert.deepEqual(flushed.digests, []);

  // New-account notification works and derives a distinct id from the old one.
  const next = runEval(switched.state, eventOf('evt_switch_2', { accountId: 'acct_b', occurredAt: at(6 * MINUTE) }), { now: at(6 * MINUTE) });
  assert.equal(next.code, 'accepted');
  assert.equal(next.state.notifications.length, 1);
  assert.notEqual(next.notification.id, accepted.notification.id);

  // Same account + epoch is a no-op; rotating only the epoch also clears.
  const same = switchAccount(accepted.state, { accountId: ACCOUNT, authEpoch: EPOCH, now: at(MINUTE) });
  assert.equal(same.changed, false);
  assert.deepEqual(same.cleared, { notifications: 0, groups: 0, digestItems: 0, actions: 0, notificationIds: [] });
  assert.deepEqual(same.state, accepted.state);
  const reauthed = switchAccount(accepted.state, { accountId: ACCOUNT, authEpoch: 'epoch_2', now: at(MINUTE) });
  assert.equal(reauthed.changed, true);
  assert.equal(reauthed.cleared.notifications, 1);
  assert.equal(reauthed.state.accountId, ACCOUNT);
  assert.equal(reauthed.state.authEpoch, 'epoch_2');
  assert.deepEqual(reauthed.state.notifications, []);
  assert.equal(reauthed.state.switchedAt, at(MINUTE));
});

// ---------------------------------------------------------------------------
// State serialization, validation, bounds and purity
// ---------------------------------------------------------------------------

test('state round-trips through canonical JSON and tampering is rejected', () => {
  const first = acceptedEvent({ resourceId: 'res_state' });
  const grouped = runEval(first.state, eventOf('evt_2', { resourceId: 'res_state', occurredAt: at(MINUTE) }), { now: at(MINUTE) });
  const state = grouped.state;
  const text = serializeNotificationState(state);
  assert.deepEqual(deserializeNotificationState(text), state);
  assert.equal(serializeNotificationState(deserializeNotificationState(text)), text);
  assert.equal(JSON.parse(text).schema, NOTIFICATION_STATE_SCHEMA);

  const tampered = () => JSON.parse(text);
  const cases = [];
  cases.push((() => { const s = tampered(); s.notifications[0].title = 'secret'; return s; })());
  cases.push((() => { const s = tampered(); s.notifications[0].status = 'pending'; return s; })());
  cases.push((() => { const s = tampered(); s.notifications[0].id = 'ntf_short'; return s; })());
  cases.push((() => { const s = tampered(); s.notifications[0].createdAt = '2026-12-21T18:00:00Z'; return s; })());
  cases.push((() => { const s = tampered(); s.actions[0].id = 'act_tampered'; return s; })());
  cases.push((() => { const s = tampered(); s.actions[0].notificationId = 'ntf_00000000000000000000000000000000'; return s; })());
  cases.push((() => { const s = tampered(); s.digestItems.push({ ...s.digestItems[0] ?? { id: 'dig_x' } }); return s; })());
  cases.push((() => { const s = tampered(); s.groups[0].notificationId = 'ntf_00000000000000000000000000000000'; return s; })());
  cases.push((() => { const s = tampered(); s.extra = true; return s; })());
  cases.push((() => { const s = tampered(); s.notifications = Array.from({ length: NOTIFICATION_LIMITS.maxNotifications + 1 }, () => s.notifications[0]); return s; })());
  for (const candidate of cases) assertCode(() => validateNotificationState(candidate), 'invalid_state');
  assertCode(() => deserializeNotificationState('{not json'), 'invalid_state');
  assertCode(() => deserializeNotificationState('x'.repeat(NOTIFICATION_LIMITS.maxStateBytes + 1)), 'payload_too_large');

  // A tampered state blocks evaluation before anything is recorded.
  const bad = tampered();
  bad.notifications[0].title = 'smuggled';
  assertCode(() => evaluateNotification(bad, {
    event: eventOf('evt_on_bad_state'), preferences: DEFAULTS, permission: 'authorized', optIn: true, now: at(2 * MINUTE), authorize: allowAll,
  }), 'invalid_state');
});

test('state is bounded: oldest notifications and their references are pruned', () => {
  let state = freshState();
  let last = null;
  for (let index = 0; index < 202; index += 1) {
    last = runEval(state, eventOf(`evt_bound_${index}`, { resourceId: `res_bound_${index}` }));
    assert.equal(last.ok, true);
    assert.equal(last.code, 'accepted');
    state = last.state;
  }
  assert.equal(state.notifications.length, NOTIFICATION_LIMITS.maxNotifications);
  assert.equal(state.groups.length, NOTIFICATION_LIMITS.maxNotifications);
  assert.equal(state.actions.length, NOTIFICATION_LIMITS.maxNotifications * 2);
  assert.equal(state.notifications[0].eventId, 'evt_bound_2');
  assert.equal(state.notifications.at(-1).eventId, 'evt_bound_201');
  assert.equal(state.notifications.some((notification) => notification.eventId === 'evt_bound_0'), false);
  assert.equal(state.groups.some((group) => !state.notifications.some((notification) => notification.id === group.notificationId)), false);
  assert.equal(state.actions.some((action) => !state.notifications.some((notification) => notification.id === action.notificationId)), false);
  assert.doesNotThrow(() => validateNotificationState(state));
  // The pruned event id may be reused (it is no longer in state).
  const reused = runEval(state, eventOf('evt_bound_0'));
  assert.equal(reused.code, 'accepted');
  assert.equal(reused.state.notifications.length, NOTIFICATION_LIMITS.maxNotifications);
});

test('the module is pure: only node:crypto is imported and no platform I/O primitives are used', () => {
  const source = readFileSync(new URL('../src/notificationPolicy.js', import.meta.url), 'utf8');
  assert.match(source, /from 'node:crypto';/);
  assert.doesNotMatch(source, /from ['"]node:(fs|child_process|net|http|https|os|tls|dgram|worker_threads|sea|inspector)['"]/);
  for (const forbidden of [/\bfetch\s*\(/, /\bsetTimeout\s*\(/, /\bsetInterval\s*\(/, /\bspawn\s*\(/, /\bexec\s*\(/, /\bprocess\./, /\bDate\.now\s*\(/]) {
    assert.doesNotMatch(source, forbidden);
  }
  const imports = [...source.matchAll(/from ['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual(imports, ['node:crypto']);
});

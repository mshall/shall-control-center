// V6.3 Startup & Background — pure recommended-defaults, launch, login-item and
// bounded crash-recovery policy.
//
// This module is deliberately pure:
//   - no imports, no I/O, no timers, no OS calls and no credential storage;
//   - every exported function returns plain JSON-serialisable data;
//   - the actual OS login-item registration and runtime lifecycle stay in the
//     desktop host. Shall only models the owner's intent, the last observed OS
//     status and the actions the host should take next.
//
// Key distinctions encoded here:
//   - recommended defaults vs explicit owner overrides (only deviations from
//     the recommended default are stored as overrides, each with an audit row);
//   - Launch at Login intent vs the actual macOS login-item status
//     (disabled / enabled / approval-required / unsupported);
//   - login launch vs explicit app/Dock launch (explicit launch always opens a
//     window; "Start Minimized at Login" only applies to a login launch);
//   - bounded crash recovery with exponential backoff and a crash-loop breaker
//     that requires manual repair; an intentional quit/stop never schedules a
//     restart;
//   - interrupted work is resumed only when it is checkpointed and free of
//     uncertain or external effects; uncertain effects are marked for review
//     and are never replayed automatically.
//
// Serialized documents are checksummed. The checksum is keyless, so it detects
// accidental edits/corruption and naive tampering; it is NOT authentication.
// Strict schema validation (exact keys, types, ranges, cross-field invariants)
// is the real boundary and still applies after the checksum passes.

export class StartupPolicyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'StartupPolicyError';
    this.code = code;
  }
}

const fail = (code, message) => { throw new StartupPolicyError(code, message); };

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertExactKeys(value, keys, code, label) {
  if (!isPlainObject(value)) fail(code, `${label} must be a plain object`);
  const allowed = new Set(keys);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(code, `${label} has unexpected field "${key}"`);
  }
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) fail(code, `${label} is missing field "${key}"`);
  }
}

function assertKeys(value, required, optional, code, label) {
  if (!isPlainObject(value)) fail(code, `${label} must be a plain object`);
  const allowed = new Set([...required, ...optional]);
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) fail(code, `${label} has unexpected field "${key}"`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) fail(code, `${label} is missing field "${key}"`);
  }
}

function parseTimestamp(value, label, code) {
  if (typeof value !== 'string') fail(code, `${label} must be a canonical UTC ISO timestamp`);
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) fail(code, `${label} must be a canonical UTC ISO timestamp`);
  if (new Date(ms).toISOString() !== value) fail(code, `${label} must be a canonical UTC ISO timestamp`);
  return ms;
}

function isoNow(now) {
  if (now === undefined) return new Date().toISOString();
  if (typeof now === 'string' || typeof now === 'number' || now instanceof Date) {
    const date = new Date(now);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  fail('startup/invalid-time', 'now must be a Date, ISO timestamp, or epoch milliseconds');
}

function assertNotBefore(previousIso, nextIso, code = 'startup/time-backwards') {
  if (Date.parse(nextIso) < Date.parse(previousIso)) {
    fail(code, `time cannot move backwards (${nextIso} is before ${previousIso})`);
  }
}

// ---------------------------------------------------------------------------
// Recommended defaults for Settings -> General -> Startup & Background
// ---------------------------------------------------------------------------

export const STARTUP_POLICY_SCHEMA = 'shall-startup-policy';
export const STARTUP_POLICY_VERSION = 1;
export const STARTUP_POLICY_MAX_CHANGES = 200;

const RAW_SETTING_DEFINITIONS = [
  {
    key: 'startRuntimeOnOpen',
    title: 'Start Runtime Automatically on Open',
    description: 'Opening Shall starts the one authoritative local runtime and waits for readiness. If it is off, the window still opens and the runtime must be started explicitly.',
    type: 'boolean',
    defaultValue: true,
  },
  {
    key: 'launchAtLogin',
    title: 'Launch at Login',
    description: 'Recommended, but opt-in: off until the owner enables it. This is only the owner’s intent; the actual macOS login-item status is observed and reported separately.',
    type: 'boolean',
    defaultValue: false,
    optIn: true,
  },
  {
    key: 'startMinimizedAtLogin',
    title: 'Start Minimized at Login',
    description: 'When Launch at Login is active, start without opening a window. Explicit app/Dock launches always show the window, even when this is on.',
    type: 'boolean',
    defaultValue: true,
    appliesWhen: 'login-launch',
  },
  {
    key: 'keepRunningInBackground',
    title: 'Keep Running in Background',
    description: 'Closing the window keeps the approved runtime, queue and running tasks alive. A full Quit (Cmd+Q) is always an intentional stop.',
    type: 'boolean',
    defaultValue: true,
  },
  {
    key: 'restorePreviousSession',
    title: 'Restore Previous Session',
    description: 'An explicit launch restores the previous workspace, conversation and window state.',
    type: 'boolean',
    defaultValue: true,
  },
  {
    key: 'resumeInterruptedTasks',
    title: 'Resume Interrupted Tasks',
    description: 'Only checkpointed tasks with no uncertain or external effects are eligible. Anything uncertain is flagged for review and never replayed automatically.',
    type: 'enum',
    values: ['safe-eligible', 'never'],
    defaultValue: 'safe-eligible',
  },
  {
    key: 'automaticCrashRecovery',
    title: 'Automatic Crash Recovery',
    description: 'Restart an unexpectedly crashed runtime with bounded exponential backoff, then stop and require manual repair. An intentional quit/stop never restarts.',
    type: 'boolean',
    defaultValue: true,
  },
  {
    key: 'localAiRuntimeStart',
    title: 'Start Local AI Runtime on Demand',
    description: 'Start the local AI runtime only when an AI task actually needs it — never at login or app open. "manual" requires an explicit owner start.',
    type: 'enum',
    values: ['on-demand', 'manual'],
    defaultValue: 'on-demand',
  },
  {
    key: 'showMenuBarIcon',
    title: 'Show Menu Bar Icon',
    description: 'Show the menu-bar status item for background state, runtime health, reopening the window and quitting.',
    type: 'boolean',
    defaultValue: true,
  },
  {
    key: 'confirmFullQuitDuringActiveTasks',
    title: 'Confirm Full Quit During Active Tasks',
    description: 'Cmd+Q / Quit while tasks are active asks for explicit confirmation before the intentional full stop.',
    type: 'boolean',
    defaultValue: true,
  },
];

export const STARTUP_SETTING_DEFINITIONS = Object.freeze(RAW_SETTING_DEFINITIONS.map((definition) => Object.freeze({
  ...definition,
  values: definition.values ? Object.freeze([...definition.values]) : undefined,
})));

export const STARTUP_SETTING_KEYS = Object.freeze(STARTUP_SETTING_DEFINITIONS.map((definition) => definition.key));

const DEFINITION_BY_KEY = new Map(STARTUP_SETTING_DEFINITIONS.map((definition) => [definition.key, definition]));

export const STARTUP_DEFAULTS = Object.freeze(Object.fromEntries(
  STARTUP_SETTING_DEFINITIONS.map((definition) => [definition.key, definition.defaultValue]),
));

export const STARTUP_SETTING_TYPES = Object.freeze(['boolean', 'enum']);

function definitionFor(key, code = 'startup/invalid-setting') {
  if (typeof key !== 'string' || !DEFINITION_BY_KEY.has(key)) fail(code, `unknown startup setting "${String(key)}"`);
  return DEFINITION_BY_KEY.get(key);
}

function assertSettingValue(definition, value, code) {
  if (definition.type === 'boolean') {
    if (typeof value !== 'boolean') fail(code, `${definition.key} must be a boolean`);
    return;
  }
  if (typeof value !== 'string' || !definition.values.includes(value)) {
    fail(code, `${definition.key} must be one of: ${definition.values.join(', ')}`);
  }
}

export function isStartupSettingValue(key, value) {
  const definition = DEFINITION_BY_KEY.get(key);
  if (!definition) return false;
  try { assertSettingValue(definition, value, 'startup/invalid-value'); return true; } catch { return false; }
}

// ---------------------------------------------------------------------------
// Startup policy document: recommended defaults + explicit owner overrides
// ---------------------------------------------------------------------------

const POLICY_KEYS = Object.freeze(['schema', 'version', 'overrides', 'explicitChanges', 'updatedAt']);

export function assertStartupPolicy(policy) {
  assertExactKeys(policy, POLICY_KEYS, 'startup/invalid-policy', 'startup policy');
  if (policy.schema !== STARTUP_POLICY_SCHEMA) fail('startup/invalid-policy', `schema must be "${STARTUP_POLICY_SCHEMA}"`);
  if (policy.version !== STARTUP_POLICY_VERSION) fail('startup/invalid-policy', `version must be ${STARTUP_POLICY_VERSION}`);
  const updatedMs = parseTimestamp(policy.updatedAt, 'updatedAt', 'startup/invalid-policy');

  if (!isPlainObject(policy.overrides)) fail('startup/invalid-policy', 'overrides must be a plain object');
  for (const [key, value] of Object.entries(policy.overrides)) {
    const definition = definitionFor(key, 'startup/invalid-policy');
    assertSettingValue(definition, value, 'startup/invalid-policy');
    if (value === definition.defaultValue) {
      fail('startup/invalid-policy', `override for ${key} must differ from the recommended default (omit it instead)`);
    }
  }

  if (!Array.isArray(policy.explicitChanges)) fail('startup/invalid-policy', 'explicitChanges must be an array');
  if (policy.explicitChanges.length > STARTUP_POLICY_MAX_CHANGES) {
    fail('startup/invalid-policy', `explicitChanges cannot exceed ${STARTUP_POLICY_MAX_CHANGES} rows`);
  }

  let lastAtMs = -Infinity;
  const lastChangeByKey = new Map();
  for (const change of policy.explicitChanges) {
    assertExactKeys(change, ['key', 'previousValue', 'value', 'at', 'actor'], 'startup/invalid-policy', 'explicit change');
    const definition = definitionFor(change.key, 'startup/invalid-policy');
    if (change.actor !== 'owner') fail('startup/invalid-policy', 'explicit change actor must be "owner"');
    assertSettingValue(definition, change.previousValue, 'startup/invalid-policy');
    if (change.value !== null) {
      assertSettingValue(definition, change.value, 'startup/invalid-policy');
      if (change.value === definition.defaultValue) {
        fail('startup/invalid-policy', 'a reset to the recommended default must be recorded with value null');
      }
    }
    const atMs = parseTimestamp(change.at, 'explicit change at', 'startup/invalid-policy');
    if (atMs < lastAtMs) fail('startup/invalid-policy', 'explicitChanges must be in chronological order');
    lastAtMs = atMs;
    const effectiveAfter = change.value === null ? definition.defaultValue : change.value;
    if (change.previousValue === effectiveAfter) fail('startup/invalid-policy', 'an explicit change must alter the effective value');
    lastChangeByKey.set(change.key, change);
  }
  if (lastAtMs > updatedMs) fail('startup/invalid-policy', 'updatedAt cannot precede the last explicit change');

  for (const key of STARTUP_SETTING_KEYS) {
    const last = lastChangeByKey.get(key);
    const overridden = Object.hasOwn(policy.overrides, key);
    if (overridden) {
      if (!last) fail('startup/invalid-policy', `override for ${key} has no explicit change record`);
      if (last.value === null || last.value !== policy.overrides[key]) {
        fail('startup/invalid-policy', `override for ${key} does not match its last explicit change`);
      }
    } else if (last && last.value !== null) {
      fail('startup/invalid-policy', `explicit change for ${key} is not reflected in overrides`);
    }
  }
}

export function effectiveStartupSettings(policy) {
  assertStartupPolicy(policy);
  const values = {};
  for (const definition of STARTUP_SETTING_DEFINITIONS) {
    values[definition.key] = Object.hasOwn(policy.overrides, definition.key)
      ? policy.overrides[definition.key]
      : definition.defaultValue;
  }
  return values;
}

/**
 * Create a policy document. Only values that differ from the recommended
 * default are stored as explicit overrides; passing recommended values is a
 * no-op because the default already applies.
 */
export function createStartupPolicy({ now, changes = {} } = {}) {
  const at = isoNow(now);
  if (!isPlainObject(changes)) fail('startup/invalid-policy', 'changes must be a plain object');
  for (const key of Object.keys(changes)) definitionFor(key, 'startup/invalid-setting');

  const policy = {
    schema: STARTUP_POLICY_SCHEMA,
    version: STARTUP_POLICY_VERSION,
    overrides: {},
    explicitChanges: [],
    updatedAt: at,
  };

  for (const definition of STARTUP_SETTING_DEFINITIONS) {
    if (!Object.hasOwn(changes, definition.key)) continue;
    const value = changes[definition.key];
    assertSettingValue(definition, value, 'startup/invalid-value');
    if (value === definition.defaultValue) continue;
    policy.overrides[definition.key] = value;
    policy.explicitChanges.push({
      key: definition.key,
      previousValue: definition.defaultValue,
      value,
      at,
      actor: 'owner',
    });
  }
  return policy;
}

/**
 * Apply one explicit owner choice. Setting a value equal to the current
 * effective value is a no-op; choosing the recommended default after an
 * override resets it and records a null-value audit row.
 */
export function setStartupSetting(policy, key, value, { now } = {}) {
  const definition = definitionFor(key, 'startup/invalid-setting');
  assertStartupPolicy(policy);
  assertSettingValue(definition, value, 'startup/invalid-value');
  const at = isoNow(now);
  assertNotBefore(policy.updatedAt, at, 'startup/time-backwards');

  const current = Object.hasOwn(policy.overrides, key) ? policy.overrides[key] : definition.defaultValue;
  if (current === value) return policy;

  const overrides = { ...policy.overrides };
  const recordedValue = value === definition.defaultValue ? null : value;
  if (recordedValue === null) delete overrides[key];
  else overrides[key] = value;

  const explicitChanges = [...policy.explicitChanges, {
    key,
    previousValue: current,
    value: recordedValue,
    at,
    actor: 'owner',
  }];
  if (explicitChanges.length > STARTUP_POLICY_MAX_CHANGES) {
    explicitChanges.splice(0, explicitChanges.length - STARTUP_POLICY_MAX_CHANGES);
  }

  return {
    schema: STARTUP_POLICY_SCHEMA,
    version: STARTUP_POLICY_VERSION,
    overrides,
    explicitChanges,
    updatedAt: at,
  };
}

/** Apply several explicit owner settings together (in canonical key order). */
export function updateStartupPolicy(policy, patch, { now } = {}) {
  assertStartupPolicy(policy);
  if (!isPlainObject(patch)) fail('startup/invalid-policy', 'settings patch must be a plain object');
  for (const key of Object.keys(patch)) definitionFor(key, 'startup/invalid-setting');
  let next = policy;
  for (const key of STARTUP_SETTING_KEYS) {
    if (Object.hasOwn(patch, key)) next = setStartupSetting(next, key, patch[key], { now });
  }
  return next;
}

/** Return to the recommended default for one setting (records a reset row). */
export function resetStartupSetting(policy, key, { now } = {}) {
  const definition = definitionFor(key, 'startup/invalid-setting');
  assertStartupPolicy(policy);
  if (!Object.hasOwn(policy.overrides, key)) return policy;
  return setStartupSetting(policy, key, definition.defaultValue, { now });
}

/** Return every overridden setting to its recommended default. */
export function resetStartupPolicy(policy, { now } = {}) {
  assertStartupPolicy(policy);
  let next = policy;
  for (const key of STARTUP_SETTING_KEYS) {
    if (Object.hasOwn(next.overrides, key)) next = resetStartupSetting(next, key, { now });
  }
  return next;
}

/** UI-friendly view: definitions, effective values and explicit flags. */
export function describeStartupPolicy(policy) {
  assertStartupPolicy(policy);
  const values = effectiveStartupSettings(policy);
  return {
    schema: policy.schema,
    version: policy.version,
    updatedAt: policy.updatedAt,
    settings: STARTUP_SETTING_DEFINITIONS.map((definition) => {
      const explicit = Object.hasOwn(policy.overrides, definition.key);
      return {
        key: definition.key,
        title: definition.title,
        description: definition.description,
        type: definition.type,
        options: definition.values ? [...definition.values] : null,
        value: values[definition.key],
        recommendedDefault: definition.defaultValue,
        explicit,
        isRecommended: values[definition.key] === definition.defaultValue,
        appliesWhen: definition.appliesWhen ?? null,
        optIn: definition.optIn === true,
      };
    }),
    values,
    explicitChanges: policy.explicitChanges.map((change) => ({ ...change })),
  };
}

// ---------------------------------------------------------------------------
// Launch at Login: owner intent vs actual OS registration status
// ---------------------------------------------------------------------------

export const LOGIN_REGISTRATION_STATUSES = Object.freeze([
  'disabled', 'enabled', 'approval-required', 'unsupported',
]);

export const LOGIN_OUTCOMES = Object.freeze([
  'enabled', 'off', 'registration-required', 'approval-required',
  'stale-registration', 'stale-pending-registration', 'unsupported',
]);

export const LOGIN_NEEDS_ACTION = Object.freeze([
  'none', 'register', 'approve', 'unregister', 'cancel-registration', 'unsupported',
]);

/**
 * Compare the owner's Launch at Login intent with the last observed macOS
 * login-item status. `actualStatus` is an observation supplied by the host;
 * this module never registers, approves or removes anything itself.
 */
export function evaluateLoginStatus(policy, actualStatus) {
  assertStartupPolicy(policy);
  if (!LOGIN_REGISTRATION_STATUSES.includes(actualStatus)) {
    fail('startup/invalid-login-status', `login registration status must be one of: ${LOGIN_REGISTRATION_STATUSES.join(', ')}`);
  }
  const intended = effectiveStartupSettings(policy).launchAtLogin === true;
  const actualEnabled = actualStatus === 'enabled';
  let outcome;
  let intentSatisfied;
  let needsAction;
  let message;
  let manualStep = null;

  if (intended) {
    if (actualStatus === 'enabled') {
      outcome = 'enabled'; intentSatisfied = true; needsAction = 'none';
      message = 'Launch at Login is on and the OS reports the login item as enabled.';
    } else if (actualStatus === 'disabled') {
      outcome = 'registration-required'; intentSatisfied = false; needsAction = 'register';
      message = 'Launch at Login is on, but the OS reports the login item as disabled. Registration has not happened yet.';
      manualStep = 'Register Shall Control Center as a login item (or enable it in System Settings → General → Login Items), then re-read the OS status.';
    } else if (actualStatus === 'approval-required') {
      outcome = 'approval-required'; intentSatisfied = false; needsAction = 'approve';
      message = 'Launch at Login is on, but macOS still requires approval. No login launch happens until the OS reports enabled.';
      manualStep = 'Approve Shall Control Center in System Settings → General → Login Items, then re-read the OS status.';
    } else {
      outcome = 'unsupported'; intentSatisfied = false; needsAction = 'unsupported';
      message = 'Launch at Login is on in Shall, but this system does not support login-item registration, so the intent cannot take effect here.';
    }
  } else if (actualStatus === 'enabled') {
    outcome = 'stale-registration'; intentSatisfied = false; needsAction = 'unregister';
    message = 'Launch at Login is off in Shall, but macOS still reports the login item as enabled. Remove the registration so login does not launch the app against the owner’s intent.';
    manualStep = 'Remove Shall Control Center from System Settings → General → Login Items, then re-read the OS status.';
  } else if (actualStatus === 'approval-required') {
    outcome = 'stale-pending-registration'; intentSatisfied = false; needsAction = 'cancel-registration';
    message = 'Launch at Login is off in Shall, but a login-item registration is still pending macOS approval. Cancel it; do not approve it.';
    manualStep = 'Cancel/remove the pending Shall Control Center login item in System Settings → General → Login Items.';
  } else if (actualStatus === 'disabled') {
    outcome = 'off'; intentSatisfied = true; needsAction = 'none';
    message = 'Launch at Login is off and the OS reports no active login item.';
  } else {
    outcome = 'off'; intentSatisfied = true; needsAction = 'none';
    message = 'Launch at Login is off. Login-item registration is not supported on this system.';
  }

  return {
    intended,
    actualStatus,
    actualEnabled,
    effectiveAtLogin: actualEnabled,
    outcome,
    intentSatisfied,
    consistent: intentSatisfied,
    needsAction,
    actionRequired: needsAction !== 'none',
    message,
    manualStep,
  };
}

// ---------------------------------------------------------------------------
// Launch decisions (explicit app/Dock, login item, crash recovery)
// ---------------------------------------------------------------------------

export const LAUNCH_TRIGGERS = Object.freeze(['explicit', 'login', 'recovery']);
export const LAUNCH_PRESENTATIONS = Object.freeze(['window', 'menu-bar', 'none']);

function launchResult({
  trigger, active, suppressed, startRuntime, runtimeRunning, showWindow, minimized,
  presentation, reason, values, restorePreviousSession,
}) {
  return {
    trigger,
    active,
    suppressed,
    startRuntime,
    reuseRunningRuntime: runtimeRunning === true,
    showWindow,
    minimized,
    presentation,
    waitForReadiness: startRuntime,
    restorePreviousSession,
    showMenuBarIcon: values.showMenuBarIcon,
    startLocalAiRuntime: false,
    reason,
  };
}

/**
 * Decide what a launch trigger should do.
 *
 * - `explicit`: app icon, Dock click or "Open Shall". ALWAYS shows a window
 *   (never minimized by the login-only setting) and starts the runtime only
 *   when "Start Runtime Automatically on Open" is on and none is already running.
 * - `login`: only active when Launch at Login intent is on AND the OS reports
 *   the login item as enabled. Then "Start Minimized at Login" decides window
 *   vs menu-bar presentation.
 * - `recovery`: a bounded crash-recovery restart, background only (no window).
 *   The caller must obtain this trigger from the recovery reducer's
 *   start-runtime action; an intentional stop never produces one.
 */
export function decideLaunch({ trigger, policy, loginRegistration = 'disabled', runtimeRunning = false } = {}) {
  assertStartupPolicy(policy);
  if (!LAUNCH_TRIGGERS.includes(trigger)) {
    fail('startup/invalid-launch-trigger', `trigger must be one of: ${LAUNCH_TRIGGERS.join(', ')}`);
  }
  if (!LOGIN_REGISTRATION_STATUSES.includes(loginRegistration)) {
    fail('startup/invalid-login-status', `login registration status must be one of: ${LOGIN_REGISTRATION_STATUSES.join(', ')}`);
  }
  if (typeof runtimeRunning !== 'boolean') fail('startup/invalid-input', 'runtimeRunning must be a boolean');
  const values = effectiveStartupSettings(policy);

  if (trigger === 'explicit') {
    const startRuntime = values.startRuntimeOnOpen === true && !runtimeRunning;
    return launchResult({
      trigger, active: true, suppressed: false, startRuntime, runtimeRunning,
      showWindow: true, minimized: false, presentation: 'window',
      reason: 'explicit-launch-shows-window', values,
      restorePreviousSession: values.restorePreviousSession === true,
    });
  }

  if (trigger === 'login') {
    if (values.launchAtLogin !== true) {
      return launchResult({
        trigger, active: false, suppressed: true, startRuntime: false, runtimeRunning: false,
        showWindow: false, minimized: false, presentation: 'none',
        reason: 'launch-at-login-off', values, restorePreviousSession: false,
      });
    }
    if (loginRegistration !== 'enabled') {
      return launchResult({
        trigger, active: false, suppressed: true, startRuntime: false, runtimeRunning: false,
        showWindow: false, minimized: false, presentation: 'none',
        reason: `login-registration-${loginRegistration}`, values, restorePreviousSession: false,
      });
    }
    const minimized = values.startMinimizedAtLogin === true;
    const startRuntime = values.startRuntimeOnOpen === true && !runtimeRunning;
    return launchResult({
      trigger, active: true, suppressed: false, startRuntime, runtimeRunning,
      showWindow: !minimized, minimized,
      presentation: minimized ? 'menu-bar' : 'window',
      reason: minimized ? 'login-launch-minimized' : 'login-launch-shows-window', values,
      restorePreviousSession: false,
    });
  }

  // trigger === 'recovery'
  if (values.automaticCrashRecovery !== true) {
    return launchResult({
      trigger, active: false, suppressed: true, startRuntime: false, runtimeRunning,
      showWindow: false, minimized: false, presentation: 'none',
      reason: 'automatic-crash-recovery-disabled', values, restorePreviousSession: false,
    });
  }
  if (runtimeRunning) {
    return launchResult({
      trigger, active: false, suppressed: true, startRuntime: false, runtimeRunning: true,
      showWindow: false, minimized: false, presentation: 'none',
      reason: 'runtime-already-running', values, restorePreviousSession: false,
    });
  }
  return launchResult({
    trigger, active: true, suppressed: false, startRuntime: true, runtimeRunning: false,
    showWindow: false, minimized: false, presentation: 'none',
    reason: 'crash-recovery-restart', values, restorePreviousSession: false,
  });
}

/**
 * Local AI runtime starts only for actual AI work when the mode is on-demand.
 * It never starts on app open, login or crash recovery.
 */
export function decideLocalAiRuntime({ policy, needsAi = false } = {}) {
  assertStartupPolicy(policy);
  if (typeof needsAi !== 'boolean') fail('startup/invalid-input', 'needsAi must be a boolean');
  const mode = effectiveStartupSettings(policy).localAiRuntimeStart;
  const start = mode === 'on-demand' && needsAi;
  return {
    mode,
    start,
    reason: start ? 'ai-work-requested' : mode === 'manual' && needsAi ? 'manual-start-required' : 'no-ai-work',
  };
}

function assertActiveTaskCount(activeTasks) {
  if (!Number.isInteger(activeTasks) || activeTasks < 0) {
    fail('startup/invalid-count', 'activeTasks must be a non-negative integer');
  }
}

/** What a full Quit (Cmd+Q) should do given the active-task count. */
export function decideFullQuit({ policy, activeTasks = 0 } = {}) {
  assertStartupPolicy(policy);
  assertActiveTaskCount(activeTasks);
  const values = effectiveStartupSettings(policy);
  const requiresConfirmation = values.confirmFullQuitDuringActiveTasks === true && activeTasks > 0;
  return {
    requiresConfirmation,
    activeTasks,
    intentional: true,
    reason: requiresConfirmation
      ? 'active-tasks-confirm-required'
      : activeTasks > 0 ? 'confirmation-disabled' : 'no-active-tasks',
  };
}

/** What closing the window should do given the active-task count. */
export function decideWindowClose({ policy, activeTasks = 0 } = {}) {
  assertStartupPolicy(policy);
  assertActiveTaskCount(activeTasks);
  const values = effectiveStartupSettings(policy);
  if (values.keepRunningInBackground === true) {
    return {
      action: 'hide-window', keepRunning: true, requiresConfirmation: false,
      activeTasks, reason: 'keep-running-in-background',
    };
  }
  return {
    action: activeTasks > 0 ? 'confirm-full-quit' : 'close-window-and-stop',
    keepRunning: false,
    requiresConfirmation: activeTasks > 0,
    activeTasks,
    reason: activeTasks > 0 ? 'background-off-with-active-tasks' : 'background-off',
  };
}

// ---------------------------------------------------------------------------
// Interrupted tasks: resume only safe, checkpointed work
// ---------------------------------------------------------------------------

export const INTERRUPTED_TASK_SIDE_EFFECTS = Object.freeze(['none', 'local', 'external']);
export const INTERRUPTED_TASK_EFFECT_OUTCOMES = Object.freeze(['none', 'completed', 'unknown']);
const TASK_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;

function assertInterruptedTask(task) {
  assertExactKeys(task, ['id', 'checkpointed', 'sideEffects', 'effectOutcome', 'idempotent'], 'startup/invalid-task', 'interrupted task');
  if (typeof task.id !== 'string' || !TASK_ID_PATTERN.test(task.id)) {
    fail('startup/invalid-task', 'task id must be 1-120 characters of [A-Za-z0-9._:-]');
  }
  if (typeof task.checkpointed !== 'boolean') fail('startup/invalid-task', 'checkpointed must be a boolean');
  if (typeof task.idempotent !== 'boolean') fail('startup/invalid-task', 'idempotent must be a boolean');
  if (!INTERRUPTED_TASK_SIDE_EFFECTS.includes(task.sideEffects)) {
    fail('startup/invalid-task', `sideEffects must be one of: ${INTERRUPTED_TASK_SIDE_EFFECTS.join(', ')}`);
  }
  if (!INTERRUPTED_TASK_EFFECT_OUTCOMES.includes(task.effectOutcome)) {
    fail('startup/invalid-task', `effectOutcome must be one of: ${INTERRUPTED_TASK_EFFECT_OUTCOMES.join(', ')}`);
  }
  if (task.sideEffects === 'none' && task.effectOutcome !== 'none') {
    fail('startup/invalid-task', 'a task with no side effects cannot have a completed or unknown effect outcome');
  }
}

/**
 * Classify a task left interrupted by a crash/quit. Automatic resume is only
 * granted to checkpointed tasks whose effects are known and local/none.
 * External or uncertain effects are surfaced for owner review and never
 * replayed automatically.
 */
export function classifyInterruptedTask(task, policy) {
  assertStartupPolicy(policy);
  assertInterruptedTask(task);
  const resumeMode = effectiveStartupSettings(policy).resumeInterruptedTasks;
  const uncertain = task.effectOutcome === 'unknown';
  const external = task.sideEffects === 'external';
  const needsReview = uncertain || external;

  let decision;
  let reason;
  if (resumeMode === 'never') {
    decision = 'skip'; reason = 'resume-disabled';
  } else if (!task.checkpointed) {
    decision = 'skip'; reason = 'no-checkpoint';
  } else if (external) {
    decision = 'needs-review'; reason = 'external-effects-require-review';
  } else if (uncertain) {
    decision = 'needs-review'; reason = 'effect-outcome-unknown';
  } else if (task.sideEffects === 'local' && task.effectOutcome === 'completed' && task.idempotent !== true) {
    decision = 'skip'; reason = 'non-idempotent-completed-effect';
  } else {
    decision = 'resume';
    reason = task.sideEffects === 'local' ? 'idempotent-local-checkpoint' : 'safe-checkpointed-task';
  }

  return {
    taskId: task.id,
    decision,
    reason,
    automaticResume: decision === 'resume',
    needsReview,
    replayExternalEffects: false,
  };
}

/** Classify many tasks and count decisions for an "Interrupted work" view. */
export function planInterruptedTaskResume(tasks, policy) {
  assertStartupPolicy(policy);
  if (!Array.isArray(tasks)) fail('startup/invalid-task', 'tasks must be an array');
  const decisions = tasks.map((task) => classifyInterruptedTask(task, policy));
  const counts = { resume: 0, skip: 0, 'needs-review': 0 };
  for (const decision of decisions) counts[decision.decision] += 1;
  return {
    decisions,
    counts,
    requiresReview: decisions.filter((decision) => decision.needsReview).map((decision) => decision.taskId),
  };
}

// ---------------------------------------------------------------------------
// Crash recovery: bounded backoff + crash-loop breaker + manual repair
// ---------------------------------------------------------------------------

export const RECOVERY_STATE_SCHEMA = 'shall-startup-recovery-state';
export const RECOVERY_STATE_VERSION = 1;

export const RECOVERY_STATUSES = Object.freeze(['idle', 'running', 'backoff', 'repair-required', 'stopped']);
export const RECOVERY_START_ORIGINS = Object.freeze(['explicit', 'login', 'recovery']);
export const RECOVERY_STOP_REASONS = Object.freeze(['quit', 'user-stop', 'close']);
export const RECOVERY_REVIEW_KINDS = Object.freeze(['prompt-delivery', 'external-action', 'local-write', 'unknown']);
export const RECOVERY_EVENT_TYPES = Object.freeze([
  'launch', 'tick', 'crash', 'intentional-stop', 'manual-repair', 'acknowledge-review',
]);

export const RECOVERY_LIMITS = Object.freeze({
  baseDelayMs: 2000,
  maxDelayMs: 30000,
  // Automatic restarts allowed inside one crash window; the next crash opens
  // the breaker and requires manual repair. Delays: 2s, 4s, 8s.
  maxRecoveryAttempts: 3,
  crashWindowMs: 10 * 60 * 1000,
  stableAfterMs: 5 * 60 * 1000,
  maxErrorCodeLength: 64,
  maxErrorMessageLength: 300,
  maxRecentCrashes: 10,
  maxReviewItems: 50,
  maxReviewIdLength: 120,
  maxReviewSummaryLength: 200,
});

export const RECOVERY_STATUS_LABELS = Object.freeze({
  idle: 'Not running',
  running: 'Running',
  backoff: 'Restart scheduled',
  'repair-required': 'Manual repair required',
  stopped: 'Stopped intentionally',
});

const RECOVERY_STATE_KEYS = Object.freeze([
  'schema', 'version', 'status',
  'totalCrashes', 'consecutiveCrashes', 'recentCrashTimes',
  'restartAttempt', 'nextRestartAt',
  'lastError', 'lastCrashAt', 'lastStartAt', 'lastStartOrigin', 'lastStableAt',
  'lastIntentionalStopAt', 'lastIntentionalStopReason',
  'manualRepairRequired', 'lastManualRepairAt', 'repairCount', 'lastBreakerAt',
  'needsReview', 'updatedAt',
]);

const ERROR_CODE_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/;
const REVIEW_ID_PATTERN = /^[A-Za-z0-9._:-]{1,120}$/;

/**
 * Redact common secret shapes from free text and bound its length. This is a
 * best-effort safety net for crash messages; callers should still avoid
 * putting credentials into diagnostics at all.
 */
export function redactSensitiveText(value, maxLength = RECOVERY_LIMITS.maxErrorMessageLength) {
  if (typeof value !== 'string') fail('startup/invalid-input', 'text must be a string');
  if (!Number.isInteger(maxLength) || maxLength < 8 || maxLength > 4000) {
    fail('startup/invalid-input', 'maxLength must be an integer between 8 and 4000');
  }
  let text = value.replace(/\r\n?/g, '\n');
  text = text.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[redacted-private-key]');
  text = text.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]');
  text = text.replace(
    /\b(api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|token|secret|password|passwd|authorization)\b(\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
    (_match, name, separator) => `${name}${separator}[redacted]`,
  );
  text = text.replace(/\b(?:sk|pk|ghp|gho|ghs|ghu|github_pat|xox[baprs])[-_][A-Za-z0-9_-]{8,}\b/g, '[redacted-key]');
  text = text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s:@]+:[^/\s@]+@/gi, '$1[redacted]@');
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '(empty)';
  if (text.length > maxLength) text = `${text.slice(0, maxLength - 1)}…`;
  return text;
}

function normalizeCrashError(input, at) {
  assertKeys(input, ['message'], ['code'], 'startup/invalid-recovery-event', 'crash error');
  if (typeof input.message !== 'string') fail('startup/invalid-recovery-event', 'crash error message must be a string');
  const code = input.code === undefined ? 'unknown-error' : input.code;
  if (typeof code !== 'string' || !ERROR_CODE_PATTERN.test(code)) {
    fail('startup/invalid-recovery-event', 'crash error code must be 1-64 characters of [A-Za-z0-9._:-]');
  }
  return {
    code,
    message: redactSensitiveText(input.message, RECOVERY_LIMITS.maxErrorMessageLength),
    at,
  };
}

function normalizeReviewItems(input, at, existing) {
  if (input === undefined) return [];
  if (!Array.isArray(input)) fail('startup/invalid-recovery-event', 'uncertainEffects must be an array');
  const seen = new Set(existing.map((item) => item.id));
  const items = [];
  for (const raw of input) {
    assertExactKeys(raw, ['id', 'kind', 'summary'], 'startup/invalid-recovery-event', 'uncertain effect');
    if (typeof raw.id !== 'string' || !REVIEW_ID_PATTERN.test(raw.id)) {
      fail('startup/invalid-recovery-event', 'uncertain effect id must be 1-120 characters of [A-Za-z0-9._:-]');
    }
    if (seen.has(raw.id)) fail('startup/duplicate-review-id', `uncertain effect id "${raw.id}" is already awaiting review`);
    seen.add(raw.id);
    if (!RECOVERY_REVIEW_KINDS.includes(raw.kind)) {
      fail('startup/invalid-recovery-event', `uncertain effect kind must be one of: ${RECOVERY_REVIEW_KINDS.join(', ')}`);
    }
    if (typeof raw.summary !== 'string' || !raw.summary.trim()) {
      fail('startup/invalid-recovery-event', 'uncertain effect summary is required');
    }
    items.push({
      id: raw.id,
      kind: raw.kind,
      summary: redactSensitiveText(raw.summary, RECOVERY_LIMITS.maxReviewSummaryLength),
      recordedAt: at,
    });
  }
  if (existing.length + items.length > RECOVERY_LIMITS.maxReviewItems) {
    fail('startup/review-limit', `at most ${RECOVERY_LIMITS.maxReviewItems} items can await review`);
  }
  return items;
}

function copyRecoveryState(state) {
  return {
    ...state,
    recentCrashTimes: [...state.recentCrashTimes],
    lastError: state.lastError ? { ...state.lastError } : null,
    needsReview: state.needsReview.map((item) => ({ ...item })),
  };
}

export function assertRecoveryState(state) {
  assertExactKeys(state, RECOVERY_STATE_KEYS, 'startup/invalid-recovery-state', 'recovery state');
  if (state.schema !== RECOVERY_STATE_SCHEMA) fail('startup/invalid-recovery-state', `schema must be "${RECOVERY_STATE_SCHEMA}"`);
  if (state.version !== RECOVERY_STATE_VERSION) fail('startup/invalid-recovery-state', `version must be ${RECOVERY_STATE_VERSION}`);
  if (!RECOVERY_STATUSES.includes(state.status)) fail('startup/invalid-recovery-state', 'status is not a known recovery status');

  for (const field of ['totalCrashes', 'consecutiveCrashes', 'repairCount']) {
    if (!Number.isInteger(state[field]) || state[field] < 0) fail('startup/invalid-recovery-state', `${field} must be a non-negative integer`);
  }
  if (!Number.isInteger(state.restartAttempt) || state.restartAttempt < 0 || state.restartAttempt > RECOVERY_LIMITS.maxRecoveryAttempts) {
    fail('startup/invalid-recovery-state', `restartAttempt must be an integer between 0 and ${RECOVERY_LIMITS.maxRecoveryAttempts}`);
  }
  if (!Array.isArray(state.recentCrashTimes) || state.recentCrashTimes.length > RECOVERY_LIMITS.maxRecentCrashes) {
    fail('startup/invalid-recovery-state', 'recentCrashTimes must be an array within the recent-crash bound');
  }
  let previousMs = -Infinity;
  for (const timestamp of state.recentCrashTimes) {
    const ms = parseTimestamp(timestamp, 'recentCrashTimes entry', 'startup/invalid-recovery-state');
    if (ms < previousMs) fail('startup/invalid-recovery-state', 'recentCrashTimes must be in chronological order');
    previousMs = ms;
  }
  if (state.consecutiveCrashes !== state.recentCrashTimes.length) {
    fail('startup/invalid-recovery-state', 'consecutiveCrashes must equal recentCrashTimes.length');
  }
  if (state.consecutiveCrashes > state.totalCrashes) {
    fail('startup/invalid-recovery-state', 'consecutiveCrashes cannot exceed totalCrashes');
  }

  for (const field of ['nextRestartAt', 'lastCrashAt', 'lastStartAt', 'lastStableAt', 'lastIntentionalStopAt', 'lastManualRepairAt', 'lastBreakerAt']) {
    if (state[field] !== null) parseTimestamp(state[field], field, 'startup/invalid-recovery-state');
  }
  if (state.lastStartOrigin !== null && !RECOVERY_START_ORIGINS.includes(state.lastStartOrigin)) {
    fail('startup/invalid-recovery-state', 'lastStartOrigin is not a known launch origin');
  }
  if (state.lastIntentionalStopReason !== null && !RECOVERY_STOP_REASONS.includes(state.lastIntentionalStopReason)) {
    fail('startup/invalid-recovery-state', 'lastIntentionalStopReason is not a known stop reason');
  }
  if (typeof state.manualRepairRequired !== 'boolean') fail('startup/invalid-recovery-state', 'manualRepairRequired must be a boolean');

  if (state.lastError !== null) {
    assertExactKeys(state.lastError, ['code', 'message', 'at'], 'startup/invalid-recovery-state', 'lastError');
    if (typeof state.lastError.code !== 'string' || !ERROR_CODE_PATTERN.test(state.lastError.code)) {
      fail('startup/invalid-recovery-state', 'lastError.code is invalid');
    }
    if (typeof state.lastError.message !== 'string' || !state.lastError.message || state.lastError.message.length > RECOVERY_LIMITS.maxErrorMessageLength) {
      fail('startup/invalid-recovery-state', 'lastError.message is empty or exceeds the length bound');
    }
    parseTimestamp(state.lastError.at, 'lastError.at', 'startup/invalid-recovery-state');
  }

  if (!Array.isArray(state.needsReview) || state.needsReview.length > RECOVERY_LIMITS.maxReviewItems) {
    fail('startup/invalid-recovery-state', 'needsReview must be an array within the review bound');
  }
  const reviewIds = new Set();
  for (const item of state.needsReview) {
    assertExactKeys(item, ['id', 'kind', 'summary', 'recordedAt'], 'startup/invalid-recovery-state', 'review item');
    if (typeof item.id !== 'string' || !REVIEW_ID_PATTERN.test(item.id) || reviewIds.has(item.id)) {
      fail('startup/invalid-recovery-state', 'review item id is invalid or duplicated');
    }
    reviewIds.add(item.id);
    if (!RECOVERY_REVIEW_KINDS.includes(item.kind)) fail('startup/invalid-recovery-state', 'review item kind is invalid');
    if (typeof item.summary !== 'string' || !item.summary || item.summary.length > RECOVERY_LIMITS.maxReviewSummaryLength) {
      fail('startup/invalid-recovery-state', 'review item summary is empty or exceeds the length bound');
    }
    parseTimestamp(item.recordedAt, 'review item recordedAt', 'startup/invalid-recovery-state');
  }

  const updatedMs = parseTimestamp(state.updatedAt, 'updatedAt', 'startup/invalid-recovery-state');
  if (state.lastError !== null && Date.parse(state.lastError.at) > updatedMs) {
    fail('startup/invalid-recovery-state', 'lastError.at cannot be after updatedAt');
  }

  if (state.status === 'backoff') {
    if (state.nextRestartAt === null) fail('startup/invalid-recovery-state', 'a backoff state requires nextRestartAt');
    if (state.restartAttempt < 1) fail('startup/invalid-recovery-state', 'a backoff state requires restartAttempt >= 1');
    if (state.manualRepairRequired) fail('startup/invalid-recovery-state', 'a backoff state cannot require manual repair');
    if (state.consecutiveCrashes < 1) fail('startup/invalid-recovery-state', 'a backoff state requires at least one recent crash');
  } else if (state.nextRestartAt !== null) {
    fail('startup/invalid-recovery-state', 'nextRestartAt must be null unless a restart is scheduled');
  }
  if (state.status === 'repair-required') {
    if (!state.manualRepairRequired) fail('startup/invalid-recovery-state', 'repair-required status requires manualRepairRequired');
    if (state.restartAttempt !== 0) fail('startup/invalid-recovery-state', 'repair-required status requires restartAttempt 0');
  }
}

export function createRecoveryState({ now } = {}) {
  return {
    schema: RECOVERY_STATE_SCHEMA,
    version: RECOVERY_STATE_VERSION,
    status: 'idle',
    totalCrashes: 0,
    consecutiveCrashes: 0,
    recentCrashTimes: [],
    restartAttempt: 0,
    nextRestartAt: null,
    lastError: null,
    lastCrashAt: null,
    lastStartAt: null,
    lastStartOrigin: null,
    lastStableAt: null,
    lastIntentionalStopAt: null,
    lastIntentionalStopReason: null,
    manualRepairRequired: false,
    lastManualRepairAt: null,
    repairCount: 0,
    lastBreakerAt: null,
    needsReview: [],
    updatedAt: isoNow(now),
  };
}

/**
 * Pure recovery reducer. Returns `{ state, action }`; never performs I/O.
 *
 * Events:
 *   { type: 'launch', origin: 'explicit' | 'login' }
 *   { type: 'tick' }                                  // advance timers / stability
 *   { type: 'crash', error: { code?, message }, uncertainEffects?: [...] }
 *   { type: 'intentional-stop', reason?: 'quit' | 'user-stop' | 'close' }
 *   { type: 'manual-repair' }
 *   { type: 'acknowledge-review', id }
 *
 * Actions (the host's only permitted next steps):
 *   start-runtime, schedule-restart, manual-repair-required,
 *   crash-streak-reset, recovery-rearmed, review-acknowledged, none.
 * No action ever replays uncertain effects; actions that start the runtime
 * carry `replayUncertainEffects: false` and the pending review ids.
 */
export function reduceRecovery(state, event, { now } = {}) {
  assertRecoveryState(state);
  if (!isPlainObject(event) || typeof event.type !== 'string') {
    fail('startup/invalid-recovery-event', 'recovery event must be an object with a string type');
  }
  if (!RECOVERY_EVENT_TYPES.includes(event.type)) {
    fail('startup/invalid-recovery-event', `unknown recovery event type "${event.type}"`);
  }
  const at = isoNow(now);
  assertNotBefore(state.updatedAt, at, 'startup/time-backwards');
  const atMs = Date.parse(at);
  const base = () => ({ ...copyRecoveryState(state), updatedAt: at });
  const pendingReviewIds = () => state.needsReview.map((item) => item.id);

  if (event.type === 'launch') {
    assertKeys(event, ['type', 'origin'], [], 'startup/invalid-recovery-event', 'launch event');
    if (event.origin !== 'explicit' && event.origin !== 'login') {
      fail('startup/invalid-recovery-event', 'launch origin must be "explicit" or "login"');
    }
    if (state.status === 'running') {
      return { state: base(), action: { type: 'none', reason: 'already-running' } };
    }
    const next = {
      ...base(),
      status: 'running',
      lastStartAt: at,
      lastStartOrigin: event.origin,
      nextRestartAt: null,
    };
    return {
      state: next,
      action: {
        type: 'start-runtime',
        origin: event.origin,
        at,
        automaticRecoveryArmed: next.manualRepairRequired === false,
        replayUncertainEffects: false,
        pendingReviewIds: pendingReviewIds(),
      },
    };
  }

  if (event.type === 'tick') {
    assertExactKeys(event, ['type'], 'startup/invalid-recovery-event', 'tick event');
    if (state.status === 'backoff') {
      if (atMs < Date.parse(state.nextRestartAt)) {
        return {
          state: base(),
          action: { type: 'none', reason: 'restart-not-due', nextRestartAt: state.nextRestartAt },
        };
      }
      const next = {
        ...base(),
        status: 'running',
        nextRestartAt: null,
        lastStartAt: at,
        lastStartOrigin: 'recovery',
      };
      return {
        state: next,
        action: {
          type: 'start-runtime',
          origin: 'recovery',
          at,
          attempt: next.restartAttempt,
          replayUncertainEffects: false,
          pendingReviewIds: pendingReviewIds(),
        },
      };
    }
    if (
      state.status === 'running'
      && state.consecutiveCrashes > 0
      && state.lastStartAt !== null
      && atMs - Date.parse(state.lastStartAt) >= RECOVERY_LIMITS.stableAfterMs
    ) {
      const next = {
        ...base(),
        recentCrashTimes: [],
        consecutiveCrashes: 0,
        restartAttempt: 0,
        lastStableAt: at,
      };
      return {
        state: next,
        action: { type: 'crash-streak-reset', at, stableAfterMs: RECOVERY_LIMITS.stableAfterMs },
      };
    }
    return { state: base(), action: { type: 'none', reason: 'no-timer-action' } };
  }

  if (event.type === 'crash') {
    assertKeys(event, ['type', 'error'], ['uncertainEffects'], 'startup/invalid-recovery-event', 'crash event');
    const error = normalizeCrashError(event.error, at);
    const addedReview = normalizeReviewItems(event.uncertainEffects, at, state.needsReview);

    if (state.status !== 'running') {
      // A late exit report after an intentional stop, or a stray crash while
      // not running, never starts anything and never changes the crash count.
      return {
        state: base(),
        action: {
          type: 'none',
          ignored: true,
          reason: state.status === 'stopped' ? 'intentional-stop-never-restarts' : 'crash-outside-running-run',
        },
      };
    }

    const cutoff = atMs - RECOVERY_LIMITS.crashWindowMs;
    const recentCrashTimes = state.recentCrashTimes
      .filter((timestamp) => Date.parse(timestamp) >= cutoff)
      .concat(at)
      .slice(-RECOVERY_LIMITS.maxRecentCrashes);
    const consecutiveCrashes = recentCrashTimes.length;
    const needsReview = [...state.needsReview.map((item) => ({ ...item })), ...addedReview];
    const crashed = {
      ...base(),
      totalCrashes: state.totalCrashes + 1,
      consecutiveCrashes,
      recentCrashTimes,
      lastCrashAt: at,
      lastError: error,
      needsReview,
      updatedAt: at,
    };

    if (state.manualRepairRequired) {
      return {
        state: { ...crashed, status: 'repair-required', nextRestartAt: null, restartAttempt: 0 },
        action: {
          type: 'manual-repair-required',
          at,
          reason: 'breaker-already-open',
          crashesInWindow: consecutiveCrashes,
          totalCrashes: crashed.totalCrashes,
          error: { ...error },
          replayUncertainEffects: false,
          pendingReviewIds: needsReview.map((item) => item.id),
        },
      };
    }

    if (consecutiveCrashes > RECOVERY_LIMITS.maxRecoveryAttempts) {
      return {
        state: {
          ...crashed,
          status: 'repair-required',
          manualRepairRequired: true,
          lastBreakerAt: at,
          nextRestartAt: null,
          restartAttempt: 0,
        },
        action: {
          type: 'manual-repair-required',
          at,
          reason: 'crash-loop-breaker',
          crashesInWindow: consecutiveCrashes,
          totalCrashes: crashed.totalCrashes,
          error: { ...error },
          replayUncertainEffects: false,
          pendingReviewIds: needsReview.map((item) => item.id),
        },
      };
    }

    const delayMs = Math.min(
      RECOVERY_LIMITS.baseDelayMs * (2 ** (consecutiveCrashes - 1)),
      RECOVERY_LIMITS.maxDelayMs,
    );
    const nextRestartAt = new Date(atMs + delayMs).toISOString();
    return {
      state: { ...crashed, status: 'backoff', restartAttempt: consecutiveCrashes, nextRestartAt },
      action: {
        type: 'schedule-restart',
        at,
        attempt: consecutiveCrashes,
        maxAttempts: RECOVERY_LIMITS.maxRecoveryAttempts,
        delayMs,
        nextRestartAt,
        replayUncertainEffects: false,
        pendingReviewIds: needsReview.map((item) => item.id),
      },
    };
  }

  if (event.type === 'intentional-stop') {
    assertKeys(event, ['type'], ['reason'], 'startup/invalid-recovery-event', 'intentional-stop event');
    const reason = event.reason === undefined ? 'quit' : event.reason;
    if (!RECOVERY_STOP_REASONS.includes(reason)) {
      fail('startup/invalid-recovery-event', `intentional stop reason must be one of: ${RECOVERY_STOP_REASONS.join(', ')}`);
    }
    const cancelledRestart = state.status === 'backoff' || state.nextRestartAt !== null;
    const next = {
      ...base(),
      status: 'stopped',
      recentCrashTimes: [],
      consecutiveCrashes: 0,
      restartAttempt: 0,
      nextRestartAt: null,
      lastIntentionalStopAt: at,
      lastIntentionalStopReason: reason,
      lastStartOrigin: null,
    };
    return {
      state: next,
      action: { type: 'none', reason: 'intentional-stop-never-restarts', cancelledRestart },
    };
  }

  if (event.type === 'manual-repair') {
    assertExactKeys(event, ['type'], 'startup/invalid-recovery-event', 'manual-repair event');
    const wasBackoffOrBroken = state.status === 'repair-required' || state.status === 'backoff';
    const next = {
      ...base(),
      status: wasBackoffOrBroken ? 'idle' : state.status,
      recentCrashTimes: [],
      consecutiveCrashes: 0,
      restartAttempt: 0,
      nextRestartAt: null,
      manualRepairRequired: false,
      lastManualRepairAt: at,
      repairCount: state.repairCount + 1,
    };
    return {
      state: next,
      action: {
        type: 'recovery-rearmed',
        at,
        status: next.status,
        repairCount: next.repairCount,
        replayUncertainEffects: false,
      },
    };
  }

  // event.type === 'acknowledge-review'
  assertExactKeys(event, ['type', 'id'], 'startup/invalid-recovery-event', 'acknowledge-review event');
  if (typeof event.id !== 'string') fail('startup/invalid-recovery-event', 'review id must be a string');
  if (!state.needsReview.some((item) => item.id === event.id)) {
    fail('startup/unknown-review-item', `no review item with id "${event.id}"`);
  }
  const needsReview = state.needsReview
    .filter((item) => item.id !== event.id)
    .map((item) => ({ ...item }));
  return {
    state: { ...base(), needsReview },
    action: { type: 'review-acknowledged', at, id: event.id, replayUncertainEffects: false },
  };
}

/** UI/diagnostics summary of the recovery state. */
export function recoverySummary(state) {
  assertRecoveryState(state);
  return {
    status: state.status,
    label: RECOVERY_STATUS_LABELS[state.status],
    automaticRecoveryArmed: state.manualRepairRequired === false,
    manualRepairRequired: state.manualRepairRequired,
    canAutoRestart: state.status === 'backoff' && state.nextRestartAt !== null,
    totalCrashes: state.totalCrashes,
    consecutiveCrashes: state.consecutiveCrashes,
    recoveryAttemptsInWindow: state.recentCrashTimes.length,
    maxRecoveryAttempts: RECOVERY_LIMITS.maxRecoveryAttempts,
    crashWindowMs: RECOVERY_LIMITS.crashWindowMs,
    stableAfterMs: RECOVERY_LIMITS.stableAfterMs,
    restartAttempt: state.restartAttempt,
    nextRestartAt: state.nextRestartAt,
    lastError: state.lastError ? { ...state.lastError } : null,
    lastCrashAt: state.lastCrashAt,
    lastStartAt: state.lastStartAt,
    lastStartOrigin: state.lastStartOrigin,
    lastStableAt: state.lastStableAt,
    lastIntentionalStopAt: state.lastIntentionalStopAt,
    lastIntentionalStopReason: state.lastIntentionalStopReason,
    lastManualRepairAt: state.lastManualRepairAt,
    lastBreakerAt: state.lastBreakerAt,
    repairCount: state.repairCount,
    needsReview: state.needsReview.map((item) => ({ ...item })),
    reviewCount: state.needsReview.length,
    replayUncertainEffects: false,
    updatedAt: state.updatedAt,
  };
}

// ---------------------------------------------------------------------------
// Strict serialization: canonical JSON + keyless integrity checksum + schema
// ---------------------------------------------------------------------------

export const STARTUP_POLICY_ENVELOPE_FORMAT = 'shall-startup-policy-envelope';
export const RECOVERY_STATE_ENVELOPE_FORMAT = 'shall-startup-recovery-envelope';
export const STARTUP_ENVELOPE_VERSION = 1;

function canonicalJson(value) {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return JSON.stringify(value);
  if (type === 'number') {
    if (!Number.isFinite(value)) fail('startup/invalid-input', 'non-finite numbers cannot be serialized');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (type === 'object' && isPlainObject(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  fail('startup/invalid-input', 'value contains a non-JSON type');
}

function fnv1a64(text) {
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return hash.toString(16).padStart(16, '0');
}

const digestOf = (payload) => `fnv1a64:${fnv1a64(canonicalJson(payload))}`;
const DIGEST_PATTERN = /^fnv1a64:[0-9a-f]{16}$/;

/** Keyless integrity checksum of a validated policy document (not authentication). */
export function startupPolicyChecksum(policy) {
  assertStartupPolicy(policy);
  return digestOf(policy);
}

/** Keyless integrity checksum of a validated recovery state (not authentication). */
export function recoveryStateChecksum(state) {
  assertRecoveryState(state);
  return digestOf(state);
}

export function serializeStartupPolicy(policy) {
  const digest = startupPolicyChecksum(policy);
  return JSON.stringify({
    format: STARTUP_POLICY_ENVELOPE_FORMAT,
    version: STARTUP_ENVELOPE_VERSION,
    payload: policy,
    digest,
  });
}

export function deserializeStartupPolicy(serialized) {
  if (typeof serialized !== 'string') fail('startup/invalid-json', 'serialized startup policy must be a string');
  let envelope;
  try { envelope = JSON.parse(serialized); } catch { fail('startup/invalid-json', 'serialized startup policy is not valid JSON'); }
  assertExactKeys(envelope, ['format', 'version', 'payload', 'digest'], 'startup/invalid-envelope', 'startup policy envelope');
  if (envelope.format !== STARTUP_POLICY_ENVELOPE_FORMAT) fail('startup/unsupported-envelope', 'document is not a startup policy envelope');
  if (envelope.version !== STARTUP_ENVELOPE_VERSION) fail('startup/unsupported-version', `startup policy envelope version must be ${STARTUP_ENVELOPE_VERSION}`);
  if (typeof envelope.digest !== 'string' || !DIGEST_PATTERN.test(envelope.digest) || envelope.digest !== digestOf(envelope.payload)) {
    fail('startup/tampered', 'startup policy failed its integrity check; it may have been edited or corrupted');
  }
  assertStartupPolicy(envelope.payload);
  return envelope.payload;
}

export function serializeRecoveryState(state) {
  const digest = recoveryStateChecksum(state);
  return JSON.stringify({
    format: RECOVERY_STATE_ENVELOPE_FORMAT,
    version: STARTUP_ENVELOPE_VERSION,
    payload: state,
    digest,
  });
}

export function deserializeRecoveryState(serialized) {
  if (typeof serialized !== 'string') fail('startup/invalid-json', 'serialized recovery state must be a string');
  let envelope;
  try { envelope = JSON.parse(serialized); } catch { fail('startup/invalid-json', 'serialized recovery state is not valid JSON'); }
  assertExactKeys(envelope, ['format', 'version', 'payload', 'digest'], 'startup/invalid-recovery-envelope', 'recovery state envelope');
  if (envelope.format !== RECOVERY_STATE_ENVELOPE_FORMAT) fail('startup/unsupported-recovery-envelope', 'document is not a recovery state envelope');
  if (envelope.version !== STARTUP_ENVELOPE_VERSION) fail('startup/unsupported-recovery-version', `recovery state envelope version must be ${STARTUP_ENVELOPE_VERSION}`);
  if (typeof envelope.digest !== 'string' || !DIGEST_PATTERN.test(envelope.digest) || envelope.digest !== digestOf(envelope.payload)) {
    fail('startup/recovery-tampered', 'recovery state failed its integrity check; it may have been edited or corrupted');
  }
  assertRecoveryState(envelope.payload);
  return envelope.payload;
}

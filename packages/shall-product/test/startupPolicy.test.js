import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  StartupPolicyError,
  STARTUP_POLICY_SCHEMA,
  STARTUP_POLICY_VERSION,
  STARTUP_POLICY_MAX_CHANGES,
  STARTUP_SETTING_DEFINITIONS,
  STARTUP_SETTING_KEYS,
  STARTUP_DEFAULTS,
  STARTUP_POLICY_ENVELOPE_FORMAT,
  RECOVERY_STATE_ENVELOPE_FORMAT,
  RECOVERY_STATE_SCHEMA,
  RECOVERY_STATE_VERSION,
  RECOVERY_LIMITS,
  RECOVERY_STATUSES,
  RECOVERY_REVIEW_KINDS,
  LOGIN_REGISTRATION_STATUSES,
  LOGIN_OUTCOMES,
  LAUNCH_TRIGGERS,
  isStartupSettingValue,
  assertStartupPolicy,
  effectiveStartupSettings,
  createStartupPolicy,
  setStartupSetting,
  updateStartupPolicy,
  resetStartupSetting,
  resetStartupPolicy,
  describeStartupPolicy,
  evaluateLoginStatus,
  decideLaunch,
  decideLocalAiRuntime,
  decideFullQuit,
  decideWindowClose,
  classifyInterruptedTask,
  planInterruptedTaskResume,
  redactSensitiveText,
  assertRecoveryState,
  createRecoveryState,
  reduceRecovery,
  recoverySummary,
  startupPolicyChecksum,
  recoveryStateChecksum,
  serializeStartupPolicy,
  deserializeStartupPolicy,
  serializeRecoveryState,
  deserializeRecoveryState,
} from '../src/startupPolicy.js';

const T0 = '2026-12-21T18:00:00.000Z';
const T0_MS = Date.parse(T0);
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const at = (ms) => new Date(T0_MS + ms).toISOString();

function expectCode(code) {
  return (error) => {
    assert.ok(error instanceof StartupPolicyError, `expected StartupPolicyError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, `expected code ${code}, got ${error.code}: ${error.message}`);
    return true;
  };
}

function assertCode(fn, code) {
  assert.throws(fn, expectCode(code));
}

// Independent canonical-JSON + FNV-1a 64-bit helper, used only to re-sign
// tampered payloads in tests so strict schema validation (not just checksum
// mismatch) can be exercised.
function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
}
function rawDigest(payload) {
  const text = canonicalJson(payload);
  let hash = 0xcbf29ce484222325n;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = BigInt.asUintN(64, hash * 0x100000001b3n);
  }
  return `fnv1a64:${hash.toString(16).padStart(16, '0')}`;
}

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

test('recommended defaults match the V6.3 Startup & Background contract', () => {
  assert.equal(STARTUP_POLICY_SCHEMA, 'shall-startup-policy');
  assert.equal(STARTUP_POLICY_VERSION, 1);
  assert.deepEqual(STARTUP_SETTING_KEYS, [
    'startRuntimeOnOpen',
    'launchAtLogin',
    'startMinimizedAtLogin',
    'keepRunningInBackground',
    'restorePreviousSession',
    'resumeInterruptedTasks',
    'automaticCrashRecovery',
    'localAiRuntimeStart',
    'showMenuBarIcon',
    'confirmFullQuitDuringActiveTasks',
  ]);

  const expectedDefaults = {
    startRuntimeOnOpen: true,
    launchAtLogin: false,
    startMinimizedAtLogin: true,
    keepRunningInBackground: true,
    restorePreviousSession: true,
    resumeInterruptedTasks: 'safe-eligible',
    automaticCrashRecovery: true,
    localAiRuntimeStart: 'on-demand',
    showMenuBarIcon: true,
    confirmFullQuitDuringActiveTasks: true,
  };
  assert.deepEqual(STARTUP_DEFAULTS, expectedDefaults);
  assert.ok(Object.isFrozen(STARTUP_DEFAULTS));
  assert.ok(Object.isFrozen(STARTUP_SETTING_DEFINITIONS));
  assert.ok(STARTUP_SETTING_DEFINITIONS.every((definition) => Object.isFrozen(definition)));
  assert.equal(STARTUP_SETTING_DEFINITIONS.length, 10);

  const policy = createStartupPolicy({ now: T0 });
  assert.equal(policy.schema, STARTUP_POLICY_SCHEMA);
  assert.equal(policy.version, STARTUP_POLICY_VERSION);
  assert.deepEqual(policy.overrides, {});
  assert.deepEqual(policy.explicitChanges, []);
  assert.equal(policy.updatedAt, T0);
  assert.deepEqual(effectiveStartupSettings(policy), expectedDefaults);

  const view = describeStartupPolicy(policy);
  assert.equal(view.settings.length, 10);
  assert.ok(view.settings.every((setting) => setting.explicit === false
    && setting.isRecommended === true
    && setting.value === setting.recommendedDefault));
  assert.deepEqual(view.settings.map((setting) => setting.title), [
    'Start Runtime Automatically on Open',
    'Launch at Login',
    'Start Minimized at Login',
    'Keep Running in Background',
    'Restore Previous Session',
    'Resume Interrupted Tasks',
    'Automatic Crash Recovery',
    'Start Local AI Runtime on Demand',
    'Show Menu Bar Icon',
    'Confirm Full Quit During Active Tasks',
  ]);

  // Launch at Login is recommended but opt-in: the recommended default is OFF.
  const login = view.settings.find((setting) => setting.key === 'launchAtLogin');
  assert.equal(login.optIn, true);
  assert.equal(login.recommendedDefault, false);
  assert.equal(login.value, false);
  assert.equal(login.isRecommended, true);

  // Start Minimized at Login only applies to login launches.
  const minimized = view.settings.find((setting) => setting.key === 'startMinimizedAtLogin');
  assert.equal(minimized.appliesWhen, 'login-launch');
  assert.equal(minimized.recommendedDefault, true);

  // Only safe-eligible or never may be chosen for interrupted tasks.
  const resume = view.settings.find((setting) => setting.key === 'resumeInterruptedTasks');
  assert.deepEqual(resume.options, ['safe-eligible', 'never']);
  assert.equal(resume.value, 'safe-eligible');

  assert.equal(isStartupSettingValue('launchAtLogin', true), true);
  assert.equal(isStartupSettingValue('launchAtLogin', 'yes'), false);
  assert.equal(isStartupSettingValue('resumeInterruptedTasks', 'all'), false);
  assert.equal(isStartupSettingValue('notASetting', true), false);
});

// ---------------------------------------------------------------------------
// Explicit owner changes
// ---------------------------------------------------------------------------

test('explicit owner changes override defaults, are audited, and can be reset', () => {
  const base = createStartupPolicy({ now: T0 });
  const t1 = at(1000);
  const t2 = at(2000);
  const t3 = at(3000);

  const changed = updateStartupPolicy(base, {
    launchAtLogin: true,
    automaticCrashRecovery: false,
    resumeInterruptedTasks: 'never',
    localAiRuntimeStart: 'manual',
    startMinimizedAtLogin: false,
  }, { now: t1 });

  // The original document is never mutated.
  assert.deepEqual(base.overrides, {});
  assert.deepEqual(base.explicitChanges, []);

  assert.equal(changed.updatedAt, t1);
  assert.deepEqual(changed.overrides, {
    launchAtLogin: true,
    startMinimizedAtLogin: false,
    resumeInterruptedTasks: 'never',
    automaticCrashRecovery: false,
    localAiRuntimeStart: 'manual',
  });
  assert.equal(changed.explicitChanges.length, 5);
  for (const change of changed.explicitChanges) {
    assert.equal(change.actor, 'owner');
    assert.equal(change.at, t1);
    assert.equal(change.previousValue, STARTUP_DEFAULTS[change.key]);
    assert.equal(change.value, changed.overrides[change.key]);
  }

  const view = describeStartupPolicy(changed);
  assert.equal(view.settings.find((setting) => setting.key === 'launchAtLogin').explicit, true);
  assert.equal(view.settings.find((setting) => setting.key === 'keepRunningInBackground').explicit, false);
  assert.equal(view.values.resumeInterruptedTasks, 'never');
  assert.equal(view.values.restorePreviousSession, true);

  // Setting the same effective value is a no-op (no audit noise).
  assert.equal(setStartupSetting(changed, 'launchAtLogin', true, { now: t2 }), changed);

  // Turning a setting back to the recommended default removes the override and
  // records a null-valued reset row.
  const reset = setStartupSetting(changed, 'launchAtLogin', false, { now: t2 });
  assert.equal(Object.hasOwn(reset.overrides, 'launchAtLogin'), false);
  assert.deepEqual(reset.explicitChanges.at(-1), {
    key: 'launchAtLogin', previousValue: true, value: null, at: t2, actor: 'owner',
  });
  assert.equal(describeStartupPolicy(reset).settings.find((setting) => setting.key === 'launchAtLogin').explicit, false);
  assert.equal(describeStartupPolicy(reset).settings.find((setting) => setting.key === 'launchAtLogin').value, false);

  // Time must move forward (equal timestamps are allowed).
  assertCode(() => setStartupSetting(reset, 'launchAtLogin', true, { now: at(500) }), 'startup/time-backwards');
  assert.equal(setStartupSetting(reset, 'launchAtLogin', true, { now: t2 }).overrides.launchAtLogin, true);

  // Resetting one absent override is a no-op; resetting all clears overrides.
  assert.equal(resetStartupSetting(base, 'launchAtLogin', { now: t2 }), base);
  const cleared = resetStartupPolicy(reset, { now: t3 });
  assert.deepEqual(cleared.overrides, {});
  assert.equal(cleared.explicitChanges.length, 10); // 5 sets + 1 reset + 4 resets
  assert.equal(cleared.explicitChanges.at(-1).value, null);
  assert.deepEqual(effectiveStartupSettings(cleared), STARTUP_DEFAULTS);

  // Explicit constructor changes: recommended values stay implicit; non-default
  // values become audited overrides.
  const created = createStartupPolicy({
    now: T0,
    changes: { launchAtLogin: true, keepRunningInBackground: true },
  });
  assert.deepEqual(created.overrides, { launchAtLogin: true });
  assert.equal(created.explicitChanges.length, 1);

  // Validation is strict about keys, values, option sets and time.
  assertCode(() => setStartupSetting(base, 'unknownSetting', true, { now: t1 }), 'startup/invalid-setting');
  assertCode(() => setStartupSetting(base, 'launchAtLogin', 'yes', { now: t1 }), 'startup/invalid-value');
  assertCode(() => setStartupSetting(base, 'resumeInterruptedTasks', 'all', { now: t1 }), 'startup/invalid-value');
  assertCode(() => updateStartupPolicy(base, { token: 'x' }, { now: t1 }), 'startup/invalid-setting');
  assertCode(() => updateStartupPolicy(base, null, { now: t1 }), 'startup/invalid-policy');
  assertCode(() => createStartupPolicy({ now: T0, changes: { nope: true } }), 'startup/invalid-setting');
  assertCode(() => createStartupPolicy({ now: 'not-a-date' }), 'startup/invalid-time');
  assertCode(() => assertStartupPolicy({ ...base, extra: 1 }), 'startup/invalid-policy');
  assertCode(() => assertStartupPolicy({ ...base, updatedAt: '2026-12-21' }), 'startup/invalid-policy');
});

test('the explicit-change audit is bounded while remaining valid', () => {
  let policy = createStartupPolicy({ now: T0 });
  for (let index = 1; index <= 205; index += 1) {
    policy = setStartupSetting(policy, 'launchAtLogin', index % 2 === 1, { now: at(index * SECOND) });
  }
  assert.equal(policy.explicitChanges.length, STARTUP_POLICY_MAX_CHANGES);
  assert.equal(policy.overrides.launchAtLogin, true);
  assert.equal(policy.explicitChanges.at(-1).value, true);
  // The pruned audit still validates and round-trips.
  assert.deepEqual(deserializeStartupPolicy(serializeStartupPolicy(policy)), policy);
});

// ---------------------------------------------------------------------------
// Launch at Login: intent vs actual OS status
// ---------------------------------------------------------------------------

test('login intent is compared with every actual OS registration status', () => {
  assert.deepEqual([...LOGIN_REGISTRATION_STATUSES], ['disabled', 'enabled', 'approval-required', 'unsupported']);
  assert.ok(LOGIN_OUTCOMES.includes('stale-registration'));
  assert.ok(LOGIN_OUTCOMES.includes('stale-pending-registration'));

  const intents = {
    true: setStartupSetting(createStartupPolicy({ now: T0 }), 'launchAtLogin', true, { now: T0 }),
    false: createStartupPolicy({ now: T0 }),
  };
  const expected = {
    true: {
      enabled: ['enabled', true, 'none', false],
      disabled: ['registration-required', false, 'register', true],
      'approval-required': ['approval-required', false, 'approve', true],
      unsupported: ['unsupported', false, 'unsupported', true],
    },
    false: {
      enabled: ['stale-registration', false, 'unregister', true],
      disabled: ['off', true, 'none', false],
      'approval-required': ['stale-pending-registration', false, 'cancel-registration', true],
      unsupported: ['off', true, 'none', false],
    },
  };

  for (const intended of Object.keys(intents)) {
    for (const status of LOGIN_REGISTRATION_STATUSES) {
      const [outcome, intentSatisfied, needsAction, actionRequired] = expected[intended][status];
      const result = evaluateLoginStatus(intents[intended], status);
      const label = `intent=${intended} status=${status}`;
      assert.equal(result.intended, intended === 'true', label);
      assert.equal(result.actualStatus, status, label);
      assert.equal(result.actualEnabled, status === 'enabled', label);
      assert.equal(result.effectiveAtLogin, status === 'enabled', label);
      assert.equal(result.outcome, outcome, label);
      assert.equal(result.intentSatisfied, intentSatisfied, label);
      assert.equal(result.consistent, intentSatisfied, label);
      assert.equal(result.needsAction, needsAction, label);
      assert.equal(result.actionRequired, actionRequired, label);
      assert.equal(typeof result.message, 'string', label);
      assert.ok(result.message.length > 0, label);
      if (['register', 'approve', 'unregister', 'cancel-registration'].includes(needsAction)) {
        assert.equal(typeof result.manualStep, 'string', label);
        assert.ok(result.manualStep.length > 0, label);
        assert.match(result.manualStep, /Vanthor/, label);
      } else {
        assert.equal(result.manualStep, null, label);
      }
    }
  }

  // Intent on + approval pending is never treated as enabled; intent off with
  // an OS-enabled item is reported as stale so it can actually be unregistered.
  assert.equal(evaluateLoginStatus(intents.true, 'approval-required').effectiveAtLogin, false);
  assert.equal(evaluateLoginStatus(intents.false, 'enabled').effectiveAtLogin, true);
  assert.equal(evaluateLoginStatus(intents.false, 'enabled').intentSatisfied, false);

  assertCode(() => evaluateLoginStatus(intents.true, 'unknown'), 'startup/invalid-login-status');
  assertCode(() => evaluateLoginStatus(intents.true, 'not-registered'), 'startup/invalid-login-status');
});

// ---------------------------------------------------------------------------
// Launch decisions
// ---------------------------------------------------------------------------

test('explicit launch always shows the window; minimized applies only to login launch', () => {
  assert.deepEqual([...LAUNCH_TRIGGERS], ['explicit', 'login', 'recovery']);
  const base = createStartupPolicy({ now: T0 });
  const loginOn = setStartupSetting(base, 'launchAtLogin', true, { now: T0 });

  const explicit = decideLaunch({ trigger: 'explicit', policy: loginOn, loginRegistration: 'enabled' });
  assert.equal(explicit.active, true);
  assert.equal(explicit.suppressed, false);
  assert.equal(explicit.showWindow, true);
  assert.equal(explicit.minimized, false);
  assert.equal(explicit.presentation, 'window');
  assert.equal(explicit.startRuntime, true);
  assert.equal(explicit.waitForReadiness, true);
  assert.equal(explicit.restorePreviousSession, true);
  assert.equal(explicit.showMenuBarIcon, true);
  assert.equal(explicit.startLocalAiRuntime, false);
  assert.equal(explicit.reason, 'explicit-launch-shows-window');

  // Even with Start Minimized at Login ON (the default) and Launch at Login
  // active, an explicit app/Dock launch opens a window.
  const login = decideLaunch({ trigger: 'login', policy: loginOn, loginRegistration: 'enabled' });
  assert.equal(login.active, true);
  assert.equal(login.showWindow, false);
  assert.equal(login.minimized, true);
  assert.equal(login.presentation, 'menu-bar');
  assert.equal(login.startRuntime, true);
  assert.equal(login.waitForReadiness, true);
  assert.equal(login.restorePreviousSession, false);
  assert.equal(login.startLocalAiRuntime, false);
  assert.equal(login.reason, 'login-launch-minimized');

  const loginShowsWindow = decideLaunch({
    trigger: 'login',
    policy: setStartupSetting(loginOn, 'startMinimizedAtLogin', false, { now: T0 }),
    loginRegistration: 'enabled',
  });
  assert.equal(loginShowsWindow.showWindow, true);
  assert.equal(loginShowsWindow.minimized, false);
  assert.equal(loginShowsWindow.presentation, 'window');
  assert.equal(loginShowsWindow.reason, 'login-launch-shows-window');

  // Warm explicit click reuses the existing runtime and still shows the window.
  const warm = decideLaunch({ trigger: 'explicit', policy: loginOn, runtimeRunning: true });
  assert.equal(warm.startRuntime, false);
  assert.equal(warm.reuseRunningRuntime, true);
  assert.equal(warm.waitForReadiness, false);
  assert.equal(warm.showWindow, true);
  assert.equal(warm.presentation, 'window');

  // Explicit launch still opens a window when runtime auto-start is off.
  const noAutoStart = decideLaunch({
    trigger: 'explicit', policy: setStartupSetting(base, 'startRuntimeOnOpen', false, { now: T0 }),
  });
  assert.equal(noAutoStart.startRuntime, false);
  assert.equal(noAutoStart.showWindow, true);

  // Login launch stays suppressed unless intent is on AND the OS reports enabled.
  for (const [policy, status, reason] of [
    [base, 'enabled', 'launch-at-login-off'],
    [loginOn, 'disabled', 'login-registration-disabled'],
    [loginOn, 'approval-required', 'login-registration-approval-required'],
    [loginOn, 'unsupported', 'login-registration-unsupported'],
  ]) {
    const result = decideLaunch({ trigger: 'login', policy, loginRegistration: status });
    assert.equal(result.active, false);
    assert.equal(result.suppressed, true);
    assert.equal(result.startRuntime, false);
    assert.equal(result.showWindow, false);
    assert.equal(result.presentation, 'none');
    assert.equal(result.reason, reason);
  }

  // Recovery launches are background only and honour the recovery setting.
  const recovery = decideLaunch({ trigger: 'recovery', policy: base });
  assert.equal(recovery.active, true);
  assert.equal(recovery.startRuntime, true);
  assert.equal(recovery.showWindow, false);
  assert.equal(recovery.presentation, 'none');
  assert.equal(recovery.waitForReadiness, true);
  assert.equal(recovery.reason, 'crash-recovery-restart');
  const recoveryOff = decideLaunch({
    trigger: 'recovery', policy: setStartupSetting(base, 'automaticCrashRecovery', false, { now: T0 }),
  });
  assert.equal(recoveryOff.startRuntime, false);
  assert.equal(recoveryOff.suppressed, true);
  assert.equal(recoveryOff.reason, 'automatic-crash-recovery-disabled');
  const recoveryRunning = decideLaunch({ trigger: 'recovery', policy: base, runtimeRunning: true });
  assert.equal(recoveryRunning.startRuntime, false);
  assert.equal(recoveryRunning.reason, 'runtime-already-running');

  // Local AI runtime starts on demand only, never as part of a launch decision.
  assert.deepEqual(decideLocalAiRuntime({ policy: base, needsAi: false }), {
    mode: 'on-demand', start: false, reason: 'no-ai-work',
  });
  assert.deepEqual(decideLocalAiRuntime({ policy: base, needsAi: true }), {
    mode: 'on-demand', start: true, reason: 'ai-work-requested',
  });
  const manualAi = setStartupSetting(base, 'localAiRuntimeStart', 'manual', { now: T0 });
  assert.equal(decideLocalAiRuntime({ policy: manualAi, needsAi: true }).start, false);
  assert.equal(decideLocalAiRuntime({ policy: manualAi, needsAi: true }).reason, 'manual-start-required');

  assertCode(() => decideLaunch({ trigger: 'dock', policy: base }), 'startup/invalid-launch-trigger');
  assertCode(() => decideLaunch({ trigger: 'explicit', policy: base, loginRegistration: 'nope' }), 'startup/invalid-login-status');
  assertCode(() => decideLaunch({ trigger: 'explicit', policy: base, runtimeRunning: 'yes' }), 'startup/invalid-input');
});

test('full quit asks for confirmation during active tasks; background close keeps work alive', () => {
  const base = createStartupPolicy({ now: T0 });
  assert.deepEqual(decideFullQuit({ policy: base, activeTasks: 2 }), {
    requiresConfirmation: true,
    activeTasks: 2,
    intentional: true,
    reason: 'active-tasks-confirm-required',
  });
  assert.equal(decideFullQuit({ policy: base, activeTasks: 0 }).requiresConfirmation, false);
  assert.equal(decideFullQuit({ policy: base, activeTasks: 0 }).reason, 'no-active-tasks');

  const noConfirm = setStartupSetting(base, 'confirmFullQuitDuringActiveTasks', false, { now: T0 });
  const withoutConfirm = decideFullQuit({ policy: noConfirm, activeTasks: 2 });
  assert.equal(withoutConfirm.requiresConfirmation, false);
  assert.equal(withoutConfirm.intentional, true);

  const closing = decideWindowClose({ policy: base, activeTasks: 2 });
  assert.equal(closing.keepRunning, true);
  assert.equal(closing.action, 'hide-window');
  assert.equal(closing.requiresConfirmation, false);

  const backgroundOff = setStartupSetting(base, 'keepRunningInBackground', false, { now: T0 });
  const closingWithActive = decideWindowClose({ policy: backgroundOff, activeTasks: 2 });
  assert.equal(closingWithActive.keepRunning, false);
  assert.equal(closingWithActive.action, 'confirm-full-quit');
  assert.equal(closingWithActive.requiresConfirmation, true);
  assert.equal(decideWindowClose({ policy: backgroundOff, activeTasks: 0 }).action, 'close-window-and-stop');

  assertCode(() => decideFullQuit({ policy: base, activeTasks: -1 }), 'startup/invalid-count');
  assertCode(() => decideWindowClose({ policy: base, activeTasks: 1.5 }), 'startup/invalid-count');
});

// ---------------------------------------------------------------------------
// Interrupted task resumption
// ---------------------------------------------------------------------------

test('interrupted tasks resume only when checkpointed and safe; uncertain effects need review', () => {
  const base = createStartupPolicy({ now: T0 });
  const task = (overrides = {}) => ({
    id: 'task-1',
    checkpointed: true,
    sideEffects: 'none',
    effectOutcome: 'none',
    idempotent: true,
    ...overrides,
  });

  const resume = classifyInterruptedTask(task(), base);
  assert.deepEqual(resume, {
    taskId: 'task-1',
    decision: 'resume',
    reason: 'safe-checkpointed-task',
    automaticResume: true,
    needsReview: false,
    replayExternalEffects: false,
  });

  // Local effects are resumable when nothing was attempted yet.
  assert.equal(classifyInterruptedTask(task({ sideEffects: 'local', effectOutcome: 'none', idempotent: false }), base).decision, 'resume');
  // A completed idempotent local step can be continued safely.
  assert.equal(classifyInterruptedTask(task({ sideEffects: 'local', effectOutcome: 'completed', idempotent: true }), base).decision, 'resume');
  // A completed non-idempotent local step is skipped rather than repeated.
  const nonIdempotent = classifyInterruptedTask(task({ sideEffects: 'local', effectOutcome: 'completed', idempotent: false }), base);
  assert.equal(nonIdempotent.decision, 'skip');
  assert.equal(nonIdempotent.reason, 'non-idempotent-completed-effect');
  assert.equal(nonIdempotent.automaticResume, false);

  // No durable checkpoint -> skip.
  const noCheckpoint = classifyInterruptedTask(task({ checkpointed: false }), base);
  assert.equal(noCheckpoint.decision, 'skip');
  assert.equal(noCheckpoint.reason, 'no-checkpoint');

  // Unknown outcome -> needs owner review, never automatic resume.
  const unknown = classifyInterruptedTask(task({ sideEffects: 'local', effectOutcome: 'unknown' }), base);
  assert.equal(unknown.decision, 'needs-review');
  assert.equal(unknown.reason, 'effect-outcome-unknown');
  assert.equal(unknown.needsReview, true);
  assert.equal(unknown.automaticResume, false);
  assert.equal(unknown.replayExternalEffects, false);

  // External effects always need review and are never automatically replayed,
  // regardless of whether the effect was attempted, completed or unknown.
  for (const effectOutcome of ['none', 'completed', 'unknown']) {
    const external = classifyInterruptedTask(task({ sideEffects: 'external', effectOutcome }), base);
    assert.equal(external.decision, 'needs-review', effectOutcome);
    assert.equal(external.needsReview, true, effectOutcome);
    assert.equal(external.automaticResume, false, effectOutcome);
    assert.equal(external.replayExternalEffects, false, effectOutcome);
    assert.equal(external.reason, 'external-effects-require-review', effectOutcome);
  }

  // Turning automatic resumption off skips even safe tasks, while uncertain
  // effects are still flagged so they stay visible to the owner.
  const never = setStartupSetting(base, 'resumeInterruptedTasks', 'never', { now: T0 });
  const disabled = classifyInterruptedTask(task(), never);
  assert.equal(disabled.decision, 'skip');
  assert.equal(disabled.reason, 'resume-disabled');
  const disabledUnknown = classifyInterruptedTask(task({ sideEffects: 'local', effectOutcome: 'unknown' }), never);
  assert.equal(disabledUnknown.decision, 'skip');
  assert.equal(disabledUnknown.needsReview, true);

  const plan = planInterruptedTaskResume([
    task({ id: 't1' }),
    task({ id: 't2', sideEffects: 'external', effectOutcome: 'completed' }),
    task({ id: 't3', checkpointed: false }),
  ], base);
  assert.deepEqual(plan.counts, { resume: 1, skip: 1, 'needs-review': 1 });
  assert.deepEqual(plan.requiresReview, ['t2']);

  assertCode(() => classifyInterruptedTask(task({ sideEffects: 'none', effectOutcome: 'completed' }), base), 'startup/invalid-task');
  assertCode(() => classifyInterruptedTask({ ...task(), extra: true }, base), 'startup/invalid-task');
  assertCode(() => classifyInterruptedTask({ ...task(), checkpointed: 'yes' }, base), 'startup/invalid-task');
  assertCode(() => classifyInterruptedTask({ ...task(), id: 'bad id' }, base), 'startup/invalid-task');
  assertCode(() => classifyInterruptedTask({ ...task(), sideEffects: 'network' }, base), 'startup/invalid-task');
  assertCode(() => planInterruptedTaskResume('nope', base), 'startup/invalid-task');
});

// ---------------------------------------------------------------------------
// Crash recovery state machine
// ---------------------------------------------------------------------------

test('crash recovery uses bounded exponential backoff and trips a crash-loop breaker', () => {
  assert.deepEqual([...RECOVERY_STATUSES], ['idle', 'running', 'backoff', 'repair-required', 'stopped']);
  assert.equal(RECOVERY_LIMITS.maxRecoveryAttempts, 3);
  assert.equal(RECOVERY_LIMITS.baseDelayMs, 2000);
  assert.equal(RECOVERY_LIMITS.crashWindowMs, 10 * MINUTE);
  assert.equal(RECOVERY_LIMITS.stableAfterMs, 5 * MINUTE);

  let state = createRecoveryState({ now: T0 });
  assert.equal(state.schema, RECOVERY_STATE_SCHEMA);
  assert.equal(state.version, RECOVERY_STATE_VERSION);
  assert.equal(state.status, 'idle');
  assert.equal(state.totalCrashes, 0);
  assert.equal(state.consecutiveCrashes, 0);
  assert.equal(state.manualRepairRequired, false);
  assert.equal(state.lastError, null);
  assert.deepEqual(state.needsReview, []);

  let t = T0_MS + SECOND;
  let out = reduceRecovery(state, { type: 'launch', origin: 'explicit' }, { now: new Date(t).toISOString() });
  assert.equal(out.action.type, 'start-runtime');
  assert.equal(out.action.origin, 'explicit');
  assert.equal(out.action.at, new Date(t).toISOString());
  assert.equal(out.action.replayUncertainEffects, false);
  assert.deepEqual(out.action.pendingReviewIds, []);
  assert.equal(out.state.status, 'running');
  assert.equal(out.state.lastStartOrigin, 'explicit');
  assert.equal(out.state.lastStartAt, new Date(t).toISOString());
  state = out.state;

  // A tick while healthy is a no-op.
  const noop = reduceRecovery(state, { type: 'tick' }, { now: new Date(t + SECOND).toISOString() });
  assert.equal(noop.action.type, 'none');
  state = noop.state;

  const delays = [2000, 4000, 8000];
  for (let index = 0; index < 3; index += 1) {
    t += SECOND;
    const crashAt = new Date(t).toISOString();
    const crashed = reduceRecovery(state, {
      type: 'crash',
      error: { code: 'ERR_TEST', message: `crash ${index + 1}` },
    }, { now: crashAt });
    assert.equal(crashed.action.type, 'schedule-restart');
    assert.equal(crashed.action.delayMs, delays[index]);
    assert.equal(crashed.action.attempt, index + 1);
    assert.equal(crashed.action.maxAttempts, 3);
    assert.equal(crashed.action.nextRestartAt, new Date(t + delays[index]).toISOString());
    assert.equal(crashed.action.replayUncertainEffects, false);
    assert.deepEqual(crashed.action.pendingReviewIds, []);
    assert.equal(crashed.state.status, 'backoff');
    assert.equal(crashed.state.restartAttempt, index + 1);
    assert.equal(crashed.state.nextRestartAt, new Date(t + delays[index]).toISOString());
    assert.equal(crashed.state.totalCrashes, index + 1);
    assert.equal(crashed.state.consecutiveCrashes, index + 1);
    assert.equal(crashed.state.lastError.code, 'ERR_TEST');
    assert.equal(crashed.state.lastError.message, `crash ${index + 1}`);
    assert.equal(crashed.state.lastError.at, crashAt);

    // One millisecond early: no restart, no state transition.
    const early = reduceRecovery(crashed.state, { type: 'tick' }, { now: new Date(t + delays[index] - 1).toISOString() });
    assert.equal(early.action.type, 'none');
    assert.equal(early.action.reason, 'restart-not-due');
    assert.equal(early.state.status, 'backoff');

    t += delays[index];
    const due = reduceRecovery(crashed.state, { type: 'tick' }, { now: new Date(t).toISOString() });
    assert.equal(due.action.type, 'start-runtime');
    assert.equal(due.action.origin, 'recovery');
    assert.equal(due.action.attempt, index + 1);
    assert.equal(due.action.replayUncertainEffects, false);
    assert.equal(due.state.status, 'running');
    assert.equal(due.state.nextRestartAt, null);
    assert.equal(due.state.lastStartAt, new Date(t).toISOString());
    assert.equal(due.state.lastStartOrigin, 'recovery');
    state = due.state;
  }

  // The 4th crash inside the window opens the breaker instead of scheduling a
  // 4th auto-restart.
  t += SECOND;
  const breaker = reduceRecovery(state, {
    type: 'crash',
    error: { code: 'ERR_TEST', message: 'crash 4' },
  }, { now: new Date(t).toISOString() });
  assert.equal(breaker.action.type, 'manual-repair-required');
  assert.equal(breaker.action.reason, 'crash-loop-breaker');
  assert.equal(breaker.action.crashesInWindow, 4);
  assert.equal(breaker.state.status, 'repair-required');
  assert.equal(breaker.state.manualRepairRequired, true);
  assert.equal(breaker.state.nextRestartAt, null);
  assert.equal(breaker.state.totalCrashes, 4);
  assert.equal(breaker.state.lastBreakerAt, new Date(t).toISOString());
  assert.equal(recoverySummary(breaker.state).label, 'Manual repair required');

  // No tick ever auto-restarts once the breaker is open.
  for (const later of [t + 1, t + MINUTE, t + 24 * 60 * MINUTE]) {
    const tick = reduceRecovery(breaker.state, { type: 'tick' }, { now: new Date(later).toISOString() });
    assert.equal(tick.action.type, 'none');
    assert.equal(tick.state.status, 'repair-required');
  }

  // An explicit owner launch is allowed, but automatic recovery stays disarmed.
  const manualLaunch = reduceRecovery(breaker.state, { type: 'launch', origin: 'explicit' }, { now: new Date(t + SECOND).toISOString() });
  assert.equal(manualLaunch.action.type, 'start-runtime');
  assert.equal(manualLaunch.action.automaticRecoveryArmed, false);
  assert.equal(manualLaunch.state.status, 'running');
  assert.equal(manualLaunch.state.manualRepairRequired, true);

  const crashedAgain = reduceRecovery(manualLaunch.state, {
    type: 'crash', error: { message: 'manual launch crashed' },
  }, { now: new Date(t + 2 * SECOND).toISOString() });
  assert.equal(crashedAgain.action.type, 'manual-repair-required');
  assert.equal(crashedAgain.action.reason, 'breaker-already-open');
  assert.equal(crashedAgain.state.status, 'repair-required');
  assert.equal(crashedAgain.state.totalCrashes, 5);

  // Manual repair clears the breaker and crash streak, retains lifetime counts
  // and last error, and re-arms automatic recovery.
  const repairedAt = new Date(t + 3 * SECOND).toISOString();
  const repaired = reduceRecovery(crashedAgain.state, { type: 'manual-repair' }, { now: repairedAt });
  assert.equal(repaired.action.type, 'recovery-rearmed');
  assert.equal(repaired.action.replayUncertainEffects, false);
  assert.equal(repaired.state.status, 'idle');
  assert.equal(repaired.state.manualRepairRequired, false);
  assert.equal(repaired.state.consecutiveCrashes, 0);
  assert.deepEqual(repaired.state.recentCrashTimes, []);
  assert.equal(repaired.state.restartAttempt, 0);
  assert.equal(repaired.state.repairCount, 1);
  assert.equal(repaired.state.lastManualRepairAt, repairedAt);
  assert.equal(repaired.state.totalCrashes, 5);
  assert.equal(repaired.state.lastError.message, 'manual launch crashed');

  // A fresh launch/crash after repair gets the full budget again (2s first).
  const freshLaunch = reduceRecovery(repaired.state, { type: 'launch', origin: 'explicit' }, { now: new Date(t + 4 * SECOND).toISOString() });
  const freshCrash = reduceRecovery(freshLaunch.state, {
    type: 'crash', error: { message: 'after repair' },
  }, { now: new Date(t + 5 * SECOND).toISOString() });
  assert.equal(freshCrash.action.type, 'schedule-restart');
  assert.equal(freshCrash.action.delayMs, 2000);
  assert.equal(freshCrash.action.attempt, 1);
  assert.equal(freshCrash.state.totalCrashes, 6);
  // Every returned state still passes strict validation.
  assert.doesNotThrow(() => assertRecoveryState(freshCrash.state));
});

test('crash history resets after a stable run; crashes outside the window start a fresh budget', () => {
  const t = T0_MS + SECOND;
  let state = createRecoveryState({ now: T0 });
  state = reduceRecovery(state, { type: 'launch', origin: 'explicit' }, { now: new Date(t).toISOString() }).state;

  let out = reduceRecovery(state, { type: 'crash', error: { message: 'first' } }, { now: new Date(t + SECOND).toISOString() });
  assert.equal(out.action.delayMs, 2000);
  state = out.state;
  out = reduceRecovery(state, { type: 'tick' }, { now: out.action.nextRestartAt });
  assert.equal(out.action.type, 'start-runtime');
  assert.equal(out.state.consecutiveCrashes, 1);
  assert.equal(out.state.restartAttempt, 1);
  state = out.state;

  // Crash #2 inside the window -> 4s backoff.
  let crashed = reduceRecovery(state, {
    type: 'crash', error: { message: 'second' },
  }, { now: new Date(Date.parse(state.updatedAt) + SECOND).toISOString() });
  assert.equal(crashed.action.delayMs, 4000);
  state = reduceRecovery(crashed.state, { type: 'tick' }, { now: crashed.action.nextRestartAt }).state;
  assert.equal(state.status, 'running');

  // A tick after the stability threshold clears the crash streak.
  const startedMs = Date.parse(state.lastStartAt);
  const stableAt = new Date(startedMs + RECOVERY_LIMITS.stableAfterMs).toISOString();
  const stable = reduceRecovery(state, { type: 'tick' }, { now: stableAt });
  assert.equal(stable.action.type, 'crash-streak-reset');
  assert.equal(stable.action.stableAfterMs, RECOVERY_LIMITS.stableAfterMs);
  assert.equal(stable.state.consecutiveCrashes, 0);
  assert.equal(stable.state.restartAttempt, 0);
  assert.deepEqual(stable.state.recentCrashTimes, []);
  assert.equal(stable.state.lastStableAt, stableAt);

  // The next crash is treated as the first attempt of a new streak (2s).
  const afterStable = reduceRecovery(stable.state, {
    type: 'crash', error: { message: 'after stable' },
  }, { now: new Date(Date.parse(stableAt) + SECOND).toISOString() });
  assert.equal(afterStable.action.type, 'schedule-restart');
  assert.equal(afterStable.action.delayMs, 2000);
  assert.equal(afterStable.action.attempt, 1);
  assert.equal(afterStable.state.totalCrashes, 3); // lifetime count is never reset

  // Crashes outside the 10-minute window are pruned and start from attempt 1.
  let windowed = createRecoveryState({ now: T0 });
  windowed = reduceRecovery(windowed, { type: 'launch', origin: 'explicit' }, { now: new Date(t).toISOString() }).state;
  const firstCrashAtMs = t + SECOND;
  const first = reduceRecovery(windowed, { type: 'crash', error: { message: 'early' } }, { now: new Date(firstCrashAtMs).toISOString() });
  windowed = reduceRecovery(first.state, { type: 'tick' }, { now: first.action.nextRestartAt }).state;
  const lateCrashAtMs = firstCrashAtMs + RECOVERY_LIMITS.crashWindowMs + 1;
  const late = reduceRecovery(windowed, {
    type: 'crash', error: { message: 'late' },
  }, { now: new Date(lateCrashAtMs).toISOString() });
  assert.equal(late.action.type, 'schedule-restart');
  assert.equal(late.action.delayMs, 2000);
  assert.equal(late.action.attempt, 1);
  assert.equal(late.state.consecutiveCrashes, 1);
  assert.equal(late.state.totalCrashes, 2);
});

test('intentional stop/quit cancels recovery and never triggers a restart loop', () => {
  let t = T0_MS + SECOND;
  let state = createRecoveryState({ now: T0 });
  state = reduceRecovery(state, { type: 'launch', origin: 'explicit' }, { now: new Date(t).toISOString() }).state;

  // Stop from a running state.
  const stopAt = new Date(t + SECOND).toISOString();
  const stopped = reduceRecovery(state, { type: 'intentional-stop', reason: 'quit' }, { now: stopAt });
  assert.equal(stopped.state.status, 'stopped');
  assert.equal(stopped.action.type, 'none');
  assert.equal(stopped.action.reason, 'intentional-stop-never-restarts');
  assert.equal(stopped.action.cancelledRestart, false);
  assert.equal(stopped.state.nextRestartAt, null);
  assert.equal(stopped.state.lastIntentionalStopAt, stopAt);
  assert.equal(stopped.state.lastIntentionalStopReason, 'quit');

  // No amount of ticking produces a start action after an intentional stop.
  for (const later of [t + 2 * SECOND, t + MINUTE, t + 24 * 60 * MINUTE]) {
    const tick = reduceRecovery(stopped.state, { type: 'tick' }, { now: new Date(later).toISOString() });
    assert.equal(tick.action.type, 'none');
    assert.equal(tick.state.status, 'stopped');
  }

  // A late crash/exit report after the stop is ignored entirely.
  const lateCrash = reduceRecovery(stopped.state, {
    type: 'crash', error: { message: 'stale exit report' },
  }, { now: new Date(t + 2 * SECOND).toISOString() });
  assert.equal(lateCrash.action.type, 'none');
  assert.equal(lateCrash.action.ignored, true);
  assert.equal(lateCrash.action.reason, 'intentional-stop-never-restarts');
  assert.equal(lateCrash.state.totalCrashes, 0);
  assert.equal(lateCrash.state.status, 'stopped');

  // Explicit relaunch after a stop is allowed and gets a fresh crash budget.
  const relaunch = reduceRecovery(stopped.state, { type: 'launch', origin: 'explicit' }, { now: new Date(t + 3 * SECOND).toISOString() });
  assert.equal(relaunch.action.type, 'start-runtime');
  const freshCrash = reduceRecovery(relaunch.state, {
    type: 'crash', error: { message: 'genuine crash' },
  }, { now: new Date(t + 4 * SECOND).toISOString() });
  assert.equal(freshCrash.action.type, 'schedule-restart');
  assert.equal(freshCrash.action.delayMs, 2000);
  assert.equal(freshCrash.action.attempt, 1);
  assert.equal(freshCrash.state.totalCrashes, 1);

  // Stopping during backoff cancels the pending automatic restart.
  const cancelling = reduceRecovery(freshCrash.state, { type: 'intentional-stop', reason: 'user-stop' }, { now: new Date(t + 4500).toISOString() });
  assert.equal(cancelling.action.cancelledRestart, true);
  assert.equal(cancelling.state.status, 'stopped');
  assert.equal(cancelling.state.nextRestartAt, null);
  assert.equal(cancelling.state.consecutiveCrashes, 0);
  assert.equal(cancelling.state.restartAttempt, 0);
  const afterScheduledTime = reduceRecovery(cancelling.state, { type: 'tick' }, { now: new Date(t + 10 * SECOND).toISOString() });
  assert.equal(afterScheduledTime.action.type, 'none');
  assert.equal(afterScheduledTime.state.status, 'stopped');

  // A stop while the breaker is open preserves manualRepairRequired until the
  // owner explicitly repairs; it never resets the breaker by itself.
  let cycled = createRecoveryState({ now: at(0) });
  cycled = reduceRecovery(cycled, { type: 'launch', origin: 'explicit' }, { now: at(SECOND) }).state;
  let cursorMs = T0_MS + 2 * SECOND;
  const isoAtMs = (ms) => new Date(ms).toISOString();
  for (let index = 0; index < 4; index += 1) {
    const crashed = reduceRecovery(cycled, { type: 'crash', error: { message: `loop ${index}` } }, { now: isoAtMs(cursorMs) });
    if (crashed.action.type === 'schedule-restart') {
      cycled = reduceRecovery(crashed.state, { type: 'tick' }, { now: crashed.action.nextRestartAt }).state;
      cursorMs = Date.parse(crashed.action.nextRestartAt) + SECOND;
    } else {
      assert.equal(crashed.action.type, 'manual-repair-required');
      cycled = crashed.state;
      break;
    }
  }
  assert.equal(cycled.status, 'repair-required');
  assert.equal(cycled.manualRepairRequired, true);

  const quitFromBreaker = reduceRecovery(cycled, { type: 'intentional-stop' }, { now: isoAtMs(cursorMs + SECOND) });
  assert.equal(quitFromBreaker.state.status, 'stopped');
  assert.equal(quitFromBreaker.state.manualRepairRequired, true);
  const tickFromBreaker = reduceRecovery(quitFromBreaker.state, { type: 'tick' }, { now: isoAtMs(cursorMs + 600 * SECOND) });
  assert.equal(tickFromBreaker.action.type, 'none');
  const repaired = reduceRecovery(quitFromBreaker.state, { type: 'manual-repair' }, { now: isoAtMs(cursorMs + 601 * SECOND) });
  assert.equal(repaired.state.status, 'stopped'); // repairing does not spontaneously start the app
  assert.equal(repaired.state.manualRepairRequired, false);
  assert.equal(repaired.action.type, 'recovery-rearmed');
});

test('uncertain effects are recorded for owner review and never replayed', () => {
  assert.ok(RECOVERY_REVIEW_KINDS.includes('external-action'));
  const t = T0_MS + SECOND;
  let state = createRecoveryState({ now: T0 });
  state = reduceRecovery(state, { type: 'launch', origin: 'explicit' }, { now: new Date(t).toISOString() }).state;
  const crashAt = new Date(t + SECOND).toISOString();

  const crashed = reduceRecovery(state, {
    type: 'crash',
    error: { code: 'ERR_AFTER_EFFECT', message: 'process exited after external call' },
    uncertainEffects: [
      { id: 'eff-1', kind: 'external-action', summary: 'POST to external service may have been delivered' },
      { id: 'eff-2', kind: 'prompt-delivery', summary: 'prompt may have been delivered' },
    ],
  }, { now: crashAt });
  assert.equal(crashed.action.type, 'schedule-restart');
  assert.equal(crashed.action.replayUncertainEffects, false);
  assert.deepEqual(crashed.action.pendingReviewIds, ['eff-1', 'eff-2']);
  assert.equal(crashed.state.needsReview.length, 2);
  assert.deepEqual(crashed.state.needsReview.map((item) => item.id), ['eff-1', 'eff-2']);
  assert.equal(crashed.state.needsReview[0].recordedAt, crashAt);

  // The recovery restart still forbids replay and carries the review ids.
  const due = reduceRecovery(crashed.state, { type: 'tick' }, { now: crashed.action.nextRestartAt });
  assert.equal(due.action.type, 'start-runtime');
  assert.equal(due.action.origin, 'recovery');
  assert.equal(due.action.replayUncertainEffects, false);
  assert.deepEqual(due.action.pendingReviewIds, ['eff-1', 'eff-2']);
  assert.deepEqual(due.state.needsReview.map((item) => item.id), ['eff-1', 'eff-2']);

  // Only an explicit owner acknowledgement removes an item; it does not replay it.
  const ackAt = new Date(Date.parse(due.state.updatedAt) + SECOND).toISOString();
  const acknowledged = reduceRecovery(due.state, { type: 'acknowledge-review', id: 'eff-1' }, { now: ackAt });
  assert.equal(acknowledged.action.type, 'review-acknowledged');
  assert.equal(acknowledged.action.replayUncertainEffects, false);
  assert.deepEqual(acknowledged.state.needsReview.map((item) => item.id), ['eff-2']);
  assertCode(
    () => reduceRecovery(acknowledged.state, { type: 'acknowledge-review', id: 'missing' }, { now: new Date(Date.parse(ackAt) + SECOND).toISOString() }),
    'startup/unknown-review-item',
  );

  // A further crash keeps earlier unresolved review items.
  const crashedAgain = reduceRecovery(acknowledged.state, {
    type: 'crash', error: { message: 'another crash' },
  }, { now: new Date(Date.parse(ackAt) + SECOND * 2).toISOString() });
  assert.equal(crashedAgain.action.type, 'schedule-restart');
  assert.deepEqual(crashedAgain.state.needsReview.map((item) => item.id), ['eff-2']);
  assert.deepEqual(crashedAgain.action.pendingReviewIds, ['eff-2']);

  // Manual repair clears crash counters but never the owner review queue.
  const repaired = reduceRecovery(crashedAgain.state, { type: 'manual-repair' }, { now: new Date(Date.parse(ackAt) + SECOND * 3).toISOString() });
  assert.deepEqual(repaired.state.needsReview.map((item) => item.id), ['eff-2']);
  assert.equal(repaired.action.replayUncertainEffects, false);

  // Duplicate ids (existing or within the same crash) are rejected.
  assertCode(() => reduceRecovery(due.state, {
    type: 'crash', error: { message: 'again' },
    uncertainEffects: [{ id: 'eff-1', kind: 'unknown', summary: 'duplicate' }],
  }, { now: new Date(Date.parse(due.state.updatedAt) + SECOND).toISOString() }), 'startup/duplicate-review-id');
  assertCode(() => reduceRecovery(due.state, {
    type: 'crash', error: { message: 'again' },
    uncertainEffects: [
      { id: 'new-a', kind: 'unknown', summary: 'one' },
      { id: 'new-a', kind: 'unknown', summary: 'two' },
    ],
  }, { now: new Date(Date.parse(due.state.updatedAt) + SECOND).toISOString() }), 'startup/duplicate-review-id');

  // Malformed review items are rejected and nothing is recorded.
  assertCode(() => reduceRecovery(due.state, {
    type: 'crash', error: { message: 'again' },
    uncertainEffects: [{ id: 'x', kind: 'not-a-kind', summary: 's' }],
  }, { now: new Date(Date.parse(due.state.updatedAt) + SECOND).toISOString() }), 'startup/invalid-recovery-event');
  assertCode(() => reduceRecovery(due.state, {
    type: 'crash', error: { message: 'again' },
    uncertainEffects: [{ id: 'x', kind: 'unknown', summary: 's', replay: true }],
  }, { now: new Date(Date.parse(due.state.updatedAt) + SECOND).toISOString() }), 'startup/invalid-recovery-event');
});

test('crash errors are bounded, redacted and visible in the summary', () => {
  const t = T0_MS + SECOND;
  const state = reduceRecovery(createRecoveryState({ now: T0 }), { type: 'launch', origin: 'explicit' }, { now: new Date(t).toISOString() }).state;
  const message = 'request failed Authorization: Bearer top.secret.token api_key=SUPERSECRET123 password=hunter2 https://user:pass@example.test/x';
  const crashed = reduceRecovery(state, {
    type: 'crash', error: { code: 'ERR_NET', message },
  }, { now: new Date(t + SECOND).toISOString() });
  const error = crashed.state.lastError;
  assert.equal(error.code, 'ERR_NET');
  assert.equal(error.at, new Date(t + SECOND).toISOString());
  for (const secret of ['top.secret.token', 'SUPERSECRET123', 'hunter2', 'user:pass']) {
    assert.equal(error.message.includes(secret), false, secret);
  }
  assert.ok(error.message.includes('[redacted]'));
  assert.ok(error.message.length <= RECOVERY_LIMITS.maxErrorMessageLength);

  const summary = recoverySummary(crashed.state);
  assert.equal(summary.lastError.message, error.message);
  assert.equal(summary.totalCrashes, 1);
  assert.equal(summary.status, 'backoff');
  assert.equal(summary.label, 'Restart scheduled');
  assert.equal(summary.automaticRecoveryArmed, true);
  assert.equal(summary.canAutoRestart, true);
  assert.equal(summary.replayUncertainEffects, false);
  assert.equal(summary.nextRestartAt, crashed.action.nextRestartAt);

  const serialized = serializeRecoveryState(crashed.state);
  for (const secret of ['top.secret.token', 'SUPERSECRET123', 'hunter2', 'user:pass']) {
    assert.equal(serialized.includes(secret), false, secret);
  }

  // Long messages are truncated to the configured bound.
  const longMessage = reduceRecovery(state, {
    type: 'crash', error: { message: 'x'.repeat(1000) },
  }, { now: new Date(t + 2 * SECOND).toISOString() });
  assert.equal(longMessage.state.lastError.message.length, RECOVERY_LIMITS.maxErrorMessageLength);

  // Build the PEM marker by joining parts so the literal key header never
  // appears in a committed source line (the secret scanner must stay clean).
  const pemLike = ['-----BEGIN', 'PRIVATE KEY-----', 'zzz', '-----END', 'PRIVATE KEY-----'].join(' ');
  const redacted = redactSensitiveText(`key sk-abcdefghijklmnop and token: abc123 and ${pemLike}`);
  for (const secret of ['sk-abcdefghijklmnop', 'abc123', 'zzz']) assert.equal(redacted.includes(secret), false, secret);
  assert.ok(redacted.includes('[redacted-key]'));
  assert.ok(redacted.includes('[redacted-private-key]'));

  // Error shapes are strict.
  assertCode(() => reduceRecovery(state, { type: 'crash', error: { code: 'bad code!', message: 'x' } }, { now: new Date(t + 3 * SECOND).toISOString() }), 'startup/invalid-recovery-event');
  assertCode(() => reduceRecovery(state, { type: 'crash', error: { message: 'x', extra: 1 } }, { now: new Date(t + 3 * SECOND).toISOString() }), 'startup/invalid-recovery-event');
  assertCode(() => reduceRecovery(state, { type: 'crash', error: { message: 42 } }, { now: new Date(t + 3 * SECOND).toISOString() }), 'startup/invalid-recovery-event');
});

test('recovery reducer rejects malformed events, backwards time and tampered in-memory state', () => {
  const state = createRecoveryState({ now: T0 });
  assertCode(() => reduceRecovery(state, { type: 'teleport' }, { now: at(SECOND) }), 'startup/invalid-recovery-event');
  assertCode(() => reduceRecovery(state, null, { now: at(SECOND) }), 'startup/invalid-recovery-event');
  assertCode(() => reduceRecovery(state, { type: 'launch', origin: 'recovery' }, { now: at(SECOND) }), 'startup/invalid-recovery-event');
  assertCode(() => reduceRecovery(state, { type: 'launch', origin: 'explicit', extra: true }, { now: at(SECOND) }), 'startup/invalid-recovery-event');
  assertCode(() => reduceRecovery(state, { type: 'launch', origin: 'explicit' }, { now: at(-SECOND) }), 'startup/time-backwards');
  assertCode(() => reduceRecovery(state, { type: 'tick' }, { now: 'not-a-time' }), 'startup/invalid-time');
  assertCode(() => reduceRecovery(state, { type: 'intentional-stop', reason: 'nap' }, { now: at(SECOND) }), 'startup/invalid-recovery-event');
  assertCode(() => reduceRecovery(state, { type: 'manual-repair', extra: 1 }, { now: at(SECOND) }), 'startup/invalid-recovery-event');
  assertCode(() => reduceRecovery(state, { type: 'crash', error: { message: 'x' }, extra: 1 }, { now: at(SECOND) }), 'startup/invalid-recovery-event');

  // Launching while already running is a non-action.
  const launched = reduceRecovery(state, { type: 'launch', origin: 'explicit' }, { now: at(SECOND) });
  const again = reduceRecovery(launched.state, { type: 'launch', origin: 'explicit' }, { now: at(2 * SECOND) });
  assert.equal(again.action.type, 'none');
  assert.equal(again.action.reason, 'already-running');
  assert.equal(again.state.lastStartAt, launched.state.lastStartAt);

  // A stray crash while not running is ignored and does not count.
  const idleCrash = reduceRecovery(state, { type: 'crash', error: { message: 'stray' } }, { now: at(SECOND) });
  assert.equal(idleCrash.action.type, 'none');
  assert.equal(idleCrash.action.ignored, true);
  assert.equal(idleCrash.action.reason, 'crash-outside-running-run');
  assert.equal(idleCrash.state.totalCrashes, 0);

  // Tampered in-memory state is rejected by every state-taking entry point.
  assertCode(() => reduceRecovery({ ...state, restartAttempt: 99 }, { type: 'tick' }, { now: at(SECOND) }), 'startup/invalid-recovery-state');
  assertCode(() => reduceRecovery({ ...state, totalCrashes: -1 }, { type: 'tick' }, { now: at(SECOND) }), 'startup/invalid-recovery-state');
  assertCode(() => recoverySummary({ ...state, extra: 1 }), 'startup/invalid-recovery-state');
  assertCode(() => assertRecoveryState({ ...state, status: 'backoff' }), 'startup/invalid-recovery-state');
  assertCode(() => assertRecoveryState({ ...state, consecutiveCrashes: 2 }), 'startup/invalid-recovery-state');
});

// ---------------------------------------------------------------------------
// Strict serialization, tamper detection and no-secret checks
// ---------------------------------------------------------------------------

test('serialization is strict and tamper-evident for policies and recovery state', () => {
  const policy = updateStartupPolicy(createStartupPolicy({ now: T0 }), {
    launchAtLogin: true,
    automaticCrashRecovery: false,
  }, { now: at(SECOND) });
  const serialized = serializeStartupPolicy(policy);
  const envelope = JSON.parse(serialized);
  assert.equal(envelope.format, STARTUP_POLICY_ENVELOPE_FORMAT);
  assert.equal(envelope.version, 1);
  assert.equal(envelope.digest, startupPolicyChecksum(policy));
  assert.equal(envelope.digest, rawDigest(envelope.payload));
  assert.match(envelope.digest, /^fnv1a64:[0-9a-f]{16}$/);
  assert.deepEqual(deserializeStartupPolicy(serialized), policy);
  assert.equal(serializeStartupPolicy(policy), serialized); // deterministic

  // Naive tampering without re-signing is rejected by the integrity check.
  const tampered = serialized.replace('"launchAtLogin":true', '"launchAtLogin":false');
  assert.notEqual(tampered, serialized);
  assertCode(() => deserializeStartupPolicy(tampered), 'startup/tampered');
  const badDigest = { ...envelope, digest: envelope.digest.endsWith('0') ? `${envelope.digest.slice(0, -1)}1` : `${envelope.digest.slice(0, -1)}0` };
  assertCode(() => deserializeStartupPolicy(JSON.stringify(badDigest)), 'startup/tampered');

  // Re-signed payloads still have to satisfy the strict schema.
  const reSign = (payload) => JSON.stringify({ ...envelope, payload, digest: rawDigest(payload) });
  const defaultOverride = structuredClone(envelope.payload);
  defaultOverride.overrides.launchAtLogin = false; // equals recommended default -> must be omitted
  assertCode(() => deserializeStartupPolicy(reSign(defaultOverride)), 'startup/invalid-policy');

  const withExtraField = { ...structuredClone(envelope.payload), token: 'not-allowed' };
  assertCode(() => deserializeStartupPolicy(reSign(withExtraField)), 'startup/invalid-policy');

  const wrongActor = structuredClone(envelope.payload);
  wrongActor.explicitChanges[0].actor = 'system';
  assertCode(() => deserializeStartupPolicy(reSign(wrongActor)), 'startup/invalid-policy');

  const mismatchedAudit = structuredClone(envelope.payload);
  mismatchedAudit.explicitChanges.pop();
  assertCode(() => deserializeStartupPolicy(reSign(mismatchedAudit)), 'startup/invalid-policy');

  const wrongSchema = { ...structuredClone(envelope.payload), schema: 'other' };
  assertCode(() => deserializeStartupPolicy(reSign(wrongSchema)), 'startup/invalid-policy');

  // Envelope structure and format checks.
  const missingDigest = { ...envelope };
  delete missingDigest.digest;
  assertCode(() => deserializeStartupPolicy(JSON.stringify(missingDigest)), 'startup/invalid-envelope');
  assertCode(() => deserializeStartupPolicy(JSON.stringify({ ...envelope, format: 'other' })), 'startup/unsupported-envelope');
  assertCode(() => deserializeStartupPolicy(JSON.stringify({ ...envelope, version: 2 })), 'startup/unsupported-version');
  assertCode(() => deserializeStartupPolicy('{not json'), 'startup/invalid-json');
  assertCode(() => deserializeStartupPolicy('[]'), 'startup/invalid-envelope');
  assertCode(() => deserializeStartupPolicy(42), 'startup/invalid-json');
  assertCode(() => serializeStartupPolicy({ ...policy, extra: 1 }), 'startup/invalid-policy');
  assertCode(() => startupPolicyChecksum({ ...policy, schema: 'x' }), 'startup/invalid-policy');

  // Recovery state round-trip and tamper checks.
  const crashed = reduceRecovery(
    reduceRecovery(createRecoveryState({ now: T0 }), { type: 'launch', origin: 'explicit' }, { now: at(SECOND) }).state,
    {
      type: 'crash',
      error: { code: 'ERR', message: 'oops' },
      uncertainEffects: [{ id: 'e1', kind: 'prompt-delivery', summary: 'maybe sent' }],
    },
    { now: at(2 * SECOND) },
  ).state;
  const stateText = serializeRecoveryState(crashed);
  const stateEnvelope = JSON.parse(stateText);
  assert.equal(stateEnvelope.format, RECOVERY_STATE_ENVELOPE_FORMAT);
  assert.equal(stateEnvelope.digest, recoveryStateChecksum(crashed));
  assert.equal(stateEnvelope.digest, rawDigest(stateEnvelope.payload));
  assert.deepEqual(deserializeRecoveryState(stateText), crashed);

  const stateTampered = stateText.replace('"totalCrashes":1', '"totalCrashes":99');
  assert.notEqual(stateTampered, stateText);
  assertCode(() => deserializeRecoveryState(stateTampered), 'startup/recovery-tampered');
  const stateReSign = (payload) => JSON.stringify({ ...stateEnvelope, payload, digest: rawDigest(payload) });

  const inconsistentState = structuredClone(stateEnvelope.payload);
  inconsistentState.status = 'idle'; // nextRestartAt is still set -> invariant violation
  assertCode(() => deserializeRecoveryState(stateReSign(inconsistentState)), 'startup/invalid-recovery-state');
  const stateWithExtra = { ...structuredClone(stateEnvelope.payload), secret: 'x' };
  assertCode(() => deserializeRecoveryState(stateReSign(stateWithExtra)), 'startup/invalid-recovery-state');
  const badReview = structuredClone(stateEnvelope.payload);
  badReview.needsReview[0].kind = 'root-shell';
  assertCode(() => deserializeRecoveryState(stateReSign(badReview)), 'startup/invalid-recovery-state');
  assertCode(() => deserializeRecoveryState(JSON.stringify({ ...stateEnvelope, format: 'other' })), 'startup/unsupported-recovery-envelope');
  assertCode(() => deserializeRecoveryState('nope'), 'startup/invalid-json');
  assertCode(() => serializeRecoveryState({ ...crashed, extra: 1 }), 'startup/invalid-recovery-state');
  assertCode(() => recoveryStateChecksum({ ...crashed, schema: 'x' }), 'startup/invalid-recovery-state');
});

test('module is pure (no imports/I/O) and stored/serialized settings contain no secrets', () => {
  const source = readFileSync(new URL('../src/startupPolicy.js', import.meta.url), 'utf8');
  assert.equal(/^\s*import\s/m.test(source), false, 'module must not import anything');
  assert.equal(/\brequire\s*\(/.test(source), false, 'module must not use require()');
  assert.equal(/\bfrom\s+['"]/.test(source), false, 'module must not import from a path');
  for (const banned of [
    'node:fs', 'node:http', 'node:https', 'node:net', 'node:child_process',
    'process.env', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'localStorage',
    'sessionStorage', 'eval(', 'new Function', 'setTimeout(', 'setInterval(',
  ]) {
    assert.equal(source.includes(banned), false, `module must not contain ${banned}`);
  }

  const policy = updateStartupPolicy(createStartupPolicy({ now: T0 }), { launchAtLogin: true }, { now: at(SECOND) });
  const serialized = serializeStartupPolicy(policy);
  for (const word of ['token', 'password', 'secret', 'apikey', 'api_key', 'credential']) {
    assert.equal(serialized.toLowerCase().includes(word), false, `serialized policy must not contain ${word}`);
  }
  const envelope = JSON.parse(serialized);
  assert.deepEqual(Object.keys(envelope).sort(), ['digest', 'format', 'payload', 'version']);
  assert.deepEqual(Object.keys(envelope.payload).sort(), ['explicitChanges', 'overrides', 'schema', 'updatedAt', 'version']);
  assert.deepEqual(Object.keys(envelope.payload.explicitChanges[0]).sort(), ['actor', 'at', 'key', 'previousValue', 'value']);

  // Unknown secret-shaped settings are rejected, never stored.
  assertCode(() => createStartupPolicy({ now: T0, changes: { apiToken: 'abc' } }), 'startup/invalid-setting');
  assertCode(() => updateStartupPolicy(policy, { password: 'abc' }, { now: at(2000) }), 'startup/invalid-setting');

  // Setting definitions never declare secret-shaped fields.
  for (const definition of STARTUP_SETTING_DEFINITIONS) {
    for (const key of Object.keys(definition)) {
      assert.equal(/secret|token|password|credential/i.test(key), false, key);
    }
  }
});

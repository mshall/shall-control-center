import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  EXECUTION_READINESS_SCHEMA,
  EXECUTION_READINESS_VERSION,
  READINESS_STATUSES,
  READINESS_FLAG_IDS,
  READINESS_OBSERVATION_IDS,
  READINESS_CHECK_IDS,
  EXECUTION_READINESS_DEFAULT_REQUIRED,
  EXECUTION_READINESS_POLICY_DEFAULTS,
  ExecutionReadinessError,
  evaluateExecutionReadiness,
  recheckExecutionReadiness,
  executionReadinessNeedsRecheck,
  readinessTimeMs,
  hostObservationFromHardwareReport,
  identityObservationFromAuthStatus,
} from '../src/executionReadiness.js';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const GIB = 1024 ** 3;
const iso = (ms) => new Date(ms).toISOString();

// Optional / advisory controls: reported but not required for unattended work.
const OPTIONAL_FLAGS = ['SHALL_NIGHT_SHIFT_EXECUTOR', 'SHALL_V7_HARDWARE_UNLOAD', 'SHALL_V7_EGRESS_ENFORCEMENT'];
const REQUIRED_FLAGS = READINESS_FLAG_IDS.filter((id) => !OPTIONAL_FLAGS.includes(id));
const OBSERVATION_KEYS = ['host', 'backup', 'identity', 'leases', 'permissions', 'stopPath'];

function effectiveConfig(overrides = {}, { source = 'installed', observedAt = T0 } = {}) {
  const values = {};
  for (const id of READINESS_FLAG_IDS) values[id] = REQUIRED_FLAGS.includes(id);
  for (const [id, value] of Object.entries(overrides)) values[id] = value;
  return { observedAt, source, values };
}

function baseObservations(overrides = {}) {
  const base = {
    host: {
      observedAt: T0,
      available: true,
      factsComplete: true,
      failSafeActive: false,
      thermal: 'nominal',
      memoryFreePercent: 55,
      memoryPressure: 'normal',
      diskFreeBytes: 400 * GIB,
      diskTotalBytes: 500 * GIB,
      diskReserveBytes: 10 * GIB,
      maxConcurrency: 4,
      pressure: 'nominal',
    },
    backup: {
      observedAt: T0,
      lastBackupAt: iso(T0 - 6 * HOUR),
      lastBackupStatus: 'completed',
      lastVerifiedRestoreId: 'restore-1',
      lastVerifiedRestoreAt: iso(T0 - 2 * DAY),
      verifiedRestoreOk: true,
    },
    identity: {
      observedAt: T0,
      authenticated: true,
      configured: true,
      locked: false,
      ownerBound: true,
      sessionValid: true,
    },
    leases: {
      observedAt: T0,
      observable: true,
      active: [{ id: 'lease-prompt-1', owner: 'scheduler', kind: 'prompt', expiresAt: iso(T0 + HOUR) }],
      capacity: 4,
    },
    permissions: { observedAt: T0, mode: 'auto', activeGrants: [] },
    stopPath: {
      observedAt: T0,
      available: true,
      control: 'emergency-control',
      dispatchFrozen: false,
      pendingAcknowledgements: 0,
    },
  };
  return { ...base, ...overrides };
}

function baseInput(overrides = {}) {
  return {
    now: T0,
    effectiveConfig: effectiveConfig(),
    observations: baseObservations(),
    ...overrides,
  };
}

function check(snapshot, id) {
  const found = snapshot.checks.find((entry) => entry.id === id);
  assert.ok(found, `missing check ${id}`);
  return found;
}

function statusOf(snapshot, id) {
  return check(snapshot, id).status;
}

function withoutFlag(config, id) {
  const copy = { ...config, values: { ...config.values } };
  delete copy.values[id];
  return copy;
}

function assertReadinessError(fn, suffix) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof ExecutionReadinessError, `expected ExecutionReadinessError, got ${error}`);
    assert.equal(error.code, `execution-readiness/${suffix}`);
    return true;
  });
}

test('baseline: required controls effective → both modes ready; deterministic, frozen, pure, evidence-bearing', () => {
  const input = baseInput();
  const before = JSON.stringify(input);
  const a = evaluateExecutionReadiness(input);
  const b = evaluateExecutionReadiness(input);

  assert.equal(JSON.stringify(a), JSON.stringify(b), 'same inputs + same clock → byte-identical snapshot');
  assert.equal(JSON.stringify(input), before, 'inputs are not mutated');
  assert.equal(a.schema, EXECUTION_READINESS_SCHEMA);
  assert.equal(a.version, EXECUTION_READINESS_VERSION);
  assert.equal(a.evaluatedAt, iso(T0));
  assert.equal(a.evaluatedAtMs, T0);
  assert.equal(a.unattendedAllowed, true);
  assert.equal(a.supervisedReady, true);
  assert.equal(a.overall.status, 'Ready');
  assert.equal(a.overall.supervised.ready, true);
  assert.equal(a.overall.unattended.allowed, true);
  assert.equal(a.unattendedReasonCode, null);
  assert.deepEqual(a.requiredForUnattended, [...EXECUTION_READINESS_DEFAULT_REQUIRED]);
  assert.equal(a.checks.length, READINESS_CHECK_IDS.length);
  assert.deepEqual(a.checks.map((entry) => entry.id), [...READINESS_FLAG_IDS, ...READINESS_OBSERVATION_IDS]);

  // Optional controls are reported separately and do not block.
  for (const id of OPTIONAL_FLAGS) {
    assert.equal(statusOf(a, id), 'Disabled');
    assert.equal(check(a, id).requiredForUnattended, false);
  }
  assert.deepEqual(a.overall.optional.map((entry) => entry.id), [...OPTIONAL_FLAGS]);
  assert.equal(a.overall.optional.every((entry) => entry.status === 'Disabled'), true);
  assert.equal(a.overall.unattended.blockers.length, 0);
  assert.equal(a.overall.supervised.blockers.length, 0);

  // Every check carries evidence and at most ONE remedy (null only when Enabled).
  for (const entry of a.checks) {
    assert.ok(READINESS_STATUSES.includes(entry.status), entry.id);
    assert.ok(entry.evidence && typeof entry.evidence.summary === 'string' && entry.evidence.summary.length > 0, entry.id);
    assert.equal(entry.effective, entry.status === 'Enabled', entry.id);
    if (entry.status === 'Enabled') {
      assert.equal(entry.remedy, null, entry.id);
      assert.equal(entry.reasonCode, null, entry.id);
    } else {
      assert.equal(Array.isArray(entry.remedy), false, 'remedy must be one object, not a list');
      assert.ok(entry.remedy && typeof entry.remedy.code === 'string' && typeof entry.remedy.action === 'string', entry.id);
      assert.ok(entry.remedy.action.length > 0, entry.id);
    }
  }
  assert.equal(check(a, 'SHALL_V7_BUDGET_ENFORCEMENT').requiredForUnattended, true);
  assert.equal(check(a, 'hostPressure').evidence.thermal, 'nominal');
  assert.equal(check(a, 'backup').evidence.lastBackupAt, iso(T0 - 6 * HOUR));
  assert.equal(check(a, 'leases').evidence.activeCount, 1);
  assert.deepEqual(a.activeLeases.map((lease) => lease.id), ['lease-prompt-1']);
  assert.equal(a.backups.lastBackupAt, iso(T0 - 6 * HOUR));
  assert.equal(a.evidenceValidUntilMs, T0 + 5 * MIN);

  // Deeply frozen.
  assert.ok(Object.isFrozen(a));
  assert.ok(Object.isFrozen(a.checks));
  assert.ok(Object.isFrozen(a.checks[0]));
  assert.ok(Object.isFrozen(a.checks[0].evidence));
  assert.throws(() => { a.unattendedAllowed = true; a.checks[0].status = 'Blocked'; }, TypeError);

  // The deterministic clock is required; zone-less strings are rejected (no local-TZ reads).
  assert.throws(() => evaluateExecutionReadiness({ ...baseInput(), now: undefined }),
    (error) => error instanceof ExecutionReadinessError && error.code === 'execution-readiness/invalid-now');
  assertReadinessError(() => evaluateExecutionReadiness({ ...baseInput(), now: '2026-12-23T10:00:00' }), 'invalid-now');
  assert.equal(readinessTimeMs('2026-12-23T10:00:00'), null);
  assert.equal(readinessTimeMs(iso(T0)), T0);
  assert.equal(readinessTimeMs(T0), T0);
  assert.equal(readinessTimeMs(new Date(T0)), T0);

  // Purity: the module source reads no wall clock / env / fs / network / timers / randomness.
  const source = readFileSync(fileURLToPath(new URL('../src/executionReadiness.js', import.meta.url)), 'utf8');
  for (const forbidden of ['node:fs', 'node:http', 'node:https', 'node:net', 'child_process', 'Date.now', 'Math.random', 'setTimeout', 'setInterval', 'fetch(']) {
    assert.equal(source.includes(forbidden), false, `pure module must not reference ${forbidden}`);
  }
  // A source-name string like "process.env" may appear in the trusted-source
  // list; the test is about actually READING the environment.
  assert.equal(/process\s*\.\s*env\s*[.[]/.test(source), false);
  assert.equal(/\bimport\b[^\n]*\bfrom\b/.test(source), false, 'no module imports (no fs/network/crypto)');
  assert.ok(source.includes('export function evaluateExecutionReadiness'));
});

test('every flag: effective true=enabled, effective false=disabled, missing=unknown; required flags gate unattended', () => {
  for (const id of READINESS_FLAG_IDS) {
    const isRequired = EXECUTION_READINESS_DEFAULT_REQUIRED.includes(id);

    const enabled = evaluateExecutionReadiness(baseInput({ effectiveConfig: effectiveConfig({ [id]: true }) }));
    assert.equal(statusOf(enabled, id), 'Enabled', `${id} on`);
    assert.equal(check(enabled, id).effectiveValue, true, `${id} effectiveValue`);
    assert.equal(check(enabled, id).effectiveSource, 'installed', `${id} source`);
    assert.equal(check(enabled, id).remedy, null, `${id} no remedy when enabled`);

    const disabled = evaluateExecutionReadiness(baseInput({ effectiveConfig: effectiveConfig({ [id]: false }) }));
    assert.equal(statusOf(disabled, id), 'Disabled', `${id} off`);
    assert.equal(check(disabled, id).effectiveValue, false, `${id} off effectiveValue`);
    assert.equal(check(disabled, id).reasonCode, 'flag_disabled', `${id} off code`);
    assert.ok(check(disabled, id).remedy.action.includes(id), `${id} remedy names the flag`);
    assert.equal(disabled.unattendedAllowed, !isRequired, `${id} off → unattended gate`);
    assert.equal(disabled.supervisedReady, true, `${id} off → supervised still ready`);

    const unknown = evaluateExecutionReadiness(baseInput({ effectiveConfig: withoutFlag(effectiveConfig(), id) }));
    assert.equal(statusOf(unknown, id), 'Unknown', `${id} unobserved`);
    assert.equal(check(unknown, id).effectiveValue, null, `${id} unknown has no effective value`);
    assert.equal(check(unknown, id).reasonCode, 'flag_unobserved', `${id} unknown code`);
    assert.equal(check(unknown, id).evidence.observedValue, null);
    assert.ok(check(unknown, id).remedy && check(unknown, id).remedy.action.includes(id));

    if (isRequired) {
      assert.equal(unknown.unattendedAllowed, false, `${id} unknown blocks unattended`);
      assert.ok(unknown.overall.unattended.unknown.includes(id));
      assert.equal(unknown.supervisedReady, true, 'unknown is not a hard supervised block');
    } else {
      assert.equal(unknown.unattendedAllowed, true, `${id} optional unknown does not block`);
      assert.ok(unknown.overall.optional.some((entry) => entry.id === id && entry.status === 'Unknown'));
    }
  }
});

test('effective config only: code defaults and stale/future/missing observations are Unknown, never Enabled/Disabled', () => {
  // Whole snapshot attributed to the code default: every flag is Unknown.
  const codeDefault = evaluateExecutionReadiness(baseInput({
    effectiveConfig: effectiveConfig({}, { source: 'code-default' }),
  }));
  for (const id of READINESS_FLAG_IDS) {
    assert.equal(statusOf(codeDefault, id), 'Unknown', `${id} code default`);
    assert.equal(check(codeDefault, id).effectiveValue, null);
    assert.equal(check(codeDefault, id).evidence.trustedSource, false);
    assert.equal(check(codeDefault, id).reasonCode, 'flag_source_not_effective');
  }
  assert.equal(codeDefault.unattendedAllowed, false);

  // Per-flag installed/env/createApp provenance overrides a code-default snapshot.
  const mixed = effectiveConfig({}, { source: 'code-default' });
  mixed.values.SHALL_V7_BUDGET_ENFORCEMENT = { value: true, source: 'installed' };
  mixed.values.SHALL_V7_HARDWARE_ENFORCEMENT = { value: true, source: 'env' };
  mixed.values.SHALL_V7_WATCHDOG_ADMISSION_BLOCK = { value: true, source: 'createApp' };
  mixed.values.SHALL_NIGHT_SHIFT_EXECUTOR = { value: true, observedAt: iso(T0) };
  const mixedSnap = evaluateExecutionReadiness(baseInput({ effectiveConfig: mixed }));
  assert.equal(statusOf(mixedSnap, 'SHALL_V7_BUDGET_ENFORCEMENT'), 'Enabled');
  assert.equal(statusOf(mixedSnap, 'SHALL_V7_HARDWARE_ENFORCEMENT'), 'Enabled');
  assert.equal(statusOf(mixedSnap, 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK'), 'Enabled');
  assert.equal(statusOf(mixedSnap, 'SHALL_V7_HARDWARE_UNLOAD'), 'Unknown', 'still code-default');
  assert.equal(statusOf(mixedSnap, 'SHALL_V7_EGRESS_ENFORCEMENT'), 'Unknown');
  assert.equal(mixedSnap.unattendedAllowed, true, 'all required flags now have effective provenance');

  // An explicit effective false is Disabled, even inside a trusted snapshot.
  const installedFalse = evaluateExecutionReadiness(baseInput({
    effectiveConfig: effectiveConfig({ SHALL_V7_BUDGET_ENFORCEMENT: { value: false, source: 'installed' } }),
  }));
  assert.equal(statusOf(installedFalse, 'SHALL_V7_BUDGET_ENFORCEMENT'), 'Disabled');
  assert.equal(installedFalse.unattendedAllowed, false);

  // A "true" that only comes from the default is still Unknown (not Enabled).
  const defaultTrue = evaluateExecutionReadiness(baseInput({
    effectiveConfig: effectiveConfig({ SHALL_V7_BUDGET_ENFORCEMENT: { value: true, source: 'default' } }),
  }));
  assert.equal(statusOf(defaultTrue, 'SHALL_V7_BUDGET_ENFORCEMENT'), 'Unknown');
  assert.equal(check(defaultTrue, 'SHALL_V7_BUDGET_ENFORCEMENT').effectiveValue, null);

  // Stale effective-config observation invalidates all flags.
  const stale = evaluateExecutionReadiness(baseInput({
    effectiveConfig: effectiveConfig({}, { observedAt: T0 - 6 * MIN }),
  }));
  for (const id of READINESS_FLAG_IDS) {
    assert.equal(statusOf(stale, id), 'Unknown', `${id} stale config`);
    assert.equal(check(stale, id).reasonCode, 'flag_observation_stale');
    assert.equal(check(stale, id).evidence.stale, true);
  }
  assert.equal(stale.unattendedAllowed, false);

  // Future-dated config and a config without observedAt are also invalid.
  const future = evaluateExecutionReadiness(baseInput({
    effectiveConfig: effectiveConfig({}, { observedAt: T0 + 5 * MIN }),
  }));
  for (const id of READINESS_FLAG_IDS) assert.equal(check(future, id).reasonCode, 'flag_observation_in_future');
  const noTime = effectiveConfig();
  delete noTime.observedAt;
  const untimed = evaluateExecutionReadiness(baseInput({ effectiveConfig: noTime }));
  for (const id of READINESS_FLAG_IDS) assert.equal(check(untimed, id).reasonCode, 'flag_observation_time_missing');

  // No effective config at all: every flag Unknown (never a fabricated value).
  const noConfig = evaluateExecutionReadiness({ now: T0, observations: baseObservations() });
  for (const id of READINESS_FLAG_IDS) {
    assert.equal(statusOf(noConfig, id), 'Unknown');
    assert.equal(check(noConfig, id).effectiveValue, null);
  }
  assert.equal(noConfig.unattendedAllowed, false);
});

test('a missing mandatory observation blocks unattended (supervised stays open); optional missing does not', () => {
  const checksFor = [
    ['hostPressure', 'host'],
    ['backup', 'backup'],
    ['identity', 'identity'],
    ['leases', 'leases'],
    ['permissions', 'permissions'],
    ['stopPath', 'stopPath'],
  ];
  for (const [id, key] of checksFor) {
    const observations = baseObservations();
    delete observations[key];
    const snapshot = evaluateExecutionReadiness(baseInput({ observations }));
    assert.equal(statusOf(snapshot, id), 'Unknown', id);
    assert.equal(check(snapshot, id).effectiveValue, null, id);
    assert.equal(snapshot.unattendedAllowed, false, `${id} missing → unattended blocked`);
    assert.ok(snapshot.overall.unattended.unknown.includes(id), id);
    assert.ok(snapshot.overall.unattended.blockers.some((entry) => entry.id === id), id);
    assert.equal(snapshot.overall.unattended.reasonCode, 'required_controls_unknown');
    assert.equal(snapshot.supervisedReady, true, `${id} missing is not a hard supervised block`);
    assert.ok(check(snapshot, id).remedy && check(snapshot, id).remedy.action.length > 0);
  }

  // Nothing observed: no check becomes Enabled except trusted effective flags.
  const bare = evaluateExecutionReadiness({ now: T0, effectiveConfig: effectiveConfig() });
  assert.equal(bare.unattendedAllowed, false);
  for (const id of READINESS_OBSERVATION_IDS) assert.equal(statusOf(bare, id), 'Unknown');
  assert.equal(bare.supervisedReady, true);

  // A missing key is not a "disabled" control and never silently reads as healthy.
  const missingHost = evaluateExecutionReadiness(baseInput({ observations: baseObservations({ host: undefined }) }));
  assert.equal(check(missingHost, 'hostPressure').reasonCode, 'host_unobserved');
});

test('required list is configurable: backup can be removed; egress can be added; invalid ids are rejected', () => {
  const staleBackup = baseObservations({
    backup: { ...baseObservations().backup, lastBackupAt: iso(T0 - 8 * DAY) },
  });

  const withBackup = evaluateExecutionReadiness(baseInput({ observations: staleBackup }));
  assert.equal(statusOf(withBackup, 'backup'), 'Degraded');
  assert.equal(withBackup.unattendedAllowed, false, 'backup is required by default');

  const backupOptional = evaluateExecutionReadiness(baseInput({
    observations: staleBackup,
    policy: { requiredForUnattended: EXECUTION_READINESS_DEFAULT_REQUIRED.filter((id) => id !== 'backup') },
  }));
  assert.equal(statusOf(backupOptional, 'backup'), 'Degraded', 'still reported truthfully');
  assert.equal(backupOptional.unattendedAllowed, true, 'no longer a required control');
  assert.equal(check(backupOptional, 'backup').requiredForUnattended, false);
  assert.equal(backupOptional.requiredForUnattended.includes('backup'), false);

  // Egress is optional by default; adding it to the required list makes a
  // disabled/unknown egress flag block unattended work.
  const defaultEgress = evaluateExecutionReadiness(baseInput());
  assert.equal(statusOf(defaultEgress, 'SHALL_V7_EGRESS_ENFORCEMENT'), 'Disabled');
  assert.equal(defaultEgress.unattendedAllowed, true);

  const egressRequired = evaluateExecutionReadiness(baseInput({
    policy: { requiredForUnattended: [...EXECUTION_READINESS_DEFAULT_REQUIRED, 'SHALL_V7_EGRESS_ENFORCEMENT'] },
  }));
  assert.equal(egressRequired.unattendedAllowed, false);
  assert.ok(egressRequired.overall.unattended.disabled.includes('SHALL_V7_EGRESS_ENFORCEMENT'));
  assert.equal(check(egressRequired, 'SHALL_V7_EGRESS_ENFORCEMENT').requiredForUnattended, true);

  // With a narrow required list a disabled required-by-default flag no longer gates.
  const narrow = evaluateExecutionReadiness(baseInput({
    effectiveConfig: effectiveConfig({ SHALL_V7_BUDGET_ENFORCEMENT: false }),
    policy: { requiredForUnattended: ['stopPath'] },
  }));
  assert.equal(statusOf(narrow, 'SHALL_V7_BUDGET_ENFORCEMENT'), 'Disabled');
  assert.equal(narrow.unattendedAllowed, true);
  assert.deepEqual(narrow.requiredForUnattended, ['stopPath']);
  assert.equal(check(narrow, 'stopPath').requiredForUnattended, true);
  assert.equal(check(narrow, 'backup').requiredForUnattended, false);

  const badId = baseInput({ policy: { requiredForUnattended: ['not-a-check'] } });
  assert.throws(() => evaluateExecutionReadiness(badId),
    (error) => error instanceof ExecutionReadinessError && error.code === 'execution-readiness/invalid-policy');
  const notArray = baseInput({ policy: { requiredForUnattended: 'backup' } });
  assertReadinessError(() => evaluateExecutionReadiness(notArray), 'invalid-policy');
  assertReadinessError(() => evaluateExecutionReadiness(baseInput({ policy: { requiredForUnattended: [] } })), 'invalid-policy');
  assertReadinessError(() => evaluateExecutionReadiness(baseInput({ policy: { maxObservationAgeMs: -1 } })), 'invalid-policy');
  assertReadinessError(() => evaluateExecutionReadiness(baseInput({ policy: { diskMinFreePercent: 101 } })), 'invalid-policy');
  assertReadinessError(() => evaluateExecutionReadiness(baseInput({ policy: { memoryFreeCriticalPercent: 30 } })), 'invalid-policy');
});

test('backup: stale/missing/unverified Degraded, failed restore Blocked, stale observation Unknown', () => {
  const backupWith = (patch) => baseObservations({ backup: { ...baseObservations().backup, ...patch } });

  const stale = evaluateExecutionReadiness(baseInput({ observations: backupWith({ lastBackupAt: iso(T0 - 8 * DAY) }) }));
  assert.equal(statusOf(stale, 'backup'), 'Degraded');
  assert.equal(check(stale, 'backup').reasonCode, 'backup_stale');
  assert.equal(check(stale, 'backup').evidence.backupAgeMs, 8 * DAY);
  assert.equal(stale.unattendedAllowed, false);
  assert.equal(stale.supervisedReady, true);
  assert.ok(check(stale, 'backup').remedy.action.length > 0);

  const staleRestore = evaluateExecutionReadiness(baseInput({ observations: backupWith({ lastVerifiedRestoreAt: iso(T0 - 31 * DAY) }) }));
  assert.equal(statusOf(staleRestore, 'backup'), 'Degraded');
  assert.equal(check(staleRestore, 'backup').reasonCode, 'restore_verification_stale');

  const neverVerified = baseObservations();
  delete neverVerified.backup.lastVerifiedRestoreAt;
  const unverified = evaluateExecutionReadiness(baseInput({ observations: neverVerified }));
  assert.equal(statusOf(unverified, 'backup'), 'Degraded');
  assert.equal(check(unverified, 'backup').reasonCode, 'restore_never_verified');

  const failedRestore = evaluateExecutionReadiness(baseInput({ observations: backupWith({ verifiedRestoreOk: false }) }));
  assert.equal(statusOf(failedRestore, 'backup'), 'Blocked');
  assert.equal(check(failedRestore, 'backup').reasonCode, 'restore_verification_failed');
  assert.equal(failedRestore.supervisedReady, false);

  const missingBackup = evaluateExecutionReadiness(baseInput({ observations: backupWith({ lastBackupAt: null }) }));
  assert.equal(statusOf(missingBackup, 'backup'), 'Degraded');
  assert.equal(check(missingBackup, 'backup').reasonCode, 'backup_missing');

  const failedAttempt = evaluateExecutionReadiness(baseInput({ observations: backupWith({ lastBackupStatus: 'failed' }) }));
  assert.equal(statusOf(failedAttempt, 'backup'), 'Degraded');
  assert.equal(check(failedAttempt, 'backup').reasonCode, 'backup_failed');

  // Old observation is invalidated even though the recorded backup looks fresh.
  const oldObservation = evaluateExecutionReadiness(baseInput({ observations: backupWith({ observedAt: T0 - 6 * MIN }) }));
  assert.equal(statusOf(oldObservation, 'backup'), 'Unknown');
  assert.equal(check(oldObservation, 'backup').reasonCode, 'backup_observation_stale');
  assert.equal(check(oldObservation, 'backup').evidence.stale, true);

  const futureBackup = evaluateExecutionReadiness(baseInput({ observations: backupWith({ lastBackupAt: iso(T0 + 5 * MIN) }) }));
  assert.equal(statusOf(futureBackup, 'backup'), 'Unknown');
  assert.equal(check(futureBackup, 'backup').reasonCode, 'backup_time_in_future');
});

test('host pressure: low disk/thermal/memory Degrade, severe pressure Blocks, missing telemetry is Unknown', () => {
  const hostWith = (patch) => baseObservations({ host: { ...baseObservations().host, ...patch } });
  const evalHost = (patch) => evaluateExecutionReadiness(baseInput({ observations: hostWith(patch) }));

  // Disk 7% free: above min 5%, below warn 10% → Degraded.
  let snap = evalHost({ diskFreeBytes: 0.07 * 500 * GIB });
  assert.equal(statusOf(snap, 'hostPressure'), 'Degraded');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'disk_low');
  assert.equal(snap.unattendedAllowed, false);
  assert.equal(snap.supervisedReady, true);

  // Disk 4% free: below minimum → Blocked.
  snap = evalHost({ diskFreeBytes: 0.04 * 500 * GIB });
  assert.equal(statusOf(snap, 'hostPressure'), 'Blocked');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'disk_below_minimum');
  assert.equal(snap.supervisedReady, false);

  // Below the reserve even without breaching the percentage threshold → Blocked.
  snap = evalHost({ diskFreeBytes: 12 * GIB, diskTotalBytes: 500 * GIB, diskReserveBytes: 10 * GIB + 5 * GIB });
  assert.equal(statusOf(snap, 'hostPressure'), 'Blocked');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'disk_reserve_breached');

  // Thermal: fair → Degraded, serious/critical → Blocked.
  snap = evalHost({ thermal: 'fair' });
  assert.equal(statusOf(snap, 'hostPressure'), 'Degraded');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'thermal_fair');
  snap = evalHost({ thermal: 'serious' });
  assert.equal(statusOf(snap, 'hostPressure'), 'Blocked');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'thermal_pressure');
  snap = evalHost({ thermal: 'critical' });
  assert.equal(statusOf(snap, 'hostPressure'), 'Blocked');

  // Memory free % and pressure.
  snap = evalHost({ memoryFreePercent: 15 });
  assert.equal(statusOf(snap, 'hostPressure'), 'Degraded');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'memory_low');
  snap = evalHost({ memoryFreePercent: 5 });
  assert.equal(statusOf(snap, 'hostPressure'), 'Blocked');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'memory_low_critical');
  snap = evalHost({ memoryPressure: 'warning' });
  assert.equal(statusOf(snap, 'hostPressure'), 'Degraded');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'memory_pressure_warning');
  snap = evalHost({ memoryPressure: 'critical' });
  assert.equal(statusOf(snap, 'hostPressure'), 'Blocked');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'memory_pressure_critical');

  // Aggregate pressure level and zero effective concurrency.
  snap = evalHost({ pressure: 'constrained' });
  assert.equal(statusOf(snap, 'hostPressure'), 'Degraded');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'host_pressure_constrained');
  snap = evalHost({ pressure: 'critical' });
  assert.equal(statusOf(snap, 'hostPressure'), 'Blocked');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'host_pressure_critical');
  snap = evalHost({ maxConcurrency: 0 });
  assert.equal(statusOf(snap, 'hostPressure'), 'Blocked');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'host_capacity_zero');

  // Missing / fail-safe telemetry is Unknown — never Enabled and never Blocked-as-failure.
  snap = evalHost({ failSafeActive: true, missingMetrics: ['memory', 'thermal'] });
  assert.equal(statusOf(snap, 'hostPressure'), 'Unknown');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'host_telemetry_incomplete');
  assert.deepEqual(check(snap, 'hostPressure').evidence.missingMetrics, ['memory', 'thermal']);
  snap = evalHost({ factsComplete: false });
  assert.equal(statusOf(snap, 'hostPressure'), 'Unknown');
  snap = evalHost({ thermal: null });
  assert.equal(statusOf(snap, 'hostPressure'), 'Unknown');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'host_telemetry_missing');
  assert.ok(check(snap, 'hostPressure').evidence.missingMetrics.includes('thermal'));
  snap = evalHost({ thermal: 'lava' });
  assert.equal(statusOf(snap, 'hostPressure'), 'Unknown');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'host_telemetry_invalid');
  snap = evalHost({ available: false });
  assert.equal(statusOf(snap, 'hostPressure'), 'Blocked');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'host_unavailable');

  // Old host telemetry is invalidated, not reused.
  snap = evalHost({ observedAt: T0 - 6 * MIN });
  assert.equal(statusOf(snap, 'hostPressure'), 'Unknown');
  assert.equal(check(snap, 'hostPressure').reasonCode, 'host_observation_stale');
  assert.equal(check(snap, 'hostPressure').evidence.stale, true);

  // All findings are kept as evidence while the check exposes only one remedy.
  snap = evalHost({ thermal: 'fair', memoryFreePercent: 15, diskFreeBytes: 0.07 * 500 * GIB });
  assert.equal(statusOf(snap, 'hostPressure'), 'Degraded');
  assert.equal(Array.isArray(check(snap, 'hostPressure').remedy), false);
  assert.ok(check(snap, 'hostPressure').evidence.findings.length >= 3);
});

test('stop path unavailable/engaged Blocks; unresolved stop Degrades; identity failures Block', () => {
  const stopWith = (patch) => baseObservations({ stopPath: { ...baseObservations().stopPath, ...patch } });
  const identityWith = (patch) => baseObservations({ identity: { ...baseObservations().identity, ...patch } });

  let snap = evaluateExecutionReadiness(baseInput({ observations: stopWith({ available: false }) }));
  assert.equal(statusOf(snap, 'stopPath'), 'Blocked');
  assert.equal(check(snap, 'stopPath').reasonCode, 'stop_path_unavailable');
  assert.equal(snap.unattendedAllowed, false);
  assert.equal(snap.supervisedReady, false);
  assert.equal(snap.overall.status, 'Blocked');
  assert.ok(snap.overall.supervised.blockers.some((entry) => entry.id === 'stopPath'));
  assert.ok(snap.overall.unattended.blocked.includes('stopPath'));
  assert.ok(check(snap, 'stopPath').remedy.action.length > 0);

  snap = evaluateExecutionReadiness(baseInput({ observations: stopWith({ dispatchFrozen: true }) }));
  assert.equal(statusOf(snap, 'stopPath'), 'Blocked');
  assert.equal(check(snap, 'stopPath').reasonCode, 'stop_freeze_engaged');
  assert.equal(snap.supervisedReady, false);

  snap = evaluateExecutionReadiness(baseInput({ observations: stopWith({ pendingAcknowledgements: 1 }) }));
  assert.equal(statusOf(snap, 'stopPath'), 'Degraded');
  assert.equal(check(snap, 'stopPath').reasonCode, 'stop_path_unresolved');
  assert.equal(snap.supervisedReady, true);
  assert.equal(snap.unattendedAllowed, false);

  snap = evaluateExecutionReadiness(baseInput({ observations: { ...baseObservations(), stopPath: undefined } }));
  assert.equal(statusOf(snap, 'stopPath'), 'Unknown');
  assert.equal(snap.unattendedAllowed, false);
  assert.equal(snap.supervisedReady, true);

  snap = evaluateExecutionReadiness(baseInput({ observations: identityWith({ authenticated: false }) }));
  assert.equal(statusOf(snap, 'identity'), 'Blocked');
  assert.equal(check(snap, 'identity').reasonCode, 'identity_unauthenticated');
  assert.equal(snap.supervisedReady, false);

  snap = evaluateExecutionReadiness(baseInput({ observations: identityWith({ locked: true }) }));
  assert.equal(statusOf(snap, 'identity'), 'Blocked');
  assert.equal(check(snap, 'identity').reasonCode, 'identity_locked');

  snap = evaluateExecutionReadiness(baseInput({ observations: identityWith({ configured: false }) }));
  assert.equal(statusOf(snap, 'identity'), 'Blocked');
  assert.equal(check(snap, 'identity').reasonCode, 'identity_not_configured');

  const expiredIdentity = identityWith({});
  expiredIdentity.identity.expiresAt = iso(T0 - 1);
  snap = evaluateExecutionReadiness(baseInput({ observations: expiredIdentity }));
  assert.equal(statusOf(snap, 'identity'), 'Blocked');
  assert.equal(check(snap, 'identity').reasonCode, 'identity_session_expired');

  snap = evaluateExecutionReadiness(baseInput({ observations: { ...baseObservations(), identity: undefined } }));
  assert.equal(statusOf(snap, 'identity'), 'Unknown');
  assert.equal(snap.unattendedAllowed, false);
});

test('active leases are shown; expired leases Block; contention Degrades; permissions mode/grants gate', () => {
  const base = baseObservations();
  const leaseWith = (patch) => baseObservations({ leases: { ...base.leases, ...patch } });
  const permWith = (patch) => baseObservations({ permissions: { ...base.permissions, ...patch } });

  const atCapacity = evaluateExecutionReadiness(baseInput({ observations: leaseWith({
    active: [
      { id: 'lease-a', expiresAt: iso(T0 + HOUR) },
      { id: 'lease-b', expiresAt: iso(T0 + 2 * HOUR) },
    ],
    capacity: 2,
  }) }));
  assert.equal(statusOf(atCapacity, 'leases'), 'Degraded');
  assert.equal(check(atCapacity, 'leases').reasonCode, 'lease_contention');
  assert.equal(check(atCapacity, 'leases').evidence.contention, true);
  assert.equal(atCapacity.unattendedAllowed, false);
  assert.equal(atCapacity.supervisedReady, true);
  assert.deepEqual(atCapacity.activeLeases.map((lease) => lease.id), ['lease-a', 'lease-b']);
  assert.equal(atCapacity.activeLeases[0].owner, null);
  assert.equal(atCapacity.activeLeases[0].expiresAt, iso(T0 + HOUR));

  const underCapacity = evaluateExecutionReadiness(baseInput({ observations: leaseWith({
    active: [
      { id: 'lease-a', expiresAt: iso(T0 + HOUR) },
      { id: 'lease-b', expiresAt: iso(T0 + 2 * HOUR) },
    ],
    capacity: 4,
  }) }));
  assert.equal(statusOf(underCapacity, 'leases'), 'Enabled');
  assert.deepEqual(underCapacity.activeLeases.map((lease) => lease.id), ['lease-a', 'lease-b']);

  const expired = evaluateExecutionReadiness(baseInput({ observations: leaseWith({
    active: [{ id: 'lease-expired', expiresAt: iso(T0 - 1) }],
  }) }));
  assert.equal(statusOf(expired, 'leases'), 'Blocked');
  assert.equal(check(expired, 'leases').reasonCode, 'lease_expired');
  assert.equal(expired.supervisedReady, false);
  assert.deepEqual(check(expired, 'leases').evidence.expiredLeaseIds, ['lease-expired']);

  const staleListed = evaluateExecutionReadiness(baseInput({ observations: leaseWith({ stale: ['lease-old'] }) }));
  assert.equal(statusOf(staleListed, 'leases'), 'Blocked');
  assert.equal(check(staleListed, 'leases').reasonCode, 'lease_expired');

  const unobservable = evaluateExecutionReadiness(baseInput({ observations: leaseWith({ observable: false }) }));
  assert.equal(statusOf(unobservable, 'leases'), 'Unknown');
  assert.equal(check(unobservable, 'leases').reasonCode, 'leases_unobservable');

  const noList = evaluateExecutionReadiness(baseInput({ observations: leaseWith({ active: undefined }) }));
  assert.equal(statusOf(noList, 'leases'), 'Unknown');
  assert.equal(check(noList, 'leases').reasonCode, 'leases_active_list_missing');

  // Permissions: auto is policy-bounded; manual is read/plan only; full_admin needs a live grant.
  assert.equal(statusOf(evaluateExecutionReadiness(baseInput()), 'permissions'), 'Enabled');
  let snap = evaluateExecutionReadiness(baseInput({ observations: permWith({ mode: 'manual' }) }));
  assert.equal(statusOf(snap, 'permissions'), 'Disabled');
  assert.equal(check(snap, 'permissions').reasonCode, 'permission_mode_manual_read_only');
  assert.equal(snap.unattendedAllowed, false);

  snap = evaluateExecutionReadiness(baseInput({ observations: permWith({ mode: 'full_admin', activeGrants: [] }) }));
  assert.equal(statusOf(snap, 'permissions'), 'Blocked');
  assert.equal(check(snap, 'permissions').reasonCode, 'full_admin_grant_missing');
  assert.equal(snap.supervisedReady, false);

  snap = evaluateExecutionReadiness(baseInput({ observations: permWith({
    mode: 'full_admin',
    activeGrants: [{ id: 'grant-1', mode: 'full_admin', status: 'active', expiresAt: iso(T0 + HOUR) }],
  }) }));
  assert.equal(statusOf(snap, 'permissions'), 'Enabled');
  assert.deepEqual(check(snap, 'permissions').evidence.activeGrantIds, ['grant-1']);

  snap = evaluateExecutionReadiness(baseInput({ observations: permWith({
    mode: 'full_admin',
    activeGrants: [{ id: 'grant-old', mode: 'full_admin', status: 'active', expiresAt: iso(T0 - 1) }],
  }) }));
  assert.equal(statusOf(snap, 'permissions'), 'Blocked');
  assert.equal(check(snap, 'permissions').reasonCode, 'full_admin_grant_inactive');

  snap = evaluateExecutionReadiness(baseInput({ observations: permWith({
    mode: 'full_admin',
    activeGrants: [{ id: 'grant-revoked', mode: 'full_admin', status: 'revoked', revokedAt: iso(T0 - 10) }],
  }) }));
  assert.equal(statusOf(snap, 'permissions'), 'Blocked');

  snap = evaluateExecutionReadiness(baseInput({ observations: permWith({ mode: 'unknown-mode' }) }));
  assert.equal(statusOf(snap, 'permissions'), 'Unknown');
  assert.equal(check(snap, 'permissions').reasonCode, 'permission_mode_unknown');

  snap = evaluateExecutionReadiness(baseInput({ observations: permWith({ mode: 'full_admin', activeGrants: undefined }) }));
  assert.equal(statusOf(snap, 'permissions'), 'Unknown');
  assert.equal(check(snap, 'permissions').reasonCode, 'permission_grants_unobserved');
});

test('recheck on resume/work: fresh evidence flips readiness, changed checks are reported, stale evidence is invalidated', () => {
  const lowDisk = baseObservations({
    host: { ...baseObservations().host, diskFreeBytes: 0.04 * 500 * GIB },
  });
  const first = evaluateExecutionReadiness(baseInput({ observations: lowDisk }));
  assert.equal(statusOf(first, 'hostPressure'), 'Blocked');
  assert.equal(first.unattendedAllowed, false);
  assert.equal(first.supervisedReady, false);

  // Recheck 1s later with a fixed host observation only; everything else stays.
  const fixedHost = { ...baseObservations().host, observedAt: T0 + 1000 };
  const second = recheckExecutionReadiness(first, { now: T0 + 1000, observations: { host: fixedHost } });
  assert.equal(statusOf(second, 'hostPressure'), 'Enabled');
  assert.equal(second.unattendedAllowed, true);
  assert.equal(second.supervisedReady, true);
  assert.equal(second.recheck.previousEvaluatedAt, iso(T0));
  assert.equal(second.recheck.checkedAt, iso(T0 + 1000));
  assert.equal(second.recheck.becameUnattendedAllowed, true);
  assert.equal(second.recheck.becameSupervisedReady, true);
  assert.equal(second.recheck.lostUnattendedAllowed, false);
  assert.deepEqual(second.recheck.changed.map((change) => [change.id, change.from, change.to]),
    [['hostPressure', 'Blocked', 'Enabled']]);
  assert.equal(second.recheck.invalidated.length, 0);
  assert.equal(second.recheck.unchanged, second.checks.length - 1);

  // A same-time recheck with no patch reports no change.
  const same = recheckExecutionReadiness(second, { now: T0 + 1000 });
  assert.deepEqual(same.recheck.changed, []);
  assert.equal(same.unattendedAllowed, true);

  // Advancing the clock past the TTL without refreshing invalidates everything.
  const stale = recheckExecutionReadiness(second, { now: T0 + 6 * MIN });
  assert.equal(stale.unattendedAllowed, false);
  assert.equal(stale.recheck.lostUnattendedAllowed, true);
  assert.equal(stale.recheck.lostSupervisedReady, false, 'stale evidence is Unknown, not a hard Block');
  assert.ok(stale.recheck.invalidated.includes('hostPressure'));
  assert.ok(stale.recheck.invalidated.includes('backup'));
  assert.ok(stale.recheck.invalidated.includes('identity'));
  assert.ok(stale.recheck.invalidated.includes('leases'));
  assert.ok(stale.recheck.invalidated.includes('permissions'));
  assert.ok(stale.recheck.invalidated.includes('stopPath'));
  for (const id of READINESS_OBSERVATION_IDS) {
    assert.equal(statusOf(stale, id), 'Unknown', `${id} stale → Unknown`);
    assert.equal(check(stale, id).evidence.stale, true, `${id} stale evidence marked`);
  }
  for (const id of READINESS_FLAG_IDS) assert.equal(statusOf(stale, id), 'Unknown', `${id} stale config → Unknown`);

  // Wake after a 30-minute jump: refresh all observations AND the effective
  // config timestamp (values are preserved by the merge).
  const wakeAt = T0 + 30 * MIN;
  const refreshed = {};
  const latest = baseObservations();
  for (const key of OBSERVATION_KEYS) refreshed[key] = { ...latest[key], observedAt: wakeAt };
  // lease expiry was relative to T0; keep it alive across the simulated sleep.
  refreshed.leases.active = [{ id: 'lease-prompt-1', expiresAt: iso(wakeAt + HOUR) }];
  const woke = recheckExecutionReadiness(stale, {
    now: wakeAt,
    observations: refreshed,
    effectiveConfig: { observedAt: wakeAt },
  });
  assert.equal(woke.unattendedAllowed, true);
  assert.equal(woke.recheck.becameUnattendedAllowed, true);
  assert.equal(statusOf(woke, 'SHALL_V7_BUDGET_ENFORCEMENT'), 'Enabled', 'config values survived the timestamp merge');
  assert.equal(statusOf(woke, 'SHALL_V7_EGRESS_ENFORCEMENT'), 'Disabled');
  assert.equal(woke.activeLeases.length, 1);
});

test('staleness invalidates evidence: needsRecheck gates resume/work; future-dated and untimed observations are Unknown', () => {
  const ready = evaluateExecutionReadiness(baseInput());
  assert.equal(ready.evidenceValidUntilMs, T0 + 5 * MIN);
  assert.equal(ready.evidenceValidUntil, iso(T0 + 5 * MIN));
  assert.equal(executionReadinessNeedsRecheck(ready, T0), false);
  assert.equal(executionReadinessNeedsRecheck(ready, T0 + 5 * MIN - 1), false);
  assert.equal(executionReadinessNeedsRecheck(ready, T0 + 5 * MIN), true);
  assert.equal(executionReadinessNeedsRecheck(ready, T0 - 1), true, 'clock moved backwards → revalidate');

  // A snapshot that is not allowed because a required check is Unknown always
  // asks for a recheck, even inside its validity window.
  const bare = evaluateExecutionReadiness({ now: T0, effectiveConfig: effectiveConfig() });
  assert.equal(bare.unattendedAllowed, false);
  assert.equal(executionReadinessNeedsRecheck(bare, T0), true);

  // Evaluating at a later now WITHOUT refreshing evidence is invalidated.
  const late = evaluateExecutionReadiness(baseInput({ now: T0 + 6 * MIN }));
  assert.equal(late.unattendedAllowed, false);
  for (const id of READINESS_OBSERVATION_IDS) {
    assert.equal(statusOf(late, id), 'Unknown', `${id} late`);
    assert.equal(check(late, id).reasonCode, `${id === 'hostPressure' ? 'host' : id}_observation_stale`);
    assert.equal(check(late, id).evidence.stale, true);
  }
  for (const id of READINESS_FLAG_IDS) {
    assert.equal(statusOf(late, id), 'Unknown', `${id} stale effective config`);
    assert.equal(check(late, id).reasonCode, 'flag_observation_stale');
  }

  // Future-dated observations are rejected rather than trusted.
  const futureHost = evaluateExecutionReadiness(baseInput({
    observations: baseObservations({ host: { ...baseObservations().host, observedAt: T0 + 5 * MIN } }),
  }));
  assert.equal(statusOf(futureHost, 'hostPressure'), 'Unknown');
  assert.equal(check(futureHost, 'hostPressure').reasonCode, 'host_observation_in_future');

  // Missing observedAt on an observation is Unknown, not a silent fresh read.
  const untimed = baseObservations();
  delete untimed.identity.observedAt;
  const untimedSnap = evaluateExecutionReadiness(baseInput({ observations: untimed }));
  assert.equal(statusOf(untimedSnap, 'identity'), 'Unknown');
  assert.equal(check(untimedSnap, 'identity').reasonCode, 'identity_observation_time_missing');

  // Simulated wake: a still-valid pre-sleep snapshot flips to needs-recheck.
  const wakeAt = T0 + 20 * MIN;
  assert.equal(executionReadinessNeedsRecheck(ready, wakeAt), true);
  const afterWake = evaluateExecutionReadiness(baseInput({ now: wakeAt }));
  assert.equal(afterWake.unattendedAllowed, false, 'pre-sleep evidence is not reused after wake');
});

test('remedies are singular and factual; no check is fabricated Enabled; combined findings keep one remedy', () => {
  const base = evaluateExecutionReadiness(baseInput());
  for (const entry of base.checks) {
    if (entry.status === 'Enabled') assert.equal(entry.remedy, null);
  }

  // No evidence at all: every check Unknown, never Enabled, each has one remedy.
  const empty = evaluateExecutionReadiness({ now: T0 });
  assert.equal(empty.unattendedAllowed, false);
  assert.equal(empty.supervisedReady, true);
  for (const entry of empty.checks) {
    assert.equal(entry.status, 'Unknown', entry.id);
    assert.equal(entry.effectiveValue, null, entry.id);
    assert.equal(Array.isArray(entry.remedy), false, entry.id);
    assert.ok(entry.remedy && entry.remedy.action.length > 0, entry.id);
    assert.ok(entry.evidence.summary.length > 0, entry.id);
    assert.equal(entry.evidence.observedValue ?? null, null, entry.id);
  }

  // A check with several simultaneous problems exposes ONE primary remedy and
  // keeps all findings in evidence.
  const brokenBackup = evaluateExecutionReadiness(baseInput({
    observations: baseObservations({
      backup: { ...baseObservations().backup, lastBackupAt: null, lastVerifiedRestoreAt: null },
    }),
  }));
  const backup = check(brokenBackup, 'backup');
  assert.equal(backup.status, 'Degraded');
  assert.equal(backup.remedy.code, 'backup_missing');
  assert.equal(Array.isArray(backup.remedy), false);
  assert.ok(backup.evidence.findings.length >= 2);
  assert.ok(backup.evidence.findings.some((entry) => entry.code === 'restore_never_verified'));

  const multiHost = evaluateExecutionReadiness(baseInput({
    observations: baseObservations({
      host: { ...baseObservations().host, thermal: 'fair', memoryFreePercent: 15, diskFreeBytes: 0.07 * 500 * GIB },
    }),
  }));
  assert.equal(Array.isArray(check(multiHost, 'hostPressure').remedy), false);
  assert.ok(check(multiHost, 'hostPressure').evidence.findings.length >= 3);

  // Evidence mirrors observed values; nothing is invented.
  const host = check(base, 'hostPressure');
  assert.equal(host.evidence.thermal, 'nominal');
  assert.equal(host.evidence.memoryFreePercent, 55);
  assert.equal(host.evidence.diskFreeBytes, 400 * GIB);
  assert.equal(host.evidence.maxConcurrency, 4);
  assert.equal(host.evidence.stale, false);
  assert.equal(host.evidence.observedAt, iso(T0));
});

test('pure adapters map existing hardware report and auth/status shapes without inventing facts', () => {
  const report = {
    evaluatedAt: iso(T0),
    factsComplete: true,
    failSafe: { active: false },
    host: {
      thermal: 'nominal',
      memory: { freePercent: 50, pressure: 'normal' },
      disk: { freeBytes: 100 * GIB, totalBytes: 500 * GIB, reserveBytes: 10 * GIB },
    },
    limits: { maxConcurrency: 3 },
    pressureLevel: 'nominal',
    missingRequiredMetrics: [],
  };
  const hostObs = hostObservationFromHardwareReport(report);
  assert.equal(hostObs.observedAt, iso(T0));
  assert.equal(hostObs.factsComplete, true);
  assert.equal(hostObs.failSafeActive, false);
  assert.equal(hostObs.thermal, 'nominal');
  assert.equal(hostObs.memoryFreePercent, 50);
  assert.equal(hostObs.diskFreeBytes, 100 * GIB);
  assert.equal(hostObs.maxConcurrency, 3);
  const mapped = evaluateExecutionReadiness(baseInput({ observations: { ...baseObservations(), host: hostObs } }));
  assert.equal(statusOf(mapped, 'hostPressure'), 'Enabled');

  // Incomplete report → missing fields stay null → Unknown, never Enabled.
  const incomplete = {
    evaluatedAt: iso(T0),
    factsComplete: false,
    failSafe: { active: true },
    host: { thermal: null, memory: { freePercent: null }, disk: { freeBytes: null, totalBytes: null } },
    missingRequiredMetrics: ['memory', 'thermal', 'disk'],
  };
  const incompleteObs = hostObservationFromHardwareReport(incomplete);
  const incompleteSnap = evaluateExecutionReadiness(baseInput({ observations: { ...baseObservations(), host: incompleteObs } }));
  assert.equal(statusOf(incompleteSnap, 'hostPressure'), 'Unknown');
  assert.equal(check(incompleteSnap, 'hostPressure').reasonCode, 'host_telemetry_incomplete');
  assert.equal(hostObservationFromHardwareReport(null), null);
  assert.equal(hostObservationFromHardwareReport({ ...report, evaluatedAt: null }), null, 'no invented timestamp');

  // Auth status adapter: configured + signedIn + !locked ⇒ authenticated true.
  const auth = identityObservationFromAuthStatus(
    { configured: true, signedIn: true },
    { observedAt: iso(T0), ownerBound: true, sessionValid: true },
  );
  assert.equal(auth.authenticated, true);
  assert.equal(auth.configured, true);
  const lockedAuth = identityObservationFromAuthStatus(
    { configured: true, signedIn: true, locked: true },
    { observedAt: iso(T0) },
  );
  assert.equal(lockedAuth.authenticated, false);
  assert.equal(lockedAuth.locked, true);
  const unconfigured = identityObservationFromAuthStatus(
    { configured: false, signedIn: false },
    { observedAt: iso(T0) },
  );
  assert.equal(unconfigured.authenticated, false);
  const authSnap = evaluateExecutionReadiness(baseInput({
    observations: { ...baseObservations(), identity: lockedAuth },
  }));
  assert.equal(statusOf(authSnap, 'identity'), 'Blocked');
  assert.equal(check(authSnap, 'identity').reasonCode, 'identity_locked');
  assert.equal(identityObservationFromAuthStatus({ configured: true, signedIn: true }, {}), null);
});

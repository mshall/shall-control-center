import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  evaluateTravelMode,
  createTravelModePlan,
  serializeTravelModeReport,
  parseTravelModeReport,
  assertTravelModeReport,
  TravelModeError,
  TRAVEL_CHECK_STATUS,
  TRAVEL_MODE_CHECKS,
  TRAVEL_MODE_CHECK_KEYS,
  TRAVEL_MODE_THRESHOLDS,
  TRAVEL_MODE_LIMITATIONS,
  TRAVEL_MODE_LIMITS,
  TRAVEL_MODE_REPORT_FORMAT,
  TRAVEL_MODE_REPORT_VERSION,
  TRAVEL_MODE_PLAN_FORMAT,
} from '../src/travelMode.js';

const NOW = '2026-12-21T18:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const minutesAgo = (minutes) => new Date(NOW_MS - minutes * 60_000).toISOString();
const minutesFromNow = (minutes) => new Date(NOW_MS + minutes * 60_000).toISOString();

function readySnapshot() {
  return {
    capturedAt: NOW,
    power: { onAc: true, lowPowerMode: false },
    battery: { percent: 80, charging: false, present: true },
    expectedSleepLidBehavior: {
      keepAwakeActive: true,
      keepAwakeExpiresAt: minutesFromNow(60),
      lidClosed: false,
      lidCloseSleeps: true,
      expectedSleepAt: null,
    },
    network: { connected: true, interface: 'wifi', externallyReachable: true },
    secureUrl: { url: 'https://host.example.ts.net', certificateValid: true },
    currentDeviceEnrollment: { deviceId: 'd_phone_fixture', enrolled: true, revoked: false },
    hostRuntime: { running: true, hostId: 'host_fixture', authority: 'desktop-host', lastHeartbeatAt: NOW },
    workerHealth: { total: 2, healthy: 2 },
    queueDurability: { durable: true, writable: true, pending: 3 },
    diskSpace: { freeBytes: 40 * 1024 ** 3, totalBytes: 500 * 1024 ** 3 },
    recoverySettings: { crashRecovery: true, restorePriorBehavior: true, launchAtLogin: false },
    lastBackup: { completedAt: minutesAgo(120), verified: true, offDevice: true },
    providerAvailability: {
      checkedAt: NOW,
      providers: [
        { id: 'local-fixture', available: true },
        { id: 'provider-fixture', available: true },
      ],
    },
    lastExternalNetworkTest: {
      testedAt: minutesAgo(5),
      result: 'passed',
      scope: 'external',
      target: 'https://host.example.ts.net',
    },
  };
}

const check = (report, key) => report.checklist.find((item) => item.key === key);
const clone = (value) => structuredClone(value);

/** Every key of the ready snapshot, with a mutation that breaks that one check. */
const BREAKERS = {
  power: (s) => { s.power.onAc = false; },
  battery: (s) => { s.battery.percent = 10; },
  expectedSleepLidBehavior: (s) => { s.expectedSleepLidBehavior.keepAwakeActive = false; },
  network: (s) => { s.network.connected = false; },
  secureUrl: (s) => { s.secureUrl.url = 'http://host.example.ts.net'; },
  currentDeviceEnrollment: (s) => { s.currentDeviceEnrollment.enrolled = false; },
  hostRuntime: (s) => { s.hostRuntime.running = false; },
  workerHealth: (s) => { s.workerHealth.healthy = 1; },
  queueDurability: (s) => { s.queueDurability.durable = false; },
  diskSpace: (s) => { s.diskSpace.freeBytes = 1024; },
  recoverySettings: (s) => { s.recoverySettings.crashRecovery = false; },
  lastBackup: (s) => { s.lastBackup.verified = false; },
  providerAvailability: (s) => { s.providerAvailability.providers = [{ id: 'local-fixture', available: false }]; },
  lastExternalNetworkTest: (s) => { s.lastExternalNetworkTest.result = 'failed'; },
};

test('empty snapshot: every check is Untested with remediation, never Ready', () => {
  const report = evaluateTravelMode({}, { now: NOW });

  assert.equal(report.format, TRAVEL_MODE_REPORT_FORMAT);
  assert.equal(report.version, TRAVEL_MODE_REPORT_VERSION);
  assert.equal(report.generatedAt, NOW);
  assert.equal(report.checklist.length, 14);
  assert.deepEqual(report.checklist.map((item) => item.key), [...TRAVEL_MODE_CHECK_KEYS]);
  assert.deepEqual(report.checklist.map((item) => item.key), TRAVEL_MODE_CHECKS.map((item) => item.key));
  assert.equal(report.overall.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(report.overall.ready, false);
  assert.deepEqual(report.overall.counts, { ready: 0, needsAttention: 0, untested: 14, total: 14 });
  assert.deepEqual(report.overall.blockers, []);
  assert.equal(report.overall.untestedChecks.length, 14);
  assert.match(report.overall.summary, /untested/i);
  assert.match(report.overall.summary, /not Ready/i);
  for (const item of report.checklist) {
    assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED, item.key);
    assert.equal(typeof item.title, 'string');
    assert.ok(item.title.length > 0, item.key);
    assert.equal(typeof item.code, 'string');
    assert.ok(item.code.length > 0, item.key);
    assert.equal(typeof item.summary, 'string');
    assert.ok(item.summary.length > 0, item.key);
    assert.equal(typeof item.remediation, 'string', `${item.key} must tell the owner what to do`);
    assert.ok(item.remediation.length > 0, item.key);
    assert.equal(item.observedAt, null, item.key);
    assert.deepEqual(item.evidence, {}, item.key);
  }
  // No input at all behaves the same way — safe defaults, no exception.
  const bare = evaluateTravelMode(undefined, { now: NOW });
  assert.equal(bare.overall.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.deepEqual(bare, report);
});

test('ready path: a fully observed, current snapshot makes all 14 checks Ready', () => {
  const report = evaluateTravelMode(readySnapshot(), { now: NOW });

  assert.equal(report.overall.status, TRAVEL_CHECK_STATUS.READY);
  assert.equal(report.overall.ready, true);
  assert.deepEqual(report.overall.counts, { ready: 14, needsAttention: 0, untested: 0, total: 14 });
  assert.deepEqual(report.overall.blockers, []);
  assert.deepEqual(report.overall.untestedChecks, []);
  assert.match(report.overall.summary, /All 14 Travel Mode checks are Ready/);
  for (const item of report.checklist) {
    assert.equal(item.status, TRAVEL_CHECK_STATUS.READY, `${item.key}: ${item.summary}`);
    assert.equal(item.remediation, null, item.key);
    assert.ok(item.summary.length > 0, item.key);
    assert.notEqual(item.observedAt, null, item.key);
  }
  assert.equal(check(report, 'power').code, 'ready');
  assert.match(check(report, 'battery').summary, /80%/);
  assert.match(check(report, 'secureUrl').summary, /HTTPS/);
  assert.equal(check(report, 'lastExternalNetworkTest').evidence.scope, 'external');
  assert.equal(report.authority.execution, 'desktop-host');
  assert.equal(report.policy.desktopHostIsExecutionAuthority, true);
  assert.equal(report.policy.localhostTestsNeverProveExternalConnectivity, true);
});

test('each of the 14 checks is required: breaking one turns Ready into Needs attention', () => {
  assert.deepEqual(Object.keys(BREAKERS), [...TRAVEL_MODE_CHECK_KEYS]);

  for (const [key, breakIt] of Object.entries(BREAKERS)) {
    const snapshot = readySnapshot();
    breakIt(snapshot);
    const report = evaluateTravelMode(snapshot, { now: NOW });

    assert.equal(report.overall.ready, false, key);
    assert.equal(report.overall.status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION, key);
    assert.deepEqual(report.overall.blockers, [key], key);
    assert.deepEqual(report.overall.counts, { ready: 13, needsAttention: 1, untested: 0, total: 14 }, key);
    const item = check(report, key);
    assert.equal(item.status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION, key);
    assert.equal(typeof item.remediation, 'string', key);
    assert.ok(item.remediation.length > 0, key);
  }
});

test('localhost-only evidence never makes external connectivity Ready', () => {
  // 1) A passing test explicitly scoped to loopback.
  let snapshot = readySnapshot();
  snapshot.lastExternalNetworkTest = { testedAt: minutesAgo(2), result: 'passed', scope: 'loopback' };
  let report = evaluateTravelMode(snapshot, { now: NOW });
  let item = check(report, 'lastExternalNetworkTest');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(item.code, 'not-external');
  assert.match(item.remediation, /external/i);
  assert.equal(report.overall.ready, false);
  assert.equal(report.overall.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.deepEqual(report.overall.untestedChecks, ['lastExternalNetworkTest']);

  // 2) Labelled "external" but actually targeting loopback — defense in depth.
  for (const target of ['http://127.0.0.1:4321/health', 'https://localhost:4443', 'http://[::1]:3000']) {
    snapshot = readySnapshot();
    snapshot.lastExternalNetworkTest = { testedAt: minutesAgo(2), result: 'passed', scope: 'external', target };
    report = evaluateTravelMode(snapshot, { now: NOW });
    item = check(report, 'lastExternalNetworkTest');
    assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED, target);
    assert.equal(item.code, 'loopback-target', target);
    assert.equal(report.overall.ready, false, target);
  }

  // 3) A LAN-only test is still not proof of external reachability.
  snapshot = readySnapshot();
  snapshot.lastExternalNetworkTest = { testedAt: minutesAgo(2), result: 'passed', scope: 'lan' };
  assert.equal(check(evaluateTravelMode(snapshot, { now: NOW }), 'lastExternalNetworkTest').status, TRAVEL_CHECK_STATUS.UNTESTED);

  // 4) A host reachable only over loopback is never a Ready network.
  snapshot = readySnapshot();
  snapshot.network = { connected: true, interface: 'loopback', externallyReachable: true };
  report = evaluateTravelMode(snapshot, { now: NOW });
  item = check(report, 'network');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(item.code, 'loopback-only');
  assert.equal(report.overall.ready, false);

  // 5) A loopback "secure" URL is called out as unusable from a phone.
  for (const url of ['https://localhost:4443', 'https://127.0.0.1:4443', 'https://[::1]:4443']) {
    snapshot = readySnapshot();
    snapshot.secureUrl = { url };
    report = evaluateTravelMode(snapshot, { now: NOW });
    item = check(report, 'secureUrl');
    assert.equal(item.status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION, url);
    assert.equal(item.code, 'loopback-url', url);
    assert.equal(report.overall.ready, false, url);
  }

  // Policy is stated on every report, including the Ready one.
  assert.equal(evaluateTravelMode(readySnapshot(), { now: NOW }).policy.localhostTestsNeverProveExternalConnectivity, true);
});

test('expired or stale tests do not count as Ready evidence', () => {
  // External-network test older than the 24h TTL.
  let snapshot = readySnapshot();
  snapshot.lastExternalNetworkTest = { testedAt: minutesAgo(25 * 60), result: 'passed', scope: 'external' };
  let report = evaluateTravelMode(snapshot, { now: NOW });
  let item = check(report, 'lastExternalNetworkTest');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(item.code, 'expired');
  assert.match(item.remediation, /Re-run/i);
  assert.equal(report.overall.ready, false);

  // Explicit expiry wins even when the test itself is recent.
  snapshot = readySnapshot();
  snapshot.lastExternalNetworkTest = {
    testedAt: minutesAgo(5), result: 'passed', scope: 'external', expiresAt: minutesAgo(1),
  };
  item = check(evaluateTravelMode(snapshot, { now: NOW }), 'lastExternalNetworkTest');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(item.code, 'expired');

  // A still-valid explicit expiry passes.
  snapshot.lastExternalNetworkTest.expiresAt = minutesFromNow(30);
  assert.equal(check(evaluateTravelMode(snapshot, { now: NOW }), 'lastExternalNetworkTest').status, TRAVEL_CHECK_STATUS.READY);

  // Caller can tighten the TTL per evaluation.
  snapshot = readySnapshot();
  snapshot.lastExternalNetworkTest = { testedAt: minutesAgo(2), result: 'passed', scope: 'external' };
  report = evaluateTravelMode(snapshot, { now: NOW, thresholds: { maxAgeMs: { lastExternalNetworkTest: 60_000 } } });
  assert.equal(check(report, 'lastExternalNetworkTest').status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(check(report, 'lastExternalNetworkTest').code, 'expired');

  // Old backup, expired backup, future timestamps.
  snapshot = readySnapshot();
  snapshot.lastBackup = { completedAt: minutesAgo(8 * 24 * 60), verified: true, offDevice: true };
  item = check(evaluateTravelMode(snapshot, { now: NOW }), 'lastBackup');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(item.code, 'stale');
  assert.match(item.remediation, /fresh backup/i);

  snapshot = readySnapshot();
  snapshot.lastBackup.expiresAt = minutesAgo(1);
  assert.equal(check(evaluateTravelMode(snapshot, { now: NOW }), 'lastBackup').code, 'expired');

  snapshot = readySnapshot();
  snapshot.lastExternalNetworkTest = { testedAt: minutesFromNow(30), result: 'passed', scope: 'external' };
  item = check(evaluateTravelMode(snapshot, { now: NOW }), 'lastExternalNetworkTest');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(item.code, 'future-timestamp');

  // A stale snapshot capture invalidates every fact that relied on it.
  snapshot = readySnapshot();
  snapshot.capturedAt = minutesAgo(24 * 60);
  report = evaluateTravelMode(snapshot, { now: NOW });
  assert.equal(report.overall.ready, false);
  assert.equal(check(report, 'power').status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(check(report, 'power').code, 'stale');
  assert.equal(check(report, 'workerHealth').status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(check(report, 'workerHealth').code, 'stale');
  // Checks that carry their own current timestamps do not rely on capturedAt.
  assert.equal(check(report, 'hostRuntime').status, TRAVEL_CHECK_STATUS.READY);
  assert.equal(check(report, 'lastBackup').status, TRAVEL_CHECK_STATUS.READY);
  assert.equal(check(report, 'lastExternalNetworkTest').status, TRAVEL_CHECK_STATUS.READY);
});

test('remediation is actionable for every non-Ready check and null for Ready', () => {
  const snapshot = readySnapshot();
  // Build a snapshot with several different Needs attention reasons.
  snapshot.power.onAc = false;
  snapshot.workerHealth = { total: 3, healthy: 1 };
  snapshot.lastBackup.verified = false;
  snapshot.providerAvailability.providers = [{ id: 'local-fixture', available: false }];
  const report = evaluateTravelMode(snapshot, { now: NOW });

  for (const item of report.checklist) {
    if (item.status === TRAVEL_CHECK_STATUS.READY) assert.equal(item.remediation, null, item.key);
    else {
      assert.equal(typeof item.remediation, 'string', item.key);
      assert.ok(item.remediation.length >= 20, `${item.key} remediation should be actionable`);
    }
  }
  assert.match(check(report, 'power').remediation, /AC/);
  assert.match(check(report, 'workerHealth').remediation, /workers/i);
  assert.match(check(report, 'lastBackup').remediation, /backup/i);
  assert.match(check(report, 'providerAvailability').remediation, /provider/i);
  assert.match(report.overall.summary, /need attention/i);
  assert.deepEqual(report.overall.blockers, ['power', 'workerHealth', 'lastBackup', 'providerAvailability']);
  assert.equal(report.overall.counts.needsAttention, 4);
  assert.equal(report.overall.counts.untested, 0);

  // Mixed needs-attention + untested: Needs attention still wins overall.
  delete snapshot.hostRuntime;
  const mixed = evaluateTravelMode(snapshot, { now: NOW });
  assert.equal(mixed.overall.status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION);
  assert.ok(mixed.overall.untestedChecks.includes('hostRuntime'));
  assert.match(mixed.overall.summary, /untested/);

  // Missing facts alone stay Untested, never Needs attention.
  const onlyMissing = evaluateTravelMode({}, { now: NOW });
  assert.equal(onlyMissing.overall.counts.needsAttention, 0);
  assert.equal(onlyMissing.overall.untestedChecks.length, 14);
});

test('safe defaults: plan is off, keep-awake needs AC and a time limit, launch at login is opt-in', () => {
  const off = createTravelModePlan({ now: NOW });
  assert.equal(off.format, TRAVEL_MODE_PLAN_FORMAT);
  assert.equal(off.requested, false);
  assert.equal(off.active, false);
  assert.equal(off.keepAwake.enabled, false);
  assert.equal(off.keepAwake.requested, false);
  assert.equal(off.keepAwake.reason, 'not-requested');
  assert.equal(off.keepAwake.startedAt, null);
  assert.equal(off.keepAwake.expiresAt, null);
  assert.equal(off.keepAwake.onAcOnly, true);
  assert.equal(off.launchAtLogin.enabled, false);
  assert.equal(off.launchAtLogin.optional, true);
  assert.equal(off.launchAtLogin.requiresExplicitOptIn, true);
  assert.equal(off.crashRecovery.enabled, true);
  assert.equal(off.crashRecovery.restoreAfterRestart, true);
  assert.equal(off.restorePriorBehavior.enabled, true);
  assert.equal(off.authority.execution, 'desktop-host');

  // Requested but on battery / unknown power: keep-awake stays OFF.
  const onBattery = createTravelModePlan({ now: NOW, enabled: true, launchAtLogin: true, power: { onAc: false } });
  assert.equal(onBattery.requested, true);
  assert.equal(onBattery.active, false);
  assert.equal(onBattery.keepAwake.enabled, false);
  assert.equal(onBattery.keepAwake.reason, 'ac-power-required');
  assert.equal(onBattery.keepAwake.expiresAt, null);
  assert.equal(onBattery.launchAtLogin.enabled, false);

  const unknownPower = createTravelModePlan({ now: NOW, enabled: true });
  assert.equal(unknownPower.active, false);
  assert.equal(unknownPower.keepAwake.reason, 'ac-power-unknown');
  assert.equal(unknownPower.launchAtLogin.enabled, false);

  // Requested on AC: active for the default 60 minutes, launch at login still off.
  const active = createTravelModePlan({ now: NOW, enabled: true, power: { onAc: true } });
  assert.equal(active.active, true);
  assert.equal(active.keepAwake.enabled, true);
  assert.equal(active.keepAwake.reason, null);
  assert.equal(active.keepAwake.durationMinutes, 60);
  assert.equal(active.keepAwake.maxDurationMinutes, TRAVEL_MODE_LIMITS.maxKeepAwakeMinutes);
  assert.equal(active.keepAwake.startedAt, NOW);
  assert.equal(active.keepAwake.expiresAt, minutesFromNow(60));
  assert.equal(active.launchAtLogin.enabled, false);

  const withLogin = createTravelModePlan({ now: NOW, enabled: true, launchAtLogin: true, power: { onAc: true } });
  assert.equal(withLogin.launchAtLogin.enabled, true);
  assert.equal(active.launchAtLogin.optional, true);

  // Time limit is enforced; the caller cannot enable an unbounded or zero window.
  assert.equal(createTravelModePlan({ now: NOW, enabled: true, power: { onAc: true }, keepAwakeMinutes: 1 }).keepAwake.expiresAt, minutesFromNow(1));
  assert.equal(createTravelModePlan({ now: NOW, enabled: true, power: { onAc: true }, keepAwakeMinutes: 240 }).keepAwake.expiresAt, minutesFromNow(240));
  for (const bad of [0, -5, 241, 1.5, '60', null, NaN]) {
    assert.throws(
      () => createTravelModePlan({ now: NOW, enabled: true, power: { onAc: true }, keepAwakeMinutes: bad }),
      (error) => error instanceof TravelModeError && error.code === 'travel/invalid-input',
      `keepAwakeMinutes ${String(bad)} should be rejected`,
    );
  }
  assert.throws(() => createTravelModePlan({ now: NOW, enabled: 'yes' }), /enabled must be a boolean/);
  assert.throws(() => createTravelModePlan({ now: 'not-a-time' }), /now must be/);

  // The report carries a disabled-by-default plan; enabling it follows snapshot power.
  const disabledPlanReport = evaluateTravelMode(readySnapshot(), { now: NOW });
  assert.equal(disabledPlanReport.plan.requested, false);
  assert.equal(disabledPlanReport.plan.active, false);
  const enabledPlanReport = evaluateTravelMode(readySnapshot(), { now: NOW, plan: { enabled: true, keepAwakeMinutes: 30 } });
  assert.equal(enabledPlanReport.plan.active, true);
  assert.equal(enabledPlanReport.plan.keepAwake.expiresAt, minutesFromNow(30));
  assert.equal(enabledPlanReport.plan.keepAwake.onAcOnly, true);
});

test('plan documents crash recovery, restore prior behavior, authority and hard limitations', () => {
  const plan = createTravelModePlan({
    now: NOW, enabled: true, power: { onAc: true }, launchAtLogin: true, keepAwakeMinutes: 90,
  });
  assert.equal(plan.crashRecovery.enabled, true);
  assert.equal(plan.crashRecovery.restoreAfterRestart, true);
  assert.equal(plan.restorePriorBehavior.enabled, true);
  assert.deepEqual(plan.restorePriorBehavior.restores, ['keepAwake', 'launchAtLogin']);
  for (const trigger of ['manual-stop', 'expiry', 'ac-power-loss', 'error', 'crash-recovery']) {
    assert.ok(plan.keepAwake.restoreOn.includes(trigger), trigger);
    assert.ok(plan.restorePriorBehavior.triggeredBy.includes(trigger), trigger);
  }
  assert.equal(plan.authority.execution, 'desktop-host');
  assert.match(plan.authority.note, /execution authority/i);
  assert.match(plan.keepAwake.note, /only while on AC/i);
  assert.match(plan.limitationsSummary, /lid/i);
  assert.match(plan.limitationsSummary, /restart/i);

  const keys = plan.limitations.map((item) => item.key);
  for (const required of ['locked-screen', 'closed-lid', 'restart']) assert.ok(keys.includes(required), required);
  const text = plan.limitations.map((item) => `${item.title} ${item.detail}`).join(' ');
  assert.match(text, /lock/i);
  assert.match(text, /lid/i);
  assert.match(text, /restart/i);
  assert.match(text, /desktop host/i);
  assert.equal(plan.limitations.length, TRAVEL_MODE_LIMITATIONS.length);

  // Recovery settings can be turned off only explicitly, and then the check objects.
  const disabledRecovery = createTravelModePlan({ now: NOW, enabled: true, power: { onAc: true }, crashRecovery: false, restorePriorBehavior: false });
  assert.equal(disabledRecovery.crashRecovery.enabled, false);
  assert.equal(disabledRecovery.restorePriorBehavior.enabled, false);

  const snapshot = readySnapshot();
  snapshot.recoverySettings = { crashRecovery: false, restorePriorBehavior: false };
  const report = evaluateTravelMode(snapshot, { now: NOW });
  assert.equal(check(report, 'recoverySettings').status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION);
  assert.equal(check(report, 'recoverySettings').code, 'crash-recovery-off');

  // Every report repeats the authority and limitation statements.
  const readyReport = evaluateTravelMode(readySnapshot(), { now: NOW });
  assert.equal(readyReport.authority.execution, 'desktop-host');
  assert.ok(readyReport.limitations.some((item) => item.key === 'locked-screen'));
  assert.ok(readyReport.limitations.some((item) => item.key === 'closed-lid'));
  assert.ok(readyReport.limitations.some((item) => item.key === 'restart'));
});

test('sleep/lid and keep-awake semantics are explicit and fail closed', () => {
  let snapshot = readySnapshot();
  snapshot.expectedSleepLidBehavior = { keepAwakeActive: true, lidClosed: true, lidCloseSleeps: true };
  let item = check(evaluateTravelMode(snapshot, { now: NOW }), 'expectedSleepLidBehavior');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION);
  assert.equal(item.code, 'lid-would-sleep');
  assert.match(item.remediation, /lid/i);

  snapshot = readySnapshot();
  snapshot.expectedSleepLidBehavior = { keepAwakeActive: true, lidClosed: true, lidCloseSleeps: false };
  item = check(evaluateTravelMode(snapshot, { now: NOW }), 'expectedSleepLidBehavior');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.READY);
  assert.match(item.summary, /lid/i);

  snapshot = readySnapshot();
  snapshot.expectedSleepLidBehavior = { keepAwakeActive: true, lidClosed: true };
  item = check(evaluateTravelMode(snapshot, { now: NOW }), 'expectedSleepLidBehavior');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(item.code, 'lid-behavior-unknown');

  snapshot = readySnapshot();
  snapshot.expectedSleepLidBehavior = { keepAwakeActive: true, keepAwakeExpiresAt: minutesAgo(1), lidClosed: false };
  item = check(evaluateTravelMode(snapshot, { now: NOW }), 'expectedSleepLidBehavior');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(item.code, 'keep-awake-expired');

  snapshot = readySnapshot();
  snapshot.expectedSleepLidBehavior = { keepAwakeActive: true, lidClosed: false, expectedSleepAt: minutesFromNow(10) };
  item = check(evaluateTravelMode(snapshot, { now: NOW }), 'expectedSleepLidBehavior');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION);
  assert.equal(item.code, 'sleep-scheduled');

  snapshot = readySnapshot();
  snapshot.expectedSleepLidBehavior = { keepAwakeActive: false, lidClosed: false };
  item = check(evaluateTravelMode(snapshot, { now: NOW }), 'expectedSleepLidBehavior');
  assert.equal(item.status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION);
  assert.equal(item.code, 'keep-awake-inactive');

  snapshot = readySnapshot();
  delete snapshot.expectedSleepLidBehavior.lidClosed;
  assert.equal(check(evaluateTravelMode(snapshot, { now: NOW }), 'expectedSleepLidBehavior').status, TRAVEL_CHECK_STATUS.UNTESTED);
});

test('report is JSON-serialisable, round-trips, and rejects tampered documents', () => {
  const report = evaluateTravelMode(readySnapshot(), { now: NOW });
  const serialized = serializeTravelModeReport(report);
  const parsed = parseTravelModeReport(serialized);
  assert.deepEqual(parsed, report);
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
  assert.equal(assertTravelModeReport(report), report);

  const untestedText = serializeTravelModeReport(evaluateTravelMode({}, { now: NOW }));
  assert.deepEqual(parseTravelModeReport(untestedText).overall.counts.untested, 14);

  const isInvalidReport = (error) => error instanceof TravelModeError && error.code === 'travel/invalid-report';

  // unknown status
  let tampered = clone(report);
  tampered.checklist[0].status = 'Done';
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);

  // Ready check with remediation
  tampered = clone(report);
  tampered.checklist[0].remediation = 'do something';
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);

  // non-Ready check without remediation
  tampered = clone(report);
  tampered.checklist[0].status = TRAVEL_CHECK_STATUS.UNTESTED;
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);

  // missing check
  tampered = clone(report);
  tampered.checklist.pop();
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);

  // reordered check
  tampered = clone(report);
  [tampered.checklist[0], tampered.checklist[1]] = [tampered.checklist[1], tampered.checklist[0]];
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);

  // inconsistent overall
  tampered = clone(report);
  tampered.overall.status = TRAVEL_CHECK_STATUS.UNTESTED;
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);
  tampered = clone(report);
  tampered.overall.counts.ready = 13;
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);

  // wrong version / format
  tampered = clone(report);
  tampered.version = 2;
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);
  tampered = clone(report);
  tampered.format = 'something-else';
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);

  // invalid JSON / non-string / invalid plan authority
  assert.throws(() => parseTravelModeReport('{not json'), isInvalidReport);
  assert.throws(() => parseTravelModeReport(report), isInvalidReport);
  tampered = clone(report);
  tampered.plan.authority.execution = 'phone';
  assert.throws(() => assertTravelModeReport(tampered), isInvalidReport);
});

test('crafted, malformed and out-of-range facts fail closed instead of Ready', () => {
  const expectStatus = (key, mutate, status, code) => {
    const snapshot = readySnapshot();
    mutate(snapshot);
    const report = evaluateTravelMode(snapshot, { now: NOW });
    const item = check(report, key);
    assert.equal(item.status, status, `${key} -> ${item.status} (${item.code})`);
    if (code) assert.equal(item.code, code);
    assert.ok(item.remediation.length > 0);
    assert.equal(report.overall.ready, false, key);
  };
  const expectUntested = (key, mutate, code) => expectStatus(key, mutate, TRAVEL_CHECK_STATUS.UNTESTED, code);
  const expectAttention = (key, mutate, code) => expectStatus(key, mutate, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION, code);

  expectUntested('power', (s) => { s.power = { onAc: 'yes' }; }, 'missing');
  expectUntested('battery', (s) => { s.battery = { percent: 140 }; }, 'invalid');
  expectUntested('workerHealth', (s) => { s.workerHealth = { total: 3, healthy: 5 }; }, 'invalid');
  expectUntested('diskSpace', (s) => { s.diskSpace = { freeBytes: 'lots' }; }, 'missing');
  expectUntested('providerAvailability', (s) => { s.providerAvailability = { providers: [{ id: '', available: true }] }; }, 'invalid');
  expectUntested('lastExternalNetworkTest', (s) => { s.lastExternalNetworkTest = { testedAt: 'yesterday-ish', result: 'passed', scope: 'external' }; }, 'invalid');
  expectUntested('lastExternalNetworkTest', (s) => { s.lastExternalNetworkTest = { testedAt: minutesAgo(1), result: 'passed', scope: 'external', expiresAt: 'soon' }; }, 'invalid');
  expectUntested('lastBackup', (s) => { s.lastBackup = { completedAt: minutesAgo(1), verified: true }; }, 'off-device-unknown');
  expectUntested('lastBackup', (s) => { s.lastBackup = { completedAt: minutesAgo(1), offDevice: true }; }, 'unverified');
  expectAttention('secureUrl', (s) => { s.secureUrl = { url: 'not a url' }; }, 'invalid-url');
  expectUntested('expectedSleepLidBehavior', (s) => { s.expectedSleepLidBehavior.observedAt = 'bad'; }, 'invalid-timestamp');
  expectUntested('power', (s) => { s.power.observedAt = minutesFromNow(60); }, 'future-timestamp');
  expectAttention('network', (s) => { s.network.externallyReachable = false; }, 'external-probe-failed');
  expectAttention('currentDeviceEnrollment', (s) => { s.currentDeviceEnrollment = { deviceId: 'd_x', enrolled: true, revoked: true }; }, 'revoked');
  expectAttention('hostRuntime', (s) => { s.hostRuntime.authority = 'remote-phone'; }, 'invalid-authority');
  expectUntested('currentDeviceEnrollment', (s) => { s.currentDeviceEnrollment = { enrolled: true }; }, 'missing');

  // Malformed evidence never throws: it degrades to Untested.
  let report = evaluateTravelMode({ battery: null, workerHealth: 'n/a', power: { onAc: 'yes' } }, { now: NOW });
  assert.equal(report.overall.status, TRAVEL_CHECK_STATUS.UNTESTED);
  assert.equal(report.checklist.filter((item) => item.status === TRAVEL_CHECK_STATUS.READY).length, 0);

  // Invalid arguments and thresholds are rejected loudly.
  const badInput = (error) => error instanceof TravelModeError && error.code === 'travel/invalid-input';
  assert.throws(() => evaluateTravelMode('not a snapshot'), badInput);
  assert.throws(() => evaluateTravelMode([], {}), badInput);
  assert.throws(() => evaluateTravelMode({}, []), badInput);
  assert.throws(() => evaluateTravelMode({}, { now: 'nope' }), badInput);
  assert.throws(() => evaluateTravelMode({}, { plan: 'on' }), badInput);
  assert.throws(() => evaluateTravelMode({}, { plan: { enabled: true, keepAwakeMinutes: 999 } }), badInput);

  const badThreshold = (error) => error instanceof TravelModeError && error.code === 'travel/invalid-thresholds';
  assert.throws(() => evaluateTravelMode({}, { thresholds: { nope: 1 } }), badThreshold);
  assert.throws(() => evaluateTravelMode({}, { thresholds: { minFreeDiskBytes: -1 } }), badThreshold);
  assert.throws(() => evaluateTravelMode({}, { thresholds: { minBatteryPercentOnAc: 101 } }), badThreshold);
  assert.throws(() => evaluateTravelMode({}, { thresholds: { maxAgeMs: { nope: 1 } } }), badThreshold);
  assert.throws(() => evaluateTravelMode({}, { thresholds: { maxAgeMs: { power: 0 } } }), badThreshold);

  // Valid threshold overrides change the boundary outcome.
  let snapshot = readySnapshot();
  snapshot.diskSpace.freeBytes = 6 * 1024 ** 3;
  snapshot.battery.percent = 30;
  assert.equal(evaluateTravelMode(snapshot, { now: NOW }).overall.status, TRAVEL_CHECK_STATUS.READY);
  report = evaluateTravelMode(snapshot, { now: NOW, thresholds: { minFreeDiskBytes: 10 * 1024 ** 3, minBatteryPercentOnAc: 50 } });
  assert.equal(check(report, 'diskSpace').status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION);
  assert.equal(check(report, 'battery').status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION);
  snapshot.battery.percent = 29;
  assert.equal(check(evaluateTravelMode(snapshot, { now: NOW }), 'battery').status, TRAVEL_CHECK_STATUS.NEEDS_ATTENTION);
});

test('evaluation is deterministic, clock-injectable, and never mutates its input', () => {
  const deepFreeze = (value) => {
    if (value && typeof value === 'object') {
      Object.freeze(value);
      for (const child of Object.values(value)) deepFreeze(child);
    }
    return value;
  };
  const snapshot = deepFreeze(readySnapshot());
  const options = deepFreeze({ now: NOW, plan: { enabled: true, keepAwakeMinutes: 45 } });
  const first = evaluateTravelMode(snapshot, options);
  const second = evaluateTravelMode(snapshot, options);
  assert.deepEqual(first, second);
  assert.equal(first.generatedAt, NOW);
  assert.equal(first.plan.keepAwake.expiresAt, minutesFromNow(45));

  // now accepts ISO text, epoch milliseconds and a Date.
  assert.deepEqual(evaluateTravelMode({}, { now: NOW_MS }), evaluateTravelMode({}, { now: new Date(NOW) }));
  assert.equal(evaluateTravelMode({}, { now: NOW_MS }).generatedAt, NOW);

  // Default thresholds are exported and frozen for UI display.
  assert.ok(Object.isFrozen(TRAVEL_MODE_THRESHOLDS));
  assert.ok(Object.isFrozen(TRAVEL_MODE_THRESHOLDS.maxAgeMs));
  assert.ok(Object.isFrozen(TRAVEL_MODE_LIMITATIONS));
  assert.equal(TRAVEL_MODE_LIMITS.defaultKeepAwakeMinutes, 60);
});

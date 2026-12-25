import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEVICE_CONNECTIVITY_SCHEMA,
  CONNECTIVITY_STATE_SCHEMA,
  DEVICE_JOURNAL_SCHEMA,
  DEVICE_INVENTORY_HEADER,
  CONNECTION_STATES,
  ERROR_CLASSES,
  ERROR_FAMILIES,
  RETRYABLE_ERROR_CLASSES,
  FAIL_CLOSED_ERROR_CLASSES,
  LIFECYCLE_CLASSIFICATIONS,
  DEFAULT_CONNECTIVITY_POLICY,
  DeviceConnectivityError,
  normalizePolicy,
  sanitizeDiagnostic,
  classifySshFailure,
  computeBackoffDelay,
  normalizeHostname,
  evaluateIdentity,
  parseInventory,
  inventorySection,
  parseBoottime,
  parsePmsetCustom,
  parsePmsetBattery,
  parseClamshellState,
  parseWifiPower,
  parseWifiStatus,
  parseUptime,
  normalizeInventory,
  createConnectivityState,
  applyProbeOutcome,
  planNextProbe,
  classifyLifecycleEvidence,
  createJournal,
  appendProbeRecord,
  checkpointJournal,
  resumeJournal,
  summarizeJournal,
} from '../src/deviceConnectivity.js';

const T0 = Date.parse('2026-12-25T18:00:00.000Z');
const WINDOW = { startAt: '2026-12-25T18:03:00.000Z', endAt: '2026-12-25T18:15:00.000Z' };
// Synthetic PEM headers are assembled from fragments so the source never
// contains a literal private-key header (keeps the repo secret scan green).
const pemBegin = ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' ');
const pemEnd = ['-----END OPENSSH', 'PRIVATE KEY-----'].join(' ');
const REGISTERED = Object.freeze({
  hostname: 'Mohameds-MBP',
  architecture: 'x86_64',
  modelIdentifier: 'MacBookPro16,1',
});

const fastPolicy = (overrides = {}) => normalizePolicy({
  probeTimeoutMs: 3000,
  connectTimeoutSec: 1,
  slowProbeMs: 1000,
  minProbeSpacingMs: 100,
  intervalMs: 200,
  backoffBaseMs: 100,
  backoffFactor: 2,
  backoffMaxMs: 1000,
  jitterRatio: 0,
  maxAttemptsPerCycle: 2,
  cycleCooldownMs: 1000,
  maxCycles: 2,
  maxProbes: 10,
  maxElapsedMs: 60000,
  ...overrides,
});

const success = (probeId, at, extra = {}) => ({
  probeId,
  at: new Date(at).toISOString(),
  result: 'success',
  errorClass: 'ok',
  durationMs: 50,
  timedOut: false,
  identityMatch: true,
  ...extra,
});

const failure = (probeId, at, errorClass = 'timeout', extra = {}) => ({
  probeId,
  at: new Date(at).toISOString(),
  result: 'failure',
  errorClass,
  durationMs: 500,
  timedOut: errorClass === 'timeout',
  identityMatch: null,
  ...extra,
});

const atIso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------------------
// A captured read-only lifecycle inventory for Device B (values as observed
// 2026-12-25 ~22:18 GST). Synthetic fixture text for parser tests.
// ---------------------------------------------------------------------------

const B_SECTIONS = {
  hostname: 'Mohameds-MBP',
  local_hostname: 'Mohameds-MacBook-Pro',
  arch: 'x86_64',
  model: 'MacBookPro16,1',
  os_version: '26.5.2',
  os_build: '25F84',
  boottime: '{ sec = 1795992350, usec = 77841 } Mon Nov 30 02:45:50 2026',
  uptime: '22:18  up 25 days, 19:33, 3 users, load averages: 3.74 4.05 3.49',
  pmset_custom: [
    'Battery Power:',
    ' lidwake              1',
    ' lowpowermode         1',
    ' standbydelayhigh     86400',
    ' proximitywake        0',
    ' standby              1',
    ' standbydelaylow      10800',
    ' ttyskeepawake        1',
    ' hibernatemode        3',
    ' powernap             0',
    ' gpuswitch            2',
    ' hibernatefile        /var/vm/sleepimage',
    ' highstandbythreshold 50',
    ' displaysleep         60',
    ' womp                 0',
    ' networkoversleep     0',
    ' sleep                1',
    ' lessbright           1',
    ' halfdim              1',
    ' acwake               0',
    ' tcpkeepalive         1',
    ' disksleep            10',
    'AC Power:',
    ' lidwake              1',
    ' lowpowermode         0',
    ' standbydelayhigh     86400',
    ' standbydelaylow      10800',
    ' standby              1',
    ' proximitywake        1',
    ' ttyskeepawake        1',
    ' hibernatemode        3',
    ' powernap             0',
    ' gpuswitch            2',
    ' hibernatefile        /var/vm/sleepimage',
    ' highstandbythreshold 50',
    ' displaysleep         10',
    ' womp                 1',
    ' networkoversleep     0',
    ' sleep                0',
    ' tcpkeepalive         1',
    ' halfdim              1',
    ' acwake               0',
    ' disksleep            0',
    ' lidwake              1',
  ].join('\n'),
  pmset_batt: "Now drawing from 'AC Power'\n -InternalBattery-0 (id=7340131)\t100%; charged; 0:00 remaining present: true",
  clamshell: '  |   "AppleClamshellCausesSleep" = Yes\n  |   "AppleClamshellState" = No',
  wifi_power: 'Wi-Fi Power (en0): On',
  wifi_ip: '192.168.1.196',
  wifi_status: '\tinet 192.168.1.196 netmask 0xffffff00 broadcast 192.168.1.255\n\tstatus: active',
  last_reboot: 'shutdown time                              Thu Oct 29 22:03\nreboot time                                Sun Oct 18 05:22',
  last_shutdown: 'wtmp begins Wed Feb  4 20:18:01 +04 2026',
};

const B_INVENTORY_TEXT = [
  DEVICE_INVENTORY_HEADER,
  ...Object.entries(B_SECTIONS).flatMap(([name, value]) => [`#section ${name}`, value]),
  '',
].join('\n');

const bFacts = () => normalizeInventory(parseInventory(B_INVENTORY_TEXT), { wifiInterface: 'en0' });

// ===========================================================================
// 1. Policy + failure classification + backoff
// ===========================================================================

test('policy: defaults are frozen and unknown or weakened overrides are rejected', () => {
  const policy = normalizePolicy();
  assert.equal(policy.version, 1);
  assert.equal(policy.hostKeyPolicy, 'strict_fail_closed');
  assert.ok(Object.isFrozen(policy));
  assert.deepEqual(policy, DEFAULT_CONNECTIVITY_POLICY);
  assert.equal(DEVICE_CONNECTIVITY_SCHEMA, 'shall.deviceConnectivity.v1');

  assert.throws(() => normalizePolicy({ typo: 1 }), (err) => err instanceof DeviceConnectivityError && err.code === 'policy/unknown_key');
  assert.throws(() => normalizePolicy({ hostKeyPolicy: 'accept_new' }), (err) => err.code === 'policy/host_key_weak');
  assert.throws(() => normalizePolicy({ healthySuccesses: 0 }), (err) => err.code === 'policy/invalid_integer');
  assert.throws(() => normalizePolicy({ jitterRatio: 0.9 }), (err) => err.code === 'policy/invalid_jitter');
  assert.throws(() => normalizePolicy({ backoffMaxMs: 10 }), (err) => err.code === 'policy/invalid_backoff');
  assert.throws(() => normalizePolicy({ slowProbeMs: 20000 }), (err) => err.code === 'policy/invalid_slow');
  assert.throws(() => normalizePolicy({ connectTimeoutSec: 100 }), (err) => err.code === 'policy/invalid_timeout_order');
  assert.throws(() => normalizePolicy({ maxProbes: 1000 }), (err) => err.code === 'policy/invalid_probe_cap');
  assert.ok(lifecycleSchemaIsPresent());
});

function lifecycleSchemaIsPresent() {
  return LIFECYCLE_CLASSIFICATIONS.includes('unknown') && CONNECTION_STATES.length === 4;
}

test('ssh failure classification: timeout, network, DNS, auth and host-key are distinct', () => {
  assert.equal(classifySshFailure({ exitCode: 0, stderr: '' }).errorClass, 'ok');

  const flagTimeout = classifySshFailure({ exitCode: null, timedOut: true });
  assert.equal(flagTimeout.errorClass, 'timeout');
  assert.equal(flagTimeout.family, 'network');
  assert.equal(flagTimeout.retryable, true);
  assert.equal(flagTimeout.failClosed, false);

  assert.equal(classifySshFailure({ exitCode: 255, stderr: 'ssh: connect to host 192.168.1.196 port 22: Operation timed out' }).errorClass, 'timeout');
  assert.equal(classifySshFailure({ exitCode: 255, errorCode: 'ETIMEDOUT', stderr: '' }).errorClass, 'timeout');
  assert.equal(classifySshFailure({ exitCode: 124, stderr: '' }).errorClass, 'timeout');
  assert.equal(classifySshFailure({ exitCode: 255, stderr: 'ssh: connect to host 192.168.1.196 port 22: Connection refused' }).errorClass, 'connection_refused');
  assert.equal(classifySshFailure({ exitCode: 255, stderr: 'ssh: connect to host 192.168.1.196 port 22: No route to host' }).errorClass, 'network_unreachable');
  assert.equal(classifySshFailure({ exitCode: 255, stderr: 'ssh: Could not resolve hostname device-b.local: nodename nor servname provided' }).errorClass, 'dns_failure');

  const auth = classifySshFailure({ exitCode: 255, stderr: 'shall@192.168.1.196: Permission denied (publickey).' });
  assert.equal(auth.errorClass, 'auth_failed');
  assert.equal(auth.family, 'auth_or_hostkey');
  assert.equal(auth.retryable, false);
  assert.equal(auth.failClosed, true);

  const mismatch = classifySshFailure({ exitCode: 255, stderr: 'REMOTE HOST IDENTIFICATION HAS CHANGED!\nOffending ED25519 key in /Users/alice/.ssh/known_hosts:4' });
  assert.equal(mismatch.errorClass, 'host_key_mismatch');
  assert.equal(mismatch.failClosed, true);
  assert.equal(mismatch.retryable, false);
  assert.ok(!mismatch.summary.includes('alice'), 'sanitized diagnostic must not leak a home path');

  const unknownKey = classifySshFailure({ exitCode: 255, stderr: 'No ED25519 host key is known for 192.168.1.196 and you have requested strict checking.\nHost key verification failed.' });
  assert.equal(unknownKey.errorClass, 'host_key_unknown');
  assert.equal(unknownKey.failClosed, true);
  assert.equal(unknownKey.retryable, false);

  assert.equal(classifySshFailure({ exitCode: 255, stderr: 'Host key verification failed.' }).errorClass, 'host_key_unknown');
  assert.equal(classifySshFailure({ exitCode: 1, stderr: 'bash: line 1: command not found' }).errorClass, 'remote_command_failed');
  assert.equal(classifySshFailure({ exitCode: 255, stderr: 'something unexpected' }).errorClass, 'unknown');

  for (const cls of ERROR_CLASSES) assert.ok(ERROR_FAMILIES[cls]);
  for (const cls of RETRYABLE_ERROR_CLASSES) assert.ok(!FAIL_CLOSED_ERROR_CLASSES.includes(cls));
});

test('sanitizeDiagnostic removes key material, home paths and truncates', () => {
  const pem = [pemBegin, 'AAAAsecret', pemEnd].join('\n');
  const raw = `Permission denied (publickey).\n/Users/alice/.ssh/id_ed25519\n${pem}\nssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPRcX+Viq79yEHtVAU7ZrwKarSwXWT6jzwAyIrUk`;
  const clean = sanitizeDiagnostic(raw, { maxLength: 120 });
  assert.ok(clean.length <= 120);
  assert.ok(!clean.includes('alice'));
  assert.ok(!clean.includes('AAAAsecret'));
  assert.ok(!clean.includes('AAAAC3NzaC1lZDI1NTE5'));
  assert.ok(clean.includes('[redacted-private-key]'));
  assert.equal(sanitizeDiagnostic('   \n\t '), null);
  assert.equal(sanitizeDiagnostic(42), null);
  const long = sanitizeDiagnostic('x'.repeat(500));
  assert.ok(long.length <= 240);
  assert.ok(long.endsWith('\u2026'));
});

test('bounded exponential backoff is deterministic with injected RNG and capped', () => {
  const p = fastPolicy();
  assert.equal(computeBackoffDelay(1, p), 100);
  assert.equal(computeBackoffDelay(2, p), 200);
  assert.equal(computeBackoffDelay(3, p), 400);
  assert.equal(computeBackoffDelay(4, p), 800);
  assert.equal(computeBackoffDelay(5, p), 1000);
  assert.equal(computeBackoffDelay(99, p), 1000);
  assert.equal(computeBackoffDelay(0, p), 100);
  assert.equal(computeBackoffDelay(-4, p), 100);

  const jittered = normalizePolicy({ ...p, jitterRatio: 0.2 });
  assert.equal(computeBackoffDelay(1, jittered, () => 0), 80);
  assert.equal(computeBackoffDelay(1, jittered, () => 0.5), 100);
  assert.equal(computeBackoffDelay(1, jittered, () => 1), 120);
  assert.equal(computeBackoffDelay(1, jittered, () => 0.5), computeBackoffDelay(1, jittered, () => 0.5));
  let previous = 0;
  for (let attempt = 1; attempt <= 12; attempt += 1) {
    const delay = computeBackoffDelay(attempt, jittered, () => 0.5);
    assert.ok(delay >= previous);
    assert.ok(delay <= jittered.backoffMaxMs);
    previous = delay;
  }
  for (let i = 0; i < 200; i += 1) {
    const delay = computeBackoffDelay(i + 1, jittered, () => Math.random());
    assert.ok(delay >= 0 && delay <= jittered.backoffMaxMs);
  }
  assert.equal(computeBackoffDelay(1, jittered, () => 5), 120, 'out-of-range RNG input is clamped');
  assert.equal(computeBackoffDelay(1, jittered, () => NaN), 100);
});

// ===========================================================================
// 2. Identity
// ===========================================================================

test('identity requires hostname + architecture match; an IP is never identity', () => {
  const ok = evaluateIdentity(REGISTERED, { hostname: 'mohameds-mbp.', architecture: 'X86_64', model: 'MacBookPro16,1' });
  assert.equal(ok.match, true);
  assert.equal(ok.ipUsedAsIdentity, false);
  assert.deepEqual(ok.checked, ['hostname', 'architecture', 'modelIdentifier']);

  const replacementAtSameIp = evaluateIdentity(REGISTERED, {
    hostname: 'replacement-host', architecture: 'x86_64', model: 'MacBookPro16,1', ip: '192.168.1.196', resolvedIp: '192.168.1.196',
  });
  assert.equal(replacementAtSameIp.match, false);
  assert.equal(replacementAtSameIp.failClosed, true);
  assert.equal(replacementAtSameIp.mismatches[0].field, 'hostname');

  const wrongArch = evaluateIdentity(REGISTERED, { hostname: 'Mohameds-MBP', architecture: 'arm64', model: 'MacBookPro16,1' });
  assert.equal(wrongArch.match, false);
  assert.deepEqual(wrongArch.mismatches.map((m) => m.field), ['architecture']);

  const wrongModel = evaluateIdentity(REGISTERED, { hostname: 'Mohameds-MBP', architecture: 'x86_64', model: 'MacBookPro18,3' });
  assert.equal(wrongModel.match, false);
  assert.equal(wrongModel.mismatches[0].field, 'modelIdentifier');

  const missing = evaluateIdentity(REGISTERED, { hostname: 'Mohameds-MBP' });
  assert.equal(missing.match, false);
  assert.ok(missing.missingObserved.includes('architecture'));
  assert.ok(missing.missingObserved.includes('modelIdentifier'));

  const minimal = evaluateIdentity({ hostname: 'Host', architecture: 'arm64' }, { hostname: 'host', arch: 'arm64' });
  assert.equal(minimal.match, true);
  assert.deepEqual(minimal.checked, ['hostname', 'architecture']);

  assert.throws(() => evaluateIdentity({ hostname: 'Host' }, { hostname: 'Host', architecture: 'arm64' }), (err) => err.code === 'identity/registered_incomplete');
  assert.equal(normalizeHostname('  Mohameds-MBP.local. '), 'mohameds-mbp.local');
});

// ===========================================================================
// 3. Inventory parsers / normalization
// ===========================================================================

test('parseInventory reads section stream and rejects a wrong header', () => {
  const parsed = parseInventory(B_INVENTORY_TEXT);
  assert.equal(parsed.ok, true);
  assert.equal(inventorySection(parsed, 'hostname'), 'Mohameds-MBP');
  assert.equal(inventorySection(parsed, 'arch'), 'x86_64');
  assert.equal(inventorySection(parsed, 'model'), 'MacBookPro16,1');
  assert.equal(inventorySection(parsed, 'os_version'), '26.5.2');
  assert.equal(inventorySection(parsed, 'boottime'), B_SECTIONS.boottime);

  const wrong = parseInventory('hello world');
  assert.equal(wrong.ok, false);
  assert.equal(wrong.error, 'inventory_header_mismatch');
  assert.equal(parseInventory(null).ok, false);
});

test('macOS parsers cover boottime, pmset, clamshell, wifi and uptime', () => {
  const boot = parseBoottime(B_SECTIONS.boottime);
  assert.equal(boot.epochSec, 1795992350);
  assert.equal(boot.usec, 77841);
  assert.equal(boot.iso, atIso(1795992350 * 1000 + 77));
  assert.equal(boot.iso, '2026-11-29T22:45:50.077Z');
  assert.equal(parseBoottime('not boottime'), null);

  const custom = parsePmsetCustom(B_SECTIONS.pmset_custom);
  assert.equal(custom.ac.sleep, 0);
  assert.equal(custom.ac.displaysleep, 10);
  assert.equal(custom.ac.womp, 1);
  assert.equal(custom.ac.tcpkeepalive, 1);
  assert.equal(custom.ac.powernap, 0);
  assert.equal(custom.battery.sleep, 1);
  assert.equal(custom.battery.displaysleep, 60);
  assert.equal(custom.battery.womp, 0);

  const batt = parsePmsetBattery(B_SECTIONS.pmset_batt);
  assert.deepEqual(batt, { energySource: 'ac', batteryPercent: 100, chargeState: 'charged', present: true });
  const discharging = parsePmsetBattery("Now drawing from 'Battery Power'\n -InternalBattery-0\t42%; discharging; 1:20 remaining present: true");
  assert.equal(discharging.energySource, 'battery');
  assert.equal(discharging.batteryPercent, 42);
  assert.equal(discharging.chargeState, 'discharging');

  assert.deepEqual(parseClamshellState(B_SECTIONS.clamshell), { state: 'open', causesSleep: true });
  assert.equal(parseClamshellState('').state, 'unknown');
  assert.equal(parseWifiPower(B_SECTIONS.wifi_power), 'on');
  assert.equal(parseWifiPower('Wi-Fi Power (en0): Off'), 'off');
  assert.deepEqual(parseWifiStatus(B_SECTIONS.wifi_status), { status: 'active', ip: '192.168.1.196' });

  const uptime = parseUptime(B_SECTIONS.uptime);
  assert.equal(uptime.days, 25);
  assert.equal(uptime.hours, 19);
  assert.equal(uptime.minutes, 33);
  assert.equal(uptime.totalSeconds, 25 * 86400 + 19 * 3600 + 33 * 60);
  assert.equal(parseUptime('12:00 up 3:21, 2 users').totalSeconds, 3 * 3600 + 21 * 60);
  assert.equal(parseUptime('garbage'), null);
});

test('normalizeInventory produces privacy-reviewed facts without raw paths or SSID', () => {
  const facts = bFacts();
  assert.equal(facts.hostname, 'Mohameds-MBP');
  assert.equal(facts.arch, 'x86_64');
  assert.equal(facts.model, 'MacBookPro16,1');
  assert.equal(facts.osVersion, '26.5.2');
  assert.equal(facts.bootTimeEpochSec, 1795992350);
  assert.equal(facts.bootTimeIso, '2026-11-29T22:45:50.077Z');
  assert.equal(facts.uptimeSeconds, 25 * 86400 + 19 * 3600 + 33 * 60);
  assert.equal(facts.pmset.ac.sleepSeconds, 0);
  assert.equal(facts.pmset.ac.displaySleepSeconds, 10);
  assert.equal(facts.pmset.ac.tcpKeepAlive, 1);
  assert.equal(facts.pmset.ac.powerNap, 0);
  assert.equal(facts.pmset.battery.sleepSeconds, 1);
  assert.equal(facts.pmset.battery.displaySleepSeconds, 60);
  assert.equal(facts.power.energySource, 'ac');
  assert.equal(facts.power.acConnected, true);
  assert.equal(facts.power.batteryPercent, 100);
  assert.equal(facts.lid.state, 'open');
  assert.equal(facts.wifi.power, 'on');
  assert.equal(facts.wifi.ip, '192.168.1.196');
  assert.equal(facts.wifi.status, 'active');
  assert.equal(facts.wifi.interface, 'en0');

  const serialized = JSON.stringify(facts);
  assert.ok(!serialized.includes('/var/vm'));
  assert.ok(!serialized.includes('hibernatefile'));
  assert.ok(!serialized.includes('SSID'));
  assert.ok(!Object.keys(facts).includes('computerName'));
  const identity = evaluateIdentity(REGISTERED, facts);
  assert.equal(identity.match, true);
});

// ===========================================================================
// 4. State machine: hysteresis, fail-closed, backoff, determinism
// ===========================================================================

test('state machine: unverified → degraded after one success → online only after hysteresis', () => {
  const policy = fastPolicy();
  let state = createConnectivityState({ now: T0, policy });
  assert.equal(state.schema, CONNECTIVITY_STATE_SCHEMA);
  assert.equal(state.state, 'unverified');
  assert.equal(planNextProbe(state, { now: T0, policy }).action, 'probe');

  const first = applyProbeOutcome(state, success('p1', T0 + 1000), { now: T0 + 1000, policy });
  assert.equal(first.state.state, 'degraded');
  assert.equal(first.verdict.kind, 'recovery_pending');
  assert.equal(first.transition.changed, true);
  assert.equal(first.transition.reason, 'recovery_pending_confirmation');
  assert.equal(first.attempt, 1);
  assert.equal(first.retryAttempt, 0);
  assert.equal(state.state, 'unverified', 'reducer must not mutate the previous state');

  const second = applyProbeOutcome(first.state, success('p2', T0 + 2000), { now: T0 + 2000, policy });
  assert.equal(second.state.state, 'online');
  assert.equal(second.transition.reason, 'healthy_confirmed_after_hysteresis');
  assert.equal(second.state.lastSuccessAt, atIso(T0 + 2000));
  assert.equal(second.state.consecutiveHealthySuccesses, 2);

  const stays = applyProbeOutcome(second.state, success('p3', T0 + 3000), { now: T0 + 3000, policy });
  assert.equal(stays.state.state, 'online');
  assert.equal(stays.transition.changed, false);
  assert.equal(stays.transition.reason, 'healthy_confirmed');
});

test('state machine: online → degraded after 1–2 network failures → offline at threshold, then recovery hysteresis', () => {
  const policy = fastPolicy({ maxAttemptsPerCycle: 5, maxCycles: 3 });
  let state = createConnectivityState({ now: T0, policy });
  state = applyProbeOutcome(state, success('a1', T0 + 1000), { now: T0 + 1000, policy }).state;
  state = applyProbeOutcome(state, success('a2', T0 + 2000), { now: T0 + 2000, policy }).state;
  assert.equal(state.state, 'online');

  const f1 = applyProbeOutcome(state, failure('f1', T0 + 3000, 'timeout'), { now: T0 + 3000, policy, random: () => 0.5 });
  assert.equal(f1.state.state, 'degraded');
  assert.equal(f1.transition.reason, 'retry_scheduled:timeout');
  assert.equal(f1.state.consecutiveFailures, 1);
  assert.equal(f1.state.cooldownUntil, atIso(T0 + 3000 + 100));
  assert.equal(f1.state.lastErrorClass, 'timeout');

  const f2 = applyProbeOutcome(f1.state, failure('f2', T0 + 3200, 'timeout'), { now: T0 + 3200, policy });
  assert.equal(f2.state.state, 'degraded');
  assert.equal(f2.state.cooldownUntil, atIso(T0 + 3200 + 200));
  assert.equal(f2.attempt, 2);
  assert.equal(f2.retryAttempt, 1);

  const f3 = applyProbeOutcome(f2.state, failure('f3', T0 + 3500, 'timeout'), { now: T0 + 3500, policy });
  assert.equal(f3.state.state, 'offline');
  assert.equal(f3.transition.changed, true);
  assert.equal(f3.state.consecutiveFailures, 3);
  assert.equal(f3.attempt, 3);
  assert.equal(f3.retryAttempt, 2);

  const stillOffline = applyProbeOutcome(f3.state, failure('f4', T0 + 4000, 'network_unreachable'), { now: T0 + 4000, policy });
  assert.equal(stillOffline.state.state, 'offline');

  const rec1 = applyProbeOutcome(stillOffline.state, success('r1', T0 + 5000), { now: T0 + 5000, policy });
  assert.equal(rec1.state.state, 'degraded');
  assert.equal(rec1.transition.reason, 'recovery_pending_confirmation');
  assert.equal(rec1.state.consecutiveFailures, 0);
  assert.equal(rec1.state.attemptsThisCycle, 0);
  assert.equal(rec1.attempt, 5, 'the successful probe is the 5th attempt of its cycle');
  assert.equal(rec1.retryAttempt, 4);

  const rec2 = applyProbeOutcome(rec1.state, success('r2', T0 + 6000), { now: T0 + 6000, policy });
  assert.equal(rec2.state.state, 'online');
  assert.equal(rec2.transition.reason, 'healthy_confirmed_after_hysteresis');
  assert.equal(rec2.attempt, 1, 'attempts restart at 1 after a success');
});

test('state machine: slow success degrades an online device; a fast probe after that needs hysteresis', () => {
  const policy = fastPolicy();
  let state = createConnectivityState({ now: T0, policy });
  state = applyProbeOutcome(state, success('s1', T0 + 1000), { now: T0 + 1000, policy }).state;
  state = applyProbeOutcome(state, success('s2', T0 + 2000), { now: T0 + 2000, policy }).state;
  assert.equal(state.state, 'online');

  const slow = applyProbeOutcome(state, success('s3', T0 + 3000, { durationMs: 1000 }), { now: T0 + 3000, policy });
  assert.equal(slow.state.state, 'degraded');
  assert.equal(slow.transition.reason, 'slow_probe_response');
  assert.equal(slow.verdict.kind, 'slow_success');
  assert.equal(slow.state.consecutiveHealthySuccesses, 0);

  const fast1 = applyProbeOutcome(slow.state, success('s4', T0 + 4000), { now: T0 + 4000, policy });
  assert.equal(fast1.state.state, 'degraded');
  assert.equal(fast1.state.consecutiveHealthySuccesses, 1);
  const fast2 = applyProbeOutcome(fast1.state, success('s5', T0 + 5000), { now: T0 + 5000, policy });
  assert.equal(fast2.state.state, 'online');
});

test('state machine: auth/host-key/identity/parse failures fail closed and halt automatic probing', () => {
  const policy = fastPolicy();
  let base = createConnectivityState({ now: T0, policy });
  base = applyProbeOutcome(base, success('b1', T0 + 1000), { now: T0 + 1000, policy }).state;
  base = applyProbeOutcome(base, success('b2', T0 + 2000), { now: T0 + 2000, policy }).state;
  assert.equal(base.state, 'online');

  for (const errorClass of ['auth_failed', 'host_key_mismatch', 'host_key_unknown', 'unexpected_output']) {
    const res = applyProbeOutcome(base, failure(`f-${errorClass}`, T0 + 3000, errorClass), { now: T0 + 3000, policy });
    assert.equal(res.state.state, 'unverified', `${errorClass} must not stay online`);
    assert.equal(res.state.halted, true);
    assert.equal(res.state.haltReason, 'operator_action_required');
    assert.equal(res.transition.reason, `fail_closed:${errorClass}`);
    assert.equal(res.verdict.kind, 'fail_closed');
    assert.equal(res.state.circuitOpenUntil, null);
    assert.equal(res.state.cooldownUntil, null);
    const plan = planNextProbe(res.state, { now: T0 + 999999, policy });
    assert.equal(plan.action, 'stop');
    assert.equal(plan.reason, 'operator_action_required');
  }

  // A "success" with a mismatched identity is never online.
  const mismatch = applyProbeOutcome(base, success('id-bad', T0 + 3000, { identityMatch: false }), { now: T0 + 3000, policy });
  assert.equal(mismatch.verdict.success, false);
  assert.equal(mismatch.verdict.errorClass, 'identity_mismatch');
  assert.equal(mismatch.state.state, 'unverified');
  assert.equal(mismatch.state.halted, true);

  const unverifiedIdentity = applyProbeOutcome(base, success('id-missing', T0 + 3000, { identityMatch: null }), { now: T0 + 3000, policy });
  assert.equal(unverifiedIdentity.verdict.errorClass, 'identity_unverified');
  assert.equal(unverifiedIdentity.state.halted, true);
  assert.equal(unverifiedIdentity.state.state, 'unverified');
});

test('state machine: retryAttempt resets after success and duplicate probeId is a no-op', () => {
  const policy = fastPolicy({ maxAttemptsPerCycle: 4 });
  let state = createConnectivityState({ now: T0, policy });
  const out1 = failure('d1', T0 + 1000);
  const r1 = applyProbeOutcome(state, out1, { now: T0 + 1000, policy });
  assert.equal(r1.attempt, 1);
  assert.equal(r1.retryAttempt, 0);
  const dup = applyProbeOutcome(r1.state, out1, { now: T0 + 1100, policy });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.state, r1.state);
  assert.equal(dup.state.totalProbes, 1);
  assert.equal(dup.transition.changed, false);
  assert.equal(dup.transition.reason, 'duplicate_probe_ignored');

  const r2 = applyProbeOutcome(dup.state, failure('d2', T0 + 1500), { now: T0 + 1500, policy });
  assert.equal(r2.attempt, 2);
  assert.equal(r2.retryAttempt, 1);
  const s = applyProbeOutcome(r2.state, success('d3', T0 + 2000), { now: T0 + 2000, policy });
  assert.equal(s.attempt, 3);
  assert.equal(s.retryAttempt, 2);
  assert.equal(s.state.attemptsThisCycle, 0);
  const next = applyProbeOutcome(s.state, failure('d4', T0 + 3000), { now: T0 + 3000, policy });
  assert.equal(next.attempt, 1, 'attempt counter restarts after a successful probe');
  assert.equal(next.retryAttempt, 0);
});

test('bounded backoff, circuit cooldown, cycle cap and probe caps stop tight or infinite retries', () => {
  const policy = fastPolicy({ maxAttemptsPerCycle: 2, maxCycles: 2, cycleCooldownMs: 1000, maxProbes: 20, maxElapsedMs: 60000 });
  let state = createConnectivityState({ now: T0, policy });

  const f1 = applyProbeOutcome(state, failure('c1', T0 + 1000), { now: T0 + 1000, policy });
  assert.equal(f1.state.attemptsThisCycle, 1);
  assert.equal(f1.state.cooldownUntil, atIso(T0 + 1100));
  const ready1 = planNextProbe(f1.state, { now: T0 + 1000, policy });
  assert.equal(ready1.action, 'probe');
  assert.equal(ready1.delayMs, 100);
  assert.equal(ready1.attempt, 2);
  assert.equal(ready1.reason, 'backoff_cooldown');

  const f2 = applyProbeOutcome(f1.state, failure('c2', T0 + 1100), { now: T0 + 1100, policy });
  assert.equal(f2.state.attemptsThisCycle, 2);
  assert.equal(f2.state.circuitOpenUntil, atIso(T0 + 2100));
  assert.equal(f2.transition.reason, 'circuit_open_after_2_attempts');
  assert.equal(f2.state.halted, false);

  const waiting = planNextProbe(f2.state, { now: T0 + 1200, policy });
  assert.equal(waiting.action, 'probe');
  assert.equal(waiting.delayMs, 900);
  assert.equal(waiting.reason, 'circuit_cooldown');
  assert.equal(waiting.attempt, 1);

  const due = planNextProbe(f2.state, { now: T0 + 2100, policy });
  assert.equal(due.action, 'probe');
  assert.equal(due.delayMs, 0);
  assert.equal(due.reason, 'new_cycle_after_cooldown');

  const c1 = applyProbeOutcome(f2.state, failure('c3', T0 + 2100), { now: T0 + 2100, policy });
  assert.equal(c1.state.cyclesStarted, 2);
  assert.equal(c1.state.attemptsThisCycle, 1);
  assert.equal(c1.attempt, 1);
  const c2 = applyProbeOutcome(c1.state, failure('c4', T0 + 2200), { now: T0 + 2200, policy });
  assert.equal(c2.state.halted, true);
  assert.equal(c2.state.haltReason, 'max_cycles_exhausted');
  assert.equal(c2.state.state, 'offline');
  assert.equal(c2.attempt, 2);
  assert.equal(planNextProbe(c2.state, { now: T0 + 9000, policy }).action, 'stop');

  // Probe cap.
  const capped = fastPolicy({ maxProbes: 2, maxAttemptsPerCycle: 5 });
  let s = createConnectivityState({ now: T0, policy: capped });
  s = applyProbeOutcome(s, success('m1', T0 + 1000), { now: T0 + 1000, policy: capped }).state;
  s = applyProbeOutcome(s, success('m2', T0 + 2000), { now: T0 + 2000, policy: capped }).state;
  assert.equal(s.totalProbes, 2);
  const stop = planNextProbe(s, { now: T0 + 9000, policy: capped });
  assert.equal(stop.action, 'stop');
  assert.equal(stop.reason, 'max_probes_reached');

  // Elapsed cap.
  const shortLived = fastPolicy({ maxElapsedMs: 5000 });
  const fresh = createConnectivityState({ now: T0, policy: shortLived });
  assert.equal(planNextProbe(fresh, { now: T0 + 5000, policy: shortLived }).reason, 'max_elapsed_reached');
});

test('planNextProbe always returns non-negative bounded delays and respects the healthy interval', () => {
  const policy = fastPolicy({ intervalMs: 250, maxAttemptsPerCycle: 4 });
  let state = createConnectivityState({ now: T0, policy });
  const fresh = planNextProbe(state, { now: T0, policy });
  assert.equal(fresh.delayMs, 0);
  assert.equal(fresh.reason, 'ready');

  state = applyProbeOutcome(state, success('i1', T0 + 1000), { now: T0 + 1000, policy }).state;
  const afterSuccess = planNextProbe(state, { now: T0 + 1000, policy });
  assert.equal(afterSuccess.action, 'probe');
  assert.equal(afterSuccess.delayMs, 250);
  assert.equal(afterSuccess.reason, 'healthy_interval');
  assert.ok(Date.parse(afterSuccess.nextAt) === T0 + 1250);

  const atCooldown = planNextProbe(state, { now: T0 + 1300, policy });
  assert.equal(atCooldown.action, 'probe');
  assert.ok(atCooldown.delayMs >= 0);
  assert.ok(atCooldown.delayMs <= policy.intervalMs);
});

test('state machine is deterministic with injected clock and RNG', () => {
  const policy = fastPolicy({ maxAttemptsPerCycle: 3, jitterRatio: 0.2 });
  const run = () => {
    let state = createConnectivityState({ now: T0, policy });
    const outcomes = [
      failure('det1', T0 + 500),
      failure('det2', T0 + 900, 'network_unreachable'),
      success('det3', T0 + 1400),
      success('det4', T0 + 1900),
      success('det5', T0 + 2400, { durationMs: 1200 }),
    ];
    const log = [];
    let randomCalls = 0;
    const random = () => [0.1, 0.9, 0.4][randomCalls++ % 3];
    for (const outcome of outcomes) {
      const res = applyProbeOutcome(state, outcome, { now: Date.parse(outcome.at), policy, random });
      log.push({ state: res.state.state, reason: res.transition.reason, cooldownUntil: res.state.cooldownUntil, attempt: res.attempt });
      state = res.state;
    }
    return { log, state };
  };
  const a = run();
  const b = run();
  assert.deepEqual(a, b);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.deepEqual(a.log.map((row) => row.state), ['unverified', 'unverified', 'degraded', 'online', 'degraded']);
  assert.deepEqual(a.log.map((row) => row.attempt), [1, 2, 3, 1, 1]);
  assert.equal(a.log[4].reason, 'slow_probe_response');
  assert.equal(a.state.state, 'degraded');
});

// ===========================================================================
// 5. Lifecycle classification
// ===========================================================================

const baseClassificationInput = (overrides = {}) => ({
  facts: bFacts(),
  registered: REGISTERED,
  window: WINDOW,
  probes: [
    { at: '2026-12-25T18:09:40.000Z', result: 'failure', errorClass: 'timeout' },
    { at: '2026-12-25T18:14:20.000Z', result: 'success', errorClass: 'ok' },
  ],
  logs: {
    coverage: { startAt: '2026-12-25T17:15:58.000Z', endAt: '2026-12-25T18:18:00.000Z' },
    sleepWakeEvents: [],
    displaySleepEvents: [
      { at: '2026-12-25T18:09:18.000Z', kind: 'display_off' },
      { at: '2026-12-25T18:10:07.000Z', kind: 'display_on' },
    ],
    linkFaults: [
      { at: '2026-12-25T18:09:35.933Z', kind: 'driver_reset' },
      { at: '2026-12-25T18:09:36.412Z', kind: 'link_down' },
      { at: '2026-12-25T18:14:01.459Z', kind: 'leave_network' },
    ],
  },
  ...overrides,
});

const hasReason = (result, code) => result.reasons.some((reason) => reason.code === code);

test('lifecycle: link faults + no sleep evidence classify as network_path_transient, high confidence', () => {
  const result = classifyLifecycleEvidence(baseClassificationInput());
  assert.equal(result.classification, 'network_path_transient');
  assert.equal(result.confidence, 'high');
  assert.equal(result.evidence.linkFaultCount, 3);
  assert.equal(result.evidence.sleepEventCount, 0);
  assert.equal(result.evidence.displayEventCount, 2);
  assert.equal(result.evidence.coverageCoversWindow, true);
  assert.equal(result.evidence.acSleepDisabled, true);
  assert.equal(result.evidence.acConnected, true);
  assert.equal(result.evidence.batteryPercent, 100);
  assert.equal(result.evidence.lidState, 'open');
  assert.equal(result.evidence.bootBeforeWindow, true);
  assert.ok(hasReason(result, 'link_layer_fault_events_in_window'));
  assert.ok(hasReason(result, 'no_sleep_events_in_covered_window'));
  assert.ok(hasReason(result, 'ac_sleep_disabled'));
  assert.ok(hasReason(result, 'ac_connected'));
  assert.ok(hasReason(result, 'lid_open'));
  assert.ok(hasReason(result, 'boot_predates_window'));
  assert.ok(hasReason(result, 'identity_match'));
  assert.ok(hasReason(result, 'display_sleep_observed_but_not_system_sleep'));
  const verdicts = Object.fromEntries(result.hypotheses.map((h) => [h.id, h.verdict]));
  assert.equal(verdicts.system_sleep, 'not_supported');
  assert.equal(verdicts.reboot, 'not_supported');
  assert.equal(verdicts.network_path_transient, 'supported');
  assert.equal(verdicts.display_sleep_observed, 'supported');
  assert.ok(result.claims.length > 0);
  assert.ok(result.nonClaims.some((line) => /trigger/i.test(line)));
  assert.ok(result.unknowns.some((line) => /trigger/i.test(line)));
  assert.equal(JSON.parse(JSON.stringify(result)).classification, 'network_path_transient');
});

test('lifecycle: system sleep is only claimed when a Sleep event exists inside the window', () => {
  const withSleep = classifyLifecycleEvidence(baseClassificationInput({
    logs: {
      ...baseClassificationInput().logs,
      sleepWakeEvents: [
        { at: '2026-12-25T18:09:20.000Z', kind: 'sleep' },
        { at: '2026-12-25T18:14:00.000Z', kind: 'wake' },
      ],
    },
  }));
  assert.equal(withSleep.classification, 'system_sleep_evidence');
  assert.equal(withSleep.confidence, 'high');
  assert.equal(withSleep.evidence.sleepEventCount, 1);
  assert.ok(hasReason(withSleep, 'system_sleep_event_in_window'));

  const outsideWindow = classifyLifecycleEvidence(baseClassificationInput({
    probes: [],
    logs: {
      coverage: baseClassificationInput().logs.coverage,
      sleepWakeEvents: [{ at: '2026-12-25T17:00:00.000Z', kind: 'sleep' }],
      displaySleepEvents: [],
      linkFaults: [],
    },
  }));
  assert.notEqual(outsideWindow.classification, 'system_sleep_evidence');
  assert.equal(outsideWindow.classification, 'unknown');
});

test('lifecycle: auth failures → auth_or_hostkey; display sleep only → display_sleep_only; empty → unknown', () => {
  const auth = classifyLifecycleEvidence(baseClassificationInput({
    probes: [{ at: '2026-12-25T18:09:40.000Z', result: 'failure', errorClass: 'auth_failed' }],
    logs: { ...baseClassificationInput().logs, linkFaults: [], displaySleepEvents: [] },
  }));
  assert.equal(auth.classification, 'auth_or_hostkey');
  assert.equal(auth.confidence, 'high');
  assert.ok(hasReason(auth, 'auth_or_hostkey_probe_failures'));

  const displayOnly = classifyLifecycleEvidence(baseClassificationInput({
    probes: [],
    logs: {
      coverage: { startAt: '2026-12-25T17:15:58.000Z', endAt: '2026-12-25T18:18:00.000Z' },
      sleepWakeEvents: [],
      displaySleepEvents: [
        { at: '2026-12-25T18:09:18.000Z', kind: 'display_off' },
        { at: '2026-12-25T18:10:07.000Z', kind: 'display_on' },
      ],
      linkFaults: [],
    },
  }));
  assert.equal(displayOnly.classification, 'display_sleep_only');
  assert.equal(displayOnly.confidence, 'medium');

  const empty = classifyLifecycleEvidence({ window: WINDOW });
  assert.equal(empty.classification, 'unknown');
  assert.equal(empty.confidence, 'none');
  assert.ok(hasReason(empty, 'insufficient_evidence'));
  assert.deepEqual(empty.claims, []);
  assert.ok(empty.nonClaims.length > 0);
});

test('lifecycle: no causal claim if the observed host does not match the registered identity', () => {
  const facts = { ...bFacts(), hostname: 'Some-Other-Mac', arch: 'arm64' };
  const result = classifyLifecycleEvidence(baseClassificationInput({ facts }));
  assert.equal(result.classification, 'unknown');
  assert.equal(result.confidence, 'none');
  assert.ok(hasReason(result, 'identity_mismatch'));
  assert.equal(result.identity.match, false);
  assert.deepEqual(result.claims, []);
  assert.ok(result.unknowns.some((line) => /identity/i.test(line)));
});

test('lifecycle: partial log coverage is reported and never used to rule sleep out', () => {
  const result = classifyLifecycleEvidence(baseClassificationInput({
    logs: { ...baseClassificationInput().logs, coverage: { startAt: '2026-12-25T18:10:00.000Z', endAt: '2026-12-25T18:18:00.000Z' } },
  }));
  assert.equal(result.classification, 'network_path_transient');
  assert.equal(result.evidence.coverageCoversWindow, false);
  assert.ok(hasReason(result, 'log_coverage_partial'));
  assert.ok(result.unknowns.some((line) => /coverage/i.test(line)));
  assert.notEqual(result.hypotheses.find((h) => h.id === 'system_sleep').verdict, 'not_supported');
});

// ===========================================================================
// 6. Journal: idempotence, checkpoint/resume, redaction, summary
// ===========================================================================

const newJournal = () => createJournal({
  incidentId: 'incident-test-1',
  now: T0,
  target: { alias: 'vanthor-intel-worker', resolvedIp: '192.168.1.196', port: 22, registered: REGISTERED },
  window: WINDOW,
  policy: fastPolicy(),
});

const recordFor = (journal, stateBefore, applied, probeId, atMs, extra = {}) => ({
  seq: journal.entries.length + 1,
  probeId,
  at: atIso(atMs),
  startedAt: atIso(atMs - 40),
  targetAlias: 'vanthor-intel-worker',
  resolvedIp: '192.168.1.196',
  targetHostname: 'Mohameds-MBP',
  remoteHostname: 'Mohameds-MBP',
  remoteArch: 'x86_64',
  rc: applied.verdict.success ? 0 : 255,
  errorClass: applied.verdict.errorClass,
  timedOut: applied.verdict.errorClass === 'timeout',
  durationMs: 50,
  attempt: applied.attempt,
  retryAttempt: applied.retryAttempt,
  identityMatch: applied.verdict.identityMatch,
  stateBefore: stateBefore.state,
  stateAfter: applied.state.state,
  reason: applied.transition.reason,
  diagnostic: null,
  ...extra,
});

test('journal: append updates state/transitions/checkpoint; duplicate append is idempotent', () => {
  const policy = fastPolicy();
  let journal = newJournal();
  assert.equal(journal.schema, DEVICE_JOURNAL_SCHEMA);
  assert.equal(journal.entries.length, 0);
  assert.equal(journal.state.state, 'unverified');
  assert.equal(journal.checkpoint.seq, 0);

  const out1 = success('j1', T0 + 1000);
  const stateBefore = journal.state;
  const applied = applyProbeOutcome(stateBefore, out1, { now: T0 + 1000, policy });
  const rec1 = recordFor(journal, stateBefore, applied, 'j1', T0 + 1000);

  const first = appendProbeRecord(journal, rec1, { state: applied.state });
  assert.equal(first.appended, true);
  assert.equal(first.duplicate, false);
  assert.equal(first.journal.entries.length, 1);
  assert.equal(first.journal.entries[0].probeId, 'j1');
  assert.equal(first.journal.state.state, 'degraded');
  assert.equal(first.journal.transitions.length, 1);
  assert.deepEqual(first.journal.transitions[0], {
    seq: 1, at: atIso(T0 + 1000), from: 'unverified', to: 'degraded', reason: 'recovery_pending_confirmation',
  });
  assert.equal(first.journal.checkpoint.seq, 1);
  assert.equal(first.journal.checkpoint.nextSeq, 2);
  assert.equal(journal.entries.length, 0, 'original journal must not be mutated');

  const again = appendProbeRecord(first.journal, rec1, { state: applied.state });
  assert.equal(again.appended, false);
  assert.equal(again.duplicate, true);
  assert.equal(again.journal, first.journal);
  assert.equal(JSON.stringify(again.journal), JSON.stringify(first.journal));

  assert.throws(
    () => appendProbeRecord(first.journal, { ...rec1, durationMs: 99 }, { state: applied.state }),
    (err) => err instanceof DeviceConnectivityError && err.code === 'journal/idempotency_conflict',
  );
  assert.throws(
    () => appendProbeRecord(first.journal, { ...rec1, probeId: 'j2', seq: 5 }, { state: applied.state }),
    (err) => err.code === 'journal/non_contiguous_seq',
  );
});

test('journal: checkpoint + JSON round-trip resumes exactly where it stopped', () => {
  const policy = fastPolicy({ maxAttemptsPerCycle: 4, maxCycles: 3 });
  let journal = newJournal();
  let state = journal.state;
  const outcomes = [success('r1', T0 + 1000), success('r2', T0 + 2000), failure('r3', T0 + 3000)];
  for (let i = 0; i < outcomes.length; i += 1) {
    const outcome = outcomes[i];
    const before = state;
    const applied = applyProbeOutcome(before, outcome, { now: Date.parse(outcome.at), policy });
    const record = recordFor(journal, before, applied, outcome.probeId, Date.parse(outcome.at));
    journal = appendProbeRecord(journal, record, { state: applied.state }).journal;
    journal = checkpointJournal(journal, { savedAt: Date.parse(outcome.at) });
    state = applied.state;
  }
  assert.equal(state.state, 'degraded');
  assert.equal(journal.checkpoint.seq, 3);
  assert.equal(journal.checkpoint.nextSeq, 4);
  assert.equal(journal.checkpoint.savedAt, atIso(T0 + 3000));
  const same = checkpointJournal(journal, { savedAt: T0 + 3000 });
  assert.equal(same, journal, 'identical checkpoint call is a no-op');

  const roundTrip = JSON.parse(JSON.stringify(journal));
  const resumed = resumeJournal(roundTrip);
  assert.equal(resumed.ok, true);
  assert.equal(resumed.nextSeq, 4);
  assert.equal(resumed.entries, 3);
  assert.deepEqual(resumed.state, state);
  assert.equal(resumed.state.totalProbes, 3);
  assert.equal(resumed.state.consecutiveFailures, 1);

  // Continue after restart exactly as if uninterrupted.
  const out4 = failure('r4', T0 + 3500);
  const afterResume = applyProbeOutcome(resumed.state, out4, { now: T0 + 3500, policy });
  const uninterrupted = applyProbeOutcome(state, out4, { now: T0 + 3500, policy });
  assert.deepEqual(afterResume.state, uninterrupted.state);
  assert.equal(afterResume.attempt, 2);
  assert.equal(afterResume.retryAttempt, 1);
});

test('journal: malformed or tampered journals fail closed on resume', () => {
  const journal = newJournal();
  assert.throws(() => resumeJournal({ ...journal, schema: 'wrong' }), (err) => err.code === 'journal/invalid');
  assert.throws(() => resumeJournal({ ...journal, version: 99 }), (err) => err.code === 'journal/version_mismatch');
  const tampered = JSON.parse(JSON.stringify(journal));
  tampered.entries = [{
    seq: 7,
    probeId: 'x',
    at: atIso(T0 + 1000),
    targetAlias: 'vanthor-intel-worker',
    errorClass: 'ok',
    durationMs: 1,
    attempt: 1,
    retryAttempt: 0,
    stateBefore: 'unverified',
    stateAfter: 'degraded',
  }];
  assert.throws(() => resumeJournal(tampered), (err) => err.code === 'journal/non_contiguous_seq');
  const badCheckpoint = JSON.parse(JSON.stringify(journal));
  badCheckpoint.checkpoint.seq = 5;
  assert.throws(() => resumeJournal(badCheckpoint), (err) => err.code === 'journal/checkpoint_mismatch');
});

test('journal: secret material is redacted or rejected and unknown fields are refused', () => {
  const policy = fastPolicy();
  let journal = newJournal();
  const before = journal.state;
  const outcome = failure('sec1', T0 + 1000, 'auth_failed');
  const applied = applyProbeOutcome(before, outcome, { now: T0 + 1000, policy });
  const base = recordFor(journal, before, applied, 'sec1', T0 + 1000);

  const withSecret = {
    ...base,
    diagnostic: `Permission denied (publickey). /Users/alice/.ssh/id_ed25519\n${[pemBegin, 'AAAA/secret', pemEnd].join('\n')}`,
  };
  const res = appendProbeRecord(journal, withSecret, { state: applied.state });
  const stored = res.journal.entries[0].diagnostic;
  assert.ok(stored.includes('[redacted-private-key]'));
  assert.ok(!stored.includes('alice'));
  assert.ok(!stored.includes('AAAA/secret'));
  assert.ok(!stored.includes('/Users/alice'));
  assert.ok(stored.length <= 240);

  assert.throws(
    () => appendProbeRecord(journal, { ...base, privateKey: 'nope' }),
    (err) => err instanceof DeviceConnectivityError && err.code === 'journal/sensitive_field',
  );
  assert.throws(
    () => appendProbeRecord(journal, { ...base, unexpectedField: 'x' }),
    (err) => err.code === 'journal/unknown_field',
  );
  assert.throws(
    () => appendProbeRecord(journal, { ...base, targetAlias: '/Users/alice/keys' }),
    (err) => err.code === 'journal/sensitive_value',
  );
  const dump = JSON.stringify(res.journal);
  assert.ok(!dump.includes('PRIVATE KEY-----'));
  assert.ok(!dump.includes('/Users/alice'));
});

test('journal: summary counts probes, errors, transitions and final state', () => {
  const policy = fastPolicy({ maxAttemptsPerCycle: 4, maxCycles: 3 });
  let journal = newJournal();
  let state = journal.state;
  const outcomes = [success('s1', T0 + 1000), success('s2', T0 + 2000), failure('s3', T0 + 3000, 'timeout'), success('s4', T0 + 5000)];
  for (const outcome of outcomes) {
    const before = state;
    const applied = applyProbeOutcome(before, outcome, { now: Date.parse(outcome.at), policy });
    journal = appendProbeRecord(journal, recordFor(journal, before, applied, outcome.probeId, Date.parse(outcome.at)), { state: applied.state }).journal;
    state = applied.state;
  }
  const summary = summarizeJournal(journal);
  assert.equal(summary.schema, 'shall.deviceConnectivity.journalSummary.v1');
  assert.equal(summary.probes, 4);
  assert.equal(summary.successes, 3);
  assert.equal(summary.failures, 1);
  assert.equal(summary.errorClasses.ok, 3);
  assert.equal(summary.errorClasses.timeout, 1);
  assert.equal(summary.statesObserved.degraded, 3);
  assert.equal(summary.statesObserved.online, 1);
  assert.equal(summary.firstProbeAt, atIso(T0 + 1000));
  assert.equal(summary.lastProbeAt, atIso(T0 + 5000));
  assert.equal(summary.finalState, 'degraded');
  assert.equal(summary.transitions.length, 3);
  assert.equal(summary.timedOutCount, 1);
  assert.equal(summary.maxAttempt, 2);
  assert.equal(summary.identityMatchCount, 3);
  assert.equal(summary.identityMismatchCount, 0);
  assert.equal(summary.sessionWindow.startedAt, atIso(T0));
  assert.equal(summary.sessionWindow.endedAt, atIso(T0 + 5000));
  assert.equal(JSON.stringify(summary).includes('diagnostic'), false);
});

test('createJournal validates its inputs', () => {
  assert.throws(() => createJournal({ now: T0, target: { alias: 'x' } }), (err) => err.code === 'journal/incident_required');
  assert.throws(() => createJournal({ incidentId: 'a', now: T0, target: {} }), (err) => err.code === 'journal/target_required');
  assert.throws(() => createJournal({ incidentId: 'a', target: { alias: 'x' } }), (err) => err.code === 'journal/now_required');
  const j = newJournal();
  assert.equal(j.target.alias, 'vanthor-intel-worker');
  assert.equal(j.target.resolvedIp, '192.168.1.196');
  assert.deepEqual(j.window, WINDOW);
  assert.equal(j.policy.hostKeyPolicy, 'strict_fail_closed');
});

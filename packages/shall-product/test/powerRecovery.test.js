import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  POWER_RECOVERY_SCHEMA,
  POWER_RECOVERY_VERSION,
  POWER_RECOVERY_READINESS_SCHEMA,
  POWER_RECOVERY_STATES,
  POWER_RECOVERY_WAKE_PROGRESSION,
  POWER_RECOVERY_MODELS,
  POWER_RECOVERY_CAPABILITIES,
  POWER_RECOVERY_CHECK_DEFINITIONS,
  POWER_RECOVERY_SCOPES,
  POWER_RECOVERY_THRESHOLDS,
  POWER_RECOVERY_WATCHDOG_POLICY,
  POWER_RECOVERY_NON_IDEMPOTENT_EFFECTS,
  POWER_RECOVERY_LIMITS,
  PowerRecoveryError,
  evaluateRelay,
  evaluatePowerReadiness,
  derivePowerState,
  evaluatePowerCommand,
  createPowerCommandLedger,
  evaluatePowerThresholds,
  planWatchdogRecovery,
  evaluateWorkloadTransfer,
  buildPowerRecoveryMatrix,
  accountIsolationKey,
  isSameAccount,
} from '../src/powerRecovery.js';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const NOW_ISO = new Date(T0).toISOString();
const ACCOUNT = Object.freeze({ issuer: 'https://accounts.google.com', subject: 'sub-owner-a' });
const DEVICE_ID = 'device-intel-1';
const WORKSPACE_ID = 'ws-1';
const INTEL = 'macbook-pro-16-2019-intel';
const M5 = 'macbook-pro-m5-pro';

const modelById = (id) => POWER_RECOVERY_MODELS.find((m) => m.id === id);
const hasReason = (result, code) => result.reasons.some((r) => r.code === code);
const reasonCodes = (result) => result.reasons.map((r) => r.code);

function factsFor(modelId = INTEL) {
  const model = modelById(modelId) ?? POWER_RECOVERY_MODELS[0];
  return {
    architecture: {
      platform: model.platform,
      architecture: model.architecture,
      ...(model.modelIdentifier ? { modelIdentifier: model.modelIdentifier } : {}),
    },
    os: { name: model.platform, version: '1.0', supported: true, securitySupported: true },
    agents: [{ id: 'shall-agent', installed: true, compatible: true }],
    tools: [{ id: 'git', installed: true, compatible: true }],
    battery: { present: true, health: 'normal' },
    power: { present: true, acConnected: true, batteryPercent: 80 },
    thermal: { pressure: 'nominal', temperatureC: 50 },
    resource: { memoryFreePercent: 40, diskFreePercent: 30 },
    network: { adapters: [{ type: 'wifi', connected: true }, { type: 'ethernet', connected: true }] },
    wake: { wolSupported: true, acRestoreSupported: true },
    lid: { closed: false, clamshellMode: false, externalDisplayConnected: true },
    login: { fileVaultEnabled: true, loginRequiredAfterSleep: true, autoLoginEnabled: false },
    relay: {
      kind: 'independent-lan-relay',
      independent: true,
      alwaysOn: true,
      trusted: true,
      available: true,
      publicPortsExposed: false,
      lastHeartbeatAt: NOW_ISO,
    },
    heartbeat: { at: NOW_ISO, state: 'ready' },
    activeWork: [{ id: 'job-1', state: 'running' }],
    lastSuccessfulTest: { at: NOW_ISO, kind: 'synthetic', passed: true },
  };
}

function evidenceFor(modelId = INTEL, overrides = {}) {
  const model = modelById(modelId);
  return [{
    kind: 'hardware',
    modelId,
    architecture: model.architecture,
    buildArchitecture: model.architecture,
    passed: true,
    at: NOW_ISO,
    ...overrides,
  }];
}

function readinessFor(modelId = INTEL, factsOverrides = {}, evidence = evidenceFor(modelId)) {
  return evaluatePowerReadiness({ modelId, facts: { ...factsFor(modelId), ...factsOverrides }, evidence }, { now: T0 });
}

const fullReadiness = () => readinessFor();

function baseContext() {
  return {
    now: T0,
    authorization: {
      issuer: ACCOUNT.issuer,
      subject: ACCOUNT.subject,
      deviceId: DEVICE_ID,
      scopes: Object.values(POWER_RECOVERY_SCOPES),
      workspaceIds: [WORKSPACE_ID],
      pairing: {
        id: 'pair-1',
        kind: 'qr',
        oneTime: true,
        consumedAt: T0 - 120_000,
        expiresAt: T0 - 60_000,
        deviceId: DEVICE_ID,
        account: ACCOUNT,
      },
      unlinkedAt: null,
      revokedAt: null,
    },
    target: { deviceId: DEVICE_ID },
    readiness: fullReadiness(),
    state: 'sleep',
    power: { present: true, acConnected: true, batteryPercent: 80 },
    wake: { wolSupported: true, acRestoreSupported: true },
    relay: factsFor().relay,
    drain: { completed: true, remainingJobs: 0 },
    ledger: createPowerCommandLedger(),
  };
}

function contextFor(capability, overrides = {}) {
  const base = baseContext();
  const state = capability === 'wake' ? 'sleep' : capability === 'ac_restore' ? 'confirmed_off' : 'ready';
  const context = { ...base, state };
  if (capability === 'ac_restore') context.power = { present: true, acConnected: true, batteryPercent: 0 };
  return { ...context, ...overrides };
}

function requestFor(capability, overrides = {}) {
  const commandId = overrides.commandId ?? `cmd-${capability}-1`;
  const request = {
    commandId,
    capability,
    deviceId: DEVICE_ID,
    account: { ...ACCOUNT },
    explicitOptIn: true,
    expiresAt: T0 + 60_000,
  };
  if (capability === 'workload_transfer') request.workspaceId = WORKSPACE_ID;
  if (capability !== 'diagnostics' && overrides.confirmation === undefined) {
    request.confirmation = { kind: 'step_up', commandId, confirmedAt: T0 - 10_000 };
  }
  return { ...request, ...overrides };
}

function runCommand(capability, requestOverrides = {}, contextOverrides = {}) {
  return evaluatePowerCommand(requestFor(capability, requestOverrides), contextFor(capability, contextOverrides));
}

function baseTransfer(overrides = {}) {
  const targetReadiness = fullReadiness();
  return {
    work: {
      id: 'work-1',
      kind: 'portable',
      fencingToken: 4,
      checkpoint: { id: 'cp-1', complete: true },
      effects: [{ id: 'e-1', kind: 'write', status: 'confirmed_not_applied' }],
    },
    source: { deviceId: 'intel-source', account: { ...ACCOUNT }, writerEpoch: 4 },
    target: {
      deviceId: 'm5-target',
      account: { ...ACCOUNT },
      eligible: true,
      authorized: true,
      state: 'ready',
      scopes: [POWER_RECOVERY_SCOPES.WORKLOAD_TRANSFER],
      readiness: targetReadiness,
      fencingEpoch: 2,
      appliedEffectIds: [],
    },
    reconciled: true,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Purity / static scope
// ---------------------------------------------------------------------------

test('PURITY: zero imports and no OS/network/process APIs; reports stay JSON-safe and frozen', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/powerRecovery.js', import.meta.url)), 'utf8');
  assert.equal(/^\s*import\b/m.test(source), false, 'module must not import anything');
  assert.equal(/\bimport\s*\(/.test(source), false, 'module must not dynamic-import');
  for (const forbidden of [
    'child_process',
    'node:http',
    'node:https',
    'node:net',
    'node:dgram',
    'node:os',
    'node:fs',
    'XMLHttpRequest',
    'WebSocket',
    'execFile',
    'execSync',
    'spawnSync',
    'fetch(',
  ]) {
    assert.equal(source.includes(forbidden), false, `module must not reference ${forbidden}`);
  }
  assert.equal(POWER_RECOVERY_SCHEMA, 'shall.powerRecovery.v1');
  assert.equal(POWER_RECOVERY_VERSION, 1);
  assert.deepEqual(POWER_RECOVERY_LIMITS, {
    syntheticOnly: true,
    probesPerformed: false,
    realPowerActions: 0,
    realNetworkActions: 0,
    hardwareEvidenceRequiredForSupported: true,
    syntheticEvidencePromotesHardware: false,
    woLEqualsColdBoot: false,
    bootPromiseWithoutPower: false,
    publicPortsAllowed: false,
    delayedDestructiveCommandsAllowed: false,
    forcedPowerCutsAllowed: false,
    securityBypassAllowed: false,
  });

  const report = fullReadiness();
  assert.equal(Object.isFrozen(report), true);
  assert.equal(Object.isFrozen(report.checks[0]), true);
  assert.equal(Object.isFrozen(report.capabilities[0]), true);
  assert.equal(report.probesPerformed, false);
  assert.equal(report.syntheticOnly, true);
  assert.deepEqual(JSON.parse(JSON.stringify(report)).verdict, report.verdict);
});

// ---------------------------------------------------------------------------
// PWR-02 / PWR-READY: explicit per-model catalog
// ---------------------------------------------------------------------------

test('MODELS: Intel x86_64 is an explicit secondary candidate; M5 Pro + future Mac mini/Linux/Windows are named', () => {
  assert.deepEqual(
    POWER_RECOVERY_MODELS.map((m) => m.id),
    [INTEL, M5, 'mac-mini-future', 'linux-host-future', 'windows-host-future'],
  );
  const intel = modelById(INTEL);
  assert.equal(intel.architecture, 'x86_64');
  assert.equal(intel.modelIdentifier, 'MacBookPro16,1');
  assert.equal(intel.role, 'secondary-worker-candidate');
  assert.equal(intel.inheritsAppleSiliconStartupBehavior, false);
  assert.equal(intel.startupBehaviorIsolation, 'intel-x86_64-evidence-only');
  assert.match(intel.buildRequirement, /x86_64/);
  assert.equal(modelById(M5).architecture, 'arm64');
  assert.equal(modelById(M5).role, 'primary-worker-candidate');
  assert.equal(modelById('mac-mini-future').role, 'future-candidate');
  assert.equal(modelById('linux-host-future').platform, 'linux');
  assert.equal(modelById('windows-host-future').platform, 'windows');
  for (const model of POWER_RECOVERY_MODELS) assert.notEqual(model.architecture, undefined);
});

test('READINESS: no facts/evidence is honestly untested (never supported, never ready)', () => {
  const report = evaluatePowerReadiness({ modelId: INTEL }, { now: T0 });
  assert.equal(report.schema, POWER_RECOVERY_READINESS_SCHEMA);
  assert.equal(report.verdict, 'untested');
  assert.equal(report.model.supportStatus, 'untested');
  assert.equal(report.checks.length, POWER_RECOVERY_CHECK_DEFINITIONS.length);
  assert.equal(report.checks.length, 12);
  assert.equal(report.checks.every((c) => c.status === 'untested'), true);
  assert.equal(report.capabilities.length, 9);
  assert.equal(report.capabilities.every((c) => c.status === 'untested'), true);
  assert.deepEqual(report.summary.checks, { supported: 0, unsupported: 0, untested: 12, total: 12 });
  assert.equal(report.restrictions.includes('hardware_evidence_pending'), true);
  assert.equal(report.restrictions.includes('wol_is_not_cold_boot'), true);
  assert.equal(report.asOf, NOW_ISO);
});

test('READINESS: fully injected matching Intel facts + own hardware evidence is ready (12/12 checks, 9/9 capabilities)', () => {
  const report = fullReadiness();
  assert.equal(report.verdict, 'ready');
  assert.equal(report.model.supportStatus, 'supported');
  assert.equal(report.model.architecture, 'x86_64');
  assert.equal(report.summary.checks.supported, 12);
  assert.equal(report.summary.capabilities.supported, 9);
  assert.equal(report.capabilities.every((c) => c.status === 'supported'), true);
  assert.deepEqual(report.capabilities.map((c) => c.id), [
    'wake', 'ac_restore', 'keep_awake', 'lock', 'sleep', 'restart', 'shutdown', 'diagnostics', 'workload_transfer',
  ]);
  // Display surfaces required by PWR-03.
  assert.equal(report.heartbeat.state, 'ready');
  assert.equal(report.activeWork.length, 1);
  assert.equal(report.power.batteryPercent, 80);
  assert.equal(report.lastSuccessfulTest.kind, 'synthetic');
  assert.ok(report.restrictions.includes('login_or_filevault_required_after_boot'));
  // Bilingual labels + help ids for every check/capability.
  assert.equal(report.help.language, 'en');
  assert.equal(report.help.ids.length, 12 + 9);
  for (const check of report.checks) {
    assert.ok(check.label.en.length > 0);
    assert.ok(check.label.ar.length > 0);
    assert.ok(report.help.ids.includes(check.helpId));
  }
  for (const cap of report.capabilities) {
    assert.ok(cap.label.en.length > 0 && cap.label.ar.length > 0);
  }
  const ar = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(), evidence: evidenceFor() }, { now: T0, language: 'ar' });
  assert.equal(ar.help.language, 'ar');
});

test('READINESS: Apple Silicon evidence never promotes Intel; Intel needs its own x86_64 build and test evidence', () => {
  // Apple Silicon evidence offered for the Intel model.
  const crossModel = evaluatePowerReadiness({
    modelId: INTEL,
    facts: factsFor(INTEL),
    evidence: [{ kind: 'hardware', modelId: M5, architecture: 'arm64', buildArchitecture: 'arm64', passed: true }],
  }, { now: T0 });
  assert.equal(crossModel.model.supportStatus, 'untested');
  assert.equal(crossModel.model.evidence.rejected.some((r) => r.code === 'evidence_model_mismatch'), true);
  assert.equal(crossModel.verdict, 'untested');

  // Same model id but an arm64 architecture claim for the x86_64 profile is rejected.
  const wrongArch = evaluatePowerReadiness({
    modelId: INTEL,
    facts: factsFor(INTEL),
    evidence: [{ kind: 'hardware', modelId: INTEL, architecture: 'arm64', buildArchitecture: 'arm64', passed: true }],
  }, { now: T0 });
  assert.equal(wrongArch.model.supportStatus, 'untested');
  assert.equal(wrongArch.model.evidence.rejected.some((r) => r.code === 'architecture_mismatch'), true);

  // Correct architecture but an arm64-only artifact build is incompatible.
  const wrongBuild = evaluatePowerReadiness({
    modelId: INTEL,
    facts: factsFor(INTEL),
    evidence: evidenceFor(INTEL, { buildArchitecture: 'arm64' }),
  }, { now: T0 });
  assert.equal(wrongBuild.model.supportStatus, 'untested');
  assert.equal(wrongBuild.model.evidence.rejected.some((r) => r.code === 'build_architecture_incompatible'), true);
  assert.equal(wrongBuild.verdict, 'untested');

  // A universal build still needs the x86_64 hardware test pass for the Intel row.
  const universal = evaluatePowerReadiness({
    modelId: INTEL,
    facts: factsFor(INTEL),
    evidence: evidenceFor(INTEL, { buildArchitecture: 'universal' }),
  }, { now: T0 });
  assert.equal(universal.model.supportStatus, 'supported');

  // M5 Pro with its own arm64 evidence is supported — separately.
  const m5 = readinessFor(M5);
  assert.equal(m5.model.supportStatus, 'supported');
  assert.equal(m5.verdict, 'ready');
  assert.equal(m5.model.architecture, 'arm64');
});

test('READINESS: synthetic evidence never promotes hardware; failed hardware evidence is unsupported', () => {
  const synthetic = evaluatePowerReadiness({
    modelId: INTEL,
    facts: factsFor(INTEL),
    evidence: evidenceFor(INTEL, { kind: 'synthetic' }),
  }, { now: T0 });
  assert.equal(synthetic.model.supportStatus, 'untested');
  assert.equal(synthetic.model.evidence.rejected.some((r) => r.code === 'synthetic_evidence_not_hardware'), true);
  assert.equal(synthetic.verdict, 'untested');
  assert.equal(synthetic.capabilities.every((c) => c.status === 'untested'), true);

  const failed = evaluatePowerReadiness({
    modelId: INTEL,
    facts: factsFor(INTEL),
    evidence: evidenceFor(INTEL, { passed: false }),
  }, { now: T0 });
  assert.equal(failed.model.supportStatus, 'unsupported');
  assert.equal(failed.verdict, 'unsupported');
  assert.equal(failed.capabilities.every((c) => c.status === 'unsupported'), true);
});

test('READINESS: unknown model stays untested; explicit unsupported facts surface with reasons', () => {
  const unknown = evaluatePowerReadiness({ modelId: 'mystery-host', facts: factsFor(INTEL) }, { now: T0 });
  assert.equal(unknown.model.id, null);
  assert.equal(unknown.model.supportStatus, 'untested');
  assert.equal(unknown.model.statusReason, 'model_not_in_catalog');
  assert.equal(unknown.verdict, 'untested');

  const facts = factsFor();
  const bad = evaluatePowerReadiness({
    modelId: INTEL,
    facts: {
      ...facts,
      battery: { present: true, health: 'service_recommended' },
      power: { present: true, acConnected: false, batteryPercent: 30 },
      thermal: { pressure: 'critical', temperatureC: 109 },
      network: { adapters: [{ type: 'wifi', connected: false }] },
      wake: { wolSupported: false, acRestoreSupported: false },
      lid: { closed: true, clamshellMode: false, externalDisplayConnected: false },
      login: { fileVaultEnabled: false },
      relay: { ...facts.relay, publicPortsExposed: true },
    },
    evidence: evidenceFor(),
  }, { now: T0 });
  const byId = Object.fromEntries(bad.checks.map((c) => [c.id, c]));
  assert.equal(byId.battery_health.status, 'unsupported');
  assert.equal(byId.battery_health.reason, 'battery_service_recommended');
  assert.equal(byId.ac_power.status, 'unsupported');
  assert.equal(byId.thermal_resource.status, 'unsupported');
  assert.equal(byId.network_adapter.status, 'unsupported');
  assert.equal(byId.wake_settings.status, 'unsupported');
  assert.equal(byId.lid.status, 'unsupported');
  assert.equal(byId.login_filevault.status, 'unsupported');
  assert.equal(byId.login_filevault.reason, 'filevault_not_enabled');
  assert.equal(byId.independent_relay.status, 'unsupported');
  assert.equal(byId.independent_relay.reason, 'public_ports_forbidden');
  // Missing facts are never silently upgraded.
  const missing = evaluatePowerReadiness({ modelId: INTEL, facts: { os: { supported: true } } }, { now: T0 });
  assert.equal(missing.checks.find((c) => c.id === 'os_security').status, 'untested');
  assert.equal(missing.checks.find((c) => c.id === 'architecture').status, 'untested');
});

test('RELAY: only a trusted independent always-on relay without public ports is usable for wake', () => {
  const good = evaluateRelay(factsFor().relay, { now: T0 });
  assert.equal(good.status, 'supported');
  assert.equal(good.usableForWake, true);
  assert.equal(good.reasons.length, 0);
  assert.equal(good.heartbeatFresh, true);

  assert.equal(evaluateRelay(undefined, { now: T0 }).status, 'untested');
  assert.equal(evaluateRelay(undefined, { now: T0 }).usableForWake, false);

  // F5: freshness needs an injected clock AND a present heartbeat; neither is assumed.
  const noClock = evaluateRelay(factsFor().relay);
  assert.equal(noClock.status, 'untested');
  assert.equal(noClock.usableForWake, false);
  assert.equal(hasReason(noClock, 'relay_clock_missing'), true);
  assert.equal(hasReason(noClock, 'relay_heartbeat_stale'), false);

  const noHeartbeat = evaluateRelay({ ...factsFor().relay, lastHeartbeatAt: undefined }, { now: T0 });
  assert.equal(noHeartbeat.status, 'untested');
  assert.equal(noHeartbeat.usableForWake, false);
  assert.equal(hasReason(noHeartbeat, 'relay_heartbeat_missing'), true);
  assert.equal(noHeartbeat.heartbeatFresh, false);

  const publicPorts = evaluateRelay({ ...factsFor().relay, publicPortsExposed: true }, { now: T0 });
  assert.equal(publicPorts.status, 'unsupported');
  assert.equal(hasReason(publicPorts, 'public_ports_forbidden'), true);
  assert.equal(publicPorts.usableForWake, false);

  // Every public-port alias and every trust flag goes through the same verdict.
  for (const override of [{ publicPort: true }, { portForwarding: true }, { publicPorts: ['443'] }]) {
    const alias = evaluateRelay({ ...factsFor().relay, ...override }, { now: T0 });
    assert.equal(alias.status, 'unsupported');
    assert.equal(hasReason(alias, 'public_ports_forbidden'), true);
    assert.equal(alias.usableForWake, false);
  }

  const down = evaluateRelay({ ...factsFor().relay, available: false }, { now: T0 });
  assert.equal(down.status, 'unsupported');
  assert.equal(hasReason(down, 'relay_unavailable'), true);

  const untrusted = evaluateRelay({ ...factsFor().relay, trusted: false }, { now: T0 });
  assert.equal(untrusted.status, 'unsupported');
  assert.equal(hasReason(untrusted, 'relay_untrusted'), true);

  const notIndependent = evaluateRelay({ ...factsFor().relay, independent: false }, { now: T0 });
  assert.equal(notIndependent.status, 'unsupported');
  assert.equal(hasReason(notIndependent, 'relay_not_independent'), true);

  const stale = evaluateRelay({ ...factsFor().relay, lastHeartbeatAt: new Date(T0 - 600_000).toISOString() }, { now: T0 });
  assert.equal(stale.status, 'untested');
  assert.equal(hasReason(stale, 'relay_heartbeat_stale'), true);
  assert.equal(stale.usableForWake, false);

  const incomplete = evaluateRelay({ kind: 'independent-lan-relay', available: true }, { now: T0 });
  assert.equal(incomplete.status, 'untested');
});

// ---------------------------------------------------------------------------
// PWR-05 / PWR-STATE: honest state model
// ---------------------------------------------------------------------------

test('STATE: all seven honest states exist; relay-down and both-asleep never look ready', () => {
  assert.deepEqual([...POWER_RECOVERY_STATES], [
    'unreachable', 'sleep', 'wake_requested', 'booting', 'login_or_filevault_required', 'ready', 'confirmed_off',
  ]);
  assert.deepEqual([...POWER_RECOVERY_WAKE_PROGRESSION], ['sleep', 'wake_requested', 'booting', 'login_or_filevault_required', 'ready']);

  const relayDown = derivePowerState({
    relay: { ...factsFor().relay, available: false },
    host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: NOW_ISO },
    health: { authenticated: true, ok: true, checkedAt: NOW_ISO },
  }, { now: T0 });
  assert.equal(relayDown.state, 'unreachable');
  assert.equal(relayDown.reason, 'relay_unavailable');
  assert.equal(relayDown.relayAvailable, false);
  assert.equal(relayDown.authenticatedHealth, true);

  const bothAsleep = derivePowerState({
    relay: { ...factsFor().relay },
    host: { reachable: false, reportedState: 'unknown', lastHeartbeatAt: new Date(T0 - 600_000).toISOString() },
  }, { now: T0 });
  assert.equal(bothAsleep.state, 'unreachable');
  assert.equal(bothAsleep.reason, 'heartbeat_stale');

  const neither = derivePowerState({ host: { reachable: false } }, { now: T0 });
  assert.equal(neither.state, 'unreachable');
  assert.equal(neither.reason, 'no_fresh_evidence');

  const sleep = derivePowerState({
    relay: factsFor().relay,
    host: { reachable: true, reportedState: 'sleep', lastHeartbeatAt: NOW_ISO },
  }, { now: T0 });
  assert.equal(sleep.state, 'sleep');
  assert.equal(sleep.reason, 'host_reported_sleep');
});

test('STATE: wake_requested → booting → login/FileVault → ready(authenticated health); no shortcut to ready', () => {
  const relay = factsFor().relay;
  const wakeRequest = { requestedAt: new Date(T0 - 10_000).toISOString(), expiresAt: new Date(T0 + 60_000).toISOString() };

  const requested = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'sleep', lastHeartbeatAt: NOW_ISO },
    wakeRequest,
  }, { now: T0 });
  assert.equal(requested.state, 'wake_requested');
  assert.equal(requested.wakeRequest.active, true);

  const expired = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'sleep', lastHeartbeatAt: NOW_ISO },
    wakeRequest: { requestedAt: new Date(T0 - 120_000).toISOString(), expiresAt: new Date(T0 - 1_000).toISOString() },
  }, { now: T0 });
  assert.equal(expired.state, 'sleep');
  assert.equal(expired.wakeRequest.active, false);

  const booting = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'booting', lastHeartbeatAt: NOW_ISO },
    wakeRequest: { ...wakeRequest, acknowledgedAt: NOW_ISO },
  }, { now: T0 });
  assert.equal(booting.state, 'booting');

  const awakeNoHealth = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: NOW_ISO },
  }, { now: T0 });
  assert.equal(awakeNoHealth.state, 'booting');
  assert.equal(awakeNoHealth.reason, 'awaiting_authenticated_health');
  assert.equal(awakeNoHealth.authenticatedHealth, false);

  const unauthenticated = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: NOW_ISO },
    health: { authenticated: false, ok: true, checkedAt: NOW_ISO },
  }, { now: T0 });
  assert.equal(unauthenticated.state, 'booting');

  const login = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: NOW_ISO },
    login: { loginWindow: true },
  }, { now: T0 });
  assert.equal(login.state, 'login_or_filevault_required');

  const fileVault = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: NOW_ISO },
    login: { fileVaultLocked: true },
  }, { now: T0 });
  assert.equal(fileVault.state, 'login_or_filevault_required');

  const ready = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: NOW_ISO },
    health: { authenticated: true, ok: true, checkedAt: NOW_ISO },
  }, { now: T0 });
  assert.equal(ready.state, 'ready');
  assert.equal(ready.reason, 'authenticated_health_check');
  assert.equal(ready.confidence, 'confirmed');

  const staleHealth = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: NOW_ISO },
    health: { authenticated: true, ok: true, checkedAt: new Date(T0 - 600_000).toISOString() },
  }, { now: T0 });
  assert.notEqual(staleHealth.state, 'ready');
});

test('STATE: confirmed_off needs fresh confirmation; WoL is not a cold boot and no boot is promised without power', () => {
  const awakePower = { present: true, acConnected: true, batteryPercent: 80 };
  const offObs = {
    host: { reachable: false, reportedState: 'off' },
    off: { confirmedAt: new Date(T0 - 30_000).toISOString(), evidence: 'synthetic-fixture' },
    power: awakePower,
    wake: { wolSupported: true, acRestoreSupported: true },
    relay: factsFor().relay,
  };
  const off = derivePowerState(offObs, { now: T0 });
  assert.equal(off.state, 'confirmed_off');
  assert.equal(off.reason, 'off_confirmed');
  assert.equal(off.boot.canColdBoot, true);
  assert.equal(off.boot.canWakeFromSleep, false);
  assert.equal(off.boot.wolIsColdBoot, false);
  assert.equal(off.boot.guaranteesBoot, false);

  const reportedOffOnly = derivePowerState({
    host: { reachable: false, reportedState: 'off', lastHeartbeatAt: new Date(T0 - 600_000).toISOString() },
  }, { now: T0 });
  assert.equal(reportedOffOnly.state, 'unreachable');
  assert.equal(reportedOffOnly.reason, 'off_not_confirmed');

  const staleOff = derivePowerState({
    ...offObs,
    off: { confirmedAt: new Date(T0 - 24 * 60 * 60_000).toISOString(), evidence: 'old' },
  }, { now: T0 });
  assert.equal(staleOff.state, 'unreachable');

  const noPower = derivePowerState({
    ...offObs,
    power: { present: false, acConnected: false, batteryPercent: 0 },
  }, { now: T0 });
  assert.equal(noPower.boot.canBoot, false);
  assert.equal(noPower.boot.canColdBoot, false);
  assert.equal(noPower.boot.notes.includes('no_power_no_boot_claim'), true);
  assert.equal(noPower.boot.guaranteesBoot, false);

  const sleepWithWol = derivePowerState({
    relay: factsFor().relay,
    host: { reachable: true, reportedState: 'sleep', lastHeartbeatAt: NOW_ISO },
    power: awakePower,
    wake: { wolSupported: true, acRestoreSupported: false },
  }, { now: T0 });
  assert.equal(sleepWithWol.state, 'sleep');
  assert.equal(sleepWithWol.boot.canWakeFromSleep, true);
  assert.equal(sleepWithWol.boot.canColdBoot, false);
  assert.equal(sleepWithWol.boot.wolIsColdBoot, false);
  assert.equal(sleepWithWol.boot.guaranteesBoot, false);

  // Without a connected charging path a WoL claim is not a cold boot path either.
  const offNoRestore = derivePowerState({
    ...offObs,
    wake: { wolSupported: true, acRestoreSupported: false },
  }, { now: T0 });
  assert.equal(offNoRestore.boot.canColdBoot, false);
  assert.equal(offNoRestore.boot.guaranteesBoot, false);
});

test('STATE: stale heartbeat / missing clock behave honestly; clock is injected, never read ambiently', () => {
  const stale = derivePowerState({
    host: { reachable: true, reportedState: 'sleep', lastHeartbeatAt: new Date(T0 - 600_000).toISOString() },
  }, { now: T0 });
  assert.equal(stale.state, 'unreachable');
  assert.equal(stale.reason, 'heartbeat_stale');
  assert.equal(stale.hostReachable, false);

  assert.throws(
    () => derivePowerState({ host: { reachable: true, reportedState: 'sleep' } }),
    (error) => error instanceof PowerRecoveryError && error.code === 'powerRecovery/now-required',
  );
  assert.throws(() => evaluatePowerCommand({}, {}), (error) => error instanceof PowerRecoveryError && error.code === 'powerRecovery/now-required');
});

// ---------------------------------------------------------------------------
// PWR-04 / PWR-CMD: capability-gated command authorization
// ---------------------------------------------------------------------------

test('COMMAND: in a fully proven fixture every one of the nine capabilities authorizes with opt-in/scope/step-up/state/drain', () => {
  for (const capability of POWER_RECOVERY_CAPABILITIES) {
    const result = runCommand(capability.id);
    assert.equal(result.decision, 'allowed', `${capability.id}: ${reasonCodes(result).join(',')}`);
    assert.equal(result.allowed, true);
    assert.deepEqual(result.reasons, []);
    assert.ok(result.grant);
    assert.equal(result.grant.capability, capability.id);
    assert.equal(result.grant.scope, capability.scope);
    assert.equal(result.grant.expiresAt, new Date(T0 + 60_000).toISOString());
    assert.equal(result.grant.executeImmediately, true);
    assert.equal(result.grant.maxUses, 1);
    assert.equal(result.grant.stepUpVerified, capability.stepUpRequired);
    assert.equal(result.grant.drainCompletedBeforeExecute, capability.requiresDrain);
    assert.ok(result.grant.limitations.includes('synthetic_only'));
    assert.ok(result.grant.limitations.includes('no_live_action_performed'));
    assert.equal(result.grant.limitations.includes('immediate_only'), true);
    assert.equal(result.audit.decision, 'allowed');
    assert.equal(result.ledger.seen.at(-1).commandId, `cmd-${capability.id}-1`);
  }
});

test('COMMAND: explicit opt-in is mandatory for every capability', () => {
  const result = runCommand('wake', { explicitOptIn: false });
  assert.equal(result.allowed, false);
  assert.equal(hasReason(result, 'explicit_opt_in_required'), true);
  assert.equal(result.grant, null);
  const omitted = runCommand('diagnostics', { explicitOptIn: undefined });
  assert.equal(omitted.allowed, false);
  assert.equal(hasReason(omitted, 'explicit_opt_in_required'), true);
});

test('COMMAND: device scope + workspace scope are mandatory; workspace transfer needs the workspaceId', () => {
  const context = baseContext();
  const noWakeScope = context.authorization.scopes.filter((s) => s !== POWER_RECOVERY_SCOPES.WAKE);
  const noScope = evaluatePowerCommand(requestFor('wake'), {
    ...contextFor('wake'),
    authorization: { ...context.authorization, scopes: noWakeScope },
  });
  assert.equal(noScope.allowed, false);
  assert.equal(hasReason(noScope, 'missing_scope'), true);

  const missingWorkspace = runCommand('workload_transfer', { workspaceId: undefined });
  assert.equal(missingWorkspace.allowed, false);
  assert.equal(hasReason(missingWorkspace, 'workspace_id_required'), true);

  const wrongWorkspace = runCommand('workload_transfer', { workspaceId: 'ws-other' });
  assert.equal(wrongWorkspace.allowed, false);
  assert.equal(hasReason(wrongWorkspace, 'workspace_scope_missing'), true);

  const noWsScope = runCommand('workload_transfer', {}, {
    authorization: { ...baseContext().authorization, workspaceIds: [] },
  });
  assert.equal(noWsScope.allowed, false);
  assert.equal(hasReason(noWsScope, 'workspace_scope_missing'), true);
});

test('COMMAND: step-up confirmation must be a fresh step_up bound to this command id (diagnostics exempt)', () => {
  const missing = runCommand('restart', { confirmation: undefined });
  assert.equal(hasReason(missing, 'step_up_confirmation_required'), true);

  const wrongKind = runCommand('restart', { confirmation: { kind: 'confirm', commandId: 'cmd-restart-1', confirmedAt: T0 - 1_000 } });
  assert.equal(hasReason(wrongKind, 'step_up_confirmation_required'), true);

  const mismatch = runCommand('restart', { confirmation: { kind: 'step_up', commandId: 'other-cmd', confirmedAt: T0 - 1_000 } });
  assert.equal(hasReason(mismatch, 'step_up_confirmation_mismatch'), true);

  const stale = runCommand('restart', {
    confirmation: { kind: 'step_up', commandId: 'cmd-restart-1', confirmedAt: T0 - 10 * 60_000 },
  });
  assert.equal(hasReason(stale, 'step_up_confirmation_stale'), true);

  const future = runCommand('restart', {
    confirmation: { kind: 'step_up', commandId: 'cmd-restart-1', confirmedAt: T0 + 60_000 },
  });
  assert.equal(hasReason(future, 'step_up_confirmation_in_future'), true);

  const expired = runCommand('restart', {
    confirmation: { kind: 'step_up', commandId: 'cmd-restart-1', confirmedAt: T0 - 1_000, expiresAt: T0 - 1 },
  });
  assert.equal(hasReason(expired, 'step_up_confirmation_expired'), true);

  // diagnostics is the deliberate read-only exception: no step-up required.
  const diagnostics = runCommand('diagnostics');
  assert.equal(diagnostics.allowed, true);
  assert.equal(diagnostics.grant.stepUpVerified, false);
});

test('COMMAND: account isolation by issuer+subject — cross-account, missing account or missing authorization refused', () => {
  const crossSubject = runCommand('lock', { account: { ...ACCOUNT, subject: 'sub-owner-b' } });
  assert.equal(crossSubject.allowed, false);
  assert.equal(hasReason(crossSubject, 'account_mismatch'), true);

  const crossIssuer = runCommand('lock', { account: { ...ACCOUNT, issuer: 'https://evil.example' } });
  assert.equal(hasReason(crossIssuer, 'account_mismatch'), true);

  const missingSubject = runCommand('lock', { account: { issuer: ACCOUNT.issuer } });
  assert.equal(hasReason(missingSubject, 'account_isolation_required'), true);

  const noAuth = runCommand('lock', {}, { authorization: undefined });
  assert.equal(hasReason(noAuth, 'authorization_required'), true);

  assert.equal(accountIsolationKey(ACCOUNT), accountIsolationKey({ ...ACCOUNT }));
  assert.notEqual(accountIsolationKey(ACCOUNT), accountIsolationKey({ ...ACCOUNT, issuer: 'other' }));
  assert.equal(isSameAccount({ ...ACCOUNT }, null), false);
  assert.equal(isSameAccount(ACCOUNT, ACCOUNT), true);
});

test('COMMAND: inherited one-time pairing, scopes, offline unlink and revocation all close the gate', () => {
  const base = baseContext();
  const pairingOverrides = (patch) => ({
    authorization: { ...base.authorization, pairing: { ...base.authorization.pairing, ...patch } },
  });

  const notOneTime = runCommand('lock', {}, pairingOverrides({ oneTime: false }));
  assert.equal(hasReason(notOneTime, 'pairing_not_one_time'), true);
  const notRedeemed = runCommand('lock', {}, pairingOverrides({ consumedAt: undefined }));
  assert.equal(hasReason(notRedeemed, 'pairing_not_redeemed'), true);
  const afterExpiry = runCommand('lock', {}, pairingOverrides({ consumedAt: T0 + 60_000 }));
  assert.equal(hasReason(afterExpiry, 'pairing_consumed_after_expiry'), true);
  const replayed = runCommand('lock', {}, pairingOverrides({ replayed: true }));
  assert.equal(hasReason(replayed, 'pairing_replayed'), true);
  const wrongDevice = runCommand('lock', {}, pairingOverrides({ deviceId: 'other-device' }));
  assert.equal(hasReason(wrongDevice, 'pairing_device_mismatch'), true);
  const wrongAccount = runCommand('lock', {}, pairingOverrides({ account: { issuer: ACCOUNT.issuer, subject: 'someone-else' } }));
  assert.equal(hasReason(wrongAccount, 'pairing_account_mismatch'), true);
  const noPairing = runCommand('lock', {}, { authorization: { ...base.authorization, pairing: undefined } });
  assert.equal(hasReason(noPairing, 'pairing_required'), true);

  // Offline unlink takes effect from the injected authorization facts without any online ack.
  const unlinked = runCommand('wake', {}, {
    authorization: { ...baseContext().authorization, unlinkedAt: new Date(T0 - 1_000).toISOString(), offline: true },
  });
  assert.equal(hasReason(unlinked, 'device_unlinked'), true);
  assert.equal(unlinked.allowed, false);

  const revoked = runCommand('wake', {}, {
    authorization: { ...baseContext().authorization, revokedAt: new Date(T0 - 1_000).toISOString() },
  });
  assert.equal(hasReason(revoked, 'device_revoked'), true);

  const stopped = runCommand('wake', {}, { stop: true });
  assert.equal(hasReason(stopped, 'stopped'), true);
});

test('COMMAND: no delayed commands, no forced power cut, no security bypass', () => {
  for (const key of ['notBefore', 'executeAt', 'scheduledAt', 'schedule', 'delayMs', 'delay', 'recurring']) {
    const result = runCommand('shutdown', { [key]: key === 'delayMs' ? 5_000 : '2026-12-23T10:05:00.000Z' });
    assert.equal(result.allowed, false, key);
    assert.equal(hasReason(result, 'delayed_commands_not_allowed'), true, key);
  }
  const delayedExecute = runCommand('shutdown', { execute: 'delayed' });
  assert.equal(hasReason(delayedExecute, 'delayed_commands_not_allowed'), true);
  const delayedConfirmation = runCommand('shutdown', {
    confirmation: { kind: 'step_up', commandId: 'cmd-shutdown-1', confirmedAt: T0 - 1_000, notBefore: T0 + 60_000 },
  });
  assert.equal(hasReason(delayedConfirmation, 'delayed_commands_not_allowed'), true);

  for (const flag of ['force', 'forcePowerCut', 'bypassLogin', 'bypassFileVault', 'skipSecurity', 'ignoreLid']) {
    const result = runCommand('shutdown', { [flag]: true });
    assert.equal(result.allowed, false, flag);
    assert.equal(hasReason(result, 'security_bypass_not_allowed'), true, flag);
  }
});

test('COMMAND: replay/dedupe and per-capability rate limit are enforced through a pure ledger', () => {
  const first = runCommand('wake');
  assert.equal(first.allowed, true);
  assert.equal(first.ledger.rate.wake.length, 1);

  const replay = evaluatePowerCommand(requestFor('wake'), contextFor('wake', { ledger: first.ledger }));
  assert.equal(replay.allowed, false);
  assert.equal(hasReason(replay, 'replay_duplicate'), true);
  assert.equal(replay.ledger.rate.wake.length, 1, 'a replay must not consume rate budget');

  // Fill the rest of the wake budget (max 6/hour): fresh ids, same ledger chain.
  let ledger = first.ledger;
  for (let i = 2; i <= 6; i += 1) {
    const commandId = `wake-budget-${i}`;
    const result = evaluatePowerCommand(
      requestFor('wake', { commandId, confirmation: { kind: 'step_up', commandId, confirmedAt: T0 - 1_000 } }),
      contextFor('wake', { ledger }),
    );
    assert.equal(result.allowed, true, `budget ${i}: ${reasonCodes(result).join(',')}`);
    ledger = result.ledger;
  }
  assert.equal(ledger.rate.wake.length, 6);

  const limited = evaluatePowerCommand(
    requestFor('wake', { commandId: 'wake-over-limit', confirmation: { kind: 'step_up', commandId: 'wake-over-limit', confirmedAt: T0 - 1_000 } }),
    contextFor('wake', { ledger }),
  );
  assert.equal(limited.allowed, false);
  assert.equal(hasReason(limited, 'rate_limited'), true);
  assert.equal(limited.retryAfterMs > 0, true);
  assert.equal(limited.ledger.rate.wake.length, 6);
  assert.equal(limited.audit.decision, 'refused');
  assert.ok(limited.ledger.audit.length >= 7);

  // The caller's ledger object is never mutated by the pure evaluator.
  const callerLedger = createPowerCommandLedger();
  const before = JSON.stringify(callerLedger);
  evaluatePowerCommand(requestFor('wake'), contextFor('wake', { ledger: callerLedger }));
  assert.equal(JSON.stringify(callerLedger), before);
});

test('COMMAND: drain-before-execute is mandatory for sleep/restart/shutdown and must really be complete', () => {
  for (const capability of ['sleep', 'restart', 'shutdown']) {
    const notDrained = runCommand(capability, {}, { drain: undefined });
    assert.equal(notDrained.allowed, false, capability);
    assert.equal(hasReason(notDrained, 'drain_required'), true, capability);

    const incomplete = runCommand(capability, {}, { drain: { completed: false, remainingJobs: 2 } });
    assert.equal(hasReason(incomplete, 'drain_required'), true, capability);

    const jobsLeft = runCommand(capability, {}, { drain: { completed: true, remainingJobs: 0 } });
    assert.equal(jobsLeft.allowed, true, `${capability}: ${reasonCodes(jobsLeft).join(',')}`);

    const leftover = runCommand(capability, {}, { drain: { completed: true, remainingJobs: 1 } });
    assert.equal(leftover.allowed, false);
    assert.equal(hasReason(leftover, 'drain_incomplete'), true, capability);
  }
  // lock does not need a drain.
  const lock = runCommand('lock', {}, { drain: undefined });
  assert.equal(lock.allowed, true);
});

test('COMMAND: state gate refuses invalid states, never bypasses login/FileVault, WoL cannot boot confirmed_off', () => {
  const wrongState = runCommand('wake', {}, { state: 'ready' });
  assert.equal(wrongState.allowed, false);
  assert.equal(hasReason(wrongState, 'state_not_allowed'), true);

  const wakeFromOff = runCommand('wake', {}, { state: 'confirmed_off' });
  assert.equal(wakeFromOff.allowed, false);
  assert.equal(hasReason(wakeFromOff, 'wol_is_not_cold_boot'), true);

  for (const capability of ['wake', 'lock', 'sleep', 'diagnostics', 'workload_transfer']) {
    const atLogin = runCommand(capability, {}, { state: 'login_or_filevault_required' });
    assert.equal(atLogin.allowed, false, capability);
    assert.equal(hasReason(atLogin, 'login_or_filevault_required_no_bypass'), true, capability);
  }

  const missingState = runCommand('sleep', {}, { state: undefined });
  assert.equal(missingState.allowed, false);
  assert.equal(hasReason(missingState, 'state_required'), true);

  const noAc = runCommand('keep_awake', {}, { power: { present: true, acConnected: false, batteryPercent: 90 } });
  assert.equal(noAc.allowed, false);
  assert.equal(hasReason(noAc, 'ac_required'), true);

  const noPower = runCommand('wake', {}, { power: { present: false, acConnected: false, batteryPercent: 0 } });
  assert.equal(hasReason(noPower, 'no_power_source'), true);

  const noWol = runCommand('wake', {}, { wake: { wolSupported: false, acRestoreSupported: true } });
  assert.equal(hasReason(noWol, 'wake_not_supported'), true);

  const relayDown = runCommand('wake', {}, { relay: { ...factsFor().relay, available: false } });
  assert.equal(hasReason(relayDown, 'relay_unavailable'), true);

  const noAcRestore = runCommand('ac_restore', {}, { wake: { wolSupported: true, acRestoreSupported: false } });
  assert.equal(hasReason(noAcRestore, 'ac_restore_not_supported'), true);
});

test('COMMAND: request expiry is required, short-lived and bounded per capability', () => {
  const missingExpiry = runCommand('wake', { expiresAt: undefined });
  assert.equal(hasReason(missingExpiry, 'request_expiry_required'), true);

  const expired = runCommand('wake', { expiresAt: T0 - 1 });
  assert.equal(hasReason(expired, 'request_expired'), true);

  const tooFar = runCommand('wake', { expiresAt: T0 + 10 * 60_000 });
  assert.equal(hasReason(tooFar, 'request_expiry_too_far'), true);

  const maxKeepAwake = runCommand('keep_awake', { expiresAt: T0 + 4 * 60 * 60_000 });
  assert.equal(maxKeepAwake.allowed, true);
  const overKeepAwake = runCommand('keep_awake', { expiresAt: T0 + 4 * 60 * 60_000 + 1 });
  assert.equal(hasReason(overKeepAwake, 'request_expiry_too_far'), true);

  // A used command id stays consumed even with a fresh expiry.
  const first = runCommand('sleep');
  const second = runCommand('sleep', {}, { ledger: first.ledger });
  assert.equal(second.allowed, false);
  assert.equal(hasReason(second, 'replay_duplicate'), true);
});

test('COMMAND: readiness must be proven per capability; missing/untested/unsupported readiness refuses and is audited', () => {
  const untestedReadiness = evaluatePowerReadiness({ modelId: INTEL }, { now: T0 });
  const untested = runCommand('sleep', {}, { readiness: untestedReadiness });
  assert.equal(untested.allowed, false);
  assert.equal(hasReason(untested, 'capability_untested'), true);

  const missing = runCommand('sleep', {}, { readiness: undefined });
  assert.equal(missing.allowed, false);
  assert.equal(hasReason(missing, 'readiness_required'), true);

  const unsupportedReadiness = readinessFor(INTEL, { wake: { wolSupported: false, acRestoreSupported: false } });
  const unsupported = runCommand('ac_restore', {}, { readiness: unsupportedReadiness });
  assert.equal(unsupported.allowed, false);
  assert.equal(hasReason(unsupported, 'capability_unsupported'), true);

  const unknown = runCommand('explode');
  assert.equal(unknown.allowed, false);
  assert.equal(hasReason(unknown, 'unknown_capability'), true);

  const audit = runCommand('wake', { explicitOptIn: false });
  assert.equal(audit.audit.decision, 'refused');
  assert.ok(audit.audit.reasonCodes.includes('explicit_opt_in_required'));
  assert.equal(audit.ledger.audit.at(-1).commandId, 'cmd-wake-1');
  assert.equal(audit.ledger.seen.at(-1).decision, 'refused');
});

// ---------------------------------------------------------------------------
// PWR-06 / PWR-RECOVERY: thresholds + bounded watchdog
// ---------------------------------------------------------------------------

test('THRESHOLDS: battery ladder notify → throttle → drain → checkpoint → exhausted, checkpoint before exhaustion', () => {
  const cases = [
    [50, 'ok', 0],
    [20, 'notify', 1],
    [15, 'throttle', 2],
    [10, 'drain', 3],
    [7, 'checkpoint', 4],
    [5, 'exhausted', 5],
  ];
  for (const [percent, stage, rank] of cases) {
    const plan = evaluatePowerThresholds({ battery: { percent, onAc: false }, thermal: { pressure: 'nominal', temperatureC: 45 } });
    assert.equal(plan.stage, stage, String(percent));
    assert.equal(plan.rank, rank, String(percent));
    assert.equal(plan.assessed, true);
    if (stage === 'checkpoint') {
      assert.equal(plan.checkpointRequired, true);
      assert.equal(plan.checkpointBeforeExhaustion, true);
      assert.equal(plan.actions.checkpoint, true);
      assert.equal(plan.actions.drain, true);
      assert.equal(plan.actions.stopStartingNewWork, true);
      assert.equal(plan.exhausted, false);
    }
    if (stage === 'drain') {
      assert.equal(plan.actions.drain, true);
      assert.equal(plan.actions.checkpoint, false);
      assert.equal(plan.actions.stopStartingNewWork, true);
    }
    if (stage === 'notify') {
      assert.equal(plan.actions.notify, true);
      assert.equal(plan.actions.throttle, false);
    }
    if (stage === 'exhausted') {
      assert.equal(plan.exhausted, true);
      assert.equal(plan.actions.stopAllWork, true);
      assert.equal(plan.actions.checkpoint, true);
    }
  }
});

test('THRESHOLDS: AC/charging suspends battery thresholds, thermal still applies; strongest trigger wins', () => {
  const onAc = evaluatePowerThresholds({
    battery: { percent: 4, onAc: true },
    thermal: { pressure: 'nominal', temperatureC: 45 },
  });
  assert.equal(onAc.stage, 'ok');
  assert.equal(onAc.notes.includes('battery_thresholds_suspended_on_ac'), true);
  assert.equal(onAc.triggers.length, 0);

  const onAcHot = evaluatePowerThresholds({
    battery: { percent: 4, onAc: true },
    thermal: { pressure: 'nominal', temperatureC: 95 },
  });
  assert.equal(onAcHot.stage, 'throttle');
  assert.equal(onAcHot.triggers.some((t) => t.source === 'thermal'), true);

  const both = evaluatePowerThresholds({
    battery: { percent: 10, onAc: false },
    thermal: { pressure: 'nominal', temperatureC: 85 },
  });
  assert.equal(both.stage, 'drain');
  assert.equal(both.triggers.some((t) => t.source === 'battery'), true);
  assert.equal(both.triggers.some((t) => t.source === 'thermal'), true);

  const pressureCritical = evaluatePowerThresholds({
    battery: { percent: 90, onAc: true },
    thermal: { pressure: 'critical' },
  });
  assert.equal(pressureCritical.stage, 'checkpoint');
  const pressureSerious = evaluatePowerThresholds({ thermal: { pressure: 'serious' } });
  assert.equal(pressureSerious.stage, 'throttle');
  const pressureFair = evaluatePowerThresholds({ thermal: { pressure: 'fair' } });
  assert.equal(pressureFair.stage, 'notify');

  const thermalTemp = evaluatePowerThresholds({ thermal: { temperatureC: 111 } });
  assert.equal(thermalTemp.stage, 'exhausted');
});

test('THRESHOLDS: thresholds are configurable and strictly validated; no facts means untested (not ok)', () => {
  const custom = evaluatePowerThresholds(
    { battery: { percent: 25, onAc: false }, thermal: { temperatureC: 45 } },
    { thresholds: { battery: { notifyPercent: 30 } } },
  );
  assert.equal(custom.stage, 'notify');
  assert.equal(custom.thresholds.battery.notifyPercent, 30);

  assert.throws(
    () => evaluatePowerThresholds({}, { thresholds: { battery: { notifyPercent: 5 } } }),
    (error) => error instanceof PowerRecoveryError && error.code === 'powerRecovery/invalid-thresholds',
  );
  assert.throws(
    () => evaluatePowerThresholds({}, { thresholds: { battery: { nope: 10 } } }),
    (error) => error instanceof PowerRecoveryError && error.code === 'powerRecovery/invalid-thresholds',
  );
  assert.throws(
    () => evaluatePowerThresholds({}, { thresholds: { thermal: { notifyC: 200 } } }),
    (error) => error instanceof PowerRecoveryError && error.code === 'powerRecovery/invalid-thresholds',
  );

  const untested = evaluatePowerThresholds({});
  assert.equal(untested.assessed, false);
  assert.equal(untested.stage, 'untested');
  assert.equal(untested.rank, -1);
  assert.equal(untested.actions.notify, false);
  assert.equal(untested.actions.drain, false);
  assert.equal(untested.checkpointRequired, false);
  assertEqualsAvailable();
});

function assertEqualsAvailable() {
  // Defaults are exported and coherent.
  assert.equal(POWER_RECOVERY_THRESHOLDS.battery.notifyPercent, 20);
  assert.equal(POWER_RECOVERY_THRESHOLDS.thermal.criticalC, 110);
}

test('WATCHDOG: unreachable → bounded reconnect with exponential backoff inside a sliding window', () => {
  const base = planWatchdogRecovery({ now: T0, state: 'unreachable', history: [] });
  assert.equal(base.action, 'reconnect');
  assert.equal(base.allowed, true);
  assert.equal(base.delayMs, POWER_RECOVERY_WATCHDOG_POLICY.baseDelayMs);
  assert.equal(base.nextEligibleAt, new Date(T0 + POWER_RECOVERY_WATCHDOG_POLICY.baseDelayMs).toISOString());
  assert.equal(base.requiresReevaluation, true);
  assert.equal(base.bounds.reconnectsInWindow, 0);

  const oneAttempt = planWatchdogRecovery({
    now: T0,
    state: 'unreachable',
    history: [{ at: T0 - 10_000, action: 'reconnect' }],
  });
  assert.equal(oneAttempt.delayMs, POWER_RECOVERY_WATCHDOG_POLICY.baseDelayMs * 2);
  assert.equal(oneAttempt.bounds.reconnectsInWindow, 1);

  const capped = planWatchdogRecovery({
    now: T0,
    state: 'unreachable',
    history: Array.from({ length: 4 }, (_, i) => ({ at: T0 - 10_000 - i * 1_000, action: 'reconnect' })),
  });
  assert.equal(capped.delayMs, POWER_RECOVERY_WATCHDOG_POLICY.maxDelayMs);

  const exhausted = planWatchdogRecovery({
    now: T0,
    state: 'unreachable',
    history: Array.from({ length: 6 }, (_, i) => ({ at: T0 - 20_000 + i * 1_000, action: 'reconnect' })),
  });
  assert.equal(exhausted.action, 'exhausted');
  assert.equal(exhausted.allowed, false);
  assert.equal(exhausted.reason, 'reconnect_budget_exhausted');
  assert.equal(exhausted.nextEligibleAt, new Date(T0 - 20_000 + POWER_RECOVERY_WATCHDOG_POLICY.windowMs).toISOString());

  const oldHistoryIgnored = planWatchdogRecovery({
    now: T0,
    state: 'unreachable',
    history: Array.from({ length: 6 }, (_, i) => ({
      at: T0 - POWER_RECOVERY_WATCHDOG_POLICY.windowMs - 60_000 - i * 1_000,
      action: 'reconnect',
    })),
  });
  assert.equal(oldHistoryIgnored.action, 'reconnect');
  assert.equal(oldHistoryIgnored.bounds.reconnectsInWindow, 0);
});

test('WATCHDOG: stalled boot restart needs a complete checkpoint + power and stays bounded', () => {
  const checkpoint = { id: 'cp-1', complete: true };
  const power = { acConnected: true, batteryPercent: 80 };

  const inProgress = planWatchdogRecovery({ now: T0, state: 'booting', history: [] });
  assert.equal(inProgress.action, 'wait');
  assert.equal(inProgress.reason, 'boot_in_progress');

  const noCheckpoint = planWatchdogRecovery({ now: T0, state: 'booting', stalled: true, history: [], power });
  assert.equal(noCheckpoint.allowed, false);
  assert.equal(noCheckpoint.reason, 'checkpoint_required_before_restart');

  const noPower = planWatchdogRecovery({
    now: T0, state: 'booting', stalled: true, history: [], checkpoint, power: { acConnected: false, batteryPercent: 0 },
  });
  assert.equal(noPower.reason, 'no_power_source_for_restart');

  const restart = planWatchdogRecovery({ now: T0, state: 'booting', stalled: true, history: [], checkpoint, power });
  assert.equal(restart.action, 'restart');
  assert.equal(restart.allowed, true);
  assert.equal(restart.delayMs, POWER_RECOVERY_WATCHDOG_POLICY.baseDelayMs);

  const stalledByBootTime = planWatchdogRecovery({
    now: T0,
    state: 'booting',
    bootStartedAt: T0 - POWER_RECOVERY_WATCHDOG_POLICY.bootStallMs - 1,
    history: [],
    checkpoint,
    power,
  });
  assert.equal(stalledByBootTime.action, 'restart');

  const exhausted = planWatchdogRecovery({
    now: T0,
    state: 'booting',
    stalled: true,
    history: Array.from({ length: 3 }, (_, i) => ({ at: T0 - 5_000 + i * 1_000, action: 'restart' })),
    checkpoint,
    power,
  });
  assert.equal(exhausted.action, 'exhausted');
  assert.equal(exhausted.allowed, false);
  assert.equal(exhausted.reason, 'restart_budget_exhausted');
  assert.equal(exhausted.bounds.restartsInWindow, 3);
});

test('WATCHDOG: safe resume only from a complete checkpoint after reconciliation; stop/revoke/login/sleep stay safe', () => {
  const checkpoint = { id: 'cp-1', complete: true };
  const readyFields = { now: T0, state: 'ready', checkpoint, reconciled: true, history: [] };

  const resume = planWatchdogRecovery(readyFields);
  assert.equal(resume.action, 'safe_resume');
  assert.equal(resume.allowed, true);
  assert.equal(resume.resumeFromCheckpointId, 'cp-1');

  const unreconciled = planWatchdogRecovery({ ...readyFields, reconciled: false });
  assert.equal(unreconciled.action, 'wait');
  assert.equal(unreconciled.reason, 'reconcile_uncertain_effects_before_resume');
  assert.equal(unreconciled.resumeFromCheckpointId, null);

  const noCheckpoint = planWatchdogRecovery({ now: T0, state: 'ready', history: [] });
  assert.equal(noCheckpoint.action, 'none');
  assert.equal(noCheckpoint.reason, 'no_complete_checkpoint');

  const login = planWatchdogRecovery({ now: T0, state: 'login_or_filevault_required', history: [] });
  assert.equal(login.action, 'wait');
  assert.equal(login.reason, 'login_or_filevault_required_no_bypass');

  const sleep = planWatchdogRecovery({ now: T0, state: 'sleep', history: [] });
  assert.equal(sleep.action, 'wait');
  assert.equal(sleep.reason, 'sleeping_no_restart');

  const off = planWatchdogRecovery({ now: T0, state: 'confirmed_off', history: [] });
  assert.equal(off.action, 'wait');
  assert.equal(off.reason, 'confirmed_off_no_watchdog_restart');

  const stopped = planWatchdogRecovery({ ...readyFields, stopped: true });
  assert.equal(stopped.action, 'stop');
  assert.equal(stopped.allowed, false);
  assert.equal(stopped.reason, 'stop_respected');

  const revoked = planWatchdogRecovery({ ...readyFields, revoked: true });
  assert.equal(revoked.action, 'stop');
  assert.equal(revoked.reason, 'revoked');

  assert.throws(() => planWatchdogRecovery({ state: 'ready' }), (error) => error instanceof PowerRecoveryError && error.code === 'powerRecovery/now-required');
});

// ---------------------------------------------------------------------------
// PWR-07 / PWR-RECOVERY: portable transfer, fencing, reconciliation
// ---------------------------------------------------------------------------

test('TRANSFER: portable work to an eligible authorized same-account ready host gets a newer writer epoch — never executed here', () => {
  const result = evaluateWorkloadTransfer(baseTransfer());
  assert.equal(result.allowed, true, reasonCodes(result).join(','));
  assert.equal(result.executed, false);
  assert.equal(result.portable, true);
  assert.equal(result.fencing.epoch, 5);
  assert.equal(result.fencing.previousTokens.includes(4), true);
  assert.equal(result.fencing.staleWriterFenced, true);
  assert.equal(result.effectsToRun.length, 1);
  assert.equal(result.effectsToRun[0].effectId, 'e-1');
  assert.equal(result.resumeFromCheckpointId, 'cp-1');
  assert.equal(result.reconciliation.required, false);
  assert.equal(result.duplicateGuard.skipApplied, true);
  assert.equal(result.duplicateGuard.uncertainBlocksRetry, true);
});

test('TRANSFER: only portable work, only eligible/authorized/same-account/ready targets on another host', () => {
  assert.equal(hasReason(evaluateWorkloadTransfer(baseTransfer({ work: { ...baseTransfer().work, kind: 'device-bound' } })), 'work_not_portable'), true);

  const noEligible = baseTransfer();
  noEligible.target.eligible = false;
  assert.equal(hasReason(evaluateWorkloadTransfer(noEligible), 'target_not_eligible'), true);

  const noAuth = baseTransfer();
  noAuth.target.authorized = false;
  assert.equal(hasReason(evaluateWorkloadTransfer(noAuth), 'target_not_authorized'), true);

  const otherAccount = baseTransfer();
  otherAccount.target.account = { ...ACCOUNT, subject: 'sub-other' };
  assert.equal(hasReason(evaluateWorkloadTransfer(otherAccount), 'account_mismatch'), true);

  const otherIssuer = baseTransfer();
  otherIssuer.target.account = { ...ACCOUNT, issuer: 'https://issuer.example' };
  assert.equal(hasReason(evaluateWorkloadTransfer(otherIssuer), 'account_mismatch'), true);

  const sameHost = baseTransfer();
  sameHost.target.deviceId = sameHost.source.deviceId;
  assert.equal(hasReason(evaluateWorkloadTransfer(sameHost), 'same_host_target'), true);

  const notReady = baseTransfer();
  notReady.target.state = 'sleep';
  assert.equal(hasReason(evaluateWorkloadTransfer(notReady), 'target_not_ready'), true);

  const noScope = baseTransfer();
  noScope.target.scopes = ['view'];
  assert.equal(hasReason(evaluateWorkloadTransfer(noScope), 'target_scope_missing'), true);
});

test('TRANSFER: target readiness must be proven; untested / missing capability is refused', () => {
  const missingReadiness = baseTransfer();
  missingReadiness.target.readiness = undefined;
  assert.equal(hasReason(evaluateWorkloadTransfer(missingReadiness), 'target_readiness_required'), true);

  const untestedReadiness = evaluatePowerReadiness({ modelId: M5 }, { now: T0 });
  const untested = baseTransfer();
  untested.target.readiness = untestedReadiness;
  assert.equal(hasReason(evaluateWorkloadTransfer(untested), 'target_capability_untested'), true);

  const unsupportedReadiness = readinessFor(M5, { agents: [{ id: 'old-agent', installed: true, compatible: false }] });
  const unsupported = baseTransfer();
  unsupported.target.readiness = unsupportedReadiness;
  assert.equal(hasReason(evaluateWorkloadTransfer(unsupported), 'target_capability_unsupported'), true);
});

test('TRANSFER: uncertain effects block retry; applied effects skip; push/deploy/migration need idempotency keys', () => {
  const uncertain = baseTransfer();
  uncertain.work = {
    ...uncertain.work,
    effects: [{ id: 'e-push', kind: 'push', status: 'uncertain', idempotencyKey: 'k-1' }],
  };
  const blocked = evaluateWorkloadTransfer(uncertain);
  assert.equal(blocked.allowed, false);
  assert.equal(hasReason(blocked, 'reconcile_uncertain_effects_first'), true);
  assert.equal(blocked.reconciliation.required, true);
  assert.equal(blocked.reconciliation.uncertainEffects[0].effectId, 'e-push');
  assert.equal(blocked.effectsToRun.length, 0);

  const reconciled = baseTransfer();
  reconciled.work = {
    ...reconciled.work,
    effects: [{ id: 'e-push', kind: 'push', status: 'confirmed_not_applied', idempotencyKey: 'k-1' }],
  };
  const ok = evaluateWorkloadTransfer(reconciled);
  assert.equal(ok.allowed, true, reasonCodes(ok).join(','));
  assert.equal(ok.effectsToRun[0].nonIdempotent, true);

  const noKey = baseTransfer();
  noKey.work = {
    ...noKey.work,
    effects: [{ id: 'e-deploy', kind: 'deploy', status: 'confirmed_not_applied' }],
  };
  assert.equal(hasReason(evaluateWorkloadTransfer(noKey), 'idempotency_key_required'), true);

  const noMigKey = baseTransfer();
  noMigKey.work = {
    ...noMigKey.work,
    effects: [{ id: 'e-mig', kind: 'migration', status: 'pending' }],
  };
  assert.equal(hasReason(evaluateWorkloadTransfer(noMigKey), 'idempotency_key_required'), true);

  const applied = baseTransfer();
  applied.work = {
    ...applied.work,
    effects: [{ id: 'e-done', kind: 'push', status: 'confirmed_applied' }],
  };
  const appliedResult = evaluateWorkloadTransfer(applied);
  assert.equal(appliedResult.allowed, true);
  assert.equal(appliedResult.effectsToRun.length, 0);
  assert.equal(appliedResult.effectsSkipped[0].reason, 'already_applied');

  const alreadyOnTarget = baseTransfer();
  alreadyOnTarget.target.appliedEffectIds = ['e-1'];
  const skipped = evaluateWorkloadTransfer(alreadyOnTarget);
  assert.equal(skipped.allowed, true);
  assert.equal(skipped.effectsToRun.length, 0);
  assert.equal(skipped.effectsSkipped[0].reason, 'already_applied_on_target');

  const reconciledFlagFalse = baseTransfer({ reconciled: false });
  assert.equal(hasReason(evaluateWorkloadTransfer(reconciledFlagFalse), 'reconcile_uncertain_effects_before_retry'), true);

  assert.deepEqual([...POWER_RECOVERY_NON_IDEMPOTENT_EFFECTS], ['push', 'deploy', 'migration']);
});

test('TRANSFER: stop and revocation are respected before any handoff', () => {
  assert.equal(hasReason(evaluateWorkloadTransfer(baseTransfer({ stop: true })), 'stop_respected'), true);

  const stoppedSource = baseTransfer();
  stoppedSource.source.stopped = true;
  assert.equal(hasReason(evaluateWorkloadTransfer(stoppedSource), 'stop_respected'), true);
  assert.equal(evaluateWorkloadTransfer(stoppedSource).stopRespected, true);

  assert.equal(hasReason(evaluateWorkloadTransfer(baseTransfer({ revoked: true })), 'revoked'), true);

  const revokedSource = baseTransfer();
  revokedSource.source.revoked = true;
  assert.equal(hasReason(evaluateWorkloadTransfer(revokedSource), 'revoked'), true);

  const revokedTarget = baseTransfer();
  revokedTarget.target.revoked = true;
  assert.equal(hasReason(evaluateWorkloadTransfer(revokedTarget), 'revoked'), true);
});

// ---------------------------------------------------------------------------
// PWR-08 / PWR-MATRIX: per-model matrix; untested stays pending
// ---------------------------------------------------------------------------

test('MATRIX: 5 models × 14 scenarios = 70 rows; by default every row stays untested with null timings/data-loss', () => {
  const matrix = buildPowerRecoveryMatrix();
  assert.equal(matrix.rows.length, 70);
  assert.equal(matrix.summary.models, 5);
  assert.equal(matrix.summary.scenariosPerModel, 14);
  assert.equal(matrix.summary.totalRows, 70);
  assert.equal(matrix.summary.supported, 0);
  assert.equal(matrix.summary.unsupported, 0);
  assert.equal(matrix.summary.untested, 70);
  assert.equal(matrix.models.length, 5);
  assert.equal(matrix.models.every((m) => m.status === 'untested'), true);
  for (const row of matrix.rows) {
    assert.equal(row.status, 'untested');
    assert.equal(row.recoveryMs, null);
    assert.equal(row.dataLoss, null);
    assert.equal(row.untestedReason, 'no_matching_hardware_evidence');
  }
  const intelRows = matrix.rows.filter((row) => row.modelId === INTEL);
  assert.equal(intelRows.length, 14);
  assert.equal(intelRows.every((row) => row.architecture === 'x86_64'), true);
  for (const needed of [
    'ac-lid-open-wifi-sleep', 'battery-lid-open-wifi-sleep', 'ac-lid-closed-ethernet-sleep',
    'battery-lid-closed-wifi-deep-sleep', 'battery-charger-return', 'battery-mobile-off-lan',
    'relay-down', 'both-asleep', 'lost-power-network', 'locked-boot', 'stale-reconnect',
  ]) {
    assert.ok(matrix.rows.some((row) => row.caseId === needed), needed);
  }
});

test('MATRIX: hardware evidence upgrades only its own model+architecture row; Apple Silicon never fills an Intel row', () => {
  const evidence = [{
    kind: 'hardware',
    modelId: M5,
    caseId: 'ac-lid-open-wifi-sleep',
    architecture: 'arm64',
    passed: true,
    recoveryMs: 12_000,
    dataLoss: false,
  }];
  const matrix = buildPowerRecoveryMatrix({ evidence });
  assert.equal(matrix.summary.supported, 1);
  assert.equal(matrix.summary.untested, 69);
  const m5Row = matrix.rows.find((r) => r.modelId === M5 && r.caseId === 'ac-lid-open-wifi-sleep');
  assert.equal(m5Row.status, 'supported');
  assert.equal(m5Row.recoveryMs, 12_000);
  assert.equal(m5Row.dataLoss, false);
  const intelRow = matrix.rows.find((r) => r.modelId === INTEL && r.caseId === 'ac-lid-open-wifi-sleep');
  assert.equal(intelRow.status, 'untested');
  assert.equal(intelRow.recoveryMs, null);
  assert.equal(matrix.models.find((m) => m.modelId === M5).status, 'partial');
  assert.equal(matrix.models.find((m) => m.modelId === INTEL).status, 'untested');

  // An arm64 claim attached to the Intel model is rejected, not applied.
  const mismatch = buildPowerRecoveryMatrix({
    evidence: [{
      kind: 'hardware', modelId: INTEL, caseId: 'ac-lid-open-wifi-sleep',
      architecture: 'arm64', passed: true, recoveryMs: 9_000, dataLoss: false,
    }],
  });
  assert.equal(mismatch.summary.supported, 0);
  assert.equal(mismatch.summary.untested, 70);
  const rejectedRow = mismatch.rows.find((r) => r.modelId === INTEL && r.caseId === 'ac-lid-open-wifi-sleep');
  assert.equal(rejectedRow.reasons.some((r) => r.code === 'architecture_mismatch'), true);
  assert.equal(rejectedRow.untestedReason, 'architecture_mismatch');

  // Synthetic evidence never promotes; a failed hardware test is unsupported.
  const synthetic = buildPowerRecoveryMatrix({
    evidence: [{
      kind: 'synthetic', modelId: M5, caseId: 'relay-down', architecture: 'arm64', passed: true, recoveryMs: 1, dataLoss: false,
    }],
  });
  assert.equal(synthetic.summary.supported, 0);
  assert.equal(synthetic.summary.untested, 70);

  const failed = buildPowerRecoveryMatrix({
    evidence: [{
      kind: 'hardware', modelId: M5, caseId: 'relay-down', architecture: 'arm64', passed: false,
    }],
  });
  assert.equal(failed.summary.unsupported, 1);
  const failedRow = failed.rows.find((r) => r.modelId === M5 && r.caseId === 'relay-down');
  assert.equal(failedRow.status, 'unsupported');
  assert.equal(failedRow.recoveryMs, null);
});

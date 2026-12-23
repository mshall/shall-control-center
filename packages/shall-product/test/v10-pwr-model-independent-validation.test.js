// SW-623 / PWR-01/03/05/06/09 — independent validation of the w606 pure synthetic
// power-recovery model (packages/shall-product/src/powerRecovery.js).
//
// This file is an INDEPENDENT audit fixture set: none of the w606 fixtures,
// helpers or constants are reused. Every fact, clock value, account, device,
// command id and piece of evidence below is authored by this audit.
//
// It is keychain-free and synthetic-only: imports are node:test, node:assert,
// node:fs and node:url only. It never reads the host, clock, network or any
// credential; all inputs are injected on purpose.
//
// W623-F1..F7 (previously OPEN) were fixed by SW-626 in the pure model. The
// tests at the bottom now assert the FIXED contract; negative cases from the
// original audit are kept, and no unsafe behaviour is blessed any more.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  POWER_RECOVERY_LIMITS,
  POWER_RECOVERY_MODELS,
  POWER_RECOVERY_CAPABILITIES,
  POWER_RECOVERY_SCOPES,
  POWER_RECOVERY_CHECK_DEFINITIONS,
  POWER_RECOVERY_STATES,
  POWER_RECOVERY_WAKE_PROGRESSION,
  POWER_RECOVERY_DELAYED_KEYS,
  POWER_RECOVERY_WATCHDOG_POLICY,
  POWER_RECOVERY_LEDGER_LIMIT,
  POWER_RECOVERY_STEP_UP_MAX_AGE_MS,
  POWER_RECOVERY_MATRIX_CASES,
  POWER_RECOVERY_NON_IDEMPOTENT_EFFECTS,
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

// ---------------------------------------------------------------------------
// Audit-owned constants and fixture builders
// ---------------------------------------------------------------------------

const CLOCK = Date.parse('2026-12-23T15:15:00.000Z');
const iso = (offsetMs = 0) => new Date(CLOCK + offsetMs).toISOString();
const HOUR = 3_600_000;
const MINUTE = 60_000;

const INTEL = 'macbook-pro-16-2019-intel';
const M5 = 'macbook-pro-m5-pro';
const MINI = 'mac-mini-future';
const ACCOUNT = Object.freeze({ issuer: 'https://id.audit.example.test', subject: 'acct-audit-7c1e' });
const DEVICE = 'intel-mbp16-1-audit-7c1e';
const TARGET_DEVICE = 'm5-pro-target-audit-7c1e';
const WORKSPACE = 'ws-audit-42';

const profile = (id) => POWER_RECOVERY_MODELS.find((m) => m.id === id);
const codes = (result) => result.reasons.map((r) => r.code);
const hasReason = (result, code) => codes(result).includes(code);
const caps = POWER_RECOVERY_CAPABILITIES;
const capIds = caps.map((c) => c.id);

const deepFreeze = (value) => {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
};

// Fresh Intel/M5/... host facts. Every field is an injected synthetic fact.
function factsFor(modelId = INTEL) {
  const p = profile(modelId);
  return {
    architecture: {
      platform: p.platform,
      architecture: p.architecture,
      ...(p.modelIdentifier ? { modelIdentifier: p.modelIdentifier } : {}),
    },
    os: { name: p.platform, version: '14.6-audit', supported: true, securitySupported: true },
    agents: [{ id: 'agent-audit-a', installed: true, compatible: true }],
    tools: [{ id: 'tool-audit-a', installed: true, compatible: true }],
    battery: { present: true, health: 'normal' },
    power: { present: true, acConnected: true, batteryPercent: 71 },
    thermal: { pressure: 'nominal', temperatureC: 47 },
    resource: { memoryFreePercent: 33, diskFreePercent: 22 },
    network: { adapters: [{ type: 'ethernet', connected: true }] },
    wake: { wolSupported: true, acRestoreSupported: true },
    lid: { closed: false, clamshellMode: false, externalDisplayConnected: false },
    login: { fileVaultEnabled: true, loginRequiredAfterSleep: true, autoLoginEnabled: false },
    relay: {
      kind: 'independent-lan-relay',
      independent: true,
      alwaysOn: true,
      trusted: true,
      available: true,
      publicPortsExposed: false,
      lastHeartbeatAt: iso(0),
    },
    heartbeat: { at: iso(0), state: 'ready' },
    activeWork: [{ id: 'job-audit-a', state: 'running' }],
    lastSuccessfulTest: { at: iso(0), kind: 'synthetic', passed: true },
  };
}

function evidenceFor(modelId = INTEL, overrides = {}) {
  const p = profile(modelId);
  return {
    kind: 'hardware',
    modelId,
    architecture: p.architecture,
    buildArchitecture: p.architecture,
    passed: true,
    at: iso(0),
    evidenceId: `ev-audit-${modelId}`,
    ...overrides,
  };
}

// factsOverrides: a key set to undefined deletes that fact group.
function reportFor(modelId = INTEL, factsOverrides = {}, evidence = [evidenceFor(modelId)]) {
  const facts = { ...factsFor(modelId) };
  for (const [key, value] of Object.entries(factsOverrides)) {
    if (value === undefined) delete facts[key];
    else facts[key] = value;
  }
  return evaluatePowerReadiness({ modelId, facts, evidence }, { now: CLOCK });
}

const READY_INTEL = reportFor(INTEL);

function authz(overrides = {}) {
  return {
    issuer: ACCOUNT.issuer,
    subject: ACCOUNT.subject,
    deviceId: DEVICE,
    scopes: Object.values(POWER_RECOVERY_SCOPES),
    workspaceIds: [WORKSPACE],
    pairing: {
      id: 'pair-audit-one',
      kind: 'qr',
      oneTime: true,
      consumedAt: iso(-5 * MINUTE),
      expiresAt: iso(-MINUTE),
      deviceId: DEVICE,
      account: { ...ACCOUNT },
    },
    unlinkedAt: null,
    revokedAt: null,
    stoppedAt: null,
    ...overrides,
  };
}

function commandContext(capability, overrides = {}) {
  const context = {
    now: CLOCK,
    authorization: authz(),
    target: { deviceId: DEVICE },
    readiness: READY_INTEL,
    state: capability === 'wake' ? 'sleep' : capability === 'ac_restore' ? 'confirmed_off' : 'ready',
    power: { present: true, acConnected: true, batteryPercent: 64 },
    wake: { wolSupported: true, acRestoreSupported: true },
    relay: factsFor(INTEL).relay,
    ledger: createPowerCommandLedger(),
  };
  if (capability === 'ac_restore') context.power = { present: true, acConnected: true, batteryPercent: 0 };
  if (capability === 'sleep' || capability === 'restart' || capability === 'shutdown') {
    context.drain = { completed: true, remainingJobs: 0 };
  }
  return { ...context, ...overrides };
}

function commandRequest(capability, overrides = {}) {
  const commandId = overrides.commandId ?? `audit-${capability}-cmd-1`;
  const request = {
    commandId,
    capability,
    deviceId: DEVICE,
    account: { ...ACCOUNT },
    explicitOptIn: true,
    expiresAt: CLOCK + MINUTE,
  };
  if (capability === 'workload_transfer') request.workspaceId = WORKSPACE;
  if (capability !== 'diagnostics') {
    request.confirmation = { kind: 'step_up', commandId, confirmedAt: iso(-20_000) };
  }
  return { ...request, ...overrides };
}

function runCommand(capability, requestOverrides = {}, contextOverrides = {}) {
  return evaluatePowerCommand(
    commandRequest(capability, requestOverrides),
    commandContext(capability, contextOverrides),
  );
}

function transferInput() {
  return {
    work: {
      id: 'work-audit-1',
      kind: 'portable',
      fencingToken: 7,
      checkpoint: { id: 'cp-audit-1', complete: true },
      effects: [{ id: 'fx-write-audit', kind: 'write', status: 'pending' }],
    },
    source: { deviceId: 'intel-mbp16-1-source-audit', account: { ...ACCOUNT }, writerEpoch: 9 },
    target: {
      deviceId: TARGET_DEVICE,
      account: { ...ACCOUNT },
      eligible: true,
      authorized: true,
      state: 'ready',
      scopes: [POWER_RECOVERY_SCOPES.WORKLOAD_TRANSFER],
      readiness: READY_INTEL,
      fencingEpoch: 4,
      appliedEffectIds: [],
    },
    activeWriter: { fencingToken: 12 },
    reconciled: true,
  };
}

function expectPowerError(fn, code, label = code) {
  assert.throws(
    fn,
    (error) => error instanceof PowerRecoveryError && error.code === code,
    `${label}: expected PowerRecoveryError ${code}`,
  );
}

// ---------------------------------------------------------------------------
// 1. Purity — inert pure module, frozen JSON-safe output, outputs deterministic
// ---------------------------------------------------------------------------

test('PURITY: zero-import inert module, deterministic frozen JSON-safe reports, inputs never mutated', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/powerRecovery.js', import.meta.url)), 'utf8');

  assert.equal(/^\s*import\b/m.test(source), false, 'module must not import anything');
  assert.equal(/\bimport\s*\(/.test(source), false, 'module must not dynamic-import');
  assert.equal(/\brequire\s*\(/.test(source), false, 'module must not require');
  assert.equal(/\beval\s*\(/.test(source), false, 'module must not eval');
  assert.equal(/new\s+Function\b/.test(source), false, 'module must not construct Functions');
  for (const forbidden of [
    'child_process', 'node:fs', 'node:http', 'node:https', 'node:net', 'node:dgram', 'node:os',
    'process.', 'globalThis', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'setTimeout', 'setInterval',
    'setImmediate', 'Date.now', 'Math.random', 'performance.', 'crypto.',
  ]) {
    assert.equal(source.includes(forbidden), false, `source must not reference ${forbidden}`);
  }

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

  // Deep-frozen inputs: strict-mode mutation inside the model would throw.
  const readiness = evaluatePowerReadiness(
    { modelId: INTEL, facts: deepFreeze(factsFor(INTEL)), evidence: deepFreeze([evidenceFor(INTEL)]) },
    { now: CLOCK },
  );
  assert.equal(readiness.verdict, 'ready');
  assert.equal(Object.isFrozen(readiness), true);
  assert.equal(Object.isFrozen(readiness.checks[0]), true);
  assert.equal(Object.isFrozen(readiness.capabilities[0]), true);
  assert.equal(Object.isFrozen(readiness.model.evidence.accepted[0]), true);
  assert.equal(readiness.syntheticOnly, true);
  assert.equal(readiness.probesPerformed, false);
  assert.deepEqual(JSON.parse(JSON.stringify(readiness)), readiness, 'readiness must be JSON-safe');

  const frozenRequest = deepFreeze(commandRequest('wake'));
  const frozenContext = deepFreeze(commandContext('wake'));
  const command = evaluatePowerCommand(frozenRequest, frozenContext);
  assert.equal(command.allowed, true);
  assert.equal(Object.isFrozen(command.grant), true);
  assert.equal(Object.isFrozen(command.ledger), true);
  assert.deepEqual(JSON.parse(JSON.stringify(command)), command, 'command result must be JSON-safe');

  const state = derivePowerState(
    deepFreeze({
      relay: factsFor(INTEL).relay,
      host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: iso(0) },
      health: { authenticated: true, ok: true, checkedAt: iso(0) },
      power: { present: true, acConnected: true, batteryPercent: 64 },
    }),
    { now: CLOCK },
  );
  assert.equal(state.state, 'ready');
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state, 'state result must be JSON-safe');

  const thresholds = evaluatePowerThresholds(deepFreeze({ battery: { percent: 12, onAc: false }, thermal: { temperatureC: 70 } }));
  assert.equal(thresholds.stage, 'throttle');
  assert.deepEqual(JSON.parse(JSON.stringify(thresholds)), thresholds);

  assert.equal(planWatchdogRecovery(deepFreeze({ now: CLOCK, state: 'unreachable', history: [] })).action, 'reconnect');

  const transfer = evaluateWorkloadTransfer(deepFreeze(transferInput()));
  assert.equal(transfer.allowed, true);
  assert.equal(Object.isFrozen(transfer), true);
  assert.deepEqual(JSON.parse(JSON.stringify(transfer)), transfer, 'transfer result must be JSON-safe');

  const matrix = buildPowerRecoveryMatrix(deepFreeze({ evidence: [] }));
  assert.equal(Object.isFrozen(matrix.rows[0]), true);

  // Determinism: identical arguments => identical results (no ambient state).
  assert.deepEqual(
    evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [evidenceFor(INTEL)] }, { now: CLOCK }),
    evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [evidenceFor(INTEL)] }, { now: CLOCK }),
  );
  assert.deepEqual(
    evaluatePowerCommand(commandRequest('lock'), commandContext('lock')),
    evaluatePowerCommand(commandRequest('lock'), commandContext('lock')),
  );
});

// ---------------------------------------------------------------------------
// 2. Catalog — separate per-architecture profiles
// ---------------------------------------------------------------------------

test('CATALOG: Intel MacBookPro16,1 x86_64 is a separate profile from M5 Pro, never inherits Apple Silicon startup behaviour; caps/scopes/TTLs match the contract', () => {
  assert.deepEqual(POWER_RECOVERY_MODELS.map((m) => m.id), [INTEL, M5, MINI, 'linux-host-future', 'windows-host-future']);

  const intel = profile(INTEL);
  assert.equal(intel.platform, 'macos');
  assert.equal(intel.architecture, 'x86_64');
  assert.equal(intel.modelIdentifier, 'MacBookPro16,1');
  assert.equal(intel.role, 'secondary-worker-candidate');
  assert.equal(intel.inheritsAppleSiliconStartupBehavior, false);
  assert.match(intel.buildRequirement, /x86_64/);
  assert.match(intel.testRequirement, /Intel/);
  const m5 = profile(M5);
  assert.equal(m5.platform, 'macos');
  assert.equal(m5.architecture, 'arm64');
  assert.equal(m5.role, 'primary-worker-candidate');
  assert.equal(m5.modelIdentifier, null);
  assert.notEqual(intel.startupBehaviorIsolation, m5.startupBehaviorIsolation);
  for (const model of POWER_RECOVERY_MODELS) {
    assert.equal(model.inheritsAppleSiliconStartupBehavior, false, model.id);
    assert.ok(typeof model.architecture === 'string' && model.architecture.length > 0);
  }

  assert.deepEqual(Object.values(POWER_RECOVERY_SCOPES), [
    'device.power.read', 'device.power.wake', 'device.power.ac_restore', 'device.power.keep_awake',
    'device.power.lock', 'device.power.sleep', 'device.power.restart', 'device.power.shutdown',
    'device.power.diagnostics', 'workspace.power.transfer',
  ]);
  assert.deepEqual(POWER_RECOVERY_CHECK_DEFINITIONS.map((c) => c.id), [
    'architecture', 'os_security', 'agents', 'tools', 'battery_health', 'ac_power', 'thermal_resource',
    'network_adapter', 'wake_settings', 'lid', 'login_filevault', 'independent_relay',
  ]);
  assert.equal(POWER_RECOVERY_CHECK_DEFINITIONS.length, 12);
  assert.deepEqual([...POWER_RECOVERY_STATES], [
    'unreachable', 'sleep', 'wake_requested', 'booting', 'login_or_filevault_required', 'ready', 'confirmed_off',
  ]);
  assert.deepEqual([...POWER_RECOVERY_WAKE_PROGRESSION], [
    'sleep', 'wake_requested', 'booting', 'login_or_filevault_required', 'ready',
  ]);

  assert.deepEqual(capIds, [
    'wake', 'ac_restore', 'keep_awake', 'lock', 'sleep', 'restart', 'shutdown', 'diagnostics', 'workload_transfer',
  ]);
  // Audit-authored expected contract table (independent of the catalog literals).
  const expected = {
    wake: { scope: 'device.power.wake', stepUp: true, states: ['sleep'], drain: false, ac: false, ttl: 2 * MINUTE, rate: 6, ws: false },
    ac_restore: { scope: 'device.power.ac_restore', stepUp: true, states: ['confirmed_off'], drain: false, ac: true, ttl: 2 * MINUTE, rate: 4, ws: false },
    keep_awake: { scope: 'device.power.keep_awake', stepUp: true, states: ['ready'], drain: false, ac: true, ttl: 4 * HOUR, rate: 12, ws: false },
    lock: { scope: 'device.power.lock', stepUp: true, states: ['ready'], drain: false, ac: false, ttl: MINUTE, rate: 30, ws: false },
    sleep: { scope: 'device.power.sleep', stepUp: true, states: ['ready'], drain: true, ac: false, ttl: MINUTE, rate: 4, ws: false },
    restart: { scope: 'device.power.restart', stepUp: true, states: ['ready'], drain: true, ac: false, ttl: MINUTE, rate: 4, ws: false },
    shutdown: { scope: 'device.power.shutdown', stepUp: true, states: ['ready'], drain: true, ac: false, ttl: MINUTE, rate: 4, ws: false },
    diagnostics: { scope: 'device.power.diagnostics', stepUp: false, states: ['ready'], drain: false, ac: false, ttl: 2 * MINUTE, rate: 30, ws: false },
    workload_transfer: { scope: 'workspace.power.transfer', stepUp: true, states: ['ready'], drain: false, ac: false, ttl: 5 * MINUTE, rate: 10, ws: true },
  };
  for (const cap of caps) {
    const e = expected[cap.id];
    assert.ok(e, `unexpected capability ${cap.id}`);
    assert.equal(cap.scope, e.scope, cap.id);
    assert.equal(cap.stepUpRequired, e.stepUp, cap.id);
    assert.deepEqual([...cap.allowedStates], e.states, cap.id);
    assert.equal(cap.requiresDrain, e.drain, cap.id);
    assert.equal(cap.requiresAc, e.ac, cap.id);
    assert.equal(cap.maxRequestTtlMs, e.ttl, cap.id);
    assert.equal(cap.rateLimit.max, e.rate, cap.id);
    assert.equal(cap.rateLimit.windowMs, HOUR, cap.id);
    assert.equal(cap.workspaceScoped, e.ws, cap.id);
  }
  assert.equal(POWER_RECOVERY_DELAYED_KEYS.length, 7);
  assert.deepEqual([...POWER_RECOVERY_DELAYED_KEYS], ['notBefore', 'executeAt', 'scheduledAt', 'schedule', 'delayMs', 'delay', 'recurring']);
  assert.equal(POWER_RECOVERY_STEP_UP_MAX_AGE_MS, 5 * MINUTE);
  assert.equal(POWER_RECOVERY_LEDGER_LIMIT, 500);
  assert.equal(POWER_RECOVERY_MATRIX_CASES.length, 14);
  assert.deepEqual([...POWER_RECOVERY_NON_IDEMPOTENT_EFFECTS], ['push', 'deploy', 'migration']);
  assert.deepEqual({ ...POWER_RECOVERY_WATCHDOG_POLICY }, {
    maxRestarts: 3, maxReconnects: 6, windowMs: 30 * MINUTE, baseDelayMs: 30_000, maxDelayMs: 5 * MINUTE, bootStallMs: 5 * MINUTE,
  });
});

// ---------------------------------------------------------------------------
// 3. Readiness — injected facts only; never defaults hardware to ready
// ---------------------------------------------------------------------------

test('READINESS: with no facts, no evidence, unknown model, synthetic-only evidence or facts alone, nothing is ever ready or supported', () => {
  const inputs = [
    {},
    { modelId: INTEL },
    { modelId: 'not-in-catalog', facts: factsFor(INTEL) },
    { modelId: INTEL, facts: factsFor(INTEL), evidence: [] },
    {
      modelId: INTEL,
      facts: factsFor(INTEL),
      evidence: [{ kind: 'synthetic', modelId: INTEL, architecture: 'x86_64', buildArchitecture: 'x86_64', passed: true }],
    },
  ];
  for (const input of inputs) {
    const r = evaluatePowerReadiness(input, { now: CLOCK });
    assert.notEqual(r.verdict, 'ready', `input ${JSON.stringify(input.modelId ?? null)}`);
    assert.equal(r.capabilities.some((c) => c.status === 'supported'), false);
    assert.equal(r.syntheticOnly, true);
    assert.equal(r.probesPerformed, false);
  }

  const empty = evaluatePowerReadiness({}, { now: CLOCK });
  assert.equal(empty.verdict, 'untested');
  assert.equal(empty.model.supportStatus, 'untested');
  assert.equal(empty.checks.length, 12);
  assert.equal(empty.checks.every((c) => c.status === 'untested'), true);
  assert.equal(empty.capabilities.length, 9);
  assert.equal(empty.capabilities.every((c) => c.status === 'untested'), true);
  assert.deepEqual(empty.summary.checks, { supported: 0, unsupported: 0, untested: 12, total: 12 });
  assert.deepEqual(empty.summary.capabilities, { supported: 0, unsupported: 0, untested: 9, total: 9 });
  assert.ok(empty.restrictions.includes('synthetic_only'));
  assert.ok(empty.restrictions.includes('no_live_probe'));
  assert.ok(empty.restrictions.includes('hardware_evidence_pending'));
  assert.ok(empty.restrictions.includes('wol_is_not_cold_boot'));
  assert.equal(empty.asOf, iso(0));

  // ALL facts injected but no own hardware evidence: checks pass, capabilities stay untested.
  const factsOnly = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL) }, { now: CLOCK });
  assert.equal(factsOnly.model.supportStatus, 'untested');
  assert.equal(factsOnly.summary.checks.supported, 12);
  assert.equal(factsOnly.capabilities.every((c) => c.status === 'untested'), true);
  assert.equal(factsOnly.verdict, 'untested');
  assert.ok(factsOnly.restrictions.includes('hardware_evidence_pending'));

  // Unknown model is never mapped to a known profile.
  const unknown = evaluatePowerReadiness({ modelId: 'macbook-pro-unknown', facts: factsFor(INTEL), evidence: [evidenceFor(INTEL)] }, { now: CLOCK });
  assert.equal(unknown.model.id, null);
  assert.equal(unknown.model.supportStatus, 'untested');
  assert.notEqual(unknown.verdict, 'ready');
});

test('READINESS: fully injected per-model facts + own matching hardware build evidence reach ready; display fields, bilingual labels and help ids are present', () => {
  for (const [modelId, arch] of [[INTEL, 'x86_64'], [M5, 'arm64'], [MINI, 'arm64']]) {
    const r = reportFor(modelId);
    assert.equal(r.verdict, 'ready', `${modelId}: ${r.checks.filter((c) => c.status !== 'supported').map((c) => c.id).join(',')}`);
    assert.equal(r.model.id, modelId);
    assert.equal(r.model.architecture, arch);
    assert.equal(r.model.supportStatus, 'supported');
    assert.equal(r.model.statusReason, 'matching_hardware_evidence_passed');
    assert.equal(r.model.evidence.accepted.length, 1);
    assert.deepEqual(r.model.evidence.rejected, []);
    assert.equal(r.model.inheritsAppleSiliconStartupBehavior, false);
    assert.equal(r.summary.checks.supported, 12);
    assert.equal(r.summary.capabilities.supported, 9);
    assert.equal(r.capabilities.every((c) => c.status === 'supported'), true);
    assert.equal(r.syntheticOnly, true);
    assert.equal(r.probesPerformed, false);
  }

  const r = READY_INTEL;
  assert.equal(r.asOf, iso(0));
  assert.deepEqual(r.heartbeat, { at: iso(0), state: 'ready' });
  assert.equal(r.activeWork.length, 1);
  assert.equal(r.power.acConnected, true);
  assert.equal(r.power.batteryPercent, 71);
  assert.equal(r.power.present, true);
  assert.equal(r.lastSuccessfulTest.kind, 'synthetic');
  assert.ok(r.restrictions.includes('login_or_filevault_required_after_boot'));
  assert.ok(r.restrictions.includes('login_required_after_sleep'));
  assert.ok(r.restrictions.includes('wol_is_not_cold_boot'));
  assert.equal(r.help.language, 'en');
  assert.equal(r.help.ids.length, 21);
  for (const check of r.checks) {
    assert.ok(check.label.en.length > 0 && check.label.ar.length > 0, check.id);
    assert.ok(r.help.ids.includes(check.helpId), check.id);
  }
  for (const cap of r.capabilities) {
    assert.ok(cap.label.en.length > 0 && cap.label.ar.length > 0, cap.id);
    assert.ok(r.help.ids.includes(cap.helpId), cap.id);
  }
  assert.equal(new Set(r.help.ids).size, 21);

  const arabic = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [evidenceFor(INTEL)] }, { now: CLOCK, language: 'ar' });
  assert.equal(arabic.help.language, 'ar');
  assert.equal(arabic.verdict, 'ready');

  expectPowerError(() => evaluatePowerReadiness({}, { now: CLOCK, language: 'fr' }), 'powerRecovery/invalid-language');
  expectPowerError(() => evaluatePowerReadiness(null, { now: CLOCK }), 'powerRecovery/invalid-input');
  expectPowerError(() => evaluatePowerReadiness({}, { now: 'not-a-clock' }), 'powerRecovery/invalid-now');
});

test('READINESS: Apple Silicon, wrong-architecture, wrong-build, wrong-platform/id, synthetic and failed evidence never promote Intel; unsupported facts surface honestly', () => {
  const attempt = (evidence) => evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence }, { now: CLOCK });

  // Apple Silicon (M5) hardware evidence supplied for the Intel profile.
  let r = attempt([evidenceFor(M5)]);
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_mismatch'));
  assert.equal(r.capabilities.every((c) => c.status !== 'supported'), true);
  assert.notEqual(r.verdict, 'ready');

  // Same modelId but arm64 architecture claim.
  r = attempt([evidenceFor(INTEL, { architecture: 'arm64' })]);
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'architecture_mismatch'));

  // Same modelId + architecture but an Apple Silicon-only build.
  r = attempt([evidenceFor(INTEL, { buildArchitecture: 'arm64' })]);
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'build_architecture_incompatible'));

  // Missing build architecture is not proof of an Intel-compatible build.
  r = attempt([evidenceFor(INTEL, { buildArchitecture: undefined })]);
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'build_architecture_missing'));

  // Wrong platform / wrong model identifier are rejected too.
  r = attempt([evidenceFor(INTEL, { platform: 'linux' })]);
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'platform_mismatch'));
  r = attempt([evidenceFor(INTEL, { modelIdentifier: 'MacBookPro18,3' })]);
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'model_identifier_mismatch'));

  // Invalid kind / synthetic / failed hardware never yield supported.
  r = attempt([evidenceFor(INTEL, { kind: 'simulation' })]);
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_kind_invalid'));
  r = attempt([evidenceFor(INTEL, { kind: 'synthetic' })]);
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'synthetic_evidence_not_hardware'));
  r = attempt([evidenceFor(INTEL, { passed: false })]);
  assert.equal(r.model.supportStatus, 'unsupported');
  assert.equal(r.verdict, 'unsupported');
  assert.equal(r.capabilities.every((c) => c.status === 'unsupported'), true);

  // Universal builds are compatible when the model id and architecture are the Intel ones.
  for (const buildArchitecture of ['universal', 'universal2']) {
    r = attempt([evidenceFor(INTEL, { buildArchitecture })]);
    assert.equal(r.verdict, 'ready', buildArchitecture);
    assert.equal(r.model.supportStatus, 'supported');
  }

  // Reported architecture facts that contradict the selected Intel profile are never ready.
  r = reportFor(INTEL, { architecture: { platform: 'macos', architecture: 'arm64', modelIdentifier: 'MacBookPro16,1' } });
  assert.notEqual(r.verdict, 'ready');
  assert.equal(r.checks.find((c) => c.id === 'architecture').status, 'unsupported');
  assert.equal(r.checks.find((c) => c.id === 'architecture').reason, 'architecture_mismatch');

  // Missing a required fact group leaves readiness not-ready (never silently filled in).
  r = reportFor(INTEL, { os: undefined });
  assert.notEqual(r.verdict, 'ready');
  assert.equal(r.checks.find((c) => c.id === 'os_security').status, 'untested');
  r = reportFor(INTEL, { agents: undefined });
  assert.notEqual(r.verdict, 'ready');
  assert.equal(r.checks.find((c) => c.id === 'agents').status, 'untested');

  // Explicit unsupported facts surface with reasons and never become ready.
  const unhealthy = reportFor(INTEL, {
    battery: { present: true, health: 'service_now' },
    thermal: { pressure: 'critical', temperatureC: 111 },
    network: { adapters: [{ type: 'wifi', connected: false }] },
    wake: { wolSupported: false, acRestoreSupported: false },
    lid: { closed: true, clamshellMode: false, externalDisplayConnected: false },
    login: { fileVaultEnabled: false },
    os: { supported: false, securitySupported: false },
  });
  assert.notEqual(unhealthy.verdict, 'ready');
  assert.equal(unhealthy.checks.find((c) => c.id === 'battery_health').status, 'unsupported');
  assert.equal(unhealthy.checks.find((c) => c.id === 'thermal_resource').status, 'unsupported');
  assert.equal(unhealthy.checks.find((c) => c.id === 'network_adapter').status, 'unsupported');
  assert.equal(unhealthy.checks.find((c) => c.id === 'wake_settings').status, 'unsupported');
  assert.equal(unhealthy.checks.find((c) => c.id === 'lid').status, 'unsupported');
  assert.equal(unhealthy.checks.find((c) => c.id === 'login_filevault').status, 'unsupported');
  assert.equal(unhealthy.checks.find((c) => c.id === 'os_security').status, 'unsupported');
  assert.ok(unhealthy.restrictions.includes('battery_health_unsupported'));
  assert.ok(unhealthy.restrictions.includes('thermal_or_resource_limited'));
});

// ---------------------------------------------------------------------------
// 4. Relay — public ports forbidden, trusted/independent/always-on only
// ---------------------------------------------------------------------------

test('RELAY: public ports are forbidden; only a trusted independent always-on relay with a fresh heartbeat is usable for wake', () => {
  const good = { ...factsFor(INTEL).relay };

  let r = evaluateRelay(good, { now: CLOCK });
  assert.equal(r.status, 'supported');
  assert.equal(r.usableForWake, true);
  assert.deepEqual(r.reasons, []);
  assert.equal(r.syntheticOnly, true);
  assert.equal(r.probesPerformed, false);

  for (const override of [{ publicPortsExposed: true }, { publicPort: true }, { portForwarding: true }, { publicPorts: ['443', '22'] }]) {
    r = evaluateRelay({ ...good, ...override }, { now: CLOCK });
    assert.equal(r.status, 'unsupported', JSON.stringify(override));
    assert.equal(r.usableForWake, false);
    assert.ok(hasReason(r, 'public_ports_forbidden'), JSON.stringify(override));
  }
  // Empty public-port list / false booleans are not a violation.
  r = evaluateRelay({ ...good, publicPorts: [], publicPort: false, portForwarding: false }, { now: CLOCK });
  assert.equal(r.status, 'supported');

  for (const [flag, code] of [
    ['independent', 'relay_not_independent'],
    ['alwaysOn', 'relay_not_always_on'],
    ['trusted', 'relay_untrusted'],
    ['available', 'relay_unavailable'],
  ]) {
    r = evaluateRelay({ ...good, [flag]: false }, { now: CLOCK });
    assert.equal(r.status, 'unsupported', flag);
    assert.equal(r.usableForWake, false);
    assert.ok(hasReason(r, code), flag);
  }

  r = evaluateRelay({ ...good, kind: 'indie-relay' }, { now: CLOCK });
  assert.equal(r.status, 'unsupported');
  assert.ok(hasReason(r, 'relay_kind_invalid'));
  r = evaluateRelay({ ...good, kind: undefined }, { now: CLOCK });
  assert.equal(r.status, 'untested');
  assert.equal(r.usableForWake, false);
  assert.ok(hasReason(r, 'relay_kind_missing'));
  r = evaluateRelay({ kind: 'independent-lan-relay', available: true }, { now: CLOCK });
  assert.equal(r.status, 'untested');
  assert.equal(r.usableForWake, false);

  for (const hb of [iso(-90_001), iso(1)]) {
    r = evaluateRelay({ ...good, lastHeartbeatAt: hb }, { now: CLOCK });
    assert.equal(r.status, 'untested', hb);
    assert.equal(r.usableForWake, false);
    assert.ok(hasReason(r, 'relay_heartbeat_stale'));
    assert.equal(r.stale, true);
  }
  r = evaluateRelay({ ...good, lastHeartbeatAt: iso(-90_000) }, { now: CLOCK });
  assert.equal(r.status, 'supported'); // exact staleness boundary is still fresh
  r = evaluateRelay({ ...good, lastHeartbeatAt: iso(-30_000) }, { now: CLOCK, staleMs: 20_000 });
  assert.equal(r.status, 'untested');

  const missing = evaluateRelay(undefined, { now: CLOCK });
  assert.equal(missing.status, 'untested');
  assert.equal(missing.usableForWake, false);
  assert.ok(hasReason(missing, 'relay_facts_missing'));
});

// ---------------------------------------------------------------------------
// 5. Honest state model
// ---------------------------------------------------------------------------

test('STATE: ready needs a fresh authenticated ok health check; missing, stale, unauthenticated, wrong-ack or unreachable facts never become ready', () => {
  const relay = factsFor(INTEL).relay;
  const host = { reachable: true, reportedState: 'awake', lastHeartbeatAt: iso(0) };
  const health = { authenticated: true, ok: true, checkedAt: iso(0) };
  const base = { relay, host, health, power: { present: true, acConnected: true, batteryPercent: 65 }, wake: { wolSupported: true, acRestoreSupported: false } };

  const ready = derivePowerState(base, { now: CLOCK });
  assert.equal(ready.state, 'ready');
  assert.equal(ready.reason, 'authenticated_health_check');
  assert.equal(ready.confidence, 'confirmed');
  assert.equal(ready.authenticatedHealth, true);
  assert.equal(ready.hostReachable, true);
  assert.equal(ready.heartbeatFresh, true);
  assert.equal(ready.asOf, iso(0));
  assert.equal(ready.syntheticOnly, true);
  assert.equal(ready.probesPerformed, false);

  const mutations = [
    [{ ...base, health: undefined }, 'no health fact'],
    [{ ...base, health: { ...health, authenticated: false } }, 'unauthenticated health'],
    [{ ...base, health: { ...health, ok: false } }, 'health not ok'],
    [{ ...base, health: { ...health, checkedAt: undefined } }, 'health without checkedAt'],
    [{ ...base, health: { ...health, checkedAt: iso(-120_001) } }, 'stale health'],
    [{ ...base, health: { ...health, checkedAt: iso(5_001) } }, 'future health'],
    [{ ...base, host: { ...host, reachable: false } }, 'host not reachable'],
    [{ ...base, host: { ...host, stale: true } }, 'host flagged stale'],
    [{ ...base, host: { ...host, lastHeartbeatAt: iso(-120_001) } }, 'stale heartbeat'],
    [{ ...base, relay: { ...relay, available: false } }, 'relay down'],
    [{ ...base, relay: { ...relay, publicPortsExposed: true } }, 'relay explicitly has public ports'],
  ];
  for (const [observation, label] of mutations) {
    assert.notEqual(derivePowerState(observation, { now: CLOCK }).state, 'ready', label);
  }

  let s = derivePowerState({ ...base, health: { ...health, checkedAt: iso(-120_000) } }, { now: CLOCK });
  assert.equal(s.state, 'ready'); // exact health boundary is fresh
  s = derivePowerState({ ...base, host: { ...host, lastHeartbeatAt: iso(-120_001) } }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');
  assert.equal(s.reason, 'heartbeat_stale');
  assert.equal(s.hostReachable, false);
  s = derivePowerState({ ...base, relay: { ...relay, available: false } }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');
  assert.equal(s.reason, 'relay_unavailable');
  assert.equal(s.relayAvailable, false);
  assert.equal(s.authenticatedHealth, true); // health was fresh but relay-down wins
  s = derivePowerState({ ...base, relay: { ...relay, publicPortsExposed: true } }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');

  // No relay object at all: reachable + fresh health is still ready; relay is optional.
  delete base.relay;
  s = derivePowerState(base, { now: CLOCK });
  assert.equal(s.state, 'ready');
  assert.equal(s.relayProvided, false);

  expectPowerError(() => derivePowerState(base), 'powerRecovery/now-required');
});

test('STATE: confirmed_off needs a fresh confirmation; WoL is never a cold boot; no boot is promised without power', () => {
  const relay = factsFor(INTEL).relay;
  const offBase = {
    relay,
    host: { reachable: false, reportedState: 'off' },
    off: { confirmedAt: iso(-30_000) },
    power: { present: true, acConnected: true, batteryPercent: 0 },
    wake: { wolSupported: true, acRestoreSupported: true },
  };

  let s = derivePowerState(offBase, { now: CLOCK });
  assert.equal(s.state, 'confirmed_off');
  assert.equal(s.reason, 'off_confirmed');
  assert.equal(s.confidence, 'confirmed');
  assert.equal(s.boot.canColdBoot, true);
  assert.equal(s.boot.canWakeFromSleep, false);
  assert.equal(s.boot.wolIsColdBoot, false);
  assert.equal(s.boot.guaranteesBoot, false);
  assert.ok(s.boot.notes.includes('wol_cannot_boot_from_off'));

  for (const confirmedAt of [undefined, iso(-600_001), iso(5_001), 'not-a-date']) {
    s = derivePowerState({ ...offBase, off: { confirmedAt } }, { now: CLOCK });
    assert.equal(s.state, 'unreachable', String(confirmedAt));
    assert.notEqual(s.state, 'confirmed_off');
  }
  s = derivePowerState({ ...offBase, off: { confirmedAt: iso(-600_000) } }, { now: CLOCK });
  assert.equal(s.state, 'confirmed_off'); // exact off-confirmation boundary is fresh

  s = derivePowerState({ relay, host: { reachable: false, reportedState: 'off' } }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');
  assert.equal(s.reason, 'off_not_confirmed');

  for (const power of [
    { present: false, acConnected: false, batteryPercent: 0 },
    { present: false },
    { acConnected: false, batteryPercent: 0 },
  ]) {
    s = derivePowerState({ ...offBase, power }, { now: CLOCK });
    assert.equal(s.boot.canBoot, false);
    assert.equal(s.boot.canColdBoot, false);
    assert.equal(s.boot.guaranteesBoot, false);
    assert.ok(s.boot.notes.includes('no_power_no_boot_claim'));
  }

  // WoL can never boot a confirmed-off host, even when AC restore is unsupported.
  s = derivePowerState({ ...offBase, wake: { wolSupported: true, acRestoreSupported: false } }, { now: CLOCK });
  assert.equal(s.state, 'confirmed_off');
  assert.equal(s.boot.canColdBoot, false);
  assert.equal(s.boot.canWakeFromSleep, false);
  assert.equal(s.boot.wolIsColdBoot, false);
  assert.equal(s.boot.guaranteesBoot, false);

  // Sleep + power + WoL + usable relay => can wake from sleep, never a cold boot.
  const sleepObs = {
    relay,
    host: { reachable: true, reportedState: 'sleep', lastHeartbeatAt: iso(0) },
    power: { present: true, acConnected: true, batteryPercent: 70 },
    wake: { wolSupported: true, acRestoreSupported: false },
  };
  s = derivePowerState(sleepObs, { now: CLOCK });
  assert.equal(s.state, 'sleep');
  assert.equal(s.boot.canWakeFromSleep, true);
  assert.equal(s.boot.canColdBoot, false);
  assert.equal(s.boot.wolIsColdBoot, false);
  assert.equal(s.boot.guaranteesBoot, false);
  // Sleep + untrusted relay => no wake claim.
  s = derivePowerState({ ...sleepObs, relay: { ...relay, trusted: false } }, { now: CLOCK });
  assert.equal(s.boot.canWakeFromSleep, false);
  // Sleep + no power => no boot/wake claim.
  s = derivePowerState({ ...sleepObs, power: { present: false } }, { now: CLOCK });
  assert.equal(s.boot.canBoot, false);
  assert.equal(s.boot.canWakeFromSleep, false);
  // No state ever promises a boot.
  for (const observation of [offBase, sleepObs, { relay, host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: iso(0) }, health: { authenticated: true, ok: true, checkedAt: iso(0) } }]) {
    assert.equal(derivePowerState(observation, { now: CLOCK }).boot.guaranteesBoot, false);
  }
});

test('STATE: wake_requested/booting/login progression is observation-only; both-asleep, lost power-network, locked boot and stale reconnect never look ready', () => {
  const relay = factsFor(INTEL).relay;
  const hostSleep = { reachable: true, reportedState: 'sleep', lastHeartbeatAt: iso(0) };
  const wakeRequest = { requestedAt: iso(-10_000), expiresAt: iso(60_000) };

  let s = derivePowerState({ relay, host: hostSleep, wakeRequest }, { now: CLOCK });
  assert.equal(s.state, 'wake_requested');
  assert.equal(s.confidence, 'inferred');
  assert.equal(s.wakeRequest.active, true);
  assert.ok(s.evidence.includes('wake_request_active'));

  s = derivePowerState({ relay, host: hostSleep, wakeRequest: { ...wakeRequest, expiresAt: iso(-1) } }, { now: CLOCK });
  assert.equal(s.state, 'sleep');
  assert.equal(s.wakeRequest.active, false);

  s = derivePowerState({
    relay,
    host: { reachable: true, reportedState: 'booting', lastHeartbeatAt: iso(0) },
    wakeRequest: { ...wakeRequest, acknowledgedAt: iso(-1) },
  }, { now: CLOCK });
  assert.equal(s.state, 'booting');

  s = derivePowerState({ relay, host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: iso(0) } }, { now: CLOCK });
  assert.equal(s.state, 'booting');
  assert.equal(s.reason, 'awaiting_authenticated_health');
  assert.equal(s.authenticatedHealth, false);

  s = derivePowerState({ relay, host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: iso(0) }, login: { loginWindow: true } }, { now: CLOCK });
  assert.equal(s.state, 'login_or_filevault_required');
  s = derivePowerState({ relay, host: { reachable: true, reportedState: 'awake', lastHeartbeatAt: iso(0) }, login: { fileVaultLocked: true } }, { now: CLOCK });
  assert.equal(s.state, 'login_or_filevault_required');
  s = derivePowerState({ relay, host: { reachable: true, reportedState: 'login_or_filevault_required', lastHeartbeatAt: iso(0) } }, { now: CLOCK });
  assert.equal(s.state, 'login_or_filevault_required');

  // both asleep: no reachable host and stale/absent heartbeats
  s = derivePowerState({ relay, host: { reachable: false, reportedState: 'unknown', lastHeartbeatAt: iso(-10 * MINUTE) } }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');
  assert.equal(s.reason, 'heartbeat_stale');
  s = derivePowerState({ host: { reachable: false } }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');

  // lost power + network: relay unavailable, no heartbeat, zero power
  s = derivePowerState({
    relay: { ...relay, available: false },
    host: { reachable: false, lastHeartbeatAt: iso(-10 * MINUTE) },
    power: { present: false, acConnected: false, batteryPercent: 0 },
    wake: { wolSupported: true, acRestoreSupported: true },
  }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');
  assert.equal(s.boot.canBoot, false);
  assert.equal(s.boot.guaranteesBoot, false);

  // stale reconnect: an otherwise-reachable host with a stale heartbeat is unknown.
  s = derivePowerState({ relay, host: { reachable: true, reportedState: 'booting', lastHeartbeatAt: iso(-120_001) } }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');
  assert.equal(s.reason, 'heartbeat_stale');
  assert.equal(s.hostReachable, false);

  // wake requested while the host is not reachable is still only "wake_requested".
  s = derivePowerState({ relay, host: { reachable: false, lastHeartbeatAt: iso(-5 * MINUTE) }, wakeRequest }, { now: CLOCK });
  assert.equal(s.state, 'wake_requested');
  assert.equal(s.confidence, 'inferred');
});

// ---------------------------------------------------------------------------
// 6. Capability-gated command authorization
// ---------------------------------------------------------------------------

test('COMMAND: all nine capabilities authorize only in a fully proven fixture; grants are immediate, single-use, expiring and scoped', () => {
  for (const cap of caps) {
    const res = runCommand(cap.id);
    assert.equal(res.decision, 'allowed', `${cap.id}: ${codes(res).join(',')}`);
    assert.equal(res.allowed, true);
    assert.deepEqual(res.reasons, []);
    assert.ok(res.grant, cap.id);
    assert.equal(res.grant.capability, cap.id);
    assert.equal(res.grant.scope, cap.scope);
    assert.equal(res.grant.deviceId, DEVICE);
    assert.equal(res.grant.executeImmediately, true);
    assert.equal(res.grant.maxUses, 1);
    assert.equal(res.grant.expiresAt, iso(MINUTE));
    assert.equal(res.grant.stepUpVerified, cap.stepUpRequired);
    assert.equal(res.grant.drainCompletedBeforeExecute, cap.requiresDrain);
    assert.equal(res.grant.rateLimitRemaining, cap.rateLimit.max - 1);
    assert.ok(res.grant.limitations.includes('synthetic_only'));
    assert.ok(res.grant.limitations.includes('no_live_action_performed'));
    assert.ok(res.grant.limitations.includes('immediate_only'));
    assert.equal(res.syntheticOnly, true);
    assert.equal(res.evaluatedAt, iso(0));
    assert.equal(res.audit.decision, 'allowed');
    assert.equal(res.audit.commandId, commandRequest(cap.id).commandId);
    assert.equal(res.ledger.audit.length, 1);
    assert.deepEqual(res.ledger.audit[0], res.audit);
  }

  // diagnostics is the only step-up-exempt capability and works without any confirmation.
  const diag = runCommand('diagnostics', { confirmation: undefined });
  assert.equal(diag.allowed, true);
  assert.equal(diag.grant.stepUpVerified, false);
  assert.equal(runCommand('lock', { confirmation: undefined }).allowed, false);
});

test('COMMAND: every capability refuses missing explicit opt-in, scoped authorization, account/device identity and one-time pairing failures, offline unlink/revocation or stop', () => {
  for (const cap of caps) {
    const id = cap.id;
    const baseContext = commandContext(id);

    let r = runCommand(id, { explicitOptIn: undefined });
    assert.equal(r.allowed, false, id);
    assert.equal(r.grant, null);
    assert.ok(hasReason(r, 'explicit_opt_in_required'), id);
    r = runCommand(id, { explicitOptIn: false });
    assert.ok(hasReason(r, 'explicit_opt_in_required'), id);

    r = runCommand(id, {}, { authorization: undefined });
    assert.ok(hasReason(r, 'authorization_required'), id);

    let scopes = [...baseContext.authorization.scopes].filter((s) => s !== cap.scope);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, scopes } });
    assert.ok(hasReason(r, 'missing_scope'), `${id}: ${codes(r)}`);

    r = runCommand(id, { account: { ...ACCOUNT, subject: 'someone-else' } });
    assert.ok(hasReason(r, 'account_mismatch'), id);
    r = runCommand(id, { account: { issuer: ACCOUNT.issuer } });
    assert.ok(hasReason(r, 'account_isolation_required'), id);
    r = runCommand(id, { account: undefined });
    assert.ok(hasReason(r, 'account_isolation_required'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, subject: 'someone-else' } });
    assert.ok(hasReason(r, 'account_mismatch'), id);

    r = runCommand(id, { deviceId: 'another-device' });
    assert.ok(hasReason(r, 'device_mismatch'), id);
    r = runCommand(id, { deviceId: '' });
    assert.ok(hasReason(r, 'device_id_required'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, deviceId: undefined } });
    assert.ok(hasReason(r, 'authorization_device_missing'), id);
    r = runCommand(id, {}, { target: { deviceId: 'another-device' } });
    assert.ok(hasReason(r, 'target_device_mismatch'), id);

    // One-time pairing: required, single-use, redeemed before expiry, not replayed.
    const { pairing: _drop, ...withoutPairing } = baseContext.authorization;
    r = runCommand(id, {}, { authorization: withoutPairing });
    assert.ok(hasReason(r, 'pairing_required'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, pairing: { ...baseContext.authorization.pairing, oneTime: false } } });
    assert.ok(hasReason(r, 'pairing_not_one_time'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, pairing: { ...baseContext.authorization.pairing, consumedAt: undefined } } });
    assert.ok(hasReason(r, 'pairing_not_redeemed'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, pairing: { ...baseContext.authorization.pairing, consumedAt: iso(0), expiresAt: iso(-1000) } } });
    assert.ok(hasReason(r, 'pairing_consumed_after_expiry'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, pairing: { ...baseContext.authorization.pairing, replayed: true } } });
    assert.ok(hasReason(r, 'pairing_replayed'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, pairing: { ...baseContext.authorization.pairing, redeemedCount: 2 } } });
    assert.ok(hasReason(r, 'pairing_replayed'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, pairing: { ...baseContext.authorization.pairing, deviceId: 'another-device' } } });
    assert.ok(hasReason(r, 'pairing_device_mismatch'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, pairing: { ...baseContext.authorization.pairing, account: { ...ACCOUNT, subject: 'other' } } } });
    assert.ok(hasReason(r, 'pairing_account_mismatch'), id);

    // Offline unlink/revoke/stop close the gate immediately.
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, unlinkedAt: iso(-1000) } });
    assert.ok(hasReason(r, 'device_unlinked'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, revokedAt: iso(-1000) } });
    assert.ok(hasReason(r, 'device_revoked'), id);
    r = runCommand(id, {}, { authorization: { ...baseContext.authorization, stoppedAt: iso(-1000) } });
    assert.ok(hasReason(r, 'stopped'), id);
    r = runCommand(id, {}, { stop: true });
    assert.ok(hasReason(r, 'stopped'), id);
    r = runCommand(id, {}, { revoked: true });
    assert.ok(hasReason(r, 'device_revoked'), id);
  }
});

test('COMMAND: step-up is required for all but diagnostics (fresh, ex-pired, bound to the exact command id); request expiry is mandatory and bounded per capability', () => {
  for (const cap of caps) {
    const id = cap.id;
    const cmdId = commandRequest(id).commandId;
    if (cap.stepUpRequired) {
      let r = runCommand(id, { confirmation: undefined });
      assert.ok(hasReason(r, 'step_up_confirmation_required'), id);
      r = runCommand(id, { confirmation: { kind: 'password', commandId: cmdId, confirmedAt: iso(-1000) } });
      assert.ok(hasReason(r, 'step_up_confirmation_required'), id);
      r = runCommand(id, { confirmation: { kind: 'step_up', commandId: 'some-other-command', confirmedAt: iso(-1000) } });
      assert.ok(hasReason(r, 'step_up_confirmation_mismatch'), id);
      r = runCommand(id, { confirmation: { kind: 'step_up', commandId: cmdId, confirmedAt: iso(-POWER_RECOVERY_STEP_UP_MAX_AGE_MS - 1) } });
      assert.ok(hasReason(r, 'step_up_confirmation_stale'), id);
      r = runCommand(id, { confirmation: { kind: 'step_up', commandId: cmdId, confirmedAt: iso(5_001) } });
      assert.ok(hasReason(r, 'step_up_confirmation_in_future'), id);
      r = runCommand(id, { confirmation: { kind: 'step_up', commandId: cmdId, confirmedAt: iso(-1000), expiresAt: iso(-1) } });
      assert.ok(hasReason(r, 'step_up_confirmation_expired'), id);
      r = runCommand(id, { confirmation: { kind: 'step_up', commandId: cmdId } });
      assert.ok(hasReason(r, 'step_up_confirmation_time_required'), id);
      r = runCommand(id, { confirmation: { kind: 'step_up', commandId: cmdId, confirmedAt: iso(-POWER_RECOVERY_STEP_UP_MAX_AGE_MS) } });
      assert.equal(r.allowed, true, `${id}: exact step-up age boundary must still be fresh (${codes(r)})`);
    } else {
      assert.equal(id, 'diagnostics');
      assert.equal(runCommand(id).allowed, true);
      assert.equal(runCommand(id, { confirmation: undefined }).allowed, true);
    }

    // Expiry is required, must be in the future, and is capped per capability.
    const boundary = runCommand(id, { expiresAt: CLOCK + cap.maxRequestTtlMs });
    assert.equal(boundary.allowed, true, `${id}: ${codes(boundary)}`);
    assert.equal(boundary.grant.expiresAt, new Date(CLOCK + cap.maxRequestTtlMs).toISOString());
    const tooFar = runCommand(id, { expiresAt: CLOCK + cap.maxRequestTtlMs + 1 });
    assert.ok(hasReason(tooFar, 'request_expiry_too_far'), id);
    assert.equal(tooFar.grant, null);
    const atNow = runCommand(id, { expiresAt: CLOCK });
    assert.ok(hasReason(atNow, 'request_expired'), id);
    assert.ok(hasReason(runCommand(id, { expiresAt: undefined }), 'request_expiry_required'), id);
    assert.ok(hasReason(runCommand(id, { expiresAt: 'not-a-timestamp' }), 'request_expiry_required'), id);
  }
});

test('COMMAND: state gate and per-capability readiness are mandatory; login/FileVault is never bypassed; WoL cannot boot a confirmed-off host', () => {
  for (const cap of caps) {
    const id = cap.id;
    let r = runCommand(id, {}, { state: 'unreachable' });
    assert.equal(r.allowed, false, id);
    assert.ok(hasReason(r, 'state_not_allowed'), id);

    r = runCommand(id, {}, { state: 'login_or_filevault_required' });
    assert.ok(hasReason(r, 'login_or_filevault_required_no_bypass'), id);
    assert.equal(r.allowed, false);

    r = runCommand(id, {}, { state: undefined });
    assert.ok(hasReason(r, 'state_required'), id);
    r = runCommand(id, {}, { state: 'awake' });
    assert.ok(hasReason(r, 'state_invalid'), id);

    r = runCommand(id, {}, { readiness: undefined });
    assert.ok(hasReason(r, 'readiness_required'), id);
    r = runCommand(id, {}, { readiness: { capabilities: [{ id, status: 'untested' }] } });
    assert.ok(hasReason(r, 'capability_untested'), id);
    r = runCommand(id, {}, { readiness: { capabilities: [{ id, status: 'unsupported' }] } });
    assert.ok(hasReason(r, 'capability_unsupported'), id);
    r = runCommand(id, {}, { readiness: { capabilities: [{ id, status: 'partial' }] } });
    assert.ok(hasReason(r, 'capability_not_supported'), id);
    r = runCommand(id, {}, { readiness: { capabilities: [] } });
    assert.ok(hasReason(r, 'capability_readiness_missing'), id);
  }

  // A real readiness report with all facts but no own hardware evidence keeps every gate closed.
  const untestedReadiness = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL) }, { now: CLOCK });
  assert.equal(untestedReadiness.verdict, 'untested');
  for (const cap of caps) {
    const r = runCommand(cap.id, {}, { readiness: untestedReadiness });
    assert.equal(r.allowed, false, cap.id);
    assert.ok(hasReason(r, 'capability_untested'), cap.id);
  }

  // Wake is allowed only in sleep; from confirmed_off this is a WoL-is-not-cold-boot refusal.
  let r = runCommand('wake', {}, { state: 'confirmed_off' });
  assert.equal(r.allowed, false);
  assert.ok(hasReason(r, 'wol_is_not_cold_boot'));
  assert.equal(hasReason(r, 'state_not_allowed'), false); // the WoL-specific reason replaces the generic one
  assert.ok(hasReason(runCommand('wake', {}, { state: 'ready' }), 'state_not_allowed'));
  assert.ok(hasReason(runCommand('ac_restore', {}, { state: 'ready' }), 'state_not_allowed'));
});

test('COMMAND: no delayed/scheduled destructive command is accepted; every force/security-bypass flag is refused for every capability', () => {
  for (const cap of caps) {
    const id = cap.id;
    for (const key of POWER_RECOVERY_DELAYED_KEYS) {
      const r = runCommand(id, { [key]: key === 'schedule' ? { at: iso(60_000) } : iso(60_000) });
      assert.equal(r.allowed, false, `${id}:${key}`);
      assert.ok(hasReason(r, 'delayed_commands_not_allowed'), `${id}:${key}`);
      assert.equal(r.grant, null, `${id}:${key}`);
    }
    let r = runCommand(id, { execute: 'delayed' });
    assert.equal(r.allowed, false);
    assert.ok(hasReason(r, 'delayed_commands_not_allowed'));
    r = runCommand(id, { deferred: true });
    assert.ok(hasReason(r, 'delayed_commands_not_allowed'), id);
    r = runCommand(id, {
      confirmation: { kind: 'step_up', commandId: commandRequest(id).commandId, confirmedAt: iso(-1000), notBefore: iso(60_000) },
    });
    assert.ok(hasReason(r, 'delayed_commands_not_allowed'), id);

    for (const flag of ['force', 'forcePowerCut', 'bypassLogin', 'bypassFileVault', 'skipSecurity', 'ignoreLid']) {
      r = runCommand(id, { [flag]: true });
      assert.equal(r.allowed, false, `${id}:${flag}`);
      assert.ok(hasReason(r, 'security_bypass_not_allowed'), `${id}:${flag}`);
      assert.equal(r.grant, null, `${id}:${flag}`);
    }
  }
});

test('COMMAND: drain is mandatory and really complete for sleep/restart/shutdown; AC is required only where configured; wake/AC-restore host facts are enforced', () => {
  for (const id of ['sleep', 'restart', 'shutdown']) {
    assert.ok(hasReason(runCommand(id, {}, { drain: undefined }), 'drain_required'), id);
    assert.ok(hasReason(runCommand(id, {}, { drain: { completed: false, remainingJobs: 0 } }), 'drain_required'), id);
    assert.ok(hasReason(runCommand(id, {}, { drain: { completed: true, remainingJobs: 3 } }), 'drain_incomplete'), id);
    assert.equal(runCommand(id, {}, { drain: { completed: true, remainingJobs: 0 } }).allowed, true, id);
    assert.equal(runCommand(id, {}, { drain: { completed: true } }).allowed, true, id);
  }
  for (const id of ['wake', 'ac_restore', 'keep_awake', 'lock', 'diagnostics', 'workload_transfer']) {
    assert.equal(runCommand(id, {}, { drain: undefined }).allowed, true, id);
  }

  // keep_awake is AC-only.
  assert.ok(hasReason(runCommand('keep_awake', {}, { power: { present: true, acConnected: false, batteryPercent: 70 } }), 'ac_required'));
  assert.equal(runCommand('keep_awake', {}, { power: { present: true, acConnected: true, batteryPercent: 70 } }).allowed, true);

  // ac_restore needs AC plus an AC-restore-capable host.
  assert.ok(hasReason(runCommand('ac_restore', {}, { power: { present: true, acConnected: false, batteryPercent: 0 } }), 'ac_restore_requires_ac'));
  assert.ok(hasReason(runCommand('ac_restore', {}, { wake: { wolSupported: true } }), 'ac_restore_untested'));
  assert.ok(hasReason(runCommand('ac_restore', {}, { wake: { wolSupported: true, acRestoreSupported: false } }), 'ac_restore_not_supported'));

  // wake: power + WoL + trusted relay facts.
  assert.ok(hasReason(runCommand('wake', {}, { wake: { acRestoreSupported: true } }), 'wake_support_untested'));
  assert.ok(hasReason(runCommand('wake', {}, { wake: { wolSupported: false } }), 'wake_not_supported'));
  assert.ok(hasReason(runCommand('wake', {}, { power: { present: false, acConnected: false, batteryPercent: 0 } }), 'no_power_source'));
  assert.ok(hasReason(runCommand('wake', {}, { power: {} }), 'power_state_untested'));
  assert.equal(runCommand('wake', {}, { power: { present: true, acConnected: false, batteryPercent: 55 } }).allowed, true);
  assert.ok(hasReason(runCommand('wake', {}, { relay: { ...factsFor(INTEL).relay, available: false } }), 'relay_unavailable'));
  assert.ok(hasReason(runCommand('wake', {}, { relay: { ...factsFor(INTEL).relay, trusted: false } }), 'relay_unavailable'));
  assert.ok(hasReason(runCommand('wake', {}, { relay: { ...factsFor(INTEL).relay, publicPort: true } }), 'relay_unavailable'));
  assert.ok(hasReason(runCommand('wake', {}, { relay: { ...factsFor(INTEL).relay, lastHeartbeatAt: iso(-300_000) } }), 'relay_untested'));

  // workload transfer requires the workspace scope and a workspaceId.
  const transferAuth = commandContext('workload_transfer').authorization;
  assert.ok(hasReason(runCommand('workload_transfer', {}, { authorization: { ...transferAuth, workspaceIds: [] } }), 'workspace_scope_missing'));
  const req = commandRequest('workload_transfer');
  delete req.workspaceId;
  const noWorkspace = evaluatePowerCommand(req, commandContext('workload_transfer'));
  assert.ok(hasReason(noWorkspace, 'workspace_id_required'));
  assert.equal(noWorkspace.allowed, false);
});

test('COMMAND: pure bounded ledger; replay/dedupe, refusal auditing and per-capability sliding-window rate limits hold without mutating caller input', () => {
  const fresh = createPowerCommandLedger();
  assert.deepEqual(fresh, { schema: 'shall.powerRecovery.commandLedger.v1', version: 1, seen: [], rate: {}, audit: [] });

  const first = runCommand('wake', { commandId: 'audit-replay-1' });
  assert.equal(first.allowed, true);
  assert.equal(first.ledger.seen.length, 1);
  assert.equal(first.ledger.seen[0].commandId, 'audit-replay-1');
  assert.equal(first.ledger.rate.wake.length, 1);
  const snapshot = JSON.stringify(first.ledger);

  const replay = evaluatePowerCommand(
    commandRequest('wake', { commandId: 'audit-replay-1' }),
    commandContext('wake', { ledger: first.ledger }),
  );
  assert.equal(replay.allowed, false);
  assert.ok(hasReason(replay, 'replay_duplicate'));
  assert.equal(replay.grant, null);
  assert.equal(JSON.stringify(first.ledger), snapshot, 'caller ledger must never be mutated');
  assert.equal(first.ledger.seen.length, 1);
  assert.equal(first.ledger.audit.length, 1);
  assert.equal(replay.ledger.seen.length, 2);
  assert.equal(replay.ledger.audit.length, 2);
  assert.equal(replay.audit.decision, 'refused');
  assert.equal(replay.audit.commandId, 'audit-replay-1');
  assert.ok(replay.audit.reasonCodes.includes('replay_duplicate'));
  assert.deepEqual(replay.ledger.audit[1], replay.audit);
  assert.equal(replay.ledger.audit[0].decision, 'allowed');
  assert.equal(replay.ledger.audit[0].at, iso(0));

  // A different capability cannot reuse a previously seen commandId either.
  const cross = evaluatePowerCommand(
    commandRequest('lock', { commandId: 'audit-replay-1' }),
    commandContext('lock', { ledger: first.ledger }),
  );
  assert.ok(hasReason(cross, 'replay_duplicate'));

  // Refused attempts are audited and recorded too, so the id cannot be silently retried.
  const refused = runCommand('lock', { commandId: 'audit-refused-1', explicitOptIn: false });
  assert.equal(refused.allowed, false);
  assert.equal(refused.audit.decision, 'refused');
  assert.ok(refused.audit.reasonCodes.includes('explicit_opt_in_required'));
  assert.equal(refused.ledger.seen[0].decision, 'refused');
  const retry = evaluatePowerCommand(
    commandRequest('lock', { commandId: 'audit-refused-1' }),
    commandContext('lock', { ledger: refused.ledger }),
  );
  assert.ok(hasReason(retry, 'replay_duplicate'));
  assert.equal(retry.allowed, false);

  // Refused calls do not consume rate budget.
  const bad = evaluatePowerCommand(
    commandRequest('wake', { commandId: 'audit-rateless-bad', explicitOptIn: false }),
    commandContext('wake'),
  );
  const good = evaluatePowerCommand(
    commandRequest('wake', { commandId: 'audit-rateless-good' }),
    commandContext('wake', { ledger: bad.ledger }),
  );
  assert.equal(good.allowed, true);
  assert.equal(good.ledger.rate.wake.length, 1);

  // Every capability enforces its own per-hour limit and reports retryAfterMs.
  for (const cap of caps) {
    let ledger = createPowerCommandLedger();
    for (let i = 0; i < cap.rateLimit.max; i++) {
      const commandId = `audit-rate-${cap.id}-${i}`;
      const res = evaluatePowerCommand(commandRequest(cap.id, { commandId }), commandContext(cap.id, { ledger }));
      assert.equal(res.allowed, true, `${cap.id} #${i}: ${codes(res).join(',')}`);
      ledger = res.ledger;
    }
    assert.equal(ledger.rate[cap.id].length, cap.rateLimit.max);
    const limited = evaluatePowerCommand(
      commandRequest(cap.id, { commandId: `audit-rate-${cap.id}-over` }),
      commandContext(cap.id, { ledger }),
    );
    assert.equal(limited.allowed, false, cap.id);
    assert.ok(hasReason(limited, 'rate_limited'), cap.id);
    assert.equal(limited.grant, null);
    assert.ok(limited.retryAfterMs > 0 && limited.retryAfterMs <= cap.rateLimit.windowMs, cap.id);
    assert.equal(limited.retryAfterMs, cap.rateLimit.windowMs, cap.id);
    assert.equal(limited.ledger.rate[cap.id].length, cap.rateLimit.max, cap.id);
  }

  // Per capability, not global: an exhausted wake budget does not block lock.
  let ledger = createPowerCommandLedger();
  for (let i = 0; i < 6; i++) {
    const res = evaluatePowerCommand(commandRequest('wake', { commandId: `audit-wake-window-${i}` }), commandContext('wake', { ledger }));
    assert.equal(res.allowed, true);
    ledger = res.ledger;
  }
  assert.equal(evaluatePowerCommand(commandRequest('lock', { commandId: 'audit-lock-other' }), commandContext('lock', { ledger })).allowed, true);

  // Rate timestamps at or before (now - window) no longer count.
  const oldLedger = { ...createPowerCommandLedger(), rate: { wake: new Array(6).fill(CLOCK - HOUR) } };
  const afterWindow = evaluatePowerCommand(commandRequest('wake', { commandId: 'audit-rate-old' }), commandContext('wake', { ledger: oldLedger }));
  assert.equal(afterWindow.allowed, true);
  assert.equal(afterWindow.ledger.rate.wake.length, 1);

  // The seen/audit arrays are bounded at POWER_RECOVERY_LEDGER_LIMIT by design.
  const fullLedger = {
    ...createPowerCommandLedger(),
    seen: Array.from({ length: POWER_RECOVERY_LEDGER_LIMIT }, (_, i) => ({
      commandId: `audit-old-${i}`, capability: 'lock', at: CLOCK - 1_000_000, decision: 'allowed',
    })),
  };
  const bounded = evaluatePowerCommand(
    commandRequest('lock', { commandId: 'audit-after-limit' }),
    commandContext('lock', { ledger: fullLedger }),
  );
  assert.equal(bounded.ledger.seen.length, POWER_RECOVERY_LEDGER_LIMIT);
  assert.equal(bounded.ledger.seen.at(-1).commandId, 'audit-after-limit');
  assert.equal(bounded.ledger.seen.some((entry) => entry.commandId === 'audit-old-0'), false);
});

test('ACCOUNT & ERRORS: identity is issuer+subject only (never email); missing shapes/clock fail closed with typed errors', () => {
  assert.equal(accountIsolationKey(ACCOUNT), JSON.stringify([ACCOUNT.issuer, ACCOUNT.subject]));
  assert.equal(accountIsolationKey({ issuer: ACCOUNT.issuer }), null);
  assert.equal(accountIsolationKey({ subject: ACCOUNT.subject }), null);
  assert.equal(accountIsolationKey({}), null);
  assert.equal(accountIsolationKey(null), null);
  assert.equal(isSameAccount(ACCOUNT, { ...ACCOUNT }), true);
  assert.equal(isSameAccount(ACCOUNT, { ...ACCOUNT, subject: 'someone-else' }), false);
  assert.equal(isSameAccount({ ...ACCOUNT, email: 'same@audit.test' }, { ...ACCOUNT, email: 'same@audit.test', subject: 'other' }), false);
  assert.equal(isSameAccount(ACCOUNT, null), false);

  const noClock = { ...commandContext('lock'), now: undefined };
  expectPowerError(() => evaluatePowerCommand(commandRequest('lock'), noClock), 'powerRecovery/now-required');
  expectPowerError(() => evaluatePowerCommand(null, {}), 'powerRecovery/invalid-request');
  expectPowerError(() => evaluatePowerCommand({}, null), 'powerRecovery/invalid-context');
  expectPowerError(() => evaluatePowerCommand({}, {}), 'powerRecovery/now-required');
});

// ---------------------------------------------------------------------------
// 7. Battery / thermal thresholds
// ---------------------------------------------------------------------------

const THRESHOLD_RANK = { ok: 0, notify: 1, throttle: 2, drain: 3, checkpoint: 4, exhausted: 5 };

function assertThreshold(result, stage) {
  const rank = THRESHOLD_RANK[stage];
  assert.equal(result.stage, stage);
  assert.equal(result.rank, rank);
  assert.equal(result.assessed, true);
  assert.equal(result.actions.notify, rank >= 1);
  assert.equal(result.actions.throttle, rank >= 2);
  assert.equal(result.actions.drain, rank >= 3);
  assert.equal(result.actions.checkpoint, rank >= 4);
  assert.equal(result.actions.stopStartingNewWork, rank >= 3);
  assert.equal(result.actions.stopAllWork, rank >= 5);
  assert.equal(result.checkpointRequired, rank >= 4);
  assert.equal(result.checkpointBeforeExhaustion, rank >= 4);
  assert.equal(result.exhausted, rank >= 5);
  assert.equal(result.syntheticOnly, true);
}

test('THRESHOLDS: battery and thermal ladders reach notify, throttle, drain, checkpoint before exhaustion; the strongest trigger wins', () => {
  const batteryCases = [
    [70, 'ok'], [21, 'ok'], [20, 'notify'], [16, 'notify'], [15, 'throttle'], [11, 'throttle'],
    [10, 'drain'], [8, 'drain'], [7, 'checkpoint'], [6, 'checkpoint'], [5, 'exhausted'], [1, 'exhausted'], [0, 'exhausted'],
  ];
  for (const [percent, stage] of batteryCases) {
    const r = evaluatePowerThresholds({ battery: { percent, onAc: false } });
    assertThreshold(r, stage);
    assert.equal(r.triggers.length, stage === 'ok' ? 0 : 1, `battery ${percent}`);
    if (stage === 'checkpoint') {
      assert.equal(r.actions.stopAllWork, false, `checkpoint must come before exhaustion at ${percent}%`);
    }
  }

  const temperatureCases = [
    [60, 'ok'], [79.9, 'ok'], [80, 'notify'], [89.9, 'notify'], [90, 'throttle'], [99.9, 'throttle'],
    [100, 'drain'], [104.9, 'drain'], [105, 'checkpoint'], [109.9, 'checkpoint'], [110, 'exhausted'], [140, 'exhausted'],
  ];
  for (const [temperatureC, stage] of temperatureCases) {
    assertThreshold(evaluatePowerThresholds({ thermal: { temperatureC } }), stage);
  }
  for (const [pressure, stage] of [['nominal', 'ok'], ['fair', 'notify'], ['serious', 'throttle'], ['critical', 'checkpoint']]) {
    assertThreshold(evaluatePowerThresholds({ thermal: { pressure } }), stage);
  }

  // Strongest trigger wins across battery and thermal.
  let r = evaluatePowerThresholds({ battery: { percent: 7, onAc: false }, thermal: { temperatureC: 92 } });
  assertThreshold(r, 'checkpoint');
  assert.ok(r.triggers.some((t) => t.source === 'battery' && t.stage === 'checkpoint'));
  assert.ok(r.triggers.some((t) => t.source === 'thermal' && t.stage === 'throttle'));
  r = evaluatePowerThresholds({ battery: { percent: 4, onAc: false }, thermal: { temperatureC: 112 } });
  assertThreshold(r, 'exhausted');
  assert.equal(r.triggers.length, 2);
  r = evaluatePowerThresholds({ thermal: { temperatureC: 91, pressure: 'fair' } });
  assertThreshold(r, 'throttle');
  r = evaluatePowerThresholds({ battery: { percent: 30, onAc: false }, thermal: { temperatureC: 109 } });
  assertThreshold(r, 'checkpoint');
});

test('THRESHOLDS: AC/charging suspends battery thresholds (thermal still applies); no facts is untested, never ok; thresholds validate and are configurable', () => {
  for (const battery of [
    { percent: 3, onAc: true },
    { percent: 3, acConnected: true },
    { percent: 3, charging: true },
  ]) {
    let r = evaluatePowerThresholds({ battery });
    assert.equal(r.assessed, false);
    assert.equal(r.stage, 'untested');
    assert.equal(r.rank, -1);
    assert.equal(Object.values(r.actions).some(Boolean), false);
    assert.ok(r.notes.includes('battery_thresholds_suspended_on_ac'));

    r = evaluatePowerThresholds({ battery, thermal: { temperatureC: 82 } });
    assertThreshold(r, 'notify');
    assert.equal(r.triggers.some((t) => t.source === 'battery'), false);
    assert.equal(r.actions.drain, false);
    assert.equal(r.actions.stopAllWork, false);
  }

  let r = evaluatePowerThresholds();
  assert.equal(r.assessed, false);
  assert.equal(r.stage, 'untested');
  assert.equal(r.rank, -1);
  assert.equal(Object.values(r.actions).some(Boolean), false);
  assert.equal(r.checkpointRequired, false);
  assert.equal(r.exhausted, false);
  assert.ok(r.notes.includes('battery_facts_not_reported'));
  assert.ok(r.notes.includes('thermal_facts_not_reported'));

  r = evaluatePowerThresholds({ battery: { present: false } });
  assert.equal(r.stage, 'untested');
  assert.ok(r.notes.includes('battery_not_present'));
  r = evaluatePowerThresholds({ battery: { percent: 50, onAc: true }, thermal: {} });
  assert.equal(r.stage, 'untested');
  r = evaluatePowerThresholds({ battery: { percent: 50 }, thermal: { pressure: 'nominal' } });
  assertThreshold(r, 'ok');

  for (const thresholds of [
    { battery: { notifyPercent: 10 } }, // breaks notify > throttle > drain > checkpoint > stop
    { thermal: { notifyC: 100 } }, // breaks notify < throttle < drain < checkpoint < critical
    { battery: { unknownKey: 10 } },
    { unknownSection: { x: 1 } },
    { battery: { notifyPercent: '20' } },
    { battery: { notifyPercent: -1 } },
    { battery: { notifyPercent: 200 } },
    { battery: 'nope' },
  ]) {
    expectPowerError(
      () => evaluatePowerThresholds({}, { thresholds }),
      'powerRecovery/invalid-thresholds',
      JSON.stringify(thresholds),
    );
  }

  // Custom valid thresholds change the boundary and are echoed back.
  const customThresholds = {
    battery: { notifyPercent: 45, throttlePercent: 40, drainPercent: 35, checkpointPercent: 30, stopPercent: 25 },
    thermal: { notifyC: 70, throttleC: 75, drainC: 80, checkpointC: 85, criticalC: 90 },
  };
  let custom = evaluatePowerThresholds(
    { battery: { percent: 28, onAc: false }, thermal: { temperatureC: 76 } },
    { thresholds: customThresholds },
  );
  assertThreshold(custom, 'checkpoint');
  assert.equal(custom.thresholds.battery.notifyPercent, 45);
  assert.equal(custom.thresholds.thermal.criticalC, 90);
  custom = evaluatePowerThresholds({ battery: { percent: 24, onAc: false } }, { thresholds: customThresholds });
  assertThreshold(custom, 'exhausted');
  custom = evaluatePowerThresholds({ thermal: { temperatureC: 86 } }, { thresholds: customThresholds });
  assertThreshold(custom, 'checkpoint');
  custom = evaluatePowerThresholds({ thermal: { temperatureC: 90 } }, { thresholds: customThresholds });
  assertThreshold(custom, 'exhausted');
});

// ---------------------------------------------------------------------------
// 8. Bounded watchdog
// ---------------------------------------------------------------------------

const reconnectHistory = (n) => Array.from({ length: n }, (_, i) => ({
  at: iso(-(n - i) * 1000), action: 'reconnect',
}));

test('WATCHDOG: unreachable reconnect is bounded by a sliding window with exponential backoff; exhaustion names nextEligibleAt and always requires reevaluation', () => {
  const policy = POWER_RECOVERY_WATCHDOG_POLICY;

  for (let n = 0; n <= 5; n++) {
    const plan = planWatchdogRecovery({ now: CLOCK, state: 'unreachable', history: reconnectHistory(n) });
    assert.equal(plan.action, 'reconnect', `n=${n}`);
    assert.equal(plan.allowed, true);
    assert.equal(plan.delayMs, Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** n), `n=${n}`);
    assert.equal(plan.nextEligibleAt, new Date(CLOCK + plan.delayMs).toISOString());
    assert.equal(plan.requiresReevaluation, true);
    assert.equal(plan.bounds.reconnectsInWindow, n);
    assert.equal(plan.syntheticOnly, true);
  }

  const six = reconnectHistory(6); // oldest at CLOCK-6000
  let plan = planWatchdogRecovery({ now: CLOCK, state: 'unreachable', history: six });
  assert.equal(plan.action, 'exhausted');
  assert.equal(plan.allowed, false);
  assert.equal(plan.reason, 'reconnect_budget_exhausted');
  assert.equal(plan.nextEligibleAt, new Date(CLOCK - 6000 + policy.windowMs).toISOString());
  assert.equal(plan.requiresReevaluation, true);

  // At nextEligibleAt the oldest falls out of the window, so one reconnect is possible again.
  let later = planWatchdogRecovery({ now: CLOCK - 6000 + policy.windowMs, state: 'unreachable', history: six });
  assert.equal(later.action, 'reconnect');
  assert.equal(later.bounds.reconnectsInWindow, 5);

  // An old attempt outside the window is not counted.
  const old = [...reconnectHistory(5), { at: iso(-policy.windowMs - 1), action: 'reconnect' }];
  plan = planWatchdogRecovery({ now: CLOCK, state: 'unreachable', history: old });
  assert.equal(plan.action, 'reconnect');
  assert.equal(plan.bounds.reconnectsInWindow, 5);
  assert.equal(plan.delayMs, policy.maxDelayMs);

  // Future or unrelated history entries never consume budget.
  plan = planWatchdogRecovery({
    now: CLOCK,
    state: 'unreachable',
    history: [{ at: iso(1000), action: 'reconnect' }, { at: iso(-1000), action: 'unrelated' }],
  });
  assert.equal(plan.action, 'reconnect');
  assert.equal(plan.bounds.reconnectsInWindow, 0);

  // Policy override lowers the cap; invalid policies throw.
  plan = planWatchdogRecovery({ now: CLOCK, state: 'unreachable', history: reconnectHistory(2) }, { policy: { maxReconnects: 2 } });
  assert.equal(plan.action, 'exhausted');
  for (const badPolicy of [
    { maxReconnects: -1 }, { maxReconnects: 1.5 }, { unknownKey: 1 }, { windowMs: 0 },
    { maxDelayMs: 1000, baseDelayMs: 30000 }, { baseDelayMs: -1 },
  ]) {
    expectPowerError(
      () => planWatchdogRecovery({ now: CLOCK, state: 'unreachable' }, { policy: badPolicy }),
      'powerRecovery/invalid-policy',
      JSON.stringify(badPolicy),
    );
  }
});

test('WATCHDOG: stalled-boot restart requires a complete checkpoint + power and is bounded; safe_resume requires checkpoint + reconciliation; stop/revoke/sleep/login never restart', () => {
  const checkpoint = { id: 'cp-audit-1', complete: true };
  const power = { present: true, acConnected: true, batteryPercent: 60 };
  const restartHistory = (n) => Array.from({ length: n }, (_, i) => ({ at: iso(-(n - i) * 1000), action: 'restart' }));
  const policy = POWER_RECOVERY_WATCHDOG_POLICY;

  let plan = planWatchdogRecovery({ now: CLOCK, state: 'booting', stalled: true, checkpoint, power, history: [] });
  assert.equal(plan.action, 'restart');
  assert.equal(plan.allowed, true);
  assert.equal(plan.delayMs, 30_000);
  assert.equal(plan.requiresReevaluation, true);

  for (let n = 0; n <= 2; n++) {
    plan = planWatchdogRecovery({ now: CLOCK, state: 'booting', stalled: true, checkpoint, power, history: restartHistory(n) });
    assert.equal(plan.action, 'restart', `n=${n}`);
    assert.equal(plan.delayMs, Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** n), `n=${n}`);
  }
  plan = planWatchdogRecovery({ now: CLOCK, state: 'booting', stalled: true, checkpoint, power, history: restartHistory(3) });
  assert.equal(plan.action, 'exhausted');
  assert.equal(plan.allowed, false);
  assert.equal(plan.reason, 'restart_budget_exhausted');
  assert.equal(plan.nextEligibleAt, new Date(CLOCK - 3000 + policy.windowMs).toISOString());

  // Stall detection: explicit flag, or an old bootStartedAt unless explicitly not stalled.
  assert.equal(planWatchdogRecovery({ now: CLOCK, state: 'booting', checkpoint, power, history: [] }).action, 'wait');
  assert.equal(planWatchdogRecovery({ now: CLOCK, state: 'booting', bootStartedAt: iso(-policy.bootStallMs), checkpoint, power, history: [] }).action, 'restart');
  assert.equal(planWatchdogRecovery({ now: CLOCK, state: 'booting', bootStartedAt: iso(-policy.bootStallMs + 1), checkpoint, power, history: [] }).action, 'wait');
  assert.equal(planWatchdogRecovery({ now: CLOCK, state: 'booting', bootStartedAt: iso(-10 * MINUTE), stalled: false, checkpoint, power, history: [] }).action, 'wait');

  // A complete, identified checkpoint is required before restart.
  for (const badCheckpoint of [undefined, { id: 'cp', complete: false }, { id: '', complete: true }, { complete: true }]) {
    const r = planWatchdogRecovery({ now: CLOCK, state: 'booting', stalled: true, checkpoint: badCheckpoint, power, history: [] });
    assert.equal(r.action, 'wait');
    assert.equal(r.reason, 'checkpoint_required_before_restart');
    assert.equal(r.allowed, false);
  }

  // Power must be proven present before restart.
  assert.equal(planWatchdogRecovery({ now: CLOCK, state: 'booting', stalled: true, checkpoint, power: { present: false }, history: [] }).reason, 'no_power_source_for_restart');
  assert.equal(planWatchdogRecovery({ now: CLOCK, state: 'booting', stalled: true, checkpoint, power: undefined, history: [] }).reason, 'power_state_untested');
  assert.equal(planWatchdogRecovery({ now: CLOCK, state: 'booting', stalled: true, checkpoint, power: { acConnected: true }, history: [] }).action, 'restart');

  // Ready: safe_resume only from a complete checkpoint after reconciliation.
  let r = planWatchdogRecovery({ now: CLOCK, state: 'ready', checkpoint, reconciled: true });
  assert.equal(r.action, 'safe_resume');
  assert.equal(r.allowed, true);
  assert.equal(r.resumeFromCheckpointId, 'cp-audit-1');
  assert.equal(r.requiresReevaluation, true);
  r = planWatchdogRecovery({ now: CLOCK, state: 'ready', checkpoint, reconciled: false });
  assert.equal(r.action, 'wait');
  assert.equal(r.reason, 'reconcile_uncertain_effects_before_resume');
  assert.equal(r.allowed, false);
  r = planWatchdogRecovery({ now: CLOCK, state: 'ready', checkpoint });
  assert.equal(r.action, 'wait');
  r = planWatchdogRecovery({ now: CLOCK, state: 'ready', reconciled: true });
  assert.equal(r.action, 'none');
  assert.equal(r.reason, 'no_complete_checkpoint');

  // These states never restart and never claim success.
  for (const state of ['login_or_filevault_required', 'sleep', 'confirmed_off', 'wake_requested']) {
    r = planWatchdogRecovery({ now: CLOCK, state, stalled: true, checkpoint, power, history: [] });
    assert.equal(r.action, 'wait', state);
    assert.equal(r.allowed, false, state);
    assert.equal(r.requiresReevaluation, true, state);
  }

  // Stop / revoke always win.
  assert.equal(planWatchdogRecovery({ now: CLOCK, state: 'unreachable', stopped: true }).action, 'stop');
  const revoked = planWatchdogRecovery({ now: CLOCK, state: 'unreachable', revoked: true });
  assert.equal(revoked.action, 'stop');
  assert.equal(revoked.reason, 'revoked');
  assert.equal(revoked.allowed, false);

  expectPowerError(() => planWatchdogRecovery({ state: 'unreachable' }), 'powerRecovery/now-required');
  expectPowerError(() => planWatchdogRecovery({ now: CLOCK, state: 'awake' }), 'powerRecovery/invalid-state');
});

// ---------------------------------------------------------------------------
// 9. Portable workload transfer
// ---------------------------------------------------------------------------

test('TRANSFER: portable work to an eligible authorized same-account ready target gets a strictly newer writer epoch; it is never executed', () => {
  const res = evaluateWorkloadTransfer(transferInput());
  assert.equal(res.allowed, true, codes(res).join(','));
  assert.equal(res.decision, 'allowed');
  assert.equal(res.executed, false);
  assert.equal(res.portable, true);
  assert.equal(res.workId, 'work-audit-1');
  assert.equal(res.syntheticOnly, true);
  assert.equal(res.fencing.epoch, 13);
  assert.deepEqual(res.fencing.previousTokens, [7, 9, 4, 12]);
  assert.equal(res.fencing.staleWriterFenced, true);
  assert.equal(res.fencing.staleWriterTokenBehaviour, 'refuse_any_token_below_epoch');
  assert.equal(res.resumeFromCheckpointId, 'cp-audit-1');
  assert.equal(res.reconciliation.required, false);
  assert.deepEqual(res.effectsToRun.map((e) => e.effectId), ['fx-write-audit']);
  assert.equal(res.effectsToRun[0].nonIdempotent, false);
  assert.deepEqual(res.effectsSkipped, []);
  assert.equal(res.duplicateGuard.skipApplied, true);
  assert.equal(res.duplicateGuard.uncertainBlocksRetry, true);
  assert.equal(res.duplicateGuard.nonIdempotentRequiresKey, true);
  assert.deepEqual([...res.duplicateGuard.nonIdempotentKinds], ['push', 'deploy', 'migration']);
  assert.equal(res.target.accountKey, res.source.accountKey);
  assert.equal(res.source.accountKey, accountIsolationKey(ACCOUNT));

  // With no tokens at all the epoch starts at 1 (never 0, never reused).
  const minimal = {
    work: { id: 'work-min', kind: 'portable', effects: [] },
    source: { deviceId: 'audit-source-min', account: { ...ACCOUNT } },
    target: {
      deviceId: 'audit-target-min', account: { ...ACCOUNT }, eligible: true, authorized: true, state: 'ready',
      scopes: [POWER_RECOVERY_SCOPES.WORKLOAD_TRANSFER], readiness: READY_INTEL,
    },
    reconciled: true,
  };
  const r2 = evaluateWorkloadTransfer(minimal);
  assert.equal(r2.allowed, true, codes(r2).join(','));
  assert.equal(r2.fencing.epoch, 1);
  assert.equal(r2.fencing.previousTokens.length, 0);
  assert.equal(r2.executed, false);
  assert.equal(r2.resumeFromCheckpointId, null);
});

test('TRANSFER: portable, eligible, authorized, same-account, different-host, ready target and proven workload-transfer readiness are all required', () => {
  const mutations = [
    [(i) => { i.work.kind = 'device-bound'; }, 'work_not_portable'],
    [(i) => { i.target.eligible = false; }, 'target_not_eligible'],
    [(i) => { i.target.authorized = false; }, 'target_not_authorized'],
    [(i) => { i.target.account = { ...ACCOUNT, subject: 'someone-else' }; }, 'account_mismatch'],
    [(i) => { i.target.account = { ...ACCOUNT, issuer: 'https://other-audit.test' }; }, 'account_mismatch'],
    [(i) => { delete i.source.account; }, 'account_isolation_required'],
    [(i) => { i.target.deviceId = i.source.deviceId; }, 'same_host_target'],
    [(i) => { i.target.deviceId = ''; }, 'target_device_id_required'],
    [(i) => { i.target.state = 'sleep'; }, 'target_not_ready'],
    [(i) => { i.target.scopes = ['view']; }, 'target_scope_missing'],
    [(i) => { i.target.readiness = undefined; }, 'target_readiness_required'],
    [(i) => { i.target.readiness = reportFor(INTEL, {}, []); }, 'target_capability_untested'],
    [(i) => { i.target.readiness = { capabilities: [{ id: 'workload_transfer', status: 'unsupported' }] }; }, 'target_capability_unsupported'],
    [(i) => { i.target.readiness = { capabilities: [] }; }, 'target_capability_untested'],
    [(i) => { i.reconciled = false; }, 'reconcile_uncertain_effects_before_retry'],
    [(i) => { i.stop = true; }, 'stop_respected'],
    [(i) => { i.revoked = true; }, 'revoked'],
    [(i) => { i.source.stopped = true; }, 'stop_respected'],
    [(i) => { i.source.revoked = true; }, 'revoked'],
    [(i) => { i.target.revoked = true; }, 'revoked'],
  ];
  for (const [mutate, code] of mutations) {
    const input = transferInput();
    mutate(input);
    const r = evaluateWorkloadTransfer(input);
    assert.equal(r.allowed, false, `${code} should refuse`);
    assert.ok(hasReason(r, code), `${code}: got ${codes(r).join(',')}`);
    assert.equal(r.executed, false);
  }

  expectPowerError(() => evaluateWorkloadTransfer({}), 'powerRecovery/invalid-work');
  expectPowerError(() => evaluateWorkloadTransfer({ work: { kind: 'portable' } }), 'powerRecovery/invalid-host');
});

test('TRANSFER: uncertain effects block retry, applied effects (source or target) are skipped, non-idempotent kinds need idempotency keys, stop/revoke is respected', () => {
  // uncertain / unknown / unrecognised statuses all block and are listed for reconciliation
  for (const status of ['uncertain', 'unknown', 'in_progress']) {
    const input = transferInput();
    input.work.effects = [{ id: 'fx-push-audit', kind: 'push', status, idempotencyKey: 'idem-audit-1' }];
    const r = evaluateWorkloadTransfer(input);
    assert.equal(r.allowed, false, status);
    assert.ok(hasReason(r, 'reconcile_uncertain_effects_first'), status);
    assert.equal(r.reconciliation.required, true);
    assert.deepEqual(r.reconciliation.uncertainEffects.map((e) => e.effectId), ['fx-push-audit']);
    assert.deepEqual(r.effectsToRun, []);
    assert.equal(r.executed, false);
    const again = evaluateWorkloadTransfer({ ...input, reconciled: true });
    assert.equal(again.allowed, false, `${status}: reconciled:true must not bypass uncertain effects`);
  }

  // confirmed applied -> skipped, never re-run
  let input = transferInput();
  input.work.effects = [{ id: 'fx-applied-audit', kind: 'push', status: 'confirmed_applied' }];
  let r = evaluateWorkloadTransfer(input);
  assert.equal(r.allowed, true);
  assert.deepEqual(r.effectsToRun, []);
  assert.equal(r.effectsSkipped[0].reason, 'already_applied');
  assert.equal(r.effectsSkipped[0].effectId, 'fx-applied-audit');

  // confirmed applied on target -> skipped
  input = transferInput();
  input.target.appliedEffectIds = ['fx-write-audit'];
  r = evaluateWorkloadTransfer(input);
  assert.equal(r.allowed, true);
  assert.deepEqual(r.effectsToRun, []);
  assert.equal(r.effectsSkipped[0].reason, 'already_applied_on_target');

  // push / deploy / migration need an idempotency key; with a key they can be queued.
  for (const kind of ['push', 'deploy', 'migration']) {
    input = transferInput();
    input.work.effects = [{ id: `fx-${kind}-audit`, kind, status: 'pending' }];
    r = evaluateWorkloadTransfer(input);
    assert.equal(r.allowed, false, kind);
    assert.ok(hasReason(r, 'idempotency_key_required'), kind);
    input.work.effects[0].idempotencyKey = `idem-${kind}-audit`;
    r = evaluateWorkloadTransfer(input);
    assert.equal(r.allowed, true, kind);
    assert.equal(r.effectsToRun[0].nonIdempotent, true);
    assert.equal(r.effectsToRun[0].idempotencyKey, `idem-${kind}-audit`);
  }

  // plain writes need no key; pending/undefined/null/planned/confirmed_not_applied are runnable.
  for (const status of [undefined, null, 'planned', 'confirmed_not_applied']) {
    input = transferInput();
    input.work.effects = [{ id: 'fx-write-audit', kind: 'write', status }];
    r = evaluateWorkloadTransfer(input);
    assert.equal(r.allowed, true, String(status));
    assert.equal(r.effectsToRun.length, 1);
  }

  input = transferInput();
  input.work.effects = [{ kind: 'write', status: 'pending' }];
  expectPowerError(() => evaluateWorkloadTransfer(input), 'powerRecovery/invalid-effect');
});

// ---------------------------------------------------------------------------
// 10. Per-model recovery matrix
// ---------------------------------------------------------------------------

test('MATRIX: 5 models x 14 scenarios = 70 rows; by default every row is untested with null timings/data-loss and zero accepted hardware evidence', () => {
  const matrix = buildPowerRecoveryMatrix();
  assert.equal(matrix.rows.length, 70);
  assert.equal(matrix.summary.models, 5);
  assert.equal(matrix.summary.scenariosPerModel, 14);
  assert.equal(matrix.summary.totalRows, 70);
  assert.deepEqual(
    { supported: matrix.summary.supported, unsupported: matrix.summary.unsupported, untested: matrix.summary.untested },
    { supported: 0, unsupported: 0, untested: 70 },
  );
  assert.equal(matrix.models.length, 5);
  assert.equal(matrix.models.every((m) => m.status === 'untested'), true);
  assert.equal(matrix.syntheticOnly, true);

  const pairs = new Set();
  for (const row of matrix.rows) {
    assert.equal(row.status, 'untested');
    assert.equal(row.recoveryMs, null);
    assert.equal(row.dataLoss, null);
    assert.equal(row.acceptedHardwareEvidence, 0);
    assert.equal(row.untestedReason, 'no_matching_hardware_evidence');
    assert.equal(row.architecture, profile(row.modelId).architecture);
    assert.equal(row.platform, profile(row.modelId).platform);
    pairs.add(`${row.modelId}/${row.caseId}`);
    assert.equal(Object.isFrozen(row), true);
  }
  assert.equal(pairs.size, 70);

  assert.deepEqual(POWER_RECOVERY_MATRIX_CASES.map((c) => c.id), [
    'ac-lid-open-wifi-sleep', 'ac-lid-closed-wifi-sleep', 'battery-lid-open-wifi-sleep',
    'battery-lid-closed-wifi-sleep', 'ac-lid-closed-ethernet-sleep', 'battery-lid-closed-ethernet-sleep',
    'battery-lid-closed-wifi-deep-sleep', 'battery-charger-return', 'battery-mobile-off-lan',
    'relay-down', 'both-asleep', 'lost-power-network', 'locked-boot', 'stale-reconnect',
  ]);
  for (const c of POWER_RECOVERY_MATRIX_CASES) {
    assert.equal(matrix.rows.filter((r) => r.caseId === c.id).length, 5, c.id);
  }
  // future models are present and still untested (x86_64 Linux/Windows do not inherit Intel evidence)
  for (const id of ['linux-host-future', 'windows-host-future', MINI]) {
    assert.equal(matrix.rows.filter((r) => r.modelId === id).length, 14, id);
    assert.equal(matrix.rows.filter((r) => r.modelId === id).every((r) => r.status === 'untested'), true, id);
  }
});

test('MATRIX: only same-model + same-architecture hardware evidence upgrades its own row; Apple Silicon, synthetic, invalid-build and failed evidence never promote another model', () => {
  const findRow = (matrix, modelId, caseId) => matrix.rows.find((r) => r.modelId === modelId && r.caseId === caseId);

  let matrix = buildPowerRecoveryMatrix({
    evidence: [{
      kind: 'hardware', modelId: INTEL, caseId: 'stale-reconnect', architecture: 'x86_64',
      buildArchitecture: 'x86_64', passed: true, recoveryMs: 41_000, dataLoss: false,
    }],
  });
  assert.equal(matrix.summary.supported, 1);
  assert.equal(matrix.summary.untested, 69);
  let row = findRow(matrix, INTEL, 'stale-reconnect');
  assert.equal(row.status, 'supported');
  assert.equal(row.recoveryMs, 41_000);
  assert.equal(row.dataLoss, false);
  assert.equal(row.acceptedHardwareEvidence, 1);
  assert.equal(findRow(matrix, M5, 'stale-reconnect').status, 'untested');
  assert.equal(findRow(matrix, INTEL, 'relay-down').status, 'untested');
  assert.equal(matrix.models.find((m) => m.modelId === INTEL).status, 'partial');
  assert.equal(matrix.models.find((m) => m.modelId === M5).status, 'untested');

  // M5's own hardware evidence upgrades only its M5 row (never Intel).
  matrix = buildPowerRecoveryMatrix({
    evidence: [{
      kind: 'hardware', modelId: M5, caseId: 'ac-lid-open-wifi-sleep', architecture: 'arm64',
      passed: true, recoveryMs: 12_000, dataLoss: false,
    }],
  });
  assert.equal(findRow(matrix, M5, 'ac-lid-open-wifi-sleep').status, 'supported');
  assert.equal(findRow(matrix, INTEL, 'ac-lid-open-wifi-sleep').status, 'untested');
  assert.equal(findRow(matrix, MINI, 'ac-lid-open-wifi-sleep').status, 'untested');

  // Apple Silicon evidence attached to the Intel model is rejected by architecture.
  matrix = buildPowerRecoveryMatrix({
    evidence: [{
      kind: 'hardware', modelId: INTEL, caseId: 'locked-boot', architecture: 'arm64',
      buildArchitecture: 'arm64', passed: true, recoveryMs: 9_000, dataLoss: false,
    }],
  });
  assert.equal(matrix.summary.supported, 0);
  assert.equal(matrix.summary.untested, 70);
  row = findRow(matrix, INTEL, 'locked-boot');
  assert.equal(row.status, 'untested');
  assert.ok(row.reasons.some((x) => x.code === 'architecture_mismatch'));
  assert.equal(row.untestedReason, 'architecture_mismatch');
  assert.equal(row.recoveryMs, null);
  assert.equal(row.dataLoss, null);

  // Synthetic evidence never promotes.
  matrix = buildPowerRecoveryMatrix({
    evidence: [{
      kind: 'synthetic', modelId: INTEL, caseId: 'relay-down', architecture: 'x86_64',
      passed: true, recoveryMs: 1, dataLoss: false,
    }],
  });
  assert.equal(matrix.summary.supported, 0);
  assert.ok(findRow(matrix, INTEL, 'relay-down').reasons.some((x) => x.code === 'synthetic_evidence_not_hardware'));

  // Invalid kind and incompatible build never promote.
  matrix = buildPowerRecoveryMatrix({
    evidence: [{ kind: 'simulated', modelId: INTEL, caseId: 'relay-down', architecture: 'x86_64', passed: true }],
  });
  assert.equal(matrix.summary.supported, 0);
  assert.ok(findRow(matrix, INTEL, 'relay-down').reasons.some((x) => x.code === 'evidence_kind_invalid'));
  matrix = buildPowerRecoveryMatrix({
    evidence: [{
      kind: 'hardware', modelId: INTEL, caseId: 'relay-down', architecture: 'x86_64',
      buildArchitecture: 'arm64', passed: true,
    }],
  });
  assert.equal(matrix.summary.supported, 0);
  assert.ok(findRow(matrix, INTEL, 'relay-down').reasons.some((x) => x.code === 'build_architecture_incompatible'));

  // Failed hardware evidence marks only its own row unsupported, with no timings inferred.
  matrix = buildPowerRecoveryMatrix({
    evidence: [{ kind: 'hardware', modelId: M5, caseId: 'both-asleep', architecture: 'arm64', passed: false }],
  });
  assert.equal(matrix.summary.unsupported, 1);
  assert.equal(matrix.summary.supported, 0);
  row = findRow(matrix, M5, 'both-asleep');
  assert.equal(row.status, 'unsupported');
  assert.equal(row.recoveryMs, null);
  assert.equal(row.dataLoss, null);
  assert.equal(findRow(matrix, M5, 'relay-down').status, 'untested');

  // Evidence that names no matching model / case (or no architecture) changes nothing.
  matrix = buildPowerRecoveryMatrix({
    evidence: [
      { kind: 'hardware', caseId: 'relay-down', architecture: 'x86_64', passed: true },
      { kind: 'hardware', modelId: INTEL, caseId: 'unknown-case', architecture: 'x86_64', passed: true },
      { kind: 'hardware', modelId: INTEL, caseId: 'lost-power-network', passed: true },
    ],
  });
  assert.equal(matrix.summary.untested, 70);
  assert.equal(matrix.rows.some((r) => r.status !== 'untested'), false);
});

// ---------------------------------------------------------------------------
// 11. Findings FIXED by SW-626 — regression tests pin the safe contract
// ---------------------------------------------------------------------------
//
// W623-F1..F7 were recorded in
// docs/implementation/workstreams/v10-pwr-model-independent-validation.md and
// reports/evidence/v10-pwr-model-independent-validation-2026-12-23.json.
// SW-626 fixes them in the pure model; these tests now assert the fixed
// behaviour. Negative cases from the original audit are retained.

test('FINDING F1 (FIXED, Medium): hardware evidence must carry a matching catalog modelId; unbound evidence never promotes any model', () => {
  const unboundX64 = { kind: 'hardware', architecture: 'x86_64', buildArchitecture: 'x86_64', passed: true, at: iso(0) };
  let r = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [unboundX64] }, { now: CLOCK });
  assert.equal(r.model.supportStatus, 'untested');
  assert.equal(r.verdict, 'untested');
  assert.equal(r.model.evidence.accepted.length, 0);
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_missing'));

  const unboundArm = { kind: 'hardware', architecture: 'arm64', buildArchitecture: 'arm64', passed: true };
  for (const modelId of [M5, MINI]) {
    r = evaluatePowerReadiness({ modelId, facts: factsFor(modelId), evidence: [unboundArm] }, { now: CLOCK });
    assert.equal(r.model.supportStatus, 'untested', modelId);
    assert.equal(r.verdict, 'untested', modelId);
    assert.equal(r.model.evidence.accepted.length, 0, modelId);
    assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_missing'), modelId);
  }

  // A bound, matching pass still promotes its own model.
  r = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [evidenceFor(INTEL)] }, { now: CLOCK });
  assert.equal(r.model.supportStatus, 'supported');
  assert.equal(r.verdict, 'ready');

  // Wrong model and wrong architecture stay rejected (negative controls).
  r = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [evidenceFor(M5)] }, { now: CLOCK });
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_mismatch'));
  r = evaluatePowerReadiness({
    modelId: INTEL, facts: factsFor(INTEL), evidence: [{ ...unboundX64, modelId: INTEL, architecture: 'arm64' }],
  }, { now: CLOCK });
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'architecture_mismatch'));
  // An unbound failing test is not "matching" evidence and cannot mark a model unsupported.
  r = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [{ ...unboundX64, passed: false }] }, { now: CLOCK });
  assert.equal(r.model.supportStatus, 'untested');
});

test('FINDING F2 (FIXED, Medium): derivePowerState reuses the evaluated relay verdict for trust, independence and every public-port alias', () => {
  const freshRelay = {
    kind: 'independent-lan-relay', independent: true, alwaysOn: true, trusted: true, available: true,
    publicPortsExposed: false, lastHeartbeatAt: iso(0),
  };
  const host = { reachable: true, reportedState: 'awake', lastHeartbeatAt: iso(0) };
  const health = { authenticated: true, ok: true, checkedAt: iso(0) };

  const ready = derivePowerState({ relay: freshRelay, host, health }, { now: CLOCK });
  assert.equal(ready.state, 'ready');
  assert.equal(ready.relayAvailable, true);
  assert.equal(ready.relayUsableForWake, true);

  for (const override of [
    { publicPort: true }, { portForwarding: true }, { publicPorts: ['443'] }, { publicPortsExposed: true },
    { trusted: false }, { independent: false }, { alwaysOn: false }, { available: false },
  ]) {
    const relay = { ...freshRelay, ...override };
    assert.notEqual(evaluateRelay(relay, { now: CLOCK }).status, 'supported', JSON.stringify(override));
    const s = derivePowerState({ relay, host, health }, { now: CLOCK });
    assert.equal(s.relayUsableForWake, false, JSON.stringify(override));
    assert.equal(s.relayAvailable, false, JSON.stringify(override));
    assert.equal(s.state, 'unreachable', JSON.stringify(override));
  }

  // A missing or stale heartbeat is not relay health either.
  let s = derivePowerState({ relay: { ...freshRelay, lastHeartbeatAt: undefined }, host, health }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');
  assert.equal(s.relayAvailable, false);
  s = derivePowerState({ relay: { ...freshRelay, lastHeartbeatAt: iso(-90_001) }, host, health }, { now: CLOCK });
  assert.equal(s.state, 'unreachable');
  assert.equal(s.relayUsableForWake, false);
});

test('FINDING F3 (FIXED, Low): workload transfer requires explicit valid target scopes — missing/null/non-array are refused', () => {
  for (const scopes of [undefined, null, 'workspace.power.transfer', 42, {}, []]) {
    const input = transferInput();
    input.target.scopes = scopes;
    const r = evaluateWorkloadTransfer(input);
    assert.equal(r.allowed, false, String(scopes));
    assert.equal(r.decision, 'refused');
    assert.ok(hasReason(r, 'target_scope_missing'), String(scopes));
    assert.equal(r.executed, false);
  }
  // Wrong scope within a valid array is still refused.
  let input = transferInput();
  input.target.scopes = ['view'];
  assert.ok(hasReason(evaluateWorkloadTransfer(input), 'target_scope_missing'));
  // Valid explicit scopes still allow.
  input = transferInput();
  input.target.scopes = [POWER_RECOVERY_SCOPES.WORKLOAD_TRANSFER];
  assert.equal(evaluateWorkloadTransfer(input).allowed, true);
});

test('FINDING F4 (FIXED, Low): duplicate pending effect ids in one batch are deduped; conflicting duplicates are refused', () => {
  const input = transferInput();
  input.work.effects = [
    { id: 'fx-dup-audit', kind: 'write', status: 'pending' },
    { id: 'fx-dup-audit', kind: 'write', status: 'pending' },
    { id: 'fx-dup-audit', kind: 'write', status: 'pending' },
  ];
  const r = evaluateWorkloadTransfer(input);
  assert.equal(r.allowed, true);
  assert.deepEqual(r.effectsToRun.map((e) => e.effectId), ['fx-dup-audit']);
  assert.equal(r.effectsDeduplicated.length, 2);
  assert.equal(r.effectsDeduplicated.every((d) => d.reason === 'duplicate_effect_id'), true);
  assert.equal(r.duplicateGuard.dedupeById, true);

  // Once the target records the id, the deduped batch is fully skipped.
  const applied = transferInput();
  applied.work.effects = input.work.effects;
  applied.target.appliedEffectIds = ['fx-dup-audit'];
  assert.deepEqual(evaluateWorkloadTransfer(applied).effectsToRun, []);

  // Same id with a conflicting kind/status is refused clearly, not queued twice.
  const conflict = transferInput();
  conflict.work.effects = [
    { id: 'fx-dup-audit', kind: 'write', status: 'pending' },
    { id: 'fx-dup-audit', kind: 'deploy', status: 'confirmed_applied' },
  ];
  const blocked = evaluateWorkloadTransfer(conflict);
  assert.equal(blocked.allowed, false);
  assert.ok(hasReason(blocked, 'duplicate_effect_id_conflict'));
  assert.ok(blocked.effectsToRun.length <= 1);
  assert.equal(new Set(blocked.effectsToRun.map((e) => e.effectId)).size, blocked.effectsToRun.length);
});

test('FINDING F5 (FIXED, Low): readiness and relay require an injected clock; missing clock or heartbeat is untested, never ready/supported', () => {
  const staleFacts = factsFor(INTEL);
  staleFacts.relay = { ...staleFacts.relay, lastHeartbeatAt: iso(-30 * 24 * HOUR) };
  staleFacts.heartbeat = { at: iso(-30 * 24 * HOUR), state: 'ready' };

  const noClock = evaluatePowerReadiness(
    { modelId: INTEL, facts: staleFacts, evidence: [evidenceFor(INTEL)] },
    {},
  );
  assert.equal(noClock.verdict, 'untested');
  assert.equal(noClock.relay.status, 'untested');
  assert.equal(noClock.asOf, null);
  assert.ok(noClock.restrictions.includes('clock_not_injected'));
  assert.ok(hasReason(noClock.relay, 'relay_clock_missing'));

  const withClock = evaluatePowerReadiness(
    { modelId: INTEL, facts: staleFacts, evidence: [evidenceFor(INTEL)] },
    { now: CLOCK },
  );
  assert.notEqual(withClock.verdict, 'ready');
  assert.equal(withClock.relay.status, 'untested');
  assert.ok(hasReason(withClock.relay, 'relay_heartbeat_stale'));

  const noHeartbeat = evaluateRelay({
    kind: 'independent-lan-relay', independent: true, alwaysOn: true, trusted: true, available: true, publicPortsExposed: false,
  }, { now: CLOCK });
  assert.equal(noHeartbeat.status, 'untested');
  assert.equal(noHeartbeat.usableForWake, false);
  assert.equal(noHeartbeat.heartbeatFresh, false);
  assert.ok(hasReason(noHeartbeat, 'relay_heartbeat_missing'));

  const noClockRelay = evaluateRelay({
    kind: 'independent-lan-relay', independent: true, alwaysOn: true, trusted: true, available: true,
    publicPortsExposed: false, lastHeartbeatAt: iso(0),
  });
  assert.equal(noClockRelay.status, 'untested');
  assert.equal(noClockRelay.usableForWake, false);
  assert.ok(hasReason(noClockRelay, 'relay_clock_missing'));

  // A missing heartbeat also blocks the whole readiness verdict.
  const facts = factsFor(INTEL);
  delete facts.relay.lastHeartbeatAt;
  const r = evaluatePowerReadiness({ modelId: INTEL, facts, evidence: [evidenceFor(INTEL)] }, { now: CLOCK });
  assert.notEqual(r.verdict, 'ready');
  assert.equal(r.relay.status, 'untested');
  assert.ok(hasReason(r.relay, 'relay_heartbeat_missing'));
});

test('FINDING F6 (FIXED, Low): ready requires all 12 mandatory checks supported/fresh, not only the 9 capability rows', () => {
  const facts = factsFor(INTEL);
  delete facts.battery;
  const r = evaluatePowerReadiness(
    { modelId: INTEL, facts, evidence: [evidenceFor(INTEL)] },
    { now: CLOCK },
  );
  assert.equal(r.verdict, 'limited');
  assert.equal(r.summary.checks.untested, 1);
  assert.equal(r.checks.find((c) => c.id === 'battery_health').status, 'untested');
  assert.equal(r.summary.capabilities.supported, 9);
  assert.equal(r.restrictions.includes('readiness_checks_not_all_supported'), true);

  // Each remaining mandatory fact group is also required for a ready headline.
  for (const missing of ['battery', 'power', 'thermal', 'network', 'wake', 'lid', 'login', 'relay']) {
    const factsMissing = factsFor(INTEL);
    delete factsMissing[missing];
    const report = evaluatePowerReadiness(
      { modelId: INTEL, facts: factsMissing, evidence: [evidenceFor(INTEL)] },
      { now: CLOCK },
    );
    assert.notEqual(report.verdict, 'ready', missing);
  }
  // The untouched full fixture is still exactly ready with 12/12 checks.
  const full = reportFor(INTEL);
  assert.equal(full.verdict, 'ready');
  assert.equal(full.summary.checks.supported, 12);
});

test('FINDING F7 (FIXED, Low): any failed matching hardware test keeps the model/row unsupported regardless of pass order', () => {
  const pass = evidenceFor(INTEL);
  const fail = evidenceFor(INTEL, { passed: false });
  for (const evidence of [[fail, pass], [pass, fail]]) {
    const r = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence }, { now: CLOCK });
    assert.equal(r.model.supportStatus, 'unsupported');
    assert.equal(r.verdict, 'unsupported');
    assert.equal(r.capabilities.every((c) => c.status === 'unsupported'), true);
    assert.equal(r.model.evidence.accepted.length, 2);
  }
  // A pass alone still promotes; rejected (non-matching) evidence cannot taint it.
  const clean = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [pass] }, { now: CLOCK });
  assert.equal(clean.model.supportStatus, 'supported');
  assert.equal(clean.verdict, 'ready');
  const wrongArchFail = evidenceFor(INTEL, { passed: false, architecture: 'arm64' });
  const tainted = evaluatePowerReadiness(
    { modelId: INTEL, facts: factsFor(INTEL), evidence: [pass, wrongArchFail] },
    { now: CLOCK },
  );
  assert.equal(tainted.model.supportStatus, 'supported');
  assert.equal(tainted.verdict, 'ready');

  // Same sticky-failure policy in the matrix, both orders.
  for (const evidence of [
    [
      { kind: 'hardware', modelId: INTEL, caseId: 'relay-down', architecture: 'x86_64', passed: false },
      { kind: 'hardware', modelId: INTEL, caseId: 'relay-down', architecture: 'x86_64', passed: true, recoveryMs: 5_000, dataLoss: false },
    ],
    [
      { kind: 'hardware', modelId: INTEL, caseId: 'relay-down', architecture: 'x86_64', passed: true, recoveryMs: 5_000, dataLoss: false },
      { kind: 'hardware', modelId: INTEL, caseId: 'relay-down', architecture: 'x86_64', passed: false },
    ],
  ]) {
    const matrix = buildPowerRecoveryMatrix({ evidence });
    const row = matrix.rows.find((r) => r.modelId === INTEL && r.caseId === 'relay-down');
    assert.equal(row.status, 'unsupported');
    assert.equal(row.recoveryMs, null);
    assert.equal(row.dataLoss, null);
  }
  const passOnly = buildPowerRecoveryMatrix({
    evidence: [{ kind: 'hardware', modelId: INTEL, caseId: 'relay-down', architecture: 'x86_64', passed: true, recoveryMs: 5_000, dataLoss: false }],
  });
  assert.equal(passOnly.rows.find((r) => r.modelId === INTEL && r.caseId === 'relay-down').status, 'supported');
});

// SW-626 / PWR-01/03/05/06/09 — regression tests for the seven findings raised by
// the SW-623 independent audit (W623-F1..F7).
//
// Keychain-free, synthetic-only, injected clock/facts. Imports node:test,
// node:assert/strict and the pure powerRecovery model only. No OS, network,
// credential or hardware access. No full `npm test`; run this file explicitly.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  POWER_RECOVERY_MODELS,
  POWER_RECOVERY_SCOPES,
  evaluateRelay,
  evaluatePowerReadiness,
  derivePowerState,
  evaluateWorkloadTransfer,
  buildPowerRecoveryMatrix,
  PowerRecoveryError,
} from '../src/powerRecovery.js';

const NOW = Date.parse('2026-12-23T17:00:00.000Z');
const iso = (offsetMs = 0) => new Date(NOW + offsetMs).toISOString();
const MINUTE = 60_000;
const HOUR = 3_600_000;

const INTEL = 'macbook-pro-16-2019-intel';
const M5 = 'macbook-pro-m5-pro';
const MINI = 'mac-mini-future';
const ACCOUNT = Object.freeze({ issuer: 'https://id.regress.example.test', subject: 'acct-regress-626' });
const SOURCE = 'intel-source-regress-626';
const TARGET = 'm5-target-regress-626';

const profile = (id) => POWER_RECOVERY_MODELS.find((model) => model.id === id);
const codes = (result) => result.reasons.map((reason) => reason.code);
const hasReason = (result, code) => codes(result).includes(code);

function factsFor(modelId = INTEL) {
  const model = profile(modelId);
  return {
    architecture: {
      platform: model.platform,
      architecture: model.architecture,
      ...(model.modelIdentifier ? { modelIdentifier: model.modelIdentifier } : {}),
    },
    os: { name: model.platform, version: '15.0', supported: true, securitySupported: true },
    agents: [{ id: 'agent-regress', installed: true, compatible: true }],
    tools: [{ id: 'tool-regress', installed: true, compatible: true }],
    battery: { present: true, health: 'normal' },
    power: { present: true, acConnected: true, batteryPercent: 64 },
    thermal: { pressure: 'nominal', temperatureC: 45 },
    resource: { memoryFreePercent: 44, diskFreePercent: 24 },
    network: { adapters: [{ type: 'wifi', connected: true }] },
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
    activeWork: [],
    lastSuccessfulTest: { at: iso(0), kind: 'synthetic', passed: true },
  };
}

function passEvidence(modelId = INTEL, overrides = {}) {
  const model = profile(modelId);
  return {
    kind: 'hardware',
    modelId,
    architecture: model.architecture,
    buildArchitecture: model.architecture,
    passed: true,
    at: iso(0),
    evidenceId: `regress-evidence-${modelId}`,
    ...overrides,
  };
}

function readiness(modelId = INTEL, factsOverrides = {}, evidence = [passEvidence(modelId)]) {
  const facts = { ...factsFor(modelId) };
  for (const [key, value] of Object.entries(factsOverrides)) {
    if (value === undefined) delete facts[key];
    else facts[key] = value;
  }
  return evaluatePowerReadiness({ modelId, facts, evidence }, { now: NOW });
}

function transferInput() {
  return {
    work: {
      id: 'work-regress-626',
      kind: 'portable',
      fencingToken: 10,
      checkpoint: { id: 'cp-regress-626', complete: true },
      effects: [{ id: 'fx-write-regress', kind: 'write', status: 'pending' }],
    },
    source: { deviceId: SOURCE, account: { ...ACCOUNT }, writerEpoch: 10 },
    target: {
      deviceId: TARGET,
      account: { ...ACCOUNT },
      eligible: true,
      authorized: true,
      state: 'ready',
      scopes: [POWER_RECOVERY_SCOPES.WORKLOAD_TRANSFER],
      readiness: readiness(INTEL),
      fencingEpoch: 3,
      appliedEffectIds: [],
    },
    activeWriter: { fencingToken: 11 },
    reconciled: true,
  };
}

// ---------------------------------------------------------------------------
// F1 — hardware evidence must be bound to this catalog model
// ---------------------------------------------------------------------------

test('REGRESSION F1: unbound / missing / wrong model or architecture hardware evidence is rejected for every model', () => {
  const unboundIntel = { kind: 'hardware', architecture: 'x86_64', buildArchitecture: 'x86_64', passed: true };
  let r = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [unboundIntel] }, { now: NOW });
  assert.equal(r.model.supportStatus, 'untested');
  assert.equal(r.verdict, 'untested');
  assert.equal(r.model.evidence.accepted.length, 0);
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_missing'));

  const unboundArm = { kind: 'hardware', architecture: 'arm64', buildArchitecture: 'arm64', passed: true };
  for (const modelId of [M5, MINI]) {
    r = evaluatePowerReadiness({ modelId, facts: factsFor(modelId), evidence: [unboundArm] }, { now: NOW });
    assert.equal(r.model.supportStatus, 'untested', modelId);
    assert.equal(r.verdict, 'untested', modelId);
    assert.equal(r.model.evidence.accepted.length, 0, modelId);
    assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_missing'), modelId);
  }

  // Empty/whitespace modelId is also "missing", never bound.
  for (const badModelId of ['', '   ', null]) {
    r = evaluatePowerReadiness({
      modelId: INTEL, facts: factsFor(INTEL), evidence: [{ ...passEvidence(INTEL), modelId: badModelId }],
    }, { now: NOW });
    assert.equal(r.model.supportStatus, 'untested', String(badModelId));
    assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_missing'));
  }

  // Bound pass still promotes its own model; other bindings are rejected.
  assert.equal(readiness(INTEL).model.supportStatus, 'supported');
  r = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [passEvidence(M5)] }, { now: NOW });
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_mismatch'));
  r = evaluatePowerReadiness({
    modelId: INTEL, facts: factsFor(INTEL), evidence: [passEvidence(INTEL, { architecture: 'arm64' })],
  }, { now: NOW });
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'architecture_mismatch'));
  r = evaluatePowerReadiness({
    modelId: INTEL, facts: factsFor(INTEL), evidence: [passEvidence(INTEL, { platform: 'linux' })],
  }, { now: NOW });
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'platform_mismatch'));
  r = evaluatePowerReadiness({
    modelId: INTEL, facts: factsFor(INTEL), evidence: [passEvidence(INTEL, { modelIdentifier: 'MacBookPro18,3' })],
  }, { now: NOW });
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'model_identifier_mismatch'));

  // A bound pass + an unbound pass accepts only the bound one.
  r = evaluatePowerReadiness({
    modelId: INTEL, facts: factsFor(INTEL), evidence: [passEvidence(INTEL), unboundIntel],
  }, { now: NOW });
  assert.equal(r.model.supportStatus, 'supported');
  assert.equal(r.model.evidence.accepted.length, 1);
  assert.equal(r.model.evidence.rejected.length, 1);

  // The matrix also ignores unbound evidence (no row is promoted).
  const matrix = buildPowerRecoveryMatrix({
    evidence: [{ kind: 'hardware', caseId: 'relay-down', architecture: 'x86_64', passed: true }],
  });
  assert.equal(matrix.summary.supported, 0);
  assert.equal(matrix.summary.untested, 70);
});

// ---------------------------------------------------------------------------
// F2 — derivePowerState must reuse the evaluated relay verdict
// ---------------------------------------------------------------------------

test('REGRESSION F2: derivePowerState relay health mirrors evaluateRelay for public-port aliases and trust flags', () => {
  const relay = factsFor(INTEL).relay;
  const host = { reachable: true, reportedState: 'awake', lastHeartbeatAt: iso(0) };
  const health = { authenticated: true, ok: true, checkedAt: iso(0) };

  const ready = derivePowerState({ relay, host, health }, { now: NOW });
  assert.equal(ready.state, 'ready');
  assert.equal(ready.relayAvailable, true);
  assert.equal(ready.relayUsableForWake, true);

  for (const override of [
    { publicPort: true },
    { portForwarding: true },
    { publicPorts: ['443'] },
    { publicPortsExposed: true },
    { trusted: false },
    { independent: false },
    { alwaysOn: false },
    { available: false },
    { kind: 'vendor-relay' },
  ]) {
    const bad = { ...relay, ...override };
    assert.notEqual(evaluateRelay(bad, { now: NOW }).status, 'supported', JSON.stringify(override));
    const s = derivePowerState({ relay: bad, host, health }, { now: NOW });
    assert.equal(s.relayAvailable, false, JSON.stringify(override));
    assert.equal(s.relayUsableForWake, false, JSON.stringify(override));
    assert.equal(s.state, 'unreachable', JSON.stringify(override));
  }

  // Control: a relay is optional for readiness-of-state; with no relay supplied
  // fresh authenticated health still yields ready (unchanged contract).
  const noRelay = derivePowerState({ host, health }, { now: NOW });
  assert.equal(noRelay.state, 'ready');
  assert.equal(noRelay.relayProvided, false);
  assert.equal(noRelay.relayAvailable, null);

  // A trusted-but-stale relay is no longer usable for wake claims.
  const staleRelay = { ...relay, lastHeartbeatAt: iso(-90_001) };
  const ps = derivePowerState({
    relay: staleRelay,
    host: { ...host, reportedState: 'sleep' },
    power: { present: true, acConnected: true, batteryPercent: 60 },
    wake: { wolSupported: true, acRestoreSupported: false },
  }, { now: NOW });
  assert.equal(ps.boot.canWakeFromSleep, false);
  assert.equal(ps.relayAvailable, false);
});

// ---------------------------------------------------------------------------
// F3 — workload-transfer target scopes must be explicit
// ---------------------------------------------------------------------------

test('REGRESSION F3: missing, null, non-array or wrong target scopes always refuse the transfer', () => {
  for (const scopes of [undefined, null, 'workspace.power.transfer', 42, {}, true, []]) {
    const input = transferInput();
    if (scopes === undefined) delete input.target.scopes;
    else input.target.scopes = scopes;
    const r = evaluateWorkloadTransfer(input);
    assert.equal(r.allowed, false, String(scopes));
    assert.ok(hasReason(r, 'target_scope_missing'), String(scopes));
    assert.equal(r.executed, false);
  }
  const wrong = transferInput();
  wrong.target.scopes = ['workspace.power.read'];
  assert.ok(hasReason(evaluateWorkloadTransfer(wrong), 'target_scope_missing'));
  const valid = transferInput();
  assert.equal(evaluateWorkloadTransfer(valid).allowed, true);
});

// ---------------------------------------------------------------------------
// F4 — duplicate effect ids in one batch
// ---------------------------------------------------------------------------

test('REGRESSION F4: duplicate effect ids never queue twice; conflicts are refused and applied ids still skip', () => {
  const input = transferInput();
  input.work.effects = [
    { id: 'fx-dup', kind: 'write', status: 'pending' },
    { id: 'fx-dup', kind: 'write', status: 'pending' },
    { id: 'fx-dup', kind: 'write', status: 'pending' },
  ];
  const r = evaluateWorkloadTransfer(input);
  assert.equal(r.allowed, true);
  assert.deepEqual(r.effectsToRun.map((e) => e.effectId), ['fx-dup']);
  assert.equal(r.effectsDeduplicated.length, 2);
  assert.equal(r.effectsDeduplicated.every((d) => d.reason === 'duplicate_effect_id'), true);

  // Target-side applied id skips the single deduped entry.
  const applied = transferInput();
  applied.work.effects = input.work.effects;
  applied.target.appliedEffectIds = ['fx-dup'];
  assert.deepEqual(evaluateWorkloadTransfer(applied).effectsToRun, []);

  // Conflicting status/kind for the same id refuses rather than running twice.
  for (const conflicting of [
    { id: 'fx-dup', kind: 'write', status: 'confirmed_applied' },
    { id: 'fx-dup', kind: 'deploy', status: 'pending' },
  ]) {
    const conflict = transferInput();
    conflict.work.effects = [
      { id: 'fx-dup', kind: 'write', status: 'pending' },
      conflicting,
    ];
    const out = evaluateWorkloadTransfer(conflict);
    assert.equal(out.allowed, false);
    assert.ok(hasReason(out, 'duplicate_effect_id_conflict'));
    assert.ok(out.effectsToRun.length <= 1);
  }

  // Duplicate uncertain entries are listed once, and still block retry.
  const uncertain = transferInput();
  uncertain.work.effects = [
    { id: 'fx-uncertain', kind: 'push', status: 'uncertain', idempotencyKey: 'idem-a' },
    { id: 'fx-uncertain', kind: 'push', status: 'uncertain', idempotencyKey: 'idem-a' },
  ];
  const blocked = evaluateWorkloadTransfer(uncertain);
  assert.equal(blocked.allowed, false);
  assert.ok(hasReason(blocked, 'reconcile_uncertain_effects_first'));
  assert.equal(blocked.reconciliation.uncertainEffects.length, 1);
  assert.equal(blocked.effectsToRun.length, 0);

  // Unique ids still queue both.
  const unique = transferInput();
  unique.work.effects = [
    { id: 'fx-a', kind: 'write', status: 'pending' },
    { id: 'fx-b', kind: 'write', status: 'pending' },
  ];
  assert.equal(evaluateWorkloadTransfer(unique).effectsToRun.length, 2);
});

// ---------------------------------------------------------------------------
// F5 — injected clock and heartbeat are required for freshness claims
// ---------------------------------------------------------------------------

test('REGRESSION F5: no injected clock or missing heartbeat is untested; a fresh clock+heartbeat is still ready', () => {
  const relay = factsFor(INTEL).relay;
  const noClockRelay = evaluateRelay(relay);
  assert.equal(noClockRelay.status, 'untested');
  assert.equal(noClockRelay.usableForWake, false);
  assert.ok(hasReason(noClockRelay, 'relay_clock_missing'));

  const noHeartbeatRelay = evaluateRelay({ ...relay, lastHeartbeatAt: undefined }, { now: NOW });
  assert.equal(noHeartbeatRelay.status, 'untested');
  assert.equal(noHeartbeatRelay.usableForWake, false);
  assert.equal(noHeartbeatRelay.heartbeatFresh, false);
  assert.ok(hasReason(noHeartbeatRelay, 'relay_heartbeat_missing'));

  const noClock = evaluatePowerReadiness(
    { modelId: INTEL, facts: factsFor(INTEL), evidence: [passEvidence(INTEL)] },
    {},
  );
  assert.equal(noClock.verdict, 'untested');
  assert.equal(noClock.relay.status, 'untested');
  assert.equal(noClock.asOf, null);
  assert.ok(noClock.restrictions.includes('clock_not_injected'));

  const fresh = evaluatePowerReadiness(
    { modelId: INTEL, facts: factsFor(INTEL), evidence: [passEvidence(INTEL)] },
    { now: NOW },
  );
  assert.equal(fresh.verdict, 'ready');
  assert.equal(fresh.relay.status, 'supported');
  assert.equal(fresh.relay.heartbeatFresh, true);

  const staleFacts = factsFor(INTEL);
  staleFacts.relay = { ...staleFacts.relay, lastHeartbeatAt: iso(-30 * 24 * HOUR) };
  const stale = evaluatePowerReadiness(
    { modelId: INTEL, facts: staleFacts, evidence: [passEvidence(INTEL)] },
    { now: NOW },
  );
  assert.notEqual(stale.verdict, 'ready');
  assert.equal(stale.relay.status, 'untested');
  assert.ok(hasReason(stale.relay, 'relay_heartbeat_stale'));

  // input.now is also an injected clock (existing accepted shape).
  const viaInput = evaluatePowerReadiness(
    { modelId: INTEL, facts: factsFor(INTEL), evidence: [passEvidence(INTEL)], now: NOW },
    {},
  );
  assert.equal(viaInput.verdict, 'ready');

  // A malformed supplied clock still fails closed with a typed error.
  assert.throws(
    () => evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence: [passEvidence(INTEL)] }, { now: 'not-a-clock' }),
    (error) => error instanceof PowerRecoveryError && error.code === 'powerRecovery/invalid-now',
  );
});

// ---------------------------------------------------------------------------
// F6 — every mandatory readiness check gates the ready verdict
// ---------------------------------------------------------------------------

test('REGRESSION F6: drop any one mandatory check and the readiness verdict can never be ready', () => {
  assert.equal(readiness(INTEL).verdict, 'ready');
  assert.equal(readiness(INTEL).summary.checks.supported, 12);

  // battery_health is not part of any capability row, yet still blocks ready.
  const noBattery = readiness(INTEL, { battery: undefined });
  assert.equal(noBattery.verdict, 'limited');
  assert.equal(noBattery.summary.capabilities.supported, 9);
  assert.equal(noBattery.checks.find((c) => c.id === 'battery_health').status, 'untested');
  assert.ok(noBattery.restrictions.includes('readiness_checks_not_all_supported'));

  const removals = [
    ['architecture', (facts) => { delete facts.architecture; }],
    ['os', (facts) => { delete facts.os; }],
    ['agents', (facts) => { delete facts.agents; }],
    ['tools', (facts) => { delete facts.tools; }],
    ['battery', (facts) => { delete facts.battery; }],
    ['power', (facts) => { delete facts.power; }],
    ['thermal', (facts) => { delete facts.thermal; delete facts.resource; }],
    ['network', (facts) => { delete facts.network; }],
    ['wake', (facts) => { delete facts.wake; }],
    ['lid', (facts) => { delete facts.lid; }],
    ['login', (facts) => { delete facts.login; }],
    ['relay', (facts) => { delete facts.relay; }],
  ];
  for (const [name, remove] of removals) {
    const facts = factsFor(INTEL);
    remove(facts);
    const r = evaluatePowerReadiness(
      { modelId: INTEL, facts, evidence: [passEvidence(INTEL)] },
      { now: NOW },
    );
    assert.notEqual(r.verdict, 'ready', name);
    assert.equal(r.summary.checks.supported < 12, true, name);
  }

  // An explicitly unsupported non-capability check (battery health) also blocks.
  const badBattery = readiness(INTEL, { battery: { present: true, health: 'service_now' } });
  assert.notEqual(badBattery.verdict, 'ready');
  assert.equal(badBattery.checks.find((c) => c.id === 'battery_health').status, 'unsupported');
});

// ---------------------------------------------------------------------------
// F7 — failed matching hardware evidence is sticky
// ---------------------------------------------------------------------------

test('REGRESSION F7: a failed matching hardware test makes readiness and matrix unsupported in either pass order', () => {
  const pass = passEvidence(INTEL);
  const fail = passEvidence(INTEL, { passed: false });
  for (const evidence of [[fail, pass], [pass, fail]]) {
    const r = evaluatePowerReadiness({ modelId: INTEL, facts: factsFor(INTEL), evidence }, { now: NOW });
    assert.equal(r.model.supportStatus, 'unsupported');
    assert.equal(r.verdict, 'unsupported');
    assert.equal(r.capabilities.every((c) => c.status === 'unsupported'), true);
    assert.equal(r.model.evidence.accepted.length, 2);
  }

  // A pass-only fixture is still supported; a non-matching failure cannot taint it.
  assert.equal(readiness(INTEL).verdict, 'ready');
  const otherModelFailure = passEvidence(M5, { passed: false });
  const untainted = evaluatePowerReadiness(
    { modelId: INTEL, facts: factsFor(INTEL), evidence: [pass, otherModelFailure] },
    { now: NOW },
  );
  assert.equal(untainted.verdict, 'ready');
  const wrongArchFailure = passEvidence(INTEL, { passed: false, architecture: 'arm64' });
  const untainted2 = evaluatePowerReadiness(
    { modelId: INTEL, facts: factsFor(INTEL), evidence: [pass, wrongArchFailure] },
    { now: NOW },
  );
  assert.equal(untainted2.verdict, 'ready');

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
    assert.equal(matrix.summary.unsupported >= 1, true);
    assert.equal(matrix.summary.supported, 0);
  }
});

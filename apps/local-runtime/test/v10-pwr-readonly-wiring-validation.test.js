// SW-629 / PWR-01/03/05/09/R02 — INDEPENDENT validation of the wired read-only
// power-recovery slice (owner-only route + My Devices panel + F1..F7 fixes).
//
// New audit-owned fixtures and assertions only. Read-only: no source edit.
// Keychain-free throughout: no full `npm test`, no Keychain/SecureStore/
// credentials test. The HTTP tests create a real temp createApp (temp SQLite
// FILE + temp dataDir + loopback synthetic IdP) with a throwing
// pluginConnectionVaultFactory sentinel so any vault creation would fail hard.
// The opt-in Chromium E2E uses the same keychain-free sentinel and is skipped
// by default: set SHALL_W629_PWR_UI_E2E=1 to run it.
//
// Covers:
//   * pure model F1..F7 independent spot-checks (own fixtures/clock);
//   * absent-default route report: 12 checks / 9 capabilities / 70 matrix rows
//     all untested, Intel MacBookPro16,1 explicit untested, relay untested,
//     readOnly/actionsAvailable false/no probes;
//   * signed-out 401, non-owner 403, owner 200 no-store, non-GET 405 Allow GET,
//     query/header/body spoof ignored, candidate action endpoints absent,
//     DB table row counts unchanged, response sanitized (no path/stack);
//   * trusted server-injected input + server clock reaches ready for its own
//     model; Apple-Silicon evidence never promotes Intel; input factory is only
//     called for an allowed owner GET; malformed input fails closed;
//   * opt-in Chromium: My Devices panel read-only, only Refresh button, one
//     GET on open, no polling, EN/AR/RTL/390 (and 1440) no overflow.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { createServer as createNetServer } from 'node:net';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  POWER_RECOVERY_SCOPES,
  buildPowerRecoveryMatrix,
  derivePowerState,
  evaluatePowerReadiness,
  evaluateRelay,
  evaluateWorkloadTransfer,
} from '../../../packages/shall-product/src/powerRecovery.js';
import {
  POWER_RECOVERY_ROUTE_PATH,
  POWER_RECOVERY_ROUTE_SCHEMA,
  POWER_RECOVERY_ROUTE_VERSION,
  buildPowerRecoveryReport,
} from '../src/v7PowerRecoveryWiring.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');

// Audit-owned clock and synthetic identity data (different from w606/w620/w623/w626).
const NOW = Date.parse('2026-12-23T22:11:00.000Z');
const iso = (offsetMs = 0) => new Date(NOW + offsetMs).toISOString();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const INTEL = 'macbook-pro-16-2019-intel';
const M5 = 'macbook-pro-m5-pro';
const MINI = 'mac-mini-future';
const AUDIT_ACCOUNT = Object.freeze({
  issuer: 'https://id.w629-audit.example.test',
  subject: 'acct-w629-audit-6d2f',
});

const hasCode = (result, code) => result.reasons.some((reason) => reason && reason.code === code);

// ---------------------------------------------------------------------------
// Audit-owned synthetic facts / evidence / transfer fixtures
// ---------------------------------------------------------------------------

function intelFacts() {
  return {
    architecture: { platform: 'macos', architecture: 'x86_64', modelIdentifier: 'MacBookPro16,1' },
    os: { name: 'macos', version: '15.2', supported: true, securitySupported: true },
    agents: [{ id: 'agent-w629-audit-1', installed: true, compatible: true }],
    tools: [{ id: 'tool-w629-audit-1', installed: true, compatible: true }],
    battery: { present: true, health: 'normal' },
    power: { present: true, acConnected: true, batteryPercent: 71 },
    thermal: { pressure: 'nominal', temperatureC: 48 },
    resource: { memoryFreePercent: 37, diskFreePercent: 21 },
    network: { adapters: [{ type: 'wifi', connected: true }] },
    wake: { wolSupported: true, acRestoreSupported: true },
    lid: { closed: false, clamshellMode: false, externalDisplayConnected: false },
    login: { fileVaultEnabled: true, loginRequiredAfterSleep: true, autoLoginEnabled: false },
    relay: {
      kind: 'independent-lan-relay', independent: true, alwaysOn: true, trusted: true,
      available: true, publicPortsExposed: false, lastHeartbeatAt: iso(),
    },
  };
}

function m5Facts() {
  const facts = intelFacts();
  facts.architecture = { platform: 'macos', architecture: 'arm64' };
  facts.power = { present: true, acConnected: true, batteryPercent: 66 };
  return facts;
}

function passEvidence(modelId = INTEL, extra = {}) {
  const arch = modelId === INTEL ? 'x86_64' : 'arm64';
  return {
    kind: 'hardware', modelId, architecture: arch, buildArchitecture: arch,
    passed: true, at: iso(), evidenceId: `w629-ev-${modelId}-pass`, ...extra,
  };
}

function failEvidence(modelId = INTEL, extra = {}) {
  return passEvidence(modelId, { passed: false, evidenceId: `w629-ev-${modelId}-fail`, ...extra });
}

function intelReadiness() {
  return evaluatePowerReadiness(
    { modelId: INTEL, facts: intelFacts(), evidence: [passEvidence(INTEL)] },
    { now: NOW },
  );
}

function transferInput() {
  return {
    work: {
      id: 'work-w629-audit-1', kind: 'portable', fencingToken: 41,
      checkpoint: { id: 'cp-w629-audit-1', complete: true },
      effects: [{ id: 'fx-w629-audit-1', kind: 'write', status: 'pending' }],
    },
    source: { deviceId: 'intel-source-w629-audit', account: { ...AUDIT_ACCOUNT }, writerEpoch: 41 },
    target: {
      deviceId: 'm5-target-w629-audit', account: { ...AUDIT_ACCOUNT }, eligible: true,
      authorized: true, state: 'ready',
      scopes: [POWER_RECOVERY_SCOPES.WORKLOAD_TRANSFER],
      readiness: intelReadiness(), fencingEpoch: 7, appliedEffectIds: [],
    },
    activeWriter: { fencingToken: 42 },
    reconciled: true,
  };
}

// ===========================================================================
// A. Pure model — independent F1..F7 spot-checks
// ===========================================================================

test('W629 F1: hardware evidence lacking a matching modelId is refused and never promotes Intel, M5 Pro or Mac mini', () => {
  const unboundX86 = { kind: 'hardware', architecture: 'x86_64', buildArchitecture: 'x86_64', passed: true };
  let r = evaluatePowerReadiness({ modelId: INTEL, facts: intelFacts(), evidence: [unboundX86] }, { now: NOW });
  assert.equal(r.verdict, 'untested');
  assert.equal(r.model.supportStatus, 'untested');
  assert.equal(r.model.evidence.accepted.length, 0);
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_missing'));

  const unboundArm = { kind: 'hardware', architecture: 'arm64', buildArchitecture: 'arm64', passed: true };
  for (const modelId of [M5, MINI]) {
    r = evaluatePowerReadiness({ modelId, facts: m5Facts(), evidence: [unboundArm] }, { now: NOW });
    assert.equal(r.verdict, 'untested', modelId);
    assert.equal(r.model.supportStatus, 'untested', modelId);
    assert.equal(r.model.evidence.accepted.length, 0, modelId);
    assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_missing'), modelId);
  }

  // Blank / null modelId is missing too.
  for (const bad of ['', '   ', null]) {
    r = evaluatePowerReadiness(
      { modelId: INTEL, facts: intelFacts(), evidence: [{ ...passEvidence(INTEL), modelId: bad }] },
      { now: NOW },
    );
    assert.equal(r.model.supportStatus, 'untested', String(bad));
    assert.equal(r.verdict, 'untested', String(bad));
    assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_missing'));
  }

  // A bound pass still works for its own model; an Apple-Silicon-bound pass is
  // refused for Intel (never promotes it).
  assert.equal(intelReadiness().verdict, 'ready');
  r = evaluatePowerReadiness({ modelId: INTEL, facts: intelFacts(), evidence: [passEvidence(M5)] }, { now: NOW });
  assert.equal(r.verdict, 'untested');
  assert.equal(r.model.supportStatus, 'untested');
  assert.ok(r.model.evidence.rejected.some((x) => x.code === 'evidence_model_mismatch'));

  // Matrix: unbound evidence fills no row.
  const matrix = buildPowerRecoveryMatrix({
    evidence: [{ kind: 'hardware', caseId: 'relay-down', architecture: 'x86_64', buildArchitecture: 'x86_64', passed: true }],
  });
  assert.equal(matrix.summary.supported, 0);
  assert.equal(matrix.summary.untested, 70);
});

test('W629 F2: untrusted / public-port relay variants are not ready and derivePowerState refuses them', () => {
  const baseRelay = intelFacts().relay;
  const host = { reachable: true, reportedState: 'awake', lastHeartbeatAt: iso() };
  const health = { authenticated: true, ok: true, checkedAt: iso() };

  assert.equal(evaluateRelay(baseRelay, { now: NOW }).status, 'supported');
  assert.equal(derivePowerState({ relay: baseRelay, host, health }, { now: NOW }).state, 'ready');

  for (const override of [
    { trusted: false }, { independent: false }, { alwaysOn: false }, { available: false },
    { publicPortsExposed: true }, { publicPort: true }, { portForwarding: true },
    { publicPorts: ['443'] }, { kind: 'vendor-relay' },
  ]) {
    const facts = intelFacts();
    facts.relay = { ...baseRelay, ...override };
    const r = evaluatePowerReadiness(
      { modelId: INTEL, facts, evidence: [passEvidence(INTEL)] },
      { now: NOW },
    );
    assert.notEqual(r.verdict, 'ready', JSON.stringify(override));
    assert.equal(r.relay.usableForWake, false, JSON.stringify(override));
    assert.ok(r.relay.status === 'untested' || r.relay.status === 'unsupported', JSON.stringify(override));

    const s = derivePowerState({ relay: facts.relay, host, health }, { now: NOW });
    assert.equal(s.relayAvailable, false, JSON.stringify(override));
    assert.equal(s.relayUsableForWake, false, JSON.stringify(override));
    assert.equal(s.state, 'unreachable', JSON.stringify(override));
  }
});

test('W629 F3: missing, null, non-array, wrong or empty target scopes always refuse the workload transfer', () => {
  assert.equal(evaluateWorkloadTransfer(transferInput()).allowed, true);

  for (const scopes of [undefined, null, 'workspace.power.transfer', 42, {}, true, []]) {
    const input = transferInput();
    if (scopes === undefined) delete input.target.scopes;
    else input.target.scopes = scopes;
    const out = evaluateWorkloadTransfer(input);
    assert.equal(out.allowed, false, String(scopes));
    assert.ok(hasCode(out, 'target_scope_missing'), String(scopes));
    assert.equal(out.executed, false);
  }

  const wrong = transferInput();
  wrong.target.scopes = [POWER_RECOVERY_SCOPES.READINESS];
  assert.ok(hasCode(evaluateWorkloadTransfer(wrong), 'target_scope_missing'));
});

test('W629 F4: duplicate effect ids are deduplicated once; conflicting duplicates are refused; applied ids skip', () => {
  const dup = transferInput();
  dup.work.effects = [
    { id: 'fx-w629-dup', kind: 'write', status: 'pending' },
    { id: 'fx-w629-dup', kind: 'write', status: 'pending' },
    { id: 'fx-w629-dup', kind: 'write', status: 'pending' },
  ];
  const out = evaluateWorkloadTransfer(dup);
  assert.equal(out.allowed, true);
  assert.deepEqual(out.effectsToRun.map((e) => e.effectId), ['fx-w629-dup']);
  assert.equal(out.effectsDeduplicated.length, 2);
  assert.equal(out.effectsDeduplicated.every((d) => d.reason === 'duplicate_effect_id'), true);
  assert.equal(out.duplicateGuard.dedupeById, true);

  const applied = transferInput();
  applied.work.effects = dup.work.effects;
  applied.target.appliedEffectIds = ['fx-w629-dup'];
  assert.deepEqual(evaluateWorkloadTransfer(applied).effectsToRun, []);

  for (const conflicting of [
    { id: 'fx-w629-dup', kind: 'write', status: 'confirmed_applied' },
    { id: 'fx-w629-dup', kind: 'deploy', status: 'pending' },
  ]) {
    const input = transferInput();
    input.work.effects = [{ id: 'fx-w629-dup', kind: 'write', status: 'pending' }, conflicting];
    const out2 = evaluateWorkloadTransfer(input);
    assert.equal(out2.allowed, false);
    assert.ok(hasCode(out2, 'duplicate_effect_id_conflict'));
    assert.ok(out2.effectsToRun.length <= 1, 'conflicting duplicates never both queue');
  }

  const unique = transferInput();
  unique.work.effects = [
    { id: 'fx-w629-a', kind: 'write', status: 'pending' },
    { id: 'fx-w629-b', kind: 'write', status: 'pending' },
  ];
  assert.equal(evaluateWorkloadTransfer(unique).effectsToRun.length, 2);
});

test('W629 F5: no injected clock or no heartbeat is untested, never ready; an injected clock+fresh heartbeat is ready', () => {
  assert.equal(evaluatePowerReadiness(
    { modelId: INTEL, facts: intelFacts(), evidence: [passEvidence(INTEL)] }, {},
  ).verdict, 'untested');

  const noClock = evaluatePowerReadiness(
    { modelId: INTEL, facts: intelFacts(), evidence: [passEvidence(INTEL)] }, {},
  );
  assert.equal(noClock.asOf, null);
  assert.equal(noClock.relay.status, 'untested');
  assert.equal(noClock.relay.usableForWake, false);
  assert.ok(noClock.restrictions.includes('clock_not_injected'));
  assert.ok(hasCode(noClock.relay, 'relay_clock_missing'));

  const relayNoClock = evaluateRelay(intelFacts().relay);
  assert.equal(relayNoClock.status, 'untested');
  assert.equal(relayNoClock.usableForWake, false);
  assert.ok(hasCode(relayNoClock, 'relay_clock_missing'));

  const noHb = intelFacts().relay;
  delete noHb.lastHeartbeatAt;
  const relayNoHb = evaluateRelay(noHb, { now: NOW });
  assert.equal(relayNoHb.status, 'untested');
  assert.equal(relayNoHb.heartbeatFresh, false);
  assert.ok(hasCode(relayNoHb, 'relay_heartbeat_missing'));

  assert.equal(intelReadiness().verdict, 'ready');
  assert.equal(intelReadiness().relay.status, 'supported');
  assert.equal(intelReadiness().relay.heartbeatFresh, true);

  const staleFacts = intelFacts();
  staleFacts.relay.lastHeartbeatAt = iso(-30 * DAY);
  const stale = evaluatePowerReadiness(
    { modelId: INTEL, facts: staleFacts, evidence: [passEvidence(INTEL)] },
    { now: NOW },
  );
  assert.notEqual(stale.verdict, 'ready');
  assert.equal(stale.relay.status, 'untested');
  assert.ok(hasCode(stale.relay, 'relay_heartbeat_stale'));
});

test('W629 F6: removing any one of the 12 readiness checks prevents a ready verdict (battery alone -> limited)', () => {
  assert.equal(intelReadiness().verdict, 'ready');
  assert.equal(intelReadiness().summary.checks.supported, 12);

  const noBatteryFacts = intelFacts();
  delete noBatteryFacts.battery;
  const noBattery = evaluatePowerReadiness(
    { modelId: INTEL, facts: noBatteryFacts, evidence: [passEvidence(INTEL)] },
    { now: NOW },
  );
  assert.equal(noBattery.verdict, 'limited');
  assert.equal(noBattery.summary.capabilities.supported, 9, 'capability rows alone must not grant ready');
  assert.equal(noBattery.checks.find((c) => c.id === 'battery_health').status, 'untested');
  assert.ok(noBattery.restrictions.includes('readiness_checks_not_all_supported'));

  const removals = [
    ['architecture', (f) => { delete f.architecture; }],
    ['os', (f) => { delete f.os; }],
    ['agents', (f) => { delete f.agents; }],
    ['tools', (f) => { delete f.tools; }],
    ['battery', (f) => { delete f.battery; }],
    ['power', (f) => { delete f.power; }],
    ['thermal+resource', (f) => { delete f.thermal; delete f.resource; }],
    ['network', (f) => { delete f.network; }],
    ['wake', (f) => { delete f.wake; }],
    ['lid', (f) => { delete f.lid; }],
    ['login', (f) => { delete f.login; }],
    ['relay', (f) => { delete f.relay; }],
  ];
  for (const [name, remove] of removals) {
    const facts = intelFacts();
    remove(facts);
    const r = evaluatePowerReadiness(
      { modelId: INTEL, facts, evidence: [passEvidence(INTEL)] },
      { now: NOW },
    );
    assert.notEqual(r.verdict, 'ready', name);
    assert.ok(r.summary.checks.supported < 12, name);
  }
});

test('W629 F7: a failed matching hardware test is sticky in readiness and matrix regardless of pass order; rejected evidence cannot taint', () => {
  const pass = passEvidence(INTEL);
  const fail = failEvidence(INTEL);
  for (const evidence of [[fail, pass], [pass, fail]]) {
    const r = evaluatePowerReadiness({ modelId: INTEL, facts: intelFacts(), evidence }, { now: NOW });
    assert.equal(r.model.supportStatus, 'unsupported');
    assert.equal(r.verdict, 'unsupported');
    assert.equal(r.capabilities.every((c) => c.status === 'unsupported'), true);
    assert.equal(r.model.evidence.accepted.length, 2);
  }

  // Pass-only is ready; a failure for another model cannot taint Intel.
  assert.equal(intelReadiness().verdict, 'ready');
  const untainted = evaluatePowerReadiness(
    { modelId: INTEL, facts: intelFacts(), evidence: [pass, failEvidence(M5)] },
    { now: NOW },
  );
  assert.equal(untainted.verdict, 'ready');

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
    assert.equal(matrix.summary.supported, 0);
  }
});

test('W629 OBSERVATION O1 (FIXED by SW-630): single-object evidence is normalised at both readiness and matrix boundaries and matches the one-element-array report', () => {
  const evidence = { ...passEvidence(INTEL), caseId: 'relay-down', recoveryMs: 41_000, dataLoss: false };
  const objectShape = buildPowerRecoveryReport({
    now: NOW,
    powerRecoveryInput: { modelId: INTEL, facts: intelFacts(), evidence },
  });
  const arrayShape = buildPowerRecoveryReport({
    now: NOW,
    powerRecoveryInput: { modelId: INTEL, facts: intelFacts(), evidence: [evidence] },
  });

  for (const report of [objectShape, arrayShape]) {
    assert.equal(report.verdict, 'ready');
    assert.equal(report.readiness.summary.checks.supported, 12);
    assert.equal(report.matrix.summary.supported, 1);
    assert.equal(report.matrix.summary.untested, 69);
    const row = report.matrix.rows.find((r) => r.modelId === INTEL && r.caseId === 'relay-down');
    assert.equal(row.status, 'supported');
    assert.equal(row.recoveryMs, 41_000);
    assert.equal(row.dataLoss, false);
    const intel = report.models.find((m) => m.id === INTEL);
    assert.equal(intel.status, 'partial');
    assert.equal(intel.supported, 1);
    assert.equal(intel.untested, 13);
  }
  // The two trusted shapes are one report model, not two different verdicts.
  assert.deepEqual(objectShape.matrix, arrayShape.matrix);
  assert.deepEqual(objectShape.readiness, arrayShape.readiness);
  assert.deepEqual(objectShape.models, arrayShape.models);

  // Normalising the shape never bypasses binding: an unbound / wrong-model /
  // wrong-architecture single object promotes neither readiness nor matrix.
  for (const unbound of [
    { ...evidence, modelId: undefined },
    { ...evidence, modelId: '' },
    { ...evidence, modelId: M5 },
    { ...evidence, architecture: 'arm64' },
  ]) {
    const report = buildPowerRecoveryReport({
      now: NOW,
      powerRecoveryInput: { modelId: INTEL, facts: intelFacts(), evidence: unbound },
    });
    assert.notEqual(report.verdict, 'ready');
    assert.equal(report.readiness.model.supportStatus, 'untested');
    assert.equal(report.matrix.summary.supported, 0);
    assert.equal(report.matrix.summary.untested, 70);
    assert.equal(report.models.find((m) => m.id === INTEL).supported, 0);
  }

  // A lone failed matching hardware object is sticky-unsupported in both.
  const failed = buildPowerRecoveryReport({
    now: NOW,
    powerRecoveryInput: {
      modelId: INTEL,
      facts: intelFacts(),
      evidence: { ...evidence, passed: false },
    },
  });
  assert.equal(failed.verdict, 'unsupported');
  assert.equal(failed.matrix.rows.find((r) => r.modelId === INTEL && r.caseId === 'relay-down').status, 'unsupported');
  assert.equal(failed.matrix.summary.supported, 0);
});

// ===========================================================================
// B. Real createApp + loopback synthetic IdP HTTP validation
// ===========================================================================

const CLIENT_ID = '1234567890-w629pwr.apps.googleusercontent.com';
// Synthetic, non-live local test IdP secret (assembled from parts).
const CLIENT_SECRET = ['w629', 'audit', 'test-only-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w629-audit-owner', email: 'w629-audit-owner@example.invalid', email_verified: true,
  name: 'W629 Audit Owner', picture: 'https://example.invalid/w629-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w629-audit-second', email: 'w629-audit-second@example.invalid', email_verified: true,
  name: 'W629 Audit Second', picture: 'https://example.invalid/w629-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return { call, get: (path, headers) => call('GET', path, undefined, headers) };
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w629-audit-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w629-audit-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w629-audit-synthetic-test-identity' },
  });
}

function tableCounts(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const out = {};
  for (const { name } of tables) {
    const safe = String(name).replace(/"/g, '""');
    out[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${safe}"`).get().c;
  }
  return out;
}

function assertSanitized(text, dir) {
  const forbidden = [dir, 'runtime.sqlite', '/Users/', '/tmp/', 'at Object.', 'Error:', 'stack'];
  for (const token of forbidden) {
    assert.equal(text.includes(token), false, `response leaked "${token}"`);
  }
}

/**
 * Fresh temp runtime: temp SQLite FILE (all migrations), temp dataDir,
 * autoStartScheduler:false, loopback test IdP, real signed-in owner + non-owner.
 * The throwing vault factory is a keychain-free sentinel.
 */
async function withRuntime(run, { powerRecoveryInput = undefined } = {}) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider; let dir; let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w629-pwr-app-'));
    const clock = { now: NOW };
    const options = {
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => { throw new Error('W629 keychain-free audit: credential vault must never be created'); },
    };
    if (powerRecoveryInput !== undefined) options.powerRecoveryInput = powerRecoveryInput;
    runtime = createApp(options);
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);
    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w629_second', ?, 'W629 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w629_second', ?, ?, 'W629 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w629_second', 'u_w629_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w629_second', 'o_w629_second', 'W629 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w629_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      owner, ownerApi: clientFor(app, owner.cookie),
      second, secondApi: clientFor(app, second.cookie),
      anonymousApi: clientFor(app, null),
    });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

// ---------------------------------------------------------------------------
// B1 — absent input, real owner/non-owner/anon, method, spoof, DB, sanitized
// ---------------------------------------------------------------------------

test('W629 HTTP default: owner 200 all-untested (12 checks/9 caps/70 matrix, Intel MacBookPro16,1 untested), anon 401, non-owner 403, non-GET 405 Allow GET, no action endpoints, spoof ignored, DB unchanged, sanitized', async () => {
  await withRuntime(async ({ ownerApi, secondApi, anonymousApi, db, dir }) => {
    const before = tableCounts(db);

    const anon = await anonymousApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.code, 'auth/not-signed-in');
    assert.equal(anon.body.verdict, undefined);
    assert.equal(anon.body.readiness, undefined);

    const anonPost = await anonymousApi.call('POST', POWER_RECOVERY_ROUTE_PATH, { verdict: 'ready' });
    assert.equal(anonPost.status, 401);
    assert.equal(anonPost.body.verdict, undefined);

    const nonOwnerGet = await secondApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(nonOwnerGet.status, 403);
    assert.equal(nonOwnerGet.body.code, 'authz/route-not-wired');
    assert.equal(nonOwnerGet.body.verdict, undefined);
    assert.equal(nonOwnerGet.body.readiness, undefined);

    const nonOwnerPost = await secondApi.call('POST', POWER_RECOVERY_ROUTE_PATH, { powerRecoveryInput: { verdict: 'ready' } });
    assert.equal(nonOwnerPost.status, 403);
    assert.equal(nonOwnerPost.body.verdict, undefined);
    assert.equal(nonOwnerPost.headers.get('allow'), null, 'non-owner does not reach the 405 branch');

    const ok = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(ok.status, 200, ok.text.slice(0, 500));
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.ok(ok.headers.get('content-type')?.includes('application/json'));
    assert.equal(ok.body.schema, POWER_RECOVERY_ROUTE_SCHEMA);
    assert.equal(ok.body.version, POWER_RECOVERY_ROUTE_VERSION);
    assert.deepEqual(ok.body.route, { method: 'GET', path: POWER_RECOVERY_ROUTE_PATH });
    assert.equal(ok.body.actor.source, 'verified_session');
    assert.ok(typeof ok.body.actor.userId === 'string' && ok.body.actor.userId.length > 0);
    assert.ok(typeof ok.body.actor.accountId === 'string' && ok.body.actor.accountId.length > 0);

    assert.equal(ok.body.readOnly, true);
    assert.equal(ok.body.actionsAvailable, false);
    assert.equal(ok.body.syntheticOnly, true);
    assert.equal(ok.body.probesPerformed, false);
    assert.equal(ok.body.asOf, iso());
    assert.deepEqual(ok.body.provenance, { source: 'absent_default', provided: false, requestDerived: false, probesPerformed: false });
    assert.equal(ok.body.verdict, 'untested');
    assert.equal(ok.body.readiness.verdict, 'untested');
    assert.equal(ok.body.readiness.checks.length, 12);
    assert.equal(ok.body.readiness.capabilities.length, 9);
    assert.ok(ok.body.readiness.checks.every((c) => c.status === 'untested'));
    assert.ok(ok.body.readiness.capabilities.every((c) => c.status === 'untested'));
    assert.equal(ok.body.relay.status, 'untested');
    assert.equal(ok.body.relay.usableForWake, false);
    assert.equal(ok.body.readiness.relay.status, 'untested');
    assert.equal(ok.body.powerState.state, 'unreachable');
    assert.equal(ok.body.powerState.reason, 'no_fresh_evidence');
    assert.equal(ok.body.powerState.confidence, 'unknown');
    assert.equal(ok.body.powerState.probesPerformed, false);
    assert.deepEqual(ok.body.power, { acConnected: null, batteryPercent: null, present: null });
    assert.equal(ok.body.matrix.rows.length, 70);
    assert.equal(ok.body.matrix.summary.untested, 70);
    assert.equal(ok.body.matrix.summary.supported, 0);
    assert.equal(ok.body.matrix.summary.unsupported, 0);
    assert.ok(ok.body.matrix.rows.every((row) => row.status === 'untested' && row.recoveryMs === null && row.dataLoss === null));
    assert.equal(ok.body.models.length, 5);
    assert.ok(ok.body.models.every((m) => m.status === 'untested'));
    const intel = ok.body.models.find((m) => m.id === INTEL);
    assert.ok(intel, 'Intel MacBookPro16,1 catalog row is present');
    assert.equal(intel.modelIdentifier, 'MacBookPro16,1');
    assert.equal(intel.architecture, 'x86_64');
    assert.equal(intel.status, 'untested');
    assert.equal(intel.supported, 0);
    assert.equal(intel.untested, 14);
    assert.equal(intel.inheritsAppleSiliconStartupBehavior, false);
    assert.equal(ok.body.limits.syntheticOnly, true);
    assert.equal(ok.body.limits.probesPerformed, false);
    assert.equal(ok.body.limits.realPowerActions, 0);
    assert.equal(ok.body.limits.realNetworkActions, 0);
    assert.ok(Array.isArray(ok.body.limitations) && ok.body.limitations.length >= 8);
    assertSanitized(ok.text, dir);

    // Query spoof cannot change facts/clock/model/verdict — the body is identical.
    const spoofQuery = `${POWER_RECOVERY_ROUTE_PATH}?now=0&verdict=ready&modelId=${M5}&owner=attacker&powerRecoveryInput=${encodeURIComponent(JSON.stringify({ modelId: M5, verdict: 'ready' }))}`;
    const querySpoof = await ownerApi.get(spoofQuery);
    assert.equal(querySpoof.status, 200);
    assert.deepEqual(querySpoof.body, ok.body);
    assert.equal(querySpoof.body.verdict, 'untested');
    assert.equal(querySpoof.body.asOf, iso());

    // Non-standard headers are ignored (not an input path).
    const headerIgnored = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH, {
      'x-power-recovery-input': JSON.stringify({ verdict: 'ready' }),
      'x-power-recovery-now': '0', 'x-verdict': 'ready',
    });
    assert.equal(headerIgnored.status, 200);
    assert.deepEqual(headerIgnored.body, ok.body);

    // Self-asserted identity headers are globally rejected, never accepted.
    const asserted = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH, {
      'x-shall-owner-id': 'attacker', 'x-shall-role': 'owner',
    });
    assert.equal(asserted.status, 400);
    assert.equal(asserted.body.code, 'principal/self-asserted-identity');
    assert.equal(asserted.body.verdict, undefined);

    // No non-GET succeeds; owner non-GET gets explicit 405 + Allow: GET.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
      const r = await ownerApi.call(method, POWER_RECOVERY_ROUTE_PATH, method === 'DELETE' || method === 'OPTIONS' ? undefined : {});
      assert.equal(r.status, 405, `${method} status`);
      assert.equal(r.headers.get('allow'), 'GET', `${method} Allow`);
      assert.equal(r.body?.code, 'powerRecoveryRoute/method_not_allowed');
      assert.equal(r.body?.verdict, undefined);
      assert.equal(r.headers.get('cache-control'), 'no-store');
    }

    // No action route exists: candidate wake/lock/sleep/action paths are not 2xx.
    for (const suffix of ['wake', 'sleep', 'lock', 'restart', 'shutdown', 'execute', 'ac-restore', 'keep-awake', 'action']) {
      const r = await ownerApi.call('POST', `/api/v1/v7/power-recovery/${suffix}`, { action: suffix, device: 'audit' });
      assert.ok(r.status >= 400 && r.status < 500, `${suffix} must not be a successful action (got ${r.status})`);
      assert.equal(r.body?.verdict, undefined, `${suffix} must not return a report`);
      assert.notEqual(r.body?.ok, true, `${suffix} must not claim success`);
    }

    // Read-only: no table row count changed and no power-recovery state row exists.
    assert.deepEqual(tableCounts(db), before, 'no table row count changed across the requests');
    const powerRows = db.prepare("SELECT COUNT(*) AS c FROM workforce_settings WHERE lower(key) LIKE '%power%' OR lower(value_json) LIKE '%powerrecovery%'").get().c;
    assert.equal(powerRows, 0, 'the route persists nothing');

    const again = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(again.status, 200);
    assert.equal(again.body.verdict, 'untested');
    assert.deepEqual(again.body, ok.body, 'default report is deterministic for the same server clock');
  });
});

// ---------------------------------------------------------------------------
// B2 — trusted injected input (factory) + clock; spoof cannot change it
// ---------------------------------------------------------------------------

test('W629 HTTP injected: only the trusted server factory supplies facts+clock; its own model reaches ready, query/header spoof ignored, factory not called for 401/403/405', async () => {
  let factoryCalls = 0;
  const injected = {
    modelId: INTEL,
    facts: intelFacts(),
    evidence: [passEvidence(INTEL)],
    observation: { host: { reachable: true, reportedState: 'sleep', lastHeartbeatAt: iso() } },
  };
  await withRuntime(async ({ ownerApi, secondApi, anonymousApi, db, dir }) => {
    assert.equal(factoryCalls, 0);
    const before = tableCounts(db);

    assert.equal((await anonymousApi.get(POWER_RECOVERY_ROUTE_PATH)).status, 401);
    assert.equal(factoryCalls, 0, 'the reader is not called for anonymous requests');
    assert.equal((await secondApi.get(POWER_RECOVERY_ROUTE_PATH)).status, 403);
    assert.equal(factoryCalls, 0, 'the reader is not called for non-owners');
    const post = await ownerApi.call('POST', POWER_RECOVERY_ROUTE_PATH, { verdict: 'ready' });
    assert.equal(post.status, 405);
    assert.equal(factoryCalls, 0, 'the reader is not called for non-GET methods');

    const ok = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(ok.status, 200, ok.text.slice(0, 500));
    assert.equal(factoryCalls, 1);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal(ok.body.provenance.source, 'server_injected');
    assert.equal(ok.body.provenance.provided, true);
    assert.equal(ok.body.provenance.requestDerived, false);
    assert.equal(ok.body.asOf, iso());
    assert.equal(ok.body.verdict, 'ready');
    assert.equal(ok.body.readiness.verdict, 'ready');
    assert.equal(ok.body.readiness.model.id, INTEL);
    assert.equal(ok.body.readiness.model.supportStatus, 'supported');
    assert.equal(ok.body.readiness.checks.length, 12);
    assert.ok(ok.body.readiness.checks.every((c) => c.status === 'supported'));
    assert.equal(ok.body.readiness.capabilities.length, 9);
    assert.ok(ok.body.readiness.capabilities.every((c) => c.status === 'supported'));
    assert.equal(ok.body.relay.status, 'supported');
    assert.equal(ok.body.powerState.state, 'sleep');
    assert.equal(ok.body.powerState.reason, 'host_reported_sleep');
    assert.equal(ok.body.powerState.confidence, 'confirmed');
    assert.equal(ok.body.matrix.rows.length, 70);
    assert.equal(ok.body.matrix.summary.untested, 70, 'evidence without caseId cannot promote a matrix row');
    assert.equal(ok.body.models.find((m) => m.id === INTEL).status, 'untested');
    assert.equal(ok.body.readOnly, true);
    assert.equal(ok.body.actionsAvailable, false);
    assert.equal(ok.body.probesPerformed, false);
    assert.deepEqual(ok.body.power, { acConnected: true, batteryPercent: 71, present: true });
    assertSanitized(ok.text, dir);

    // Query spoof cannot move the clock or model; the body is identical.
    const spoof = await ownerApi.get(`${POWER_RECOVERY_ROUTE_PATH}?now=0&verdict=untested&modelId=${M5}&powerRecoveryInput=${encodeURIComponent('{"verdict":"untested"}')}`);
    assert.equal(spoof.status, 200);
    assert.equal(factoryCalls, 2, 'reader called once per allowed owner GET with zero request arguments');
    assert.deepEqual(spoof.body, ok.body);
    assert.equal(spoof.body.verdict, 'ready');
    assert.equal(spoof.body.asOf, iso());
    assert.equal(spoof.body.readiness.model.id, INTEL);

    // Ignored arbitrary headers cannot select a different report.
    const hdr = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH, {
      'x-power-recovery-input': JSON.stringify({ verdict: 'untested' }), 'x-verdict': 'untested',
    });
    assert.equal(hdr.status, 200);
    assert.equal(factoryCalls, 3);
    assert.deepEqual(hdr.body, ok.body);

    // Self-asserted identity is rejected before the reader.
    const asserted = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH, { 'x-shall-owner-id': 'attacker' });
    assert.equal(asserted.status, 400);
    assert.equal(factoryCalls, 3);

    assert.deepEqual(tableCounts(db), before, 'no table row counts changed with injected facts');
  }, { powerRecoveryInput: () => { factoryCalls += 1; return injected; } });
});

// ---------------------------------------------------------------------------
// B3 — Apple Silicon evidence never promotes Intel through the real route
// ---------------------------------------------------------------------------

test('W629 HTTP cross-model: arm64 evidence bound to M5 Pro never promotes Intel (readiness or matrix); it only fills its own M5 matrix row', async () => {
  const injected = {
    modelId: INTEL,
    facts: intelFacts(),
    evidence: [{
      kind: 'hardware', modelId: M5, caseId: 'relay-down', architecture: 'arm64',
      buildArchitecture: 'arm64', passed: true, at: iso(), evidenceId: 'w629-ev-m5-matrix',
    }],
  };
  await withRuntime(async ({ ownerApi }) => {
    const res = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.body.verdict, 'untested');
    assert.equal(res.body.readiness.model.supportStatus, 'untested');
    assert.ok(res.body.readiness.model.evidence.rejected.some((x) => x.code === 'evidence_model_mismatch'));

    const intel = res.body.models.find((m) => m.id === INTEL);
    assert.equal(intel.status, 'untested');
    assert.equal(intel.supported, 0);
    assert.equal(intel.untested, 14);
    assert.ok(res.body.matrix.rows.filter((r) => r.modelId === INTEL)
      .every((r) => r.status === 'untested' && r.recoveryMs === null));

    // The same Apple-Silicon evidence fills only the M5 Pro row it names.
    const m5Row = res.body.matrix.rows.find((r) => r.modelId === M5 && r.caseId === 'relay-down');
    assert.equal(m5Row.status, 'supported');
    assert.equal(res.body.matrix.summary.supported, 1);
    assert.equal(res.body.matrix.summary.untested, 69);
  }, { powerRecoveryInput: injected });
});

// ---------------------------------------------------------------------------
// B4 — malformed trusted input fails closed with a generic 500 (no path leak)
// ---------------------------------------------------------------------------

test('W629 HTTP fail-closed: malformed trusted powerRecoveryInput is a generic 500 invalid_configuration with no partial report/path', async () => {
  await withRuntime(async ({ ownerApi, db }) => {
    const before = tableCounts(db);
    const res = await ownerApi.get(POWER_RECOVERY_ROUTE_PATH);
    assert.equal(res.status, 500);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.code, 'powerRecoveryRoute/invalid_configuration');
    assert.equal(res.body.verdict, undefined);
    assert.equal(res.body.report, undefined);
    assert.equal(res.body.readiness, undefined);
    assert.equal(res.text.includes('not an object'), false);
    assert.equal(res.text.includes('plain object'), false);

    const bad = await ownerApi.get(`${POWER_RECOVERY_ROUTE_PATH}?powerRecoveryInput=${encodeURIComponent('{"verdict":"ready"}')}`);
    assert.equal(bad.status, 500);
    assert.equal(bad.body.code, 'powerRecoveryRoute/invalid_configuration');
    assert.equal(bad.body.verdict, undefined);
    assert.deepEqual(tableCounts(db), before);
  }, { powerRecoveryInput: 'not-an-object' });
});

// ---------------------------------------------------------------------------
// B5 — static scope: wiring imports only the pure model; no probe/action tokens
// ---------------------------------------------------------------------------

test('W629 static: v7PowerRecoveryWiring imports only the pure model, references only the readiness GET path, registers only app.all(readiness), and contains no probe/action tokens', () => {
  const source = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v7PowerRecoveryWiring.js'), 'utf8');
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  const importSources = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((m) => m[1]);
  assert.deepEqual(importSources, ['../../../packages/shall-product/src/powerRecovery.js']);
  assert.equal(/\bfrom\s+['"](?:node:)?(?:child_process|fs|os|net|http|https|dns|worker_threads)['"]/.test(source), false);

  for (const token of [
    'child_process', 'spawn(', 'exec(', 'execFile(', 'fetch(', 'XMLHttpRequest',
    'WebSocket', 'process.env', 'process.argv', 'process.cwd', 'Date.now', 'Math.random',
    'setInterval', 'setTimeout', 'performance.', 'crypto.',
  ]) {
    assert.equal(code.includes(token), false, `forbidden token in wiring code: ${token}`);
  }

  // Only the single readiness path; only app.all (no method-specific action route).
  assert.equal([...code.matchAll(/\/api\/[A-Za-z0-9_./-]+/g)].length, 1);
  assert.ok(code.includes("registerV7PowerRecoveryRoute"));
  assert.equal(/\bapp\.(?:get|post|put|patch|delete)\s*\(/.test(code), false);
  assert.equal((code.match(/\bapp\.all\s*\(/g) ?? []).length, 1);
  assert.ok(code.includes('app.all(POWER_RECOVERY_ROUTE_PATH'));
});

// ===========================================================================
// C. Opt-in real Chromium E2E — My Devices panel, EN/AR/RTL/390 no overflow
// ===========================================================================
const RUN_LIVE = process.env.SHALL_W629_PWR_UI_E2E === '1';
const PLAYWRIGHT_CORE_PATH = process.env.SHALL_PLAYWRIGHT_CORE_PATH || '';
const EVIDENCE_RAW = process.env.SHALL_W629_PWR_UI_E2E_EVIDENCE || '';

function loadPlaywright() {
  const req = createRequire(import.meta.url);
  for (const candidate of [PLAYWRIGHT_CORE_PATH, 'playwright-core', '/tmp/w47-pw/node_modules/playwright-core'].filter(Boolean)) {
    try { const mod = req(candidate); if (mod && mod.chromium) return mod; } catch { /* try next */ }
  }
  return null;
}
const playwright = RUN_LIVE ? loadPlaywright() : null;
const SKIP = !RUN_LIVE
  ? 'opt-in live W629 Power Recovery Chromium E2E: set SHALL_W629_PWR_UI_E2E=1'
  : (playwright ? false : 'playwright-core not resolvable — set SHALL_PLAYWRIGHT_CORE_PATH');

const UI_CLIENT_ID = '1234567890-w629ui.apps.googleusercontent.com';
const UI_CLIENT_SECRET = ['w629', 'ui-audit', 'test-only-secret'].join('-');
const UI_OWNER = Object.freeze({
  sub: 'google-sub-w629-ui-owner', email: 'w629-ui-owner@example.invalid',
  email_verified: true, name: 'W629 UI Audit Owner', picture: 'https://example.invalid/w629-ui.png',
});
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
async function reserveLoopbackPort() {
  const probe = createNetServer();
  await new Promise((res, rej) => { probe.once('error', rej); probe.listen(0, '127.0.0.1', res); });
  const { port } = probe.address();
  await new Promise((res) => probe.close(res));
  return port;
}
async function settleNetwork(target, timeout = 5000) {
  try { await target.waitForLoadState('networkidle', { timeout }); } catch { /* bounded best effort */ }
}

test('W629 Chromium E2E: My Devices panel read-only, only Refresh, one GET on open, no polling, EN/AR RTL 1440+390 no overflow, Intel MacBookPro16,1 untested', { skip: SKIP }, async () => {
  const { chromium } = playwright;
  const startedAt = new Date().toISOString();
  const evidencePath = EVIDENCE_RAW ? resolve(process.cwd(), EVIDENCE_RAW) : null;
  const evidence = {
    kind: 'v10-pwr-readonly-wiring-validation-ui-e2e', startedAt, finishedAt: null, ok: false,
    envGated: true, defaultSkipped: true, browser: null, viewportProof: {}, requestCounts: {},
    requests: [], consoleErrors: [], pageErrors: [], serverErrors: [],
    limits: [
      'Headless Chromium viewport emulation only (1440x900 and 390x844); no physical device, screen reader or real hardware/power probe.',
      'Real temp createApp (temp SQLite file) + loopback synthetic IdP; throwing pluginConnectionVaultFactory sentinel (keychain-free).',
      'Absent trusted input only: all-untested defaults. No ready/hardware-evidence/power-action claim.',
    ],
  };
  const writeEvidence = () => {
    evidence.finishedAt = new Date().toISOString();
    if (!evidencePath) return;
    mkdirSync(dirname(evidencePath), { recursive: true });
    writeFileSync(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`);
  };
  let runtime = null; let server = null; let browser = null; let idp = null; let tempBase = '';
  let base = '';
  const savedShallEnv = new Map(Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]));
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
  try {
    tempBase = mkdtempSync(join(tmpdir(), 'shall-w629-pwr-ui-'));
    const dataDir = join(tempBase, 'data'); mkdirSync(dataDir, { recursive: true });
    const port = await reserveLoopbackPort();
    base = `http://127.0.0.1:${port}`;
    const { startLoopbackTestIdentityProvider: startUiIdp } = await import('../../../packages/shall-product/src/authIdentity.js');
    const previousIdpFlag = process.env.SHALL_TEST_ONLY_IDP;
    process.env.SHALL_TEST_ONLY_IDP = '1';
    try {
      idp = await startUiIdp({
        clientId: UI_CLIENT_ID, clientSecret: UI_CLIENT_SECRET,
        redirectUri: `${base}/api/v1/auth/google/callback`, users: [UI_OWNER], issuer: ISSUER,
      });
    } finally {
      if (previousIdpFlag === undefined) delete process.env.SHALL_TEST_ONLY_IDP; else process.env.SHALL_TEST_ONLY_IDP = previousIdpFlag;
    }
    process.env.SHALL_GOOGLE_CLIENT_ID = UI_CLIENT_ID;
    process.env.SHALL_GOOGLE_CLIENT_SECRET = UI_CLIENT_SECRET;
    process.env.SHALL_GOOGLE_REDIRECT_URI = `${base}/api/v1/auth/google/callback`;
    process.env.SHALL_AUTH_TEST_IDP = '1';
    process.env.SHALL_AUTH_TEST_DATA = '1';
    process.env.SHALL_OWNER_EMAIL = 'w629-ui-owner@shall.test';
    process.env.SHALL_OWNER_NAME = UI_OWNER.name;
    delete process.env.SHALL_AUTH_COOKIE_SECURE; delete process.env.NODE_ENV; delete process.env.SHALL_RELEASE;
    delete process.env.SHALL_CHANNEL; delete process.env.SHALL_API_TOKEN;

    runtime = createApp({
      dbPath: join(tempBase, 'runtime.sqlite'), dataDir, autoStartScheduler: false, authTestIdp: idp,
      v7Now: () => NOW, v7HostResourceFacts: () => ({}), v7HardwareJobs: () => [], v7HardwareLoadedModels: () => [],
      v7WatchdogTickMs: 0,
      pluginConnectionVaultFactory: () => { throw new Error('W629 UI E2E keychain-free sentinel: vault must never be created'); },
    });
    const { serve } = await import('@hono/node-server');
    server = serve({ fetch: runtime.app.fetch, port, hostname: '127.0.0.1' });
    await once(server, 'listening');
    await linkIdentity(runtime, { subject: UI_OWNER.sub });

    browser = await chromium.launch({ headless: true });
    evidence.browser = browser.version();
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const powerReqs = [];
    page.on('request', (request) => {
      if (request.url().includes('/api/v1/v7/power-recovery')) {
        const u = new URL(request.url());
        powerReqs.push({ method: request.method(), path: u.pathname, search: u.search, postData: request.postData() });
      }
    });
    page.on('console', (msg) => { if (msg.type() === 'error') evidence.consoleErrors.push(msg.text()); });
    page.on('pageerror', (err) => evidence.pageErrors.push(err.message));
    page.on('response', (res) => { if (res.status() >= 400) evidence.serverErrors.push(`${res.status()} ${res.url()}`); });

    await page.goto(`${base}/v3`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-auth-action="signin"]', { state: 'visible', timeout: 30000 });
    await page.locator('[data-auth-action="signin"]').click();
    await page.waitForFunction(() => {
      const u = new URL(location.href);
      return u.pathname === '/v3' && Boolean(u.searchParams.get('workspaceId'));
    }, null, { timeout: 30000 });
    await page.waitForFunction((name) => (document.querySelector('#v3-account-button')?.innerText || '').includes(name), UI_OWNER.name, { timeout: 30000 });
    await settleNetwork(page);
    const ws = new URL(page.url()).searchParams.get('workspaceId');
    assert.ok(ws, 'signed-in route carries the workspace');

    // Open the Remote Control (My Devices) view — one power-recovery GET expected.
    powerReqs.length = 0;
    await page.goto(`${base}/v3?workspaceId=${encodeURIComponent(ws)}&view=remote`, { waitUntil: 'domcontentloaded' });
    await settleNetwork(page);
    if (await page.locator('[data-power-recovery-panel="1"]').count() === 0) {
      const navEntry = page.locator('#v3-sidebar-groups [data-view="remote"], #v3-nav [data-view="remote"]').first();
      await navEntry.click();
    }
    await page.waitForSelector('[data-power-recovery-panel="1"]', { state: 'visible', timeout: 30000 });
    await page.waitForSelector('[data-power-recovery-verdict="untested"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    assert.equal(powerReqs.length, 1, 'exactly one power-recovery GET on open');
    assert.equal(powerReqs[0].method, 'GET');
    assert.equal(powerReqs[0].path, POWER_RECOVERY_ROUTE_PATH);
    assert.equal(powerReqs[0].search, '');
    assert.equal(powerReqs[0].postData, null);

    const readView = async () => page.evaluate(() => {
      const panel = document.querySelector('[data-power-recovery-panel="1"]');
      const all = (sel) => [...document.querySelectorAll(sel)];
      const buttons = panel ? [...panel.querySelectorAll('button')] : [];
      // H04/H08 contextual-help hook map (SW-596/SW-627) injects read-only
      // `.help-q[data-help-trigger]` siblings inside this panel. Count only the
      // real action buttons for "only the Refresh button"; keep the help
      // trigger count as evidence so a missing hook map still shows up.
      const helpTriggerButtons = buttons.filter((b) => b.hasAttribute('data-help-trigger'));
      const actionButtons = buttons.filter((b) => !b.hasAttribute('data-help-trigger'));
      return {
        title: panel?.querySelector('#v3-power-recovery-title')?.textContent || '',
        verdict: panel?.querySelector('[data-power-recovery-verdict]')?.getAttribute('data-power-recovery-verdict') || '',
        verdictText: panel?.querySelector('[data-power-recovery-verdict]')?.textContent || '',
        checks: all('[data-power-recovery-check]').length,
        checksUntested: all('[data-power-recovery-check-status="untested"]').length,
        capabilities: all('[data-power-recovery-capability]').length,
        capabilitiesUntested: all('[data-power-recovery-capability-status="untested"]').length,
        models: all('[data-power-recovery-model]').length,
        modelsUntested: all('[data-power-recovery-model-status="untested"]').length,
        intelText: panel?.querySelector('[data-power-recovery-model="macbook-pro-16-2019-intel"]')?.textContent || '',
        intelStatus: panel?.querySelector('[data-power-recovery-model="macbook-pro-16-2019-intel"]')?.getAttribute('data-power-recovery-model-status') || '',
        stateText: panel?.querySelector('[data-power-recovery-state]')?.textContent || '',
        relayText: panel?.querySelector('[data-power-recovery-relay-status]')?.textContent || '',
        noActions: panel?.querySelector('[data-power-recovery-no-actions]')?.textContent || '',
        buttonCount: actionButtons.length,
        helpTriggerButtonCount: helpTriggerButtons.length,
        helpTriggerButtonsAllReadOnly: helpTriggerButtons.every((b) => b.classList.contains('help-q')),
        nonRefreshButtons: actionButtons.filter((b) => !b.hasAttribute('data-power-recovery-refresh')).map((b) => b.textContent),
        actionAttrCount: panel?.querySelectorAll('[data-power-recovery-action]').length || 0,
        docDir: document.documentElement.dir,
        docLang: document.documentElement.lang,
        docScrollWidth: document.documentElement.scrollWidth,
        docClientWidth: document.documentElement.clientWidth,
        bodyScrollWidth: document.body.scrollWidth,
        panelScrollWidth: panel?.scrollWidth || 0,
        panelClientWidth: panel?.clientWidth || 0,
        viewportWidth: window.innerWidth,
      };
    });

    const en1440 = await readView();
    assert.match(en1440.title, /Device Power & Recovery/);
    assert.equal(en1440.verdict, 'untested');
    assert.match(en1440.verdictText, /Untested/);
    assert.equal(en1440.checks, 12);
    assert.equal(en1440.checksUntested, 12);
    assert.equal(en1440.capabilities, 9);
    assert.equal(en1440.capabilitiesUntested, 9);
    assert.equal(en1440.models, 5);
    assert.equal(en1440.modelsUntested, 5);
    assert.equal(en1440.intelStatus, 'untested');
    assert.ok(en1440.intelText.includes('MacBookPro16,1'));
    assert.match(en1440.stateText, /Unreachable/);
    assert.match(en1440.relayText, /Untested/);
    assert.match(en1440.noActions, /No action buttons/);
    assert.equal(en1440.buttonCount, 1, 'only the Refresh button');
    assert.deepEqual(en1440.nonRefreshButtons, []);
    assert.equal(en1440.actionAttrCount, 0);
    assert.ok(en1440.docScrollWidth <= en1440.docClientWidth + 1, `no document overflow at 1440: ${en1440.docScrollWidth}/${en1440.docClientWidth}`);
    assert.ok(en1440.panelScrollWidth <= en1440.panelClientWidth + 1, `panel fits at 1440: ${en1440.panelScrollWidth}/${en1440.panelClientWidth}`);
    evidence.viewportProof.en1440 = en1440;

    // No polling: idle > 1s and no additional request appears.
    await sleep(1300);
    assert.equal(powerReqs.length, 1, 'no polling after the initial GET');
    evidence.requestCounts.afterIdle = powerReqs.length;

    await page.setViewportSize({ width: 390, height: 844 });
    await sleep(250);
    const en390 = await readView();
    assert.equal(en390.verdict, 'untested');
    assert.equal(en390.checks, 12);
    assert.equal(en390.capabilities, 9);
    assert.equal(en390.models, 5);
    assert.equal(en390.buttonCount, 1);
    assert.deepEqual(en390.nonRefreshButtons, []);
    assert.ok(en390.docScrollWidth <= en390.docClientWidth + 1, `no document overflow at 390 EN: ${en390.docScrollWidth}/${en390.docClientWidth}`);
    assert.ok(en390.bodyScrollWidth <= en390.viewportWidth + 1, `no body overflow at 390 EN: ${en390.bodyScrollWidth}/${en390.viewportWidth}`);
    assert.ok(en390.panelScrollWidth <= en390.panelClientWidth + 1, `panel fits at 390 EN: ${en390.panelScrollWidth}/${en390.panelClientWidth}`);
    evidence.viewportProof.en390 = en390;

    // Explicit Refresh is one more GET only.
    const refreshResponse = page.waitForResponse((r) => r.url().includes(POWER_RECOVERY_ROUTE_PATH));
    await page.locator('[data-power-recovery-refresh="1"]').first().click();
    await refreshResponse;
    await page.waitForSelector('[data-power-recovery-verdict="untested"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    assert.equal(powerReqs.length, 2, 'Refresh is exactly one extra GET');
    assert.equal(powerReqs[1].method, 'GET');
    assert.equal(powerReqs[1].search, '');
    assert.equal(powerReqs[1].postData, null);
    evidence.requestCounts.afterRefresh = powerReqs.length;
    const afterRefresh = await readView();
    assert.equal(afterRefresh.buttonCount, 1);
    assert.deepEqual(afterRefresh.nonRefreshButtons, []);
    assert.equal(afterRefresh.verdict, 'untested');

    // Arabic RTL at 390 (persist locale, reload same view).
    await page.evaluate(() => { localStorage.setItem('shall.v3.locale', 'ar'); });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-power-recovery-panel="1"]', { state: 'visible', timeout: 30000 });
    await page.waitForFunction(() => document.documentElement.lang === 'ar' && document.documentElement.dir === 'rtl', null, { timeout: 30000 });
    await page.waitForSelector('[data-power-recovery-verdict="untested"]', { state: 'attached', timeout: 30000 });
    await settleNetwork(page);
    assert.equal(powerReqs.length, 3, 'reload performs one on-open GET');
    const ar390 = await readView();
    assert.equal(ar390.docDir, 'rtl');
    assert.equal(ar390.docLang, 'ar');
    assert.match(ar390.title, /طاقة الجهاز والاستعادة/);
    assert.match(ar390.verdictText, /غير مُختبر/);
    assert.equal(ar390.verdict, 'untested');
    assert.equal(ar390.checks, 12);
    assert.equal(ar390.capabilities, 9);
    assert.equal(ar390.models, 5);
    assert.equal(ar390.intelStatus, 'untested');
    assert.ok(ar390.intelText.includes('MacBookPro16,1'));
    assert.match(ar390.stateText, /غير قابل للوصول/);
    assert.match(ar390.relayText, /غير مُختبر/);
    assert.match(ar390.noActions, /لا أزرار إجراء/);
    assert.equal(ar390.buttonCount, 1);
    assert.deepEqual(ar390.nonRefreshButtons, []);
    assert.equal(ar390.actionAttrCount, 0);
    assert.ok(ar390.docScrollWidth <= ar390.docClientWidth + 1, `no document overflow at 390 AR: ${ar390.docScrollWidth}/${ar390.docClientWidth}`);
    assert.ok(ar390.bodyScrollWidth <= ar390.viewportWidth + 1, `no body overflow at 390 AR: ${ar390.bodyScrollWidth}/${ar390.viewportWidth}`);
    assert.ok(ar390.panelScrollWidth <= ar390.panelClientWidth + 1, `panel fits at 390 AR: ${ar390.panelScrollWidth}/${ar390.panelClientWidth}`);
    evidence.viewportProof.ar390 = ar390;

    // Arabic RTL at 1440 too.
    await page.setViewportSize({ width: 1440, height: 900 });
    await sleep(250);
    const ar1440 = await readView();
    assert.equal(ar1440.docDir, 'rtl');
    assert.equal(ar1440.verdict, 'untested');
    assert.equal(ar1440.buttonCount, 1);
    assert.deepEqual(ar1440.nonRefreshButtons, []);
    assert.ok(ar1440.docScrollWidth <= ar1440.docClientWidth + 1, `no document overflow at 1440 AR: ${ar1440.docScrollWidth}/${ar1440.docClientWidth}`);
    assert.ok(ar1440.panelScrollWidth <= ar1440.panelClientWidth + 1, `panel fits at 1440 AR: ${ar1440.panelScrollWidth}/${ar1440.panelClientWidth}`);
    evidence.viewportProof.ar1440 = ar1440;

    // Every power-recovery request was a plain GET with no query/body.
    assert.equal(powerReqs.length, 3);
    assert.ok(powerReqs.every((r) => r.method === 'GET' && r.search === '' && r.postData === null));
    evidence.requests = powerReqs;
    evidence.requestCounts.total = powerReqs.length;
    assert.deepEqual(evidence.pageErrors, []);
    assert.equal(evidence.serverErrors.some((line) => line.includes('/power-recovery')), false);
    assert.equal(evidence.serverErrors.some((line) => line.includes('/plugins/connections')), false);
    assert.deepEqual(evidence.consoleErrors, [], `console errors: ${evidence.consoleErrors.join(' | ')}`);
    assert.equal(runtime.db.prepare("SELECT COUNT(*) AS c FROM workforce_settings WHERE lower(key) LIKE '%power%'").get().c, 0);
    evidence.ok = true;
    writeEvidence();
  } finally {
    writeEvidence();
    if (browser) { try { await browser.close(); } catch { /* best effort */ } }
    if (server) { try { await new Promise((res) => server.close(res)); } catch { /* best effort */ } }
    if (runtime) { try { runtime.db.close(); } catch { /* already closed */ } }
    if (idp) { try { await idp.close(); } catch { /* best effort */ } }
    if (tempBase) { try { rmSync(tempBase, { recursive: true, force: true }); } catch { /* best effort */ } }
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedShallEnv) process.env[key] = value;
  }
});

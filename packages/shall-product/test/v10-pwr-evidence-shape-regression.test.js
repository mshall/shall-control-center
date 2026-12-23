// SW-630 / PWR-01/03/05/09 — regression for W629-O1 (trusted `evidence` shape).
//
// W629-O1 (Low): the report passed `evidence` as-is to evaluatePowerReadiness
// (which wrapped a lone object) but only arrays to buildPowerRecoveryMatrix,
// so one matching Intel evidence object produced verdict:'ready' with
// matrix.summary supported:0 / untested:70.
//
// SW-630 makes readiness and the matrix consume the same pure normalizer
// (normalizePowerRecoveryEvidence): one evidence object == [object], both or
// neither promote, and the unchanged modelId / architecture / build / kind /
// passed binding gates still apply. Pure, keychain-free, synthetic fixtures
// only (own clock, own ids) — no app, route, OS, store or credential import.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPowerRecoveryMatrix,
  evaluatePowerReadiness,
  normalizePowerRecoveryEvidence,
} from '../src/powerRecovery.js';

const NOW = Date.parse('2026-12-23T23:30:00.000Z');
const ISO = new Date(NOW).toISOString();
const INTEL = 'macbook-pro-16-2019-intel';
const M5 = 'macbook-pro-m5-pro';

function intelFacts() {
  return {
    architecture: { platform: 'macos', architecture: 'x86_64', modelIdentifier: 'MacBookPro16,1' },
    os: { name: 'macos', version: '15.2', supported: true, securitySupported: true },
    agents: [{ id: 'sw630-agent-1', installed: true, compatible: true }],
    tools: [{ id: 'sw630-tool-1', installed: true, compatible: true }],
    battery: { present: true, health: 'normal' },
    power: { present: true, acConnected: true, batteryPercent: 73 },
    thermal: { pressure: 'nominal', temperatureC: 47 },
    resource: { memoryFreePercent: 38, diskFreePercent: 22 },
    network: { adapters: [{ type: 'wifi', connected: true }] },
    wake: { wolSupported: true, acRestoreSupported: true },
    lid: { closed: false, clamshellMode: false, externalDisplayConnected: false },
    login: { fileVaultEnabled: true, loginRequiredAfterSleep: true, autoLoginEnabled: false },
    relay: {
      kind: 'independent-lan-relay', independent: true, alwaysOn: true, trusted: true,
      available: true, publicPortsExposed: false, lastHeartbeatAt: ISO,
    },
  };
}

function m5Facts() {
  const facts = intelFacts();
  facts.architecture = { platform: 'macos', architecture: 'arm64' };
  facts.power = { present: true, acConnected: true, batteryPercent: 68 };
  return facts;
}

function passEvidence(modelId = INTEL, extra = {}) {
  const arch = modelId === INTEL ? 'x86_64' : 'arm64';
  return {
    kind: 'hardware', modelId, architecture: arch, buildArchitecture: arch,
    passed: true, at: ISO, evidenceId: `sw630-ev-${modelId}`, ...extra,
  };
}

test('SW-630 normalizePowerRecoveryEvidence: one object -> one-element list; arrays pass through; nullish -> empty', () => {
  const ev = passEvidence();
  const arr = [ev];
  assert.equal(normalizePowerRecoveryEvidence(arr), arr);
  assert.deepEqual(normalizePowerRecoveryEvidence(ev), [ev]);
  assert.deepEqual(normalizePowerRecoveryEvidence(null), []);
  assert.deepEqual(normalizePowerRecoveryEvidence(undefined), []);
  assert.deepEqual(normalizePowerRecoveryEvidence(42), [42]);
});

test('W629-O1 FIXED (pure): one matching Intel evidence object promotes readiness and its own matrix row exactly like [object]', () => {
  const ev = { ...passEvidence(INTEL), caseId: 'relay-down', recoveryMs: 41_000, dataLoss: false };
  const input = { modelId: INTEL, facts: intelFacts(), evidence: ev };
  const single = evaluatePowerReadiness(input, { now: NOW });
  const list = evaluatePowerReadiness({ ...input, evidence: [ev] }, { now: NOW });
  assert.equal(single.verdict, 'ready');
  assert.equal(single.summary.checks.supported, 12);
  assert.equal(single.model.supportStatus, 'supported');
  assert.equal(single.model.evidence.accepted.length, 1);
  assert.deepEqual(single, list);

  const singleMatrix = buildPowerRecoveryMatrix({ evidence: ev });
  const listMatrix = buildPowerRecoveryMatrix({ evidence: [ev] });
  assert.deepEqual(singleMatrix, listMatrix);
  assert.equal(singleMatrix.summary.supported, 1);
  assert.equal(singleMatrix.summary.unsupported, 0);
  assert.equal(singleMatrix.summary.untested, 69);
  assert.equal(singleMatrix.summary.totalRows, 70);
  const row = singleMatrix.rows.find((r) => r.modelId === INTEL && r.caseId === 'relay-down');
  assert.equal(row.status, 'supported');
  assert.equal(row.recoveryMs, 41_000);
  assert.equal(row.dataLoss, false);
  assert.equal(singleMatrix.models.find((m) => m.modelId === INTEL).status, 'partial');
  assert.equal(singleMatrix.models.find((m) => m.modelId === INTEL).supported, 1);
  assert.equal(singleMatrix.models.filter((m) => m.modelId !== INTEL).reduce((n, m) => n + m.supported, 0), 0);
});

test('W629-O1 FIXED (pure): single-object evidence keeps modelId + architecture binding; unbound never promotes', () => {
  const base = { ...passEvidence(INTEL), caseId: 'relay-down', recoveryMs: 41_000, dataLoss: false };
  for (const offered of [
    { ...base, modelId: undefined },
    { ...base, modelId: '' },
    { ...base, modelId: '   ' },
    { ...base, modelId: M5 },
    { ...base, architecture: 'arm64' },
  ]) {
    const r = evaluatePowerReadiness({ modelId: INTEL, facts: intelFacts(), evidence: offered }, { now: NOW });
    assert.equal(r.model.supportStatus, 'untested');
    assert.notEqual(r.verdict, 'ready');
    assert.equal(r.model.evidence.accepted.length, 0);
    const matrix = buildPowerRecoveryMatrix({ evidence: offered });
    assert.equal(matrix.summary.supported, 0);
    assert.equal(matrix.summary.untested, 70);
    assert.equal(matrix.rows.find((row) => row.modelId === INTEL && row.caseId === 'relay-down').status, 'untested');
  }

  // Apple-Silicon single evidence fills only its own M5 row, never Intel.
  const m5ev = { ...passEvidence(M5), caseId: 'both-asleep', recoveryMs: 22_000, dataLoss: false };
  const intel = evaluatePowerReadiness({ modelId: INTEL, facts: intelFacts(), evidence: m5ev }, { now: NOW });
  assert.equal(intel.model.supportStatus, 'untested');
  assert.equal(intel.verdict, 'untested');
  const m5 = evaluatePowerReadiness({ modelId: M5, facts: m5Facts(), evidence: m5ev }, { now: NOW });
  assert.equal(m5.model.supportStatus, 'supported');
  assert.equal(m5.verdict, 'ready');
  const matrix = buildPowerRecoveryMatrix({ evidence: m5ev });
  assert.equal(matrix.models.find((m) => m.modelId === M5).supported, 1);
  assert.equal(matrix.models.find((m) => m.modelId === INTEL).supported, 0);
});

test('W629-O1 FIXED (pure): kind and passed gates are unchanged for a single evidence object', () => {
  const synthetic = evaluatePowerReadiness(
    { modelId: INTEL, facts: intelFacts(), evidence: { ...passEvidence(INTEL), kind: 'synthetic' } },
    { now: NOW },
  );
  assert.equal(synthetic.model.supportStatus, 'untested');
  assert.ok(synthetic.model.evidence.rejected.some((r) => r.code === 'synthetic_evidence_not_hardware'));
  assert.equal(buildPowerRecoveryMatrix({ evidence: { ...passEvidence(INTEL), caseId: 'relay-down', kind: 'synthetic' } }).summary.supported, 0);

  const failed = evaluatePowerReadiness(
    { modelId: INTEL, facts: intelFacts(), evidence: { ...passEvidence(INTEL), passed: false } },
    { now: NOW },
  );
  assert.equal(failed.model.supportStatus, 'unsupported');
  assert.equal(failed.verdict, 'unsupported');

  const failedMatrix = buildPowerRecoveryMatrix({
    evidence: { ...passEvidence(INTEL), caseId: 'relay-down', passed: false, recoveryMs: 1, dataLoss: false },
  });
  const row = failedMatrix.rows.find((r) => r.modelId === INTEL && r.caseId === 'relay-down');
  assert.equal(row.status, 'unsupported');
  assert.equal(row.recoveryMs, null);
  assert.equal(row.dataLoss, null);
  assert.equal(failedMatrix.summary.supported, 0);
});

test('W629-O1 FIXED (pure): a non-object evidence value promotes nothing in readiness or matrix', () => {
  for (const bad of [42, 'not-evidence', true]) {
    const r = evaluatePowerReadiness({ modelId: INTEL, facts: intelFacts(), evidence: bad }, { now: NOW });
    assert.equal(r.model.supportStatus, 'untested');
    assert.equal(r.model.evidence.accepted.length, 0);
    assert.equal(r.verdict, 'untested');
    assert.ok(r.model.evidence.rejected.some((x) => x.code === 'invalid_evidence'));
    const matrix = buildPowerRecoveryMatrix({ evidence: bad });
    assert.equal(matrix.summary.supported, 0);
    assert.equal(matrix.summary.untested, 70);
  }
});

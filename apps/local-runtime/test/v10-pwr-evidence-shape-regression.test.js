// SW-630 / PWR-01/03/05/09 — report-boundary regression for W629-O1.
//
// The w620 wiring filtered `input.evidence` with Array.isArray only for the
// matrix while readiness wrapped a lone object, so a single trusted evidence
// object gave verdict:'ready' with matrix supported:0 / untested:70.
// SW-630 routes both boundaries through normalizePowerRecoveryEvidence.
// Pure report call only: no createApp, DB, network, Keychain or credentials.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildPowerRecoveryReport } from '../src/v7PowerRecoveryWiring.js';

const NOW = Date.parse('2026-12-23T23:45:00.000Z');
const ISO = new Date(NOW).toISOString();
const INTEL = 'macbook-pro-16-2019-intel';
const M5 = 'macbook-pro-m5-pro';

function intelFacts() {
  return {
    architecture: { platform: 'macos', architecture: 'x86_64', modelIdentifier: 'MacBookPro16,1' },
    os: { name: 'macos', version: '15.2', supported: true, securitySupported: true },
    agents: [{ id: 'sw630-report-agent', installed: true, compatible: true }],
    tools: [{ id: 'sw630-report-tool', installed: true, compatible: true }],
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

function passEvidence(modelId = INTEL, extra = {}) {
  const arch = modelId === INTEL ? 'x86_64' : 'arm64';
  return {
    kind: 'hardware', modelId, architecture: arch, buildArchitecture: arch,
    passed: true, at: ISO, evidenceId: `sw630-report-ev-${modelId}`, ...extra,
  };
}

const report = (evidence, modelId = INTEL) => buildPowerRecoveryReport({
  now: NOW,
  powerRecoveryInput: { modelId, facts: intelFacts(), ...(evidence === undefined ? {} : { evidence }) },
});

test('SW-630 report: one evidence object and [evidence] produce the same verdict, readiness, matrix and models', () => {
  const ev = { ...passEvidence(INTEL), caseId: 'relay-down', recoveryMs: 41_000, dataLoss: false };
  const single = report(ev);
  const list = report([ev]);

  for (const r of [single, list]) {
    assert.equal(r.verdict, 'ready');
    assert.equal(r.readOnly, true);
    assert.equal(r.actionsAvailable, false);
    assert.equal(r.probesPerformed, false);
    assert.equal(r.readiness.summary.checks.supported, 12);
    assert.equal(r.matrix.summary.supported, 1);
    assert.equal(r.matrix.summary.untested, 69);
    assert.equal(r.matrix.rows.find((row) => row.modelId === INTEL && row.caseId === 'relay-down').status, 'supported');
    assert.equal(r.models.find((m) => m.id === INTEL).status, 'partial');
    assert.equal(r.models.find((m) => m.id === INTEL).supported, 1);
    assert.equal(r.models.find((m) => m.id === INTEL).untested, 13);
  }
  assert.deepEqual(single.matrix, list.matrix);
  assert.deepEqual(single.readiness, list.readiness);
  assert.deepEqual(single.models, list.models);
});

test('SW-630 report: single-object evidence cannot promote unbound, wrong-model or wrong-architecture claims', () => {
  const ev = { ...passEvidence(INTEL), caseId: 'relay-down', recoveryMs: 41_000, dataLoss: false };
  for (const offered of [
    { ...ev, modelId: undefined },
    { ...ev, modelId: '' },
    { ...ev, modelId: M5 },
    { ...ev, architecture: 'arm64' },
  ]) {
    const r = report(offered);
    assert.notEqual(r.verdict, 'ready');
    assert.equal(r.readiness.model.supportStatus, 'untested');
    assert.equal(r.readiness.model.evidence.accepted.length, 0);
    assert.equal(r.matrix.summary.supported, 0);
    assert.equal(r.matrix.summary.untested, 70);
    assert.equal(r.models.find((m) => m.id === INTEL).supported, 0);
  }
});

test('SW-630 report: single-object synthetic/failed evidence keeps the existing gates', () => {
  const synthetic = report({ ...passEvidence(INTEL), caseId: 'relay-down', kind: 'synthetic' });
  assert.equal(synthetic.verdict, 'untested');
  assert.equal(synthetic.readiness.model.evidence.rejected.some((x) => x.code === 'synthetic_evidence_not_hardware'), true);
  assert.equal(synthetic.matrix.summary.supported, 0);
  assert.equal(synthetic.matrix.summary.untested, 70);

  const failed = report({ ...passEvidence(INTEL), caseId: 'relay-down', passed: false });
  assert.equal(failed.verdict, 'unsupported');
  const row = failed.matrix.rows.find((x) => x.modelId === INTEL && x.caseId === 'relay-down');
  assert.equal(row.status, 'unsupported');
  assert.equal(row.recoveryMs, null);
  assert.equal(row.dataLoss, null);
  assert.equal(failed.matrix.summary.supported, 0);
});

test('SW-630 report: absent or non-object evidence promotes nothing and stays fail-closed', () => {
  const absent = report(undefined);
  assert.equal(absent.verdict, 'untested');
  assert.equal(absent.matrix.summary.supported, 0);
  assert.equal(absent.matrix.summary.untested, 70);
  assert.equal(absent.models.find((m) => m.id === INTEL).status, 'untested');

  for (const bad of [42, 'not-evidence', true]) {
    const r = report(bad);
    assert.equal(r.verdict, 'untested');
    assert.equal(r.readiness.model.supportStatus, 'untested');
    assert.equal(r.readiness.model.evidence.accepted.length, 0);
    assert.equal(r.matrix.summary.supported, 0);
    assert.equal(r.matrix.summary.untested, 70);
  }
});

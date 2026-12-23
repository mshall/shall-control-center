// V7.1 P1-08 / H05 (SW-504) — Project Health browser-side status honesty fix.
//
// W491-O1 (Low, defense-in-depth): the browser `v7PhCheckedPayload` validated
// field-level consistency but accepted a forged 200 report that only flipped
// status/healthy/severity to "healthy" while the real blocker reasons and the
// stale digest stayed in place. This file proves the fix:
//   - the real 8-reason unhealthy/high report (4 of 8 dimensions unknown) is
//     still accepted;
//   - status/severity must agree with the report's own blocker/unknown/warning
//     reasons (blocker -> unhealthy, unknown -> unknown, warning -> degraded,
//     else healthy) and with the maximum matching reason severity;
//   - each dimension's status/severity/counts/reasonCodes must agree with its
//     own reasons (a healthy claim with any blocker/unknown/warning is refused,
//     a not_persisted dimension stays unknown);
//   - summary coverage/risk/CI/owner/delivery/evidence counters must agree with
//     the dimension details and freshness;
//   - a truly coherent healthy report produced by the REAL evaluator is still
//     accepted (over-rejection guard), with coherent unknown and degraded
//     evaluator reports accepted too.
//
// The browser still does NOT recompute the canonical SHA-256 report digest
// (the real route does before serving); that is recorded as an explicit limit
// and asserted here so a future slice cannot silently assume digest checking.
//
// The checker is loaded from the REAL v3-client.js source (the Project Health
// block only) into a Node VM with the two tiny helpers it needs (v7IsRecord,
// v7ShapeError). No app.js / route / adapter source is changed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { evaluateProjectHealth } from '../../../packages/shall-product/src/projectHealth.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const W478_SOURCE = readFileSync(new URL('./v10-p108-project-health-ui.test.js', import.meta.url), 'utf8');

// Extract the real fixture (the shape a real owner GET returns) from the w478
// UI test without importing its harness (which would run its test file).
function w478Fixture() {
  const marker = 'const PH_FIXTURE = ';
  const markerIndex = W478_SOURCE.indexOf(marker);
  assert.ok(markerIndex >= 0, 'w478 PH_FIXTURE marker exists');
  const start = W478_SOURCE.indexOf('{', markerIndex + marker.length);
  const end = W478_SOURCE.indexOf('\n};\n', start);
  assert.ok(start > 0 && end > start, 'w478 PH_FIXTURE object is bounded');
  return JSON.parse(W478_SOURCE.slice(start, end + 2));
}

function loadChecker() {
  const start = SOURCE.indexOf('// ---- V7.1 P1-08 Project Health (read-only, on demand)');
  const end = SOURCE.indexOf('function v7StopKindMeta(', start);
  assert.ok(start > 0 && end > start, 'Project Health source block present and bounded');
  const block = SOURCE.slice(start, end);
  const context = vm.createContext({});
  vm.runInContext([
    'function v7IsRecord(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }',
    'function v7ShapeError(label) { return { kind: "invalid", status: 200, code: "ui/unexpected-shape", message: label + " returned an unexpected payload; it is treated as unavailable." }; }',
    block,
    'globalThis.__ph = { v7PhCheckedPayload, v7PhDerivedStatus, v7PhDerivedSeverity, v7PhPathFor };',
  ].join('\n'), context, { filename: 'v3-client-project-health-block.js' });
  return context.__ph;
}

const ph = loadChecker();
const clone = (value) => JSON.parse(JSON.stringify(value));
const validFixture = w478Fixture();

function rejection(value) {
  const checked = ph.v7PhCheckedPayload(value, 'p1');
  assert.ok(checked.error, 'expected rejection');
  assert.equal(checked.error.kind, 'invalid');
  assert.equal(checked.error.code, 'ui/unexpected-shape');
  assert.equal(checked.error.status, 200);
  return checked.error;
}

function expectRejected(name, mutate) {
  const payload = clone(validFixture);
  mutate(payload);
  rejection(payload);
}

// ---------------------------------------------------------------------------
// Coherent reports from REAL evaluator output (over-rejection guards).
// ---------------------------------------------------------------------------
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const RECENT = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
const RECENT_DAY = new Date(NOW - 24 * 60 * 60 * 1000).toISOString();

function healthyInput() {
  return {
    project: { id: 'p1', name: 'Synthetic Coherent Healthy', repository: 'acme/healthy', defaultBranch: 'main' },
    owner: { id: 'owner-1', name: 'Avery Owner', role: 'owner' },
    ci: {
      runs: [{
        id: 'ci-build', workflow: 'build', mandatory: true, status: 'success',
        completedAt: RECENT, url: 'https://ci.example.test/runs/1', owner: 'Avery Owner',
      }],
    },
    checks: [{ id: 'check-unit', name: 'unit tests', mandatory: true, status: 'passed', completedAt: RECENT }],
    risks: [],
    delivery: { deliveries: [{ id: 'delivery-1', version: '1.4.0', status: 'succeeded', deployedAt: RECENT_DAY }] },
    dependencies: [{
      id: 'dep-json', name: 'json-lib', version: '2.0.0', latestVersion: '2.0.0', lastCheckedAt: RECENT,
    }],
    coverage: { percent: 82, observedAt: RECENT },
    security: { posture: 'passing', criticalFindings: 0, highFindings: 0, observedAt: RECENT },
  };
}

function envelopeFor(report) {
  const keys = ['project', 'ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security'];
  const sections = {};
  for (const key of keys) {
    if (key !== 'project') assert.ok(report.dimensions[key], `synthetic report has dimension ${key}`);
    sections[key] = { supplied: true, reason: null, sources: ['synthetic_fixture'] };
  }
  return {
    schema: 'shall.projectHealthRoute.response.v1',
    version: 1,
    route: { method: 'GET', path: '/api/v1/v7/projects/:projectId/health' },
    readOnly: true,
    actor: { source: 'verified_session', userId: 'u1', accountId: 'acct-1' },
    projectId: 'p1',
    adapter: { schema: 'shall.projectHealthAdapter.v1', version: 1 },
    report,
    provenance: {
      schema: 'shall.projectHealthAdapter.provenance.v1',
      version: 1,
      readOnly: true,
      projectId: 'p1',
      sections,
      observed: {
        repositories: 1,
        owners: { rows: 1, active: 1 },
        promptRuns: { rows: 1, checks: 0, byStatus: { completed: 1 }, truncated: false },
        verificationFindings: { rows: 0, truncated: false },
        proactiveFindings: { rows: 0, truncated: false },
        deliveries: { rows: 1, truncated: false },
        lifecycleRuns: { rows: 0, truncated: false, unreadable: null },
        integration: {
          integrationTargets: 0, integrationQueues: 0, integrationCandidates: 0,
          integrationCheckSets: 0, lifecycleCheckSets: 0,
        },
      },
      notes: [],
    },
    limitations: ['Synthetic coherent Project Health fixture produced by the real evaluator; no route was called.'],
  };
}

function coherentEvaluatorEnvelope(mutateInput) {
  const input = healthyInput();
  if (mutateInput) mutateInput(input);
  const report = evaluateProjectHealth(input, { now: NOW });
  return { report, envelope: envelopeFor(report) };
}

test('real 8-reason unhealthy/high report with 4/8 unknown dimensions is still accepted (positive control)', () => {
  const report = validFixture.report;
  assert.equal(report.status, 'unhealthy');
  assert.equal(report.severity, 'high');
  assert.equal(report.healthy, false);
  assert.equal(report.reasons.length, 8);
  assert.equal(report.summary.blockerCount, 1);
  assert.equal(report.summary.unknownCount, 4);
  assert.equal(report.summary.warningCount, 3);
  const unknownKeys = Object.keys(report.dimensions).filter((key) => report.dimensions[key].status === 'unknown');
  assert.deepEqual(unknownKeys, ['ci', 'dependencies', 'coverage', 'security']);
  for (const key of unknownKeys) {
    assert.equal(validFixture.provenance.sections[key].reason, 'not_persisted');
    assert.equal(validFixture.provenance.sections[key].supplied, false);
  }
  const checked = ph.v7PhCheckedPayload(validFixture, 'p1');
  assert.equal(checked.error, undefined, 'the real report remains accepted');
  assert.equal(checked.value, validFixture);
});

test('W491-O1 is fixed: a healthy/healthy:true/severity:none status flip with blocker reasons in place is rejected', () => {
  // Exactly the W491-O1 forged payload: only status/healthy/severity change;
  // the original blocker reasons and the stale digest stay untouched.
  const forged = clone(validFixture);
  forged.report.status = 'healthy';
  forged.report.healthy = true;
  forged.report.severity = 'none';
  forged.report.project.name = 'W491_COHERENT_HEALTHY_FLIP_PROBE';
  assert.ok(forged.report.reasons.some((reason) => reason.classification === 'blocker'));
  assert.equal(forged.report.digest, validFixture.report.digest);
  rejection(forged);
});

test('status must agree with the report reasons and severity (all dishonest overall statuses rejected)', () => {
  const mutations = [
    ['healthy status with a blocker reason', (p) => { p.report.status = 'healthy'; p.report.healthy = true; p.report.severity = 'none'; }],
    ['unknown status with blockers present', (p) => { p.report.status = 'unknown'; p.report.healthy = false; p.report.severity = 'unknown'; }],
    ['degraded status with blockers present', (p) => { p.report.status = 'degraded'; p.report.healthy = false; p.report.severity = 'high'; }],
    ['unhealthy status with lowered severity', (p) => { p.report.severity = 'low'; }],
    ['unhealthy status with inflated severity', (p) => { p.report.severity = 'critical'; }],
    ['unhealthy status with unknown severity', (p) => { p.report.severity = 'unknown'; }],
    ['healthy:true while status stays unhealthy', (p) => { p.report.healthy = true; }],
    ['healthy status with non-none severity', (p) => { p.report.status = 'healthy'; p.report.healthy = true; p.report.severity = 'high'; }],
  ];
  for (const [name, mutate] of mutations) expectRejected(name, mutate);
});

test('a healthy flip that also removes the blocker but leaves unknown reasons is still rejected', () => {
  // Forge away the one blocker and claim healthy: four unknown reasons
  // (ci/coverage/dependencies/security) still force unknown, not healthy.
  expectRejected('healthy claim with remaining unknown reasons', (p) => {
    const blocker = p.report.reasons[0];
    assert.equal(blocker.classification, 'blocker');
    assert.equal(blocker.category, 'checks');
    p.report.reasons = p.report.reasons.filter((reason) => reason !== blocker && reason.code !== blocker.code);
    p.report.unhealthyReasons = p.report.unhealthyReasons.filter((reason) => reason.code !== blocker.code);
    p.report.nextActions = p.report.nextActions.filter((action) => action.code !== blocker.code);
    p.report.summary.reasonCount = p.report.reasons.length;
    p.report.summary.blockerCount = 0;
    p.report.summary.failingMandatoryCheckCount = 0;
    p.report.dimensions.checks.status = 'healthy';
    p.report.dimensions.checks.severity = 'none';
    p.report.dimensions.checks.reasonCodes = [];
    p.report.dimensions.checks.blockerCount = 0;
    p.report.status = 'healthy';
    p.report.healthy = true;
    p.report.severity = 'none';
  });
});

test('each dimension status/severity/counts/reasonCodes must agree with its own reasons', () => {
  const mutations = [
    ['checks dimension claimed healthy while its blocker reason exists', (p) => {
      p.report.dimensions.checks.status = 'healthy';
      p.report.dimensions.checks.severity = 'none';
    }],
    ['checks blockerCount lowered to zero', (p) => { p.report.dimensions.checks.blockerCount = 0; }],
    ['checks unknownCount inflated', (p) => { p.report.dimensions.checks.unknownCount = 1; }],
    ['checks warningCount inflated', (p) => { p.report.dimensions.checks.warningCount = 1; }],
    ['checks reasonCodes replaced', (p) => { p.report.dimensions.checks.reasonCodes = ['made_up_code']; }],
    ['checks reasonCodes truncated', (p) => { p.report.dimensions.checks.reasonCodes = []; }],
    ['risks dimension claimed healthy while its warnings exist', (p) => {
      p.report.dimensions.risks.status = 'healthy';
      p.report.dimensions.risks.severity = 'none';
    }],
    ['risks dimension severity lowered', (p) => { p.report.dimensions.risks.severity = 'low'; }],
    ['ownership dimension claimed unknown without an unknown reason', (p) => {
      p.report.dimensions.ownership.status = 'unknown';
      p.report.dimensions.ownership.severity = 'unknown';
      p.report.dimensions.ownership.unknownCount = 1;
      p.report.dimensions.ownership.reasonCodes = ['owner_missing'];
    }],
    ['not-persisted coverage dimension claimed healthy', (p) => {
      p.report.dimensions.coverage.status = 'healthy';
      p.report.dimensions.coverage.severity = 'none';
      p.report.dimensions.coverage.reasonCodes = [];
      p.report.dimensions.coverage.unknownCount = 0;
    }],
    ['unknown dimension relabelled degraded', (p) => {
      p.report.dimensions.ci.status = 'degraded';
      p.report.dimensions.ci.severity = 'low';
    }],
    ['reason category outside the eight dimensions', (p) => { p.report.reasons[0].category = 'other'; }],
  ];
  for (const [name, mutate] of mutations) expectRejected(name, mutate);
});

test('summary coverage/risk/CI/owner/delivery/evidence counters must agree with dimensions and freshness', () => {
  const mutations = [
    ['coveragePercent disagrees with coverage.percent', (p) => { p.report.summary.coveragePercent = 82; }],
    ['coverage dimension percent forged without summary', (p) => { p.report.dimensions.coverage.percent = 82; }],
    ['openRiskCount disagrees with risks.counts.open', (p) => { p.report.summary.openRiskCount = 7; }],
    ['openCriticalRiskCount disagrees with risks.counts.openCritical', (p) => { p.report.summary.openCriticalRiskCount = 1; }],
    ['failingMandatoryCiCount disagrees with ci.counts.failedMandatory', (p) => { p.report.summary.failingMandatoryCiCount = 1; }],
    ['failingMandatoryCheckCount disagrees with checks.counts.failedMandatory', (p) => { p.report.summary.failingMandatoryCheckCount = 0; }],
    ['staleDependencyCount disagrees with dependencies.counts.stale', (p) => { p.report.summary.staleDependencyCount = 1; }],
    ['activeOwnerCount disagrees with ownership.activeOwnerCount', (p) => { p.report.summary.activeOwnerCount = 2; }],
    ['latestDeliveryAt disagrees with delivery.latestDeliveryAt', (p) => { p.report.summary.latestDeliveryAt = RECENT_DAY; }],
    ['staleEvidenceCount disagrees with freshness.staleCount', (p) => { p.report.summary.staleEvidenceCount = 1; }],
    ['undatedEvidenceCount disagrees with freshness.undatedCount', (p) => { p.report.summary.undatedEvidenceCount = 1; }],
    ['futureEvidenceCount disagrees with freshness.futureCount', (p) => { p.report.summary.futureEvidenceCount = 1; }],
    ['risks counts.open forged under a stale summary', (p) => { p.report.dimensions.risks.counts.open = 7; }],
    ['ci counts object missing', (p) => { delete p.report.dimensions.ci.counts; }],
  ];
  for (const [name, mutate] of mutations) expectRejected(name, mutate);
});

test('a truly coherent healthy report from the real evaluator is accepted; coherent unknown and degraded reports are accepted too', () => {
  const healthy = coherentEvaluatorEnvelope();
  assert.equal(healthy.report.status, 'healthy');
  assert.equal(healthy.report.severity, 'none');
  assert.equal(healthy.report.healthy, true);
  assert.equal(healthy.report.reasons.length, 0);
  for (const dimension of Object.keys(healthy.report.dimensions)) {
    assert.equal(healthy.report.dimensions[dimension].status, 'healthy', `${dimension} healthy`);
    assert.equal(healthy.report.dimensions[dimension].severity, 'none');
    assert.deepEqual(healthy.report.dimensions[dimension].reasonCodes, []);
  }
  assert.equal(ph.v7PhCheckedPayload(healthy.envelope, 'p1').error, undefined, 'coherent healthy report accepted');

  const unknown = coherentEvaluatorEnvelope((input) => { delete input.coverage; });
  assert.equal(unknown.report.status, 'unknown');
  assert.equal(unknown.report.severity, 'unknown');
  assert.equal(unknown.report.healthy, false);
  assert.ok(unknown.report.unknownReasons.some((reason) => reason.code === 'coverage_missing'));
  assert.equal(ph.v7PhCheckedPayload(unknown.envelope, 'p1').error, undefined, 'coherent unknown report accepted');

  const degraded = coherentEvaluatorEnvelope((input) => { input.coverage.percent = 40; });
  assert.equal(degraded.report.status, 'degraded');
  assert.equal(degraded.report.severity, 'medium');
  assert.equal(degraded.report.healthy, false);
  assert.ok(degraded.report.warningReasons.some((reason) => reason.code === 'coverage_below_target'));
  assert.equal(ph.v7PhCheckedPayload(degraded.envelope, 'p1').error, undefined, 'coherent degraded report accepted');
});

test('the browser checker still does not recompute the report digest — recorded residual limit, not claimed fixed', () => {
  const block = SOURCE.slice(
    SOURCE.indexOf('// ---- V7.1 P1-08 Project Health (read-only, on demand)'),
    SOURCE.indexOf('function v7StopKindMeta(', SOURCE.indexOf('// ---- V7.1 P1-08 Project Health (read-only, on demand)')),
  );
  assert.equal(/digestProjectHealth|createHash|sha256/i.test(block), false, 'the Project Health UI block performs no digest/hash work');
  // A coherent report whose digest was not recomputed after a benign field
  // edit is still accepted: the route (not the browser) verifies the digest.
  const healthy = coherentEvaluatorEnvelope();
  const staleDigest = clone(healthy.envelope);
  staleDigest.report.project.name = 'Renamed after digest was computed';
  const checked = ph.v7PhCheckedPayload(staleDigest, 'p1');
  assert.equal(checked.error, undefined, 'residual limit: digest is not re-verified in the browser');
});

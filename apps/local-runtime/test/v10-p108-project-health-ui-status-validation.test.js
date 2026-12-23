// SW-509 / P1-08 / H05 / R05 — INDEPENDENT validation of the SW-504 Project
// Health UI status-honesty fix (W491-O1).
//
// No product source is edited by this file. It only:
//   - runs the REAL apps/local-runtime/src/v3-client.js Project Health block
//     (the fixed one AND the unfixed 01662fbb parent block, read via git) in a
//     Node VM and calls the real v7PhCheckedPayload / derive helpers;
//   - builds its own dishonest-payload matrix from the evaluator contract
//     (blocker -> unhealthy, else unknown -> unknown, else warning -> degraded,
//     else healthy; severity = max matching reason severity on the evaluator's
//     rank table; every dimension and summary counter must follow);
//   - re-verifies the W491-O1 forged healthy flip is refused with
//     ui/unexpected-shape and that a rejected flip leaves NO ui.ph snapshot;
//   - verifies real evaluator output for coherent healthy / unknown / degraded
//     reports is still accepted (over-rejection guard);
//   - smoke-renders v7PhViewHtml from a real-shape fixture and proves hostile
//     strings are escaped;
//   - records the remaining limit honestly: the browser still does not recompute
//     the report digest. The former W509-O1/O2 summary-consistency residuals
//     are now refused by the follow-up counter-consistency slice.
//
// Default run (VM/static, no browser/network/credentials):
//   node --test --test-reporter=spec \
//     apps/local-runtime/test/v10-p108-project-health-ui-status-validation.test.js
//
// The real Chromium W491/W478 gates are opt-in and were NOT run here; see the
// workstream report for that limit.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  evaluateProjectHealth,
  PROJECT_HEALTH_SEVERITY_RANK,
  PROJECT_HEALTH_STATUS_RANK,
} from '../../../packages/shall-product/src/projectHealth.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const W478_SOURCE = readFileSync(new URL('./v10-p108-project-health-ui.test.js', import.meta.url), 'utf8');

const BASE_COMMIT = '112b62b931a20c303958bdc567c01dac8eef2189';
const PRE_FIX_COMMIT = '01662fbbe4281c3ff16058169af1d377c9accb04';
const FIX_COMMIT = '14cd727a';

const DIMENSION_KEYS = ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security'];

function clone(value) { return JSON.parse(JSON.stringify(value)); }

// ---------------------------------------------------------------------------
// Load the real Project Health block from a v3-client.js source string.
// Only the small VM-scope helpers the block needs are provided locally:
// v7IsRecord / v7ShapeError for the checker, plus esc / v7FmtInt / v7FmtWhen /
// v7SectionShell for the render smoke (esc is copied verbatim from the source
// so the escaping test uses the shipped escape function, not a re-typed one).
// ---------------------------------------------------------------------------
const PH_BLOCK_MARKER = '// ---- V7.1 P1-08 Project Health (read-only, on demand)';

function extractBlock(source) {
  const start = source.indexOf(PH_BLOCK_MARKER);
  assert.ok(start >= 0, 'Project Health source block marker exists');
  const end = source.indexOf('function v7StopKindMeta(', start);
  assert.ok(end > start, 'Project Health source block is bounded');
  return source.slice(start, end);
}

function loadChecker(source) {
  const escStart = source.indexOf('const esc = ');
  assert.ok(escStart >= 0, 'esc helper exists in v3-client.js');
  const escLine = source.slice(escStart, source.indexOf('\n', escStart));
  const context = vm.createContext({});
  const script = [
    'function v7IsRecord(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }',
    'function v7ShapeError(label) { return { kind: "invalid", status: 200, code: "ui/unexpected-shape", message: label + " returned an unexpected payload; it is treated as unavailable." }; }',
    escLine,
    'function v7FmtInt(value) { return value === null || value === undefined ? "not reported" : String(value); }',
    'function v7FmtWhen(value) { return typeof value === "string" ? value : "not reported"; }',
    'function v7SectionShell(key, title, description, content) { return "<section data-v7-section=\\"" + key + "\\">" + content + "</section>"; }',
    extractBlock(source),
    'globalThis.__ph = { v7PhCheckedPayload, v7PhViewHtml, v7PhSectionHtml, loadSettingsV7ProjectHealth, V7_PH_DIMENSIONS, V7_PH_SECTION_KEYS };',
    'if (typeof v7PhDerivedStatus === "function") globalThis.__ph.v7PhDerivedStatus = v7PhDerivedStatus;',
    'if (typeof v7PhDerivedSeverity === "function") globalThis.__ph.v7PhDerivedSeverity = v7PhDerivedSeverity;',
    'if (typeof V7_PH_SEVERITY_ORDER !== "undefined") globalThis.__ph.V7_PH_SEVERITY_ORDER = V7_PH_SEVERITY_ORDER;',
  ].join('\n');
  vm.runInContext(script, context, { filename: 'v3-client-project-health-block.js' });
  return { ...context.__ph, context };
}

function w478Fixture() {
  const marker = 'const PH_FIXTURE = ';
  const markerIndex = W478_SOURCE.indexOf(marker);
  assert.ok(markerIndex >= 0, 'w478 PH_FIXTURE marker exists');
  const start = W478_SOURCE.indexOf('{', markerIndex + marker.length);
  const end = W478_SOURCE.indexOf('\n};\n', start);
  assert.ok(start > 0 && end > start, 'w478 PH_FIXTURE object is bounded');
  return JSON.parse(W478_SOURCE.slice(start, end + 2));
}

const ph = loadChecker(SOURCE);
const fixture = w478Fixture();

function rejection(value, label) {
  const checked = ph.v7PhCheckedPayload(value, 'p1');
  assert.ok(checked.error, `${label}: expected rejection`);
  assert.equal(checked.error.kind, 'invalid', `${label}: kind`);
  assert.equal(checked.error.code, 'ui/unexpected-shape', `${label}: code`);
  assert.equal(checked.error.status, 200, `${label}: status is the tampered 200`);
  assert.match(checked.error.message, /unexpected payload/, `${label}: message`);
  return checked.error;
}

function rejectionOf(mutate, label) {
  const payload = clone(fixture);
  mutate(payload);
  return rejection(payload, label);
}

// ---------------------------------------------------------------------------
// Dishonest matrices, derived from the evaluator contract (not from the fix
// implementation). Shared by the fixed-source tests and the pre-fix
// sensitivity test.
// ---------------------------------------------------------------------------
function overallCases() {
  return [
    ['healthy flip: status/healthy/severity only', (p) => {
      p.report.status = 'healthy'; p.report.healthy = true; p.report.severity = 'none';
    }],
    ['healthy status with severity high', (p) => {
      p.report.status = 'healthy'; p.report.healthy = true; p.report.severity = 'high';
    }],
    ['degraded status with blockers present', (p) => {
      p.report.status = 'degraded'; p.report.healthy = false; p.report.severity = 'high';
    }],
    ['unknown status with blockers present', (p) => {
      p.report.status = 'unknown'; p.report.healthy = false; p.report.severity = 'unknown';
    }],
    ['unhealthy severity lowered to low', (p) => { p.report.severity = 'low'; }],
    ['unhealthy severity inflated to critical', (p) => { p.report.severity = 'critical'; }],
    ['unhealthy severity unknown', (p) => { p.report.severity = 'unknown'; }],
    ['healthy true while status stays unhealthy', (p) => { p.report.healthy = true; }],
    ['healthy false while status becomes healthy', (p) => {
      p.report.status = 'healthy'; p.report.healthy = false; p.report.severity = 'none';
    }],
  ];
}

function dimensionCases() {
  const cases = [];
  for (const key of DIMENSION_KEYS) {
    cases.push([`${key}: dimension status/severity relabelled`, (p) => {
      const dim = p.report.dimensions[key];
      const opposite = dim.status === 'healthy' ? 'unknown' : 'healthy';
      dim.status = opposite;
      dim.severity = opposite === 'healthy' ? 'none' : 'unknown';
    }]);
    cases.push([`${key}: dimension severity tampered`, (p) => {
      const dim = p.report.dimensions[key];
      dim.severity = dim.severity === 'critical' ? 'low' : 'critical';
    }]);
    cases.push([`${key}: blockerCount +1`, (p) => { p.report.dimensions[key].blockerCount += 1; }]);
    cases.push([`${key}: unknownCount +1`, (p) => { p.report.dimensions[key].unknownCount += 1; }]);
    cases.push([`${key}: warningCount +1`, (p) => { p.report.dimensions[key].warningCount += 1; }]);
    cases.push([`${key}: reasonCodes tampered`, (p) => {
      const dim = p.report.dimensions[key];
      if (dim.reasonCodes.length > 0) dim.reasonCodes[0] = 'forged_code';
      else dim.reasonCodes = ['forged_code'];
    }]);
  }
  cases.push(['reason category outside the eight dimensions', (p) => { p.report.reasons[0].category = 'other'; }]);
  cases.push(['blocker reason moved to another dimension', (p) => { p.report.reasons[0].category = 'ownership'; }]);
  cases.push(['not-persisted unknown dimension relabelled degraded', (p) => {
    p.report.dimensions.ci.status = 'degraded';
    p.report.dimensions.ci.severity = 'low';
  }]);
  return cases;
}

function summaryCases() {
  const iso = '2026-12-22T10:00:00.000Z';
  return [
    ['summary.failingMandatoryCiCount disagrees with ci.counts', (p) => { p.report.summary.failingMandatoryCiCount += 1; }],
    ['summary.failingMandatoryCheckCount disagrees with checks.counts', (p) => { p.report.summary.failingMandatoryCheckCount = 0; }],
    ['summary.openRiskCount disagrees with risks.counts', (p) => { p.report.summary.openRiskCount += 1; }],
    ['summary.openCriticalRiskCount disagrees with risks.counts', (p) => { p.report.summary.openCriticalRiskCount += 1; }],
    ['summary.staleDependencyCount disagrees with dependencies.counts', (p) => { p.report.summary.staleDependencyCount += 1; }],
    ['summary.activeOwnerCount disagrees with ownership', (p) => { p.report.summary.activeOwnerCount += 1; }],
    ['summary.coveragePercent disagrees with coverage.percent (null)', (p) => { p.report.summary.coveragePercent = 0; }],
    ['summary.latestDeliveryAt disagrees with delivery.latestDeliveryAt (null)', (p) => { p.report.summary.latestDeliveryAt = iso; }],
    ['summary.staleEvidenceCount disagrees with freshness.staleCount', (p) => { p.report.summary.staleEvidenceCount += 1; }],
    ['summary.undatedEvidenceCount disagrees with freshness.undatedCount', (p) => { p.report.summary.undatedEvidenceCount += 1; }],
    ['summary.futureEvidenceCount disagrees with freshness.futureCount', (p) => { p.report.summary.futureEvidenceCount += 1; }],
    ['ci.counts.failedMandatory disagrees with summary', (p) => { p.report.dimensions.ci.counts.failedMandatory += 1; }],
    ['checks.counts.failedMandatory disagrees with summary', (p) => { p.report.dimensions.checks.counts.failedMandatory = 0; }],
    ['risks.counts.open disagrees with summary', (p) => { p.report.dimensions.risks.counts.open += 1; }],
    ['risks.counts.openCritical disagrees with summary', (p) => { p.report.dimensions.risks.counts.openCritical += 1; }],
    ['dependencies.counts.stale disagrees with summary', (p) => { p.report.dimensions.dependencies.counts.stale += 1; }],
    ['ownership.activeOwnerCount disagrees with summary', (p) => { p.report.dimensions.ownership.activeOwnerCount += 1; }],
    ['coverage.percent disagrees with summary (null)', (p) => { p.report.dimensions.coverage.percent = 55; }],
    ['delivery.latestDeliveryAt disagrees with summary (null)', (p) => { p.report.dimensions.delivery.latestDeliveryAt = iso; }],
    ['ci.counts record removed', (p) => { delete p.report.dimensions.ci.counts; }],
    ['checks.counts record removed', (p) => { delete p.report.dimensions.checks.counts; }],
    ['risks.counts record removed', (p) => { delete p.report.dimensions.risks.counts; }],
    ['dependencies.counts record removed', (p) => { delete p.report.dimensions.dependencies.counts; }],
  ];
}

function forgedHealthyFlip() {
  const forged = clone(fixture);
  forged.report.status = 'healthy';
  forged.report.healthy = true;
  forged.report.severity = 'none';
  forged.report.project.name = 'W491_COHERENT_HEALTHY_FLIP_PROBE';
  return forged;
}

// ---------------------------------------------------------------------------
// Real evaluator fixtures for coherent accepted reports (independent of the
// w504 status-fix test, which has its own synthetic inputs).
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
    dependencies: [{ id: 'dep-json', name: 'json-lib', version: '2.0.0', latestVersion: '2.0.0', lastCheckedAt: RECENT }],
    coverage: { percent: 82, observedAt: RECENT },
    security: { posture: 'passing', criticalFindings: 0, highFindings: 0, observedAt: RECENT },
  };
}

function envelopeFor(report) {
  const sectionKeys = ['project', 'ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security'];
  const sections = {};
  for (const key of sectionKeys) {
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

function coherentEnvelope(mutateInput) {
  const input = healthyInput();
  if (mutateInput) mutateInput(input);
  const report = evaluateProjectHealth(input, { now: NOW });
  return { report, envelope: envelopeFor(report) };
}

// ---------------------------------------------------------------------------
// 1. Positive control: the real 8-reason unhealthy/high fixture is accepted.
// ---------------------------------------------------------------------------
test('real 8-reason unhealthy/high report with 4/8 unknown dimensions is accepted (positive control)', () => {
  const report = fixture.report;
  assert.equal(report.status, 'unhealthy');
  assert.equal(report.severity, 'high');
  assert.equal(report.healthy, false);
  assert.equal(report.reasons.length, 8);
  assert.equal(report.summary.blockerCount, 1);
  assert.equal(report.summary.unknownCount, 4);
  assert.equal(report.summary.warningCount, 3);
  const unknownKeys = DIMENSION_KEYS.filter((key) => report.dimensions[key].status === 'unknown');
  assert.deepEqual(unknownKeys, ['ci', 'dependencies', 'coverage', 'security']);
  for (const key of unknownKeys) {
    assert.equal(fixture.provenance.sections[key].reason, 'not_persisted');
    assert.equal(fixture.provenance.sections[key].supplied, false);
  }
  const checked = ph.v7PhCheckedPayload(fixture, 'p1');
  assert.equal(checked.error, undefined, 'real unhealthy/high report remains accepted');
  assert.equal(checked.value, fixture);
  assert.equal(ph.v7PhCheckedPayload(fixture, 'other-project').error?.code, 'ui/unexpected-shape', 'wrong project is refused');
});

// ---------------------------------------------------------------------------
// 2. W491-O1 — the exact forged healthy flip is refused.
// ---------------------------------------------------------------------------
test('W491-O1: forged healthy/healthy:true/severity:none flip with blocker reasons and stale digest is refused', () => {
  const forged = forgedHealthyFlip();
  const blocker = forged.report.reasons.find((reason) => reason.classification === 'blocker');
  assert.ok(blocker, 'the forged report still contains a blocker reason');
  assert.equal(forged.report.reasons.length, 8, 'reason list is untouched');
  assert.equal(forged.report.digest, fixture.report.digest, 'digest is the ORIGINAL stale one');
  assert.equal(forged.report.project.name, 'W491_COHERENT_HEALTHY_FLIP_PROBE');
  const error = rejection(forged, 'W491-O1 healthy flip');
  assert.equal(error.status, 200, 'the refusal records the tampered HTTP 200');
});

// ---------------------------------------------------------------------------
// 3. Derivation rules: status precedence and severity rank.
// ---------------------------------------------------------------------------
test('overall status follows blocker > unknown > warning > healthy and severity follows the evaluator rank table', () => {
  const r = (classification, severity) => ({ classification, severity });
  assert.equal(ph.v7PhDerivedStatus([]), 'healthy');
  assert.equal(ph.v7PhDerivedStatus([r('warning', 'low')]), 'degraded');
  assert.equal(ph.v7PhDerivedStatus([r('warning', 'low'), r('warning', 'high')]), 'degraded');
  assert.equal(ph.v7PhDerivedStatus([r('unknown', 'unknown'), r('warning', 'critical')]), 'unknown');
  assert.equal(ph.v7PhDerivedStatus([r('blocker', 'high'), r('unknown', 'unknown'), r('warning', 'critical')]), 'unhealthy');
  assert.equal(ph.v7PhDerivedStatus([r('warning', 'critical'), r('blocker', 'low')]), 'unhealthy', 'order must not change precedence');
  assert.equal(ph.v7PhDerivedStatus([r('blocker', 'low'), r('blocker', 'critical'), r('blocker', 'medium')]), 'unhealthy');

  assert.equal(ph.v7PhDerivedSeverity('healthy', []), 'none');
  assert.equal(ph.v7PhDerivedSeverity('unknown', [r('unknown', 'low')]), 'unknown');
  assert.equal(ph.v7PhDerivedSeverity('unhealthy', [r('blocker', 'high')]), 'high');
  assert.equal(ph.v7PhDerivedSeverity('unhealthy', [r('blocker', 'low'), r('blocker', 'critical')]), 'critical');
  assert.equal(ph.v7PhDerivedSeverity('unhealthy', [r('blocker', 'high'), r('warning', 'critical')]), 'high',
    'unhealthy severity uses blocker reasons only');
  assert.equal(ph.v7PhDerivedSeverity('degraded', [r('warning', 'high'), r('warning', 'critical')]), 'critical');
  assert.equal(ph.v7PhDerivedSeverity('degraded', [r('warning', 'low'), r('blocker', 'critical')]), 'low',
    'degraded severity uses warning reasons only');
  // Equal ranks: the evaluator maxSeverity uses strict > so the first reason wins a tie.
  assert.equal(ph.v7PhDerivedSeverity('degraded', [r('warning', 'medium'), r('warning', 'unknown')]), 'medium');
  assert.equal(ph.v7PhDerivedSeverity('degraded', [r('warning', 'unknown'), r('warning', 'medium')]), 'unknown');

  // The browser rank table must equal the real evaluator's exported rank table.
  assert.deepEqual({ ...ph.V7_PH_SEVERITY_ORDER },
    { none: PROJECT_HEALTH_SEVERITY_RANK.none, low: PROJECT_HEALTH_SEVERITY_RANK.low, medium: PROJECT_HEALTH_SEVERITY_RANK.medium,
      unknown: PROJECT_HEALTH_SEVERITY_RANK.unknown, high: PROJECT_HEALTH_SEVERITY_RANK.high, critical: PROJECT_HEALTH_SEVERITY_RANK.critical });
  assert.equal(PROJECT_HEALTH_SEVERITY_RANK.unknown, PROJECT_HEALTH_SEVERITY_RANK.medium, 'unknown and medium share rank 2');
  assert.equal(PROJECT_HEALTH_STATUS_RANK.unhealthy, 3);
  assert.equal(PROJECT_HEALTH_STATUS_RANK.healthy, 0);
});

// ---------------------------------------------------------------------------
// 4. Overall status/severity dishonest matrix.
// ---------------------------------------------------------------------------
test('forged overall status/severity/healthy matrix is refused', () => {
  const cases = overallCases();
  assert.equal(cases.length, 9);
  for (const [name, mutate] of cases) rejectionOf(mutate, name);
});

// ---------------------------------------------------------------------------
// 5. Per-dimension own-reason consistency matrix.
// ---------------------------------------------------------------------------
test('every dimension status/severity/count/reasonCodes must agree with its own reasons', () => {
  const cases = dimensionCases();
  assert.equal(cases.length, 51, '8 dimensions x 6 mutations + 3 cross-dimension cases');
  for (const [name, mutate] of cases) rejectionOf(mutate, name);
});

// ---------------------------------------------------------------------------
// 6. Summary counters vs dimension details / freshness matrix.
// ---------------------------------------------------------------------------
test('summary counters must agree with dimension details and freshness', () => {
  const cases = summaryCases();
  assert.equal(cases.length, 23);
  for (const [name, mutate] of cases) rejectionOf(mutate, name);
});

// ---------------------------------------------------------------------------
// 7. Former residuals W509-O1/O2 — now fixed by the counter-consistency slice.
// ---------------------------------------------------------------------------
test('W509-O1: summary classification counts/buckets are tied to report.reasons classifications (refused)', () => {
  // The checker now requires the classification buckets to equal
  // report.reasons filtered by classification and the summary classification
  // counters to equal the actual reason counts, so this duplicate warning
  // bucket entry can no longer hide the blocker from the painted summary.
  const forged = clone(fixture);
  forged.report.summary.blockerCount = 0;
  forged.report.summary.warningCount = 4;
  forged.report.unhealthyReasons = [];
  forged.report.warningReasons.push(clone(forged.report.warningReasons[0]));
  assert.equal(forged.report.reasons.length, 8, 'reasons (with 1 blocker) are untouched');
  assert.equal(forged.report.summary.reasonCount, 8);

  const checked = ph.v7PhCheckedPayload(forged, 'p1');
  assert.ok(checked.error, 'W509-O1 fixed: the forged summary is refused');
  assert.equal(checked.error.kind, 'invalid');
  assert.equal(checked.error.code, 'ui/unexpected-shape');
  assert.equal(ph.v7PhDerivedStatus(forged.report.reasons), 'unhealthy', 'overall status still derives unhealthy');
  assert.equal(ph.v7PhCheckedPayload(fixture, 'p1').error, undefined, 'the coherent fixture is still accepted');
  const html = ph.v7PhViewHtml(fixture);
  assert.match(html, /blockers 1 · unknown 4 · warnings 3/, 'the page paints the real summary counters');
  assert.equal((html.match(/data-v7ph-classification="blocker"/g) || []).length, 1,
    'and the reasons list paints the matching one blocker');
});

test('W509-O2: freshness counts are tied to the evidence arrays and freshEvidenceCount is derived (refused)', () => {
  for (const [field, countField, arrayField, summaryField] of [
    ['staleCount', 'staleCount', 'staleEvidence', 'staleEvidenceCount'],
    ['undatedCount', 'undatedCount', 'undatedEvidence', 'undatedEvidenceCount'],
    ['futureCount', 'futureCount', 'futureEvidence', 'futureEvidenceCount'],
  ]) {
    const forged = clone(fixture);
    forged.report.freshness[countField] = 1;
    forged.report.summary[summaryField] = 1;
    assert.equal(forged.report.freshness[arrayField].length, 0);
    const checked = ph.v7PhCheckedPayload(forged, 'p1');
    assert.ok(checked.error, `W509-O2 fixed: ${field}=1 with an empty ${arrayField} is refused`);
    assert.equal(checked.error.kind, 'invalid');
    assert.equal(checked.error.code, 'ui/unexpected-shape');
  }
  const fresh = clone(fixture);
  fresh.report.freshness.freshEvidenceCount = 99;
  assert.ok(ph.v7PhCheckedPayload(fresh, 'p1').error,
    'W509-O2 fixed: freshEvidenceCount is tied to the fresh evidence observations');
  assert.equal(ph.v7PhCheckedPayload(fixture, 'p1').error, undefined, 'the coherent fixture is still accepted');
});

// ---------------------------------------------------------------------------
// 8. Over-rejection guard: coherent real evaluator reports still pass.
// ---------------------------------------------------------------------------
test('coherent healthy/unknown/degraded real-evaluator reports are accepted; a reason-less unhealthy flip is refused', () => {
  const healthy = coherentEnvelope();
  assert.equal(healthy.report.status, 'healthy');
  assert.equal(healthy.report.severity, 'none');
  assert.equal(healthy.report.healthy, true);
  assert.equal(healthy.report.reasons.length, 0);
  for (const key of DIMENSION_KEYS) {
    assert.equal(healthy.report.dimensions[key].status, 'healthy', `${key} healthy`);
    assert.equal(healthy.report.dimensions[key].severity, 'none');
    assert.deepEqual(healthy.report.dimensions[key].reasonCodes, []);
  }
  assert.equal(ph.v7PhCheckedPayload(healthy.envelope, 'p1').error, undefined, 'coherent healthy accepted');

  // Reverse flip: claim unhealthy/high when there are no reasons at all.
  const reverse = clone(healthy.envelope);
  reverse.report.status = 'unhealthy';
  reverse.report.healthy = false;
  reverse.report.severity = 'high';
  rejection(reverse, 'reason-less unhealthy flip');

  const unknown = coherentEnvelope((input) => { delete input.coverage; });
  assert.equal(unknown.report.status, 'unknown');
  assert.equal(unknown.report.severity, 'unknown');
  assert.equal(unknown.report.healthy, false);
  assert.ok(unknown.report.unknownReasons.some((reason) => reason.code === 'coverage_missing'));
  assert.equal(ph.v7PhCheckedPayload(unknown.envelope, 'p1').error, undefined, 'coherent unknown accepted');

  const degraded = coherentEnvelope((input) => { input.coverage.percent = 40; });
  assert.equal(degraded.report.status, 'degraded');
  assert.equal(degraded.report.severity, 'medium');
  assert.equal(degraded.report.healthy, false);
  assert.ok(degraded.report.warningReasons.some((reason) => reason.code === 'coverage_below_target'));
  assert.equal(ph.v7PhCheckedPayload(degraded.envelope, 'p1').error, undefined, 'coherent degraded accepted');
});

// ---------------------------------------------------------------------------
// 9. The real on-demand loader refuses the forged flip and clears ui.ph.
// ---------------------------------------------------------------------------
test('the real loadSettingsV7ProjectHealth flow refuses the forged flip, keeps ui.ph null and clears a previous snapshot', async () => {
  const checker = loadChecker(SOURCE);
  const c = checker.context;
  const ui = {
    ph: { report: { digest: 'previous-snapshot' } }, phError: null, phLoadedAt: 111, phLoading: false,
    phSeq: 0, phSelected: 'p1', phProjectId: 'p1', phProjectsWorkspaceId: 'ws-1',
  };
  let paints = 0;
  let calls = 0;
  let response = null;
  c.settingsV7Ui = ui;
  c.state = {
    projects: [{ id: 'p1', name: 'Alpha One', workspaceId: 'ws-1' }],
    projectsWorkspaceId: 'ws-1', projectId: 'p1',
  };
  c.V7_CONTROLS = { projectHealthPathBase: '/api/v1/v7/projects' };
  c.ownerOnlyUiAllowed = () => true;
  c.paintSettingsV7ControlsPanel = () => { paints += 1; };
  c.api = async (path) => {
    calls += 1;
    assert.equal(path, '/api/v1/v7/projects/p1/health');
    return response;
  };

  response = forgedHealthyFlip();
  const refused = await checker.loadSettingsV7ProjectHealth();
  assert.equal(refused, false);
  assert.equal(ui.ph, null, 'no snapshot is kept after the forged 200');
  assert.equal(ui.phError?.kind, 'invalid');
  assert.equal(ui.phError?.code, 'ui/unexpected-shape');
  assert.equal(ui.phError?.status, 200);
  assert.match(ui.phError?.message || '', /unexpected payload/);
  assert.equal(ui.phLoading, false);
  assert.equal(ui.phLoadedAt, null);
  assert.equal(ui.phProjectId, 'p1');
  assert.equal(calls, 1);
  assert.ok(paints >= 2, 'loading + refusal repaint');
  assert.equal(checker.v7PhViewHtml(forgedHealthyFlip()).includes('data-v7ph-status="healthy"'), true,
    'sanity: only the refused payload itself would have rendered as healthy');

  const valid = clone(fixture);
  response = valid;
  const accepted = await checker.loadSettingsV7ProjectHealth();
  assert.equal(accepted, true);
  assert.equal(ui.ph, valid, 'the accepted payload is stored');
  assert.equal(ui.phError, null);
  assert.equal(typeof ui.phLoadedAt, 'number');
  assert.equal(calls, 2);

  response = forgedHealthyFlip();
  const refusedAfterGood = await checker.loadSettingsV7ProjectHealth();
  assert.equal(refusedAfterGood, false);
  assert.equal(ui.ph, null, 'the previous good snapshot is cleared before a rejected read');
  assert.equal(ui.phError?.kind, 'invalid');
  assert.equal(ui.phLoadedAt, null);
  assert.equal(calls, 3);
  const rendered = checker.v7PhViewHtml(valid);
  assert.equal(rendered.includes('data-v7ph-status="unhealthy"'), true);
  assert.equal(rendered.includes(valid.report.digest), true);
});

// ---------------------------------------------------------------------------
// 10. XSS / render smoke.
// ---------------------------------------------------------------------------
test('XSS: hostile strings in accepted payloads render escaped; normal view smoke markers are present', () => {
  const xss1 = '<img src=x onerror="alert(1)">';
  const xss2 = '</script><script>alert(2)</script>';
  const hostile = clone(fixture);
  hostile.report.project.name = xss1;
  hostile.report.project.repository = xss2;
  hostile.report.project.defaultBranch = xss1;
  hostile.report.owner.name = xss1;
  hostile.report.owner.role = xss2;
  hostile.report.reasons[0].message = xss1;
  hostile.report.reasons[0].evidenceIds.push(xss2);
  hostile.report.reasons[0].owner = { id: 'u9', name: xss1, role: xss2 };
  hostile.report.unhealthyReasons[0] = hostile.report.reasons[0];
  hostile.report.nextActions[0].action = xss1;
  hostile.report.nextActions[0].evidenceIds.push(xss2);
  hostile.report.nextActions[0].owner = { id: 'u9', name: xss1, role: xss2 };
  hostile.limitations[0] = xss2;
  hostile.provenance.notes.push(xss1);
  hostile.provenance.sections.ci.sources.push(xss2);

  const checked = ph.v7PhCheckedPayload(hostile, 'p1');
  assert.equal(checked.error, undefined, 'hostile strings remain shape/honesty-valid');
  const html = ph.v7PhViewHtml(hostile);
  assert.equal(html.includes(xss1), false, 'raw img payload is absent');
  assert.equal(html.includes(xss2), false, 'raw script payload is absent');
  assert.equal(/<img/i.test(html), false, 'no raw img tag');
  assert.equal(/<script/i.test(html), false, 'no raw script tag');
  assert.ok(html.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'), 'escaped img payload is visible as text');
  assert.ok(html.includes('&lt;/script&gt;&lt;script&gt;alert(2)&lt;/script&gt;'), 'escaped script payload is visible as text');

  const normal = ph.v7PhViewHtml(fixture);
  assert.ok(normal.includes('data-v7ph-view="1"'));
  assert.ok(normal.includes('data-v7ph-status="unhealthy"'));
  assert.ok(normal.includes('data-v7ph-status-badge="1"'));
  assert.ok(normal.includes(fixture.report.digest), 'digest is painted for an accepted report');
  assert.ok(normal.includes('Unknown is not healthy'));
  assert.ok(normal.includes('4 of 8 dimensions unknown'));
  assert.equal((normal.match(/data-v7ph-dimension="/g) || []).length, 8);
  assert.equal((normal.match(/data-v7ph-reason="/g) || []).length, 8);
  assert.equal((normal.match(/data-v7ph-action="/g) || []).length, 8);
  assert.equal((normal.match(/data-v7ph-unknown="/g) || []).length, 4);
  assert.equal(/<script/i.test(normal), false);
});

// ---------------------------------------------------------------------------
// 11. Digest non-recompute residual (recorded, not claimed fixed).
// ---------------------------------------------------------------------------
test('the browser checker still does not recompute the report digest — recorded residual limit', () => {
  const block = extractBlock(SOURCE);
  assert.equal(/digestProjectHealth|createHash|sha256|subtle\.digest/i.test(block), false,
    'the Project Health UI block performs no digest/hash work');
  const healthy = coherentEnvelope();
  const stale = clone(healthy.envelope);
  stale.report.project.name = 'Renamed after digest was computed';
  assert.equal(stale.report.digest, healthy.envelope.report.digest);
  assert.equal(ph.v7PhCheckedPayload(stale, 'p1').error, undefined,
    'residual: the browser accepts a coherent report whose digest was not recomputed');
});

// ---------------------------------------------------------------------------
// 12. Pre-fix sensitivity vs the unfixed 01662fbb parent block.
// ---------------------------------------------------------------------------
test('pre-fix sensitivity: the dishonest matrix leaks on the unfixed 01662fbb source and leaks 0 after SW-504', (t) => {
  const parent = execFileSync('git', ['rev-parse', `${BASE_COMMIT}^`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  assert.equal(parent, PRE_FIX_COMMIT, '112b62b9^ is the recorded pre-fix parent');
  assert.ok(execFileSync('git', ['cat-file', '-t', FIX_COMMIT], { cwd: REPO_ROOT, encoding: 'utf8' }).trim() === 'commit');
  const oldSource = execFileSync('git', ['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/v3-client.js`],
    { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  assert.equal(oldSource.includes('v7PhDerivedStatus'), false, 'pre-fix source has no derivation helper');
  assert.equal(SOURCE.includes('v7PhDerivedStatus'), true, 'current source has the SW-504 derivation helper');

  const old = loadChecker(oldSource);
  assert.equal(old.v7PhCheckedPayload(fixture, 'p1').error, undefined, 'pre-fix accepts the real baseline payload');
  assert.equal(old.v7PhCheckedPayload(forgedHealthyFlip(), 'p1').error, undefined,
    'pre-fix ACCEPTS the W491-O1 forged healthy flip');
  assert.ok(ph.v7PhCheckedPayload(forgedHealthyFlip(), 'p1').error, 'fixed refuses the W491-O1 forged healthy flip');

  const cases = [...overallCases(), ...dimensionCases(), ...summaryCases()];
  assert.equal(cases.length, 83, 'matrix size: 9 overall + 51 dimension + 23 summary');
  const oldLeaks = [];
  for (const [name, mutate] of cases) {
    const payload = clone(fixture);
    mutate(payload);
    assert.ok(ph.v7PhCheckedPayload(payload, 'p1').error, `fixed must refuse: ${name}`);
    if (!old.v7PhCheckedPayload(payload, 'p1').error) oldLeaks.push(name);
  }
  t.diagnostic(`pre-fix leaks ${oldLeaks.length}/${cases.length}; fixed leaks 0/${cases.length}`);
  assert.ok(oldLeaks.length >= 50, `pre-fix should leak a large share of the matrix (leaked ${oldLeaks.length}/83)`);
  assert.ok(oldLeaks.includes('healthy flip: status/healthy/severity only'));
  assert.ok(oldLeaks.includes('checks: dimension status/severity relabelled'));
  assert.ok(oldLeaks.includes('summary.openRiskCount disagrees with risks.counts'));
});

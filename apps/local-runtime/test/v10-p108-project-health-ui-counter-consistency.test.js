// SW-515 / P1-08 / H05 — Project Health UI counter consistency (W509-O1, W509-O2).
//
// W509-O1: summary.blockerCount/unknownCount/warningCount and the
//   classification buckets (unhealthyReasons/unknownReasons/warningReasons)
//   must equal report.reasons filtered by classification, which the existing
//   dimension loop already ties to the per-dimension counters.
// W509-O2: freshness.staleCount/undatedCount/futureCount must equal their
//   evidence array lengths; freshEvidenceCount must equal the fresh
//   observations in the report details (current CI runs, checks, dependencies,
//   coverage, security), and freshness.state must agree with the counters.
//
// Loads the REAL Project Health block from apps/local-runtime/src/v3-client.js
// into a Node VM. No browser/network/credential is used. Coherent accepted
// reports also come from the REAL evaluateProjectHealth evaluator.
//
// Default run:
//   node --test apps/local-runtime/test/v10-p108-project-health-ui-counter-consistency.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { evaluateProjectHealth } from '../../../packages/shall-product/src/projectHealth.js';

const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const W478_SOURCE = readFileSync(new URL('./v10-p108-project-health-ui.test.js', import.meta.url), 'utf8');

const PH_BLOCK_MARKER = '// ---- V7.1 P1-08 Project Health (read-only, on demand)';
const DIMENSION_KEYS = ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security'];
const CLASSIFICATION_BUCKETS = [
  ['blocker', 'unhealthyReasons', 'blockerCount'],
  ['unknown', 'unknownReasons', 'unknownCount'],
  ['warning', 'warningReasons', 'warningCount'],
];
const FRESHNESS_FIELDS = [
  ['staleCount', 'staleEvidence', 'staleEvidenceCount'],
  ['undatedCount', 'undatedEvidence', 'undatedEvidenceCount'],
  ['futureCount', 'futureEvidence', 'futureEvidenceCount'],
];

const clone = (value) => JSON.parse(JSON.stringify(value));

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
    'globalThis.__ph = { v7PhCheckedPayload, v7PhViewHtml };',
  ].join('\n');
  vm.runInContext(script, context, { filename: 'v3-client-project-health-block.js' });
  return context.__ph;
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

function assertClassificationReconciliation(report, label) {
  for (const [classification, bucketKey, countKey] of CLASSIFICATION_BUCKETS) {
    const expected = report.reasons.filter((reason) => reason.classification === classification);
    assert.deepEqual(report[bucketKey], expected, `${label}: ${bucketKey} is exactly the filtered reasons`);
    assert.equal(report.summary[countKey], expected.length, `${label}: summary.${countKey} equals actual count`);
    const dimensionSum = DIMENSION_KEYS.reduce((total, key) => total + report.dimensions[key][countKey], 0);
    assert.equal(dimensionSum, expected.length, `${label}: sum of dimension ${countKey} equals actual count`);
  }
  assert.equal(report.summary.reasonCount, report.reasons.length, `${label}: summary.reasonCount equals reasons length`);
}

function observedFreshness(report) {
  const tally = { fresh: 0, stale: 0, undated: 0, future: 0 };
  for (const run of report.dimensions.ci.runs) if (run.current === true) tally[run.freshness] += 1;
  for (const check of report.dimensions.checks.checks) tally[check.freshness] += 1;
  for (const dependency of report.dimensions.dependencies.dependencies) tally[dependency.freshness] += 1;
  for (const key of ['coverage', 'security']) {
    const value = report.dimensions[key].freshness;
    if (value !== null && value !== undefined) tally[value] += 1;
  }
  return tally;
}

function assertFreshnessReconciliation(report, label) {
  const freshness = report.freshness;
  assert.equal(freshness.staleCount, freshness.staleEvidence.length, `${label}: staleCount is staleEvidence.length`);
  assert.equal(freshness.undatedCount, freshness.undatedEvidence.length, `${label}: undatedCount is undatedEvidence.length`);
  assert.equal(freshness.futureCount, freshness.futureEvidence.length, `${label}: futureCount is futureEvidence.length`);
  const tally = observedFreshness(report);
  assert.equal(freshness.freshEvidenceCount, tally.fresh, `${label}: freshEvidenceCount is fresh observations`);
  assert.equal(freshness.staleCount, tally.stale, `${label}: staleCount is stale observations`);
  assert.equal(freshness.undatedCount, tally.undated, `${label}: undatedCount is undated observations`);
  assert.equal(freshness.futureCount, tally.future, `${label}: futureCount is future observations`);
  const staleOrFuture = freshness.staleCount > 0 || freshness.futureCount > 0;
  if (freshness.state === 'stale') assert.ok(staleOrFuture, `${label}: stale state has stale/future evidence`);
  else assert.equal(staleOrFuture, false, `${label}: non-stale state has no stale/future evidence`);
  if (freshness.state === 'fresh') {
    assert.equal(freshness.undatedCount, 0, `${label}: fresh state is not undated`);
    assert.ok(freshness.freshEvidenceCount > 0, `${label}: fresh state has fresh evidence`);
  }
  if (freshness.state === 'unknown') {
    assert.ok(freshness.undatedCount > 0 || freshness.freshEvidenceCount === 0, `${label}: unknown state cause`);
  }
}

// ---------------------------------------------------------------------------
// Real evaluator fixtures (coherent accepted reports).
// ---------------------------------------------------------------------------
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const RECENT = new Date(NOW - 2 * 60 * 60 * 1000).toISOString();
const RECENT_DAY = new Date(NOW - 24 * 60 * 60 * 1000).toISOString();
const OLD = new Date(NOW - 50 * 60 * 60 * 1000).toISOString();
const FUTURE = new Date(NOW + 5 * 60 * 60 * 1000).toISOString();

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
  const sections = {};
  for (const key of ['project', 'ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security']) {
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
// Baseline reconciliation and the original W509-O1 forgery.
// ---------------------------------------------------------------------------
test('baseline w478 fixture: accepted, and counters/buckets/freshness reconcile with the report', () => {
  const report = fixture.report;
  assert.equal(report.summary.reasonCount, 8);
  assert.equal(report.summary.blockerCount, 1);
  assert.equal(report.summary.unknownCount, 4);
  assert.equal(report.summary.warningCount, 3);
  assertClassificationReconciliation(report, 'baseline');
  assertFreshnessReconciliation(report, 'baseline');
  assert.equal(ph.v7PhCheckedPayload(fixture, 'p1').error, undefined, 'coherent baseline accepted');
  const html = ph.v7PhViewHtml(fixture);
  assert.match(html, /blockers 1 · unknown 4 · warnings 3/, 'KPI counters are the real ones');
  assert.equal((html.match(/data-v7ph-classification="blocker"/g) || []).length, 1, 'one blocker reason article');
  assert.match(html, /fresh 2/);
});

test('W509-O1 original forged summary+buckets pair is refused; the valid report still renders coherently', () => {
  const forged = clone(fixture);
  forged.report.summary.blockerCount = 0;
  forged.report.summary.warningCount = 4;
  forged.report.unhealthyReasons = [];
  forged.report.warningReasons.push(clone(forged.report.warningReasons[0]));
  assert.equal(forged.report.reasons.length, 8, 'reasons (with 1 blocker) are untouched');
  assert.equal(forged.report.summary.reasonCount, 8);
  assert.equal(forged.report.dimensions.checks.blockerCount, 1, 'the checks dimension still reports the blocker');
  rejection(forged, 'W509-O1 forged summary+buckets');

  assert.equal(ph.v7PhCheckedPayload(fixture, 'p1').error, undefined, 'the coherent baseline is still accepted');
  const html = ph.v7PhViewHtml(fixture);
  assert.match(html, /blockers 1 · unknown 4 · warnings 3/);
  assert.equal((html.match(/data-v7ph-classification="blocker"/g) || []).length, 1);
});

test('W509-O1: summary classification counters must equal the actual reason classification counts', () => {
  const cases = [
    ['summary.blockerCount 0', (p) => { p.report.summary.blockerCount = 0; }],
    ['summary.blockerCount 2', (p) => { p.report.summary.blockerCount = 2; }],
    ['summary.unknownCount 3', (p) => { p.report.summary.unknownCount = 3; }],
    ['summary.unknownCount 5', (p) => { p.report.summary.unknownCount = 5; }],
    ['summary.warningCount 2', (p) => { p.report.summary.warningCount = 2; }],
    ['summary.warningCount 4', (p) => { p.report.summary.warningCount = 4; }],
    ['summary.reasonCount 7', (p) => { p.report.summary.reasonCount = 7; }],
    ['summary.reasonCount 9', (p) => { p.report.summary.reasonCount = 9; }],
  ];
  for (const [name, mutate] of cases) rejectionOf(mutate, name);
});

test('W509-O1: classification buckets must be exactly report.reasons filtered by classification (no duplicate/missing/rewrite/reorder)', () => {
  const cases = [
    ['warning duplicate replaces another warning (same length and summary count)', (p) => {
      p.report.warningReasons[2] = clone(p.report.warningReasons[0]);
    }],
    ['unknown duplicate replaces another unknown (same length and summary count)', (p) => {
      p.report.unknownReasons[3] = clone(p.report.unknownReasons[0]);
    }],
    ['blocker bucket entry rewritten (message) with unchanged counts', (p) => {
      p.report.unhealthyReasons[0].message = 'rewritten bucket text';
    }],
    ['warning bucket entry rewritten (evidenceIds) with unchanged counts', (p) => {
      p.report.warningReasons[0].evidenceIds = ['forged-evidence'];
    }],
    ['warning bucket entry rewritten (severity) with unchanged counts', (p) => {
      p.report.warningReasons[0].severity = 'critical';
    }],
    ['unknown bucket entry rewritten (category) with unchanged counts', (p) => {
      p.report.unknownReasons[0].category = 'checks';
    }],
    ['warning bucket reordered (same members)', (p) => { p.report.warningReasons.reverse(); }],
    ['unknown bucket reordered (same members)', (p) => { p.report.unknownReasons.reverse(); }],
  ];
  for (const [name, mutate] of cases) rejectionOf(mutate, name);
});

test('W509-O1: summary counters stay tied to the sum of per-dimension counts, even under collusion', () => {
  const report = fixture.report;
  assertClassificationReconciliation(report, 'baseline');

  // Hide the blocker from summary + buckets but leave the dimensions honest.
  const hidden = clone(fixture);
  hidden.report.summary.blockerCount = 0;
  hidden.report.summary.warningCount = 4;
  hidden.report.unhealthyReasons = [];
  hidden.report.warningReasons.push(clone(hidden.report.warningReasons[0]));
  rejection(hidden, 'W509-O1 collusion with dimension counters left honest');

  // Also rewrite the checks dimension counters to match the forged summary;
  // the dimension's own blocker reason must still make it unhealthy.
  const fullCollusion = clone(hidden);
  fullCollusion.report.dimensions.checks.blockerCount = 0;
  fullCollusion.report.dimensions.checks.warningCount = 1;
  rejection(fullCollusion, 'W509-O1 collusion with dimension counters rewritten');
});

// ---------------------------------------------------------------------------
// W509-O2 — freshness counters, evidence arrays and state.
// ---------------------------------------------------------------------------
test('W509-O2 original probes: count=1 with an empty evidence array (summary mirrors) and fresh 99 are refused', () => {
  for (const [countField, arrayField, summaryField] of FRESHNESS_FIELDS) {
    const forged = clone(fixture);
    forged.report.freshness[countField] = 1;
    forged.report.summary[summaryField] = 1;
    assert.equal(forged.report.freshness[arrayField].length, 0);
    rejection(forged, `W509-O2 ${countField}=1 with empty ${arrayField}`);
  }
  const fresh = clone(fixture);
  fresh.report.freshness.freshEvidenceCount = 99;
  rejection(fresh, 'W509-O2 freshEvidenceCount=99');
});

test('W509-O2: adding an evidence row without the count, or clearing an array with the count intact, is refused', () => {
  for (const [countField, arrayField, summaryField] of FRESHNESS_FIELDS) {
    const added = clone(fixture);
    added.report.freshness[arrayField].push({ category: 'checks', id: 'forged-evidence' });
    rejection(added, `W509-O2 ${arrayField} row added while ${countField} stays 0`);

    const cleared = clone(fixture);
    cleared.report.freshness[countField] = 1;
    cleared.report.summary[summaryField] = 1;
    cleared.report.freshness[arrayField] = [];
    rejection(cleared, `W509-O2 ${countField}=1 with ${arrayField} cleared`);
  }
});

test('W509-O2: real evaluator stale/undated/future reports keep non-empty evidence arrays and are accepted', () => {
  const variants = [
    ['stale', (input) => { input.coverage.observedAt = OLD; }, 'stale', 'staleCount', 'staleEvidence', 'staleEvidenceCount'],
    ['undated', (input) => { input.coverage = { percent: 82 }; }, 'unknown', 'undatedCount', 'undatedEvidence', 'undatedEvidenceCount'],
    ['future', (input) => { input.coverage.observedAt = FUTURE; }, 'stale', 'futureCount', 'futureEvidence', 'futureEvidenceCount'],
  ];
  for (const [name, mutateInput, state, countField, arrayField, summaryField] of variants) {
    const { report, envelope } = coherentEnvelope(mutateInput);
    assert.equal(report.freshness.state, state, `${name}: evaluator state`);
    assert.ok(report.freshness[arrayField].length > 0, `${name}: evaluator produced a non-empty ${arrayField}`);
    assert.equal(ph.v7PhCheckedPayload(envelope, 'p1').error, undefined, `${name}: coherent evaluator report accepted`);
    assertFreshnessReconciliation(report, name);

    const zeroed = clone(envelope);
    zeroed.report.freshness[countField] = 0;
    zeroed.report.summary[summaryField] = 0;
    rejection(zeroed, `${name}: count zeroed while ${arrayField} still lists evidence`);

    const duplicated = clone(envelope);
    duplicated.report.freshness[arrayField].push(clone(duplicated.report.freshness[arrayField][0]));
    rejection(duplicated, `${name}: ${arrayField} duplicated while ${countField} is unchanged`);

    const emptied = clone(envelope);
    emptied.report.freshness[arrayField] = [];
    rejection(emptied, `${name}: ${arrayField} emptied while ${countField} is unchanged`);
  }
});

test('W509-O2: freshness.state must agree with the reconciled counters', () => {
  const freshBase = clone(fixture);
  const toStale = clone(freshBase);
  toStale.report.freshness.state = 'stale';
  rejection(toStale, 'stale state with no stale/future evidence');

  const toUnknown = clone(freshBase);
  toUnknown.report.freshness.state = 'unknown';
  rejection(toUnknown, 'unknown state with fresh evidence and no undated evidence');

  const undated = coherentEnvelope((input) => { input.coverage = { percent: 82 }; });
  assertFreshnessReconciliation(undated.report, 'undated evaluator');
  const undatedToFresh = clone(undated.envelope);
  undatedToFresh.report.freshness.state = 'fresh';
  rejection(undatedToFresh, 'fresh state while undated evidence exists');

  const stale = coherentEnvelope((input) => { input.coverage.observedAt = OLD; });
  const staleToUnknown = clone(stale.envelope);
  staleToUnknown.report.freshness.state = 'unknown';
  rejection(staleToUnknown, 'unknown state while stale evidence exists');

  const future = coherentEnvelope((input) => { input.coverage.observedAt = FUTURE; });
  const futureToFresh = clone(future.envelope);
  futureToFresh.report.freshness.state = 'fresh';
  rejection(futureToFresh, 'fresh state while future evidence exists');

  const zeroFresh = clone(freshBase);
  zeroFresh.report.freshness.freshEvidenceCount = 0;
  rejection(zeroFresh, 'fresh state with freshEvidenceCount 0');
});

test('W509-O2: freshEvidenceCount is derived from the fresh observations shown in the report details', () => {
  for (const value of [0, 1, 3, 99]) {
    const forged = clone(fixture);
    forged.report.freshness.freshEvidenceCount = value;
    rejection(forged, `freshEvidenceCount ${value} differs from the 2 fresh checks`);
  }

  const unknownStateZeroFresh = clone(fixture);
  unknownStateZeroFresh.report.freshness.freshEvidenceCount = 0;
  unknownStateZeroFresh.report.freshness.state = 'unknown';
  rejection(unknownStateZeroFresh, 'unknown state + fresh 0 cannot hide the 2 fresh checks');

  const relabelledCheck = clone(fixture);
  relabelledCheck.report.dimensions.checks.checks[0].freshness = 'stale';
  rejection(relabelledCheck, 'a check relabelled stale while the freshness counters still say fresh 2');

  const relabelledUndated = clone(fixture);
  relabelledUndated.report.dimensions.checks.checks[0].freshness = 'undated';
  rejection(relabelledUndated, 'a check relabelled undated while the freshness counters stay unchanged');

  const missingFreshness = clone(fixture);
  delete missingFreshness.report.dimensions.checks.checks[0].freshness;
  rejection(missingFreshness, 'a check with no freshness state cannot be counted');

  const nonsenseFreshness = clone(fixture);
  nonsenseFreshness.report.dimensions.checks.checks[0].freshness = 'great';
  rejection(nonsenseFreshness, 'a check with an unknown freshness state is refused');

  const healthy = coherentEnvelope();
  assert.equal(healthy.report.freshness.freshEvidenceCount, 5, 'healthy evaluator: ci+check+dependency+coverage+security');
  const superseded = clone(healthy.envelope);
  superseded.report.dimensions.ci.runs[0].current = false;
  rejection(superseded, 'only a current CI run counts as a fresh observation');
});

// ---------------------------------------------------------------------------
// Over-rejection guards: coherent evaluator reports and equal JSON survive.
// ---------------------------------------------------------------------------
test('coherent real-evaluator healthy/unknown/degraded/no-evidence reports remain accepted and reconcile', () => {
  const variants = [
    ['healthy', coherentEnvelope(), 'healthy'],
    ['unknown', coherentEnvelope((input) => { delete input.coverage; }), 'unknown'],
    ['degraded', coherentEnvelope((input) => { input.coverage.percent = 40; }), 'degraded'],
    ['no evidence', coherentEnvelope((input) => {
      for (const key of ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'coverage', 'security']) delete input[key];
    }), 'unknown'],
  ];
  for (const [name, { report, envelope }, status] of variants) {
    assert.equal(report.status, status, `${name}: evaluator status`);
    assert.equal(ph.v7PhCheckedPayload(envelope, 'p1').error, undefined, `${name}: accepted`);
    assertClassificationReconciliation(report, name);
    assertFreshnessReconciliation(report, name);
  }
});

test('bucket equality is structural: equal JSON with a different object key order is not rejected', () => {
  const reordered = clone(fixture);
  const warning = reordered.report.warningReasons[0];
  const reversed = {};
  for (const key of Object.keys(warning).reverse()) reversed[key] = warning[key];
  reordered.report.warningReasons[0] = reversed;
  assert.equal(ph.v7PhCheckedPayload(reordered, 'p1').error, undefined,
    'object key order alone is not a bucket mismatch');
});

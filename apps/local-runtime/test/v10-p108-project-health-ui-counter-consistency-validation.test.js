// SW-524 / P1-08 / H05 / R05 — INDEPENDENT validation of the SW-515 Project
// Health UI counter-consistency fix (W509-O1, W509-O2).
//
// No product source is edited by this file. It only:
//   - loads the REAL apps/local-runtime/src/v3-client.js Project Health block
//     into a Node VM (and the unfixed 139107d5 parent block via `git show`);
//   - recomputes the expected summary classification counts, the eight
//     dimension sums, the filtered classification buckets and the freshness
//     tallies itself, from the report's own `reasons` and detail observations,
//     instead of reusing SW-515's helpers;
//   - derives dishonest payloads from that independent contract (summary,
//     dimension, bucket, order, array, state and item-observation mutations);
//   - checks coherent real evaluator reports (healthy/degraded/unknown/stale/
//     undated/future/mixed/no-evidence and a superseded CI run) are accepted;
//   - records the two residual Low defense-in-depth gaps found while probing
//     (W524-O1 coverage/security freshness may be nulled; W524-O2 freshness
//     evidence entry shapes are unchecked) and the documented digest limit.
//
// Default run (VM/static, no browser/network/credentials):
//   node --test apps/local-runtime/test/v10-p108-project-health-ui-counter-consistency-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { evaluateProjectHealth, digestProjectHealth } from '../../../packages/shall-product/src/projectHealth.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const W478_SOURCE = readFileSync(new URL('./v10-p108-project-health-ui.test.js', import.meta.url), 'utf8');
const ROUTE_SOURCE = readFileSync(new URL('../src/projectHealthRoute.js', import.meta.url), 'utf8');

const FIX_COMMIT = 'bd70f7da62524a0aa84464d2e634592632faf067';
const PRE_FIX_COMMIT = '139107d5c5914a062ddc7c894fad35c39a73b165';

const DIMENSION_KEYS = ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security'];
const CLASSES = ['blocker', 'unknown', 'warning'];
const BUCKET_BY_CLASS = { blocker: 'unhealthyReasons', unknown: 'unknownReasons', warning: 'warningReasons' };
const COUNT_BY_CLASS = { blocker: 'blockerCount', unknown: 'unknownCount', warning: 'warningCount' };
const TALLY_TO_COUNT = { fresh: 'freshEvidenceCount', stale: 'staleCount', undated: 'undatedCount', future: 'futureCount' };
const EVIDENCE_PAIRS = [
  ['staleCount', 'staleEvidence', 'staleEvidenceCount'],
  ['undatedCount', 'undatedEvidence', 'undatedEvidenceCount'],
  ['futureCount', 'futureEvidence', 'futureEvidenceCount'],
];

const clone = (value) => JSON.parse(JSON.stringify(value));

// ---------------------------------------------------------------------------
// Load the real Project Health block from a v3-client.js source string.
// The VM scope only provides the small helpers the block calls (v7IsRecord,
// v7ShapeError, esc and the three formatting/section stubs v7PhViewHtml uses).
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
  assert.ok(start > 0 && end > start, 'w478 PH_FIXTURE is bounded');
  return JSON.parse(W478_SOURCE.slice(start, end + 2));
}

const ph = loadChecker(SOURCE);
const fixture = w478Fixture();

function rejection(value, label) {
  const checked = ph.v7PhCheckedPayload(value, 'p1');
  assert.ok(checked.error, `${label}: expected a rejection`);
  assert.equal(checked.error.kind, 'invalid', `${label}: kind`);
  assert.equal(checked.error.code, 'ui/unexpected-shape', `${label}: code`);
  assert.equal(checked.error.status, 200, `${label}: status is the tampered 200`);
  assert.match(checked.error.message, /unexpected payload/, `${label}: message`);
  return checked.error;
}

function accepted(value, label) {
  const checked = ph.v7PhCheckedPayload(value, 'p1');
  assert.equal(checked.error, undefined, `${label}: expected acceptance${checked.error ? ` (${checked.error.message})` : ''}`);
}

function rejectionOf(mutate, label) {
  const payload = clone(fixture);
  mutate(payload);
  return rejection(payload, label);
}

// ---------------------------------------------------------------------------
// Independent reconciliation rules, derived from the evaluator contract and
// NOT from the checker implementation:
//   classification count = report.reasons filtered by classification, in order;
//   dimension sum = the same count added up over the eight dimensions;
//   freshness counts = evidence array lengths AND the observation tally
//                     (current CI runs, checks, dependencies, coverage/security
//                     non-null freshness); state follows finalizeFreshness.
// ---------------------------------------------------------------------------
function countedReasons(report) {
  const counts = { blocker: 0, unknown: 0, warning: 0 };
  for (const reason of report.reasons) counts[reason.classification] += 1;
  return counts;
}

function dimensionCountSums(report) {
  const sums = { blocker: 0, unknown: 0, warning: 0 };
  for (const key of DIMENSION_KEYS) {
    for (const classification of CLASSES) {
      sums[classification] += report.dimensions[key][COUNT_BY_CLASS[classification]];
    }
  }
  return sums;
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

function expectedStateFromCounts(freshness) {
  if (freshness.staleCount > 0 || freshness.futureCount > 0) return 'stale';
  if (freshness.undatedCount > 0 || freshness.freshEvidenceCount === 0) return 'unknown';
  return 'fresh';
}

function assertReconciled(report, label) {
  const counts = countedReasons(report);
  assert.equal(report.summary.reasonCount, report.reasons.length, `${label}: summary.reasonCount`);
  for (const classification of CLASSES) {
    assert.deepEqual(
      report[BUCKET_BY_CLASS[classification]],
      report.reasons.filter((reason) => reason.classification === classification),
      `${label}: ${BUCKET_BY_CLASS[classification]} is exactly the filtered reasons, in order`,
    );
    assert.equal(
      report.summary[COUNT_BY_CLASS[classification]],
      counts[classification],
      `${label}: summary.${COUNT_BY_CLASS[classification]} equals the reason classification count`,
    );
    assert.equal(
      report.summary[COUNT_BY_CLASS[classification]],
      dimensionCountSums(report)[classification],
      `${label}: summary.${COUNT_BY_CLASS[classification]} equals the eight-dimension sum`,
    );
  }
  assert.deepEqual(dimensionCountSums(report), counts, `${label}: dimension sums equal reason classification counts`);
  const freshness = report.freshness;
  for (const [countKey, arrayKey] of EVIDENCE_PAIRS) {
    assert.equal(freshness[countKey], freshness[arrayKey].length, `${label}: ${countKey} equals ${arrayKey}.length`);
  }
  const tally = observedFreshness(report);
  for (const state of ['fresh', 'stale', 'undated', 'future']) {
    assert.equal(freshness[TALLY_TO_COUNT[state]], tally[state], `${label}: ${TALLY_TO_COUNT[state]} equals the ${state} observation tally`);
  }
  assert.equal(freshness.state, expectedStateFromCounts(freshness), `${label}: freshness.state follows finalizeFreshness`);
  assert.equal(report.summary.staleEvidenceCount, freshness.staleCount, `${label}: summary stale mirror`);
  assert.equal(report.summary.undatedEvidenceCount, freshness.undatedCount, `${label}: summary undated mirror`);
  assert.equal(report.summary.futureEvidenceCount, freshness.futureCount, `${label}: summary future mirror`);
}

// ---------------------------------------------------------------------------
// Real evaluator fixtures. The inputs are synthetic; the reports come from the
// shipped evaluateProjectHealth evaluator on an injected clock.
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

function realEnvelope(mutateInput) {
  const input = healthyInput();
  if (mutateInput) mutateInput(input);
  const report = evaluateProjectHealth(input, { now: NOW });
  return { report, envelope: envelopeFor(report) };
}

const SCENARIOS = (() => {
  const definitions = [
    ['healthy', undefined],
    ['degraded', (input) => { input.coverage.percent = 40; }],
    ['coverage-missing', (input) => { delete input.coverage; }],
    ['no-evidence', (input) => {
      for (const key of ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'coverage', 'security']) delete input[key];
    }],
    ['stale', (input) => { input.coverage.observedAt = OLD; }],
    ['undated', (input) => { input.coverage = { percent: 82 }; }],
    ['future', (input) => { input.coverage.observedAt = FUTURE; }],
    ['mixed-stale-undated', (input) => {
      input.coverage = { percent: 82 };
      input.security = { posture: 'passing', criticalFindings: 0, highFindings: 0, observedAt: OLD };
    }],
    ['two-ci-runs', (input) => {
      input.ci.runs.push({
        id: 'ci-build-2', workflow: 'build', mandatory: true, status: 'success',
        completedAt: RECENT, url: 'https://ci.example.test/runs/2', owner: 'Avery Owner',
      });
    }],
  ];
  return definitions.map(([name, mutate]) => [name, realEnvelope(mutate)]);
})();

function scenario(name) {
  const found = SCENARIOS.find(([candidate]) => candidate === name);
  assert.ok(found, `scenario ${name} exists`);
  return found[1];
}

// ---------------------------------------------------------------------------
// Positive controls: the valid real-shape report and coherent evaluator output.
// ---------------------------------------------------------------------------
test('positive control: the real-shape w478 report is accepted and independently reconciles reasons, buckets, dimension sums and freshness', () => {
  const report = fixture.report;
  accepted(fixture, 'w478 fixture');
  assert.deepEqual(countedReasons(report), { blocker: 1, unknown: 4, warning: 3 });
  assert.equal(report.summary.reasonCount, 8);
  assert.deepEqual(dimensionCountSums(report), { blocker: 1, unknown: 4, warning: 3 });
  assert.deepEqual(observedFreshness(report), { fresh: 2, stale: 0, undated: 0, future: 0 });
  assert.equal(report.freshness.state, 'fresh');
  assert.equal(report.freshness.freshEvidenceCount, 2, 'the two fresh checks are the only fresh observations');
  assertReconciled(report, 'w478 fixture');
  const html = ph.v7PhViewHtml(fixture);
  assert.match(html, /blockers 1 · unknown 4 · warnings 3/, 'KPI counters are the real ones');
  assert.equal((html.match(/data-v7ph-classification="blocker"/g) || []).length, 1, 'one blocker reason article');
  assert.match(html, /fresh 2/);
});

test('coherent real-evaluator reports across freshness states and evidence gaps are accepted and reconcile', (t) => {
  const expected = {
    healthy: { status: 'healthy', state: 'fresh', tally: { fresh: 5, stale: 0, undated: 0, future: 0 } },
    degraded: { status: 'degraded', state: 'fresh', tally: { fresh: 5, stale: 0, undated: 0, future: 0 } },
    'coverage-missing': { status: 'unknown', state: 'fresh', tally: { fresh: 4, stale: 0, undated: 0, future: 0 } },
    'no-evidence': { status: 'unknown', state: 'unknown', tally: { fresh: 0, stale: 0, undated: 0, future: 0 } },
    stale: { status: 'degraded', state: 'stale', tally: { fresh: 4, stale: 1, undated: 0, future: 0 } },
    undated: { status: 'unknown', state: 'unknown', tally: { fresh: 4, stale: 0, undated: 1, future: 0 } },
    future: { status: 'unknown', state: 'stale', tally: { fresh: 4, stale: 0, undated: 0, future: 1 } },
    'mixed-stale-undated': { status: 'unhealthy', state: 'stale', tally: { fresh: 3, stale: 1, undated: 1, future: 0 } },
    'two-ci-runs': { status: 'healthy', state: 'fresh', tally: { fresh: 5, stale: 0, undated: 0, future: 0 } },
  };
  for (const [name, { report, envelope }] of SCENARIOS) {
    const want = expected[name];
    assert.ok(want, `${name}: expected values recorded`);
    accepted(envelope, `${name}: coherent real evaluator report`);
    assert.equal(report.status, want.status, `${name}: evaluator status`);
    assert.equal(report.freshness.state, want.state, `${name}: evaluator freshness state`);
    assert.deepEqual(observedFreshness(report), want.tally, `${name}: freshness tally`);
    assertReconciled(report, name);
  }
  t.diagnostic(`coherent evaluator reports accepted and reconciled: ${SCENARIOS.length}`);
  // two fresh CI runs in one workflow: both are fresh observations, only the
  // current one is registered (finalizeFreshness); one run is current.
  const two = scenario('two-ci-runs').report;
  assert.equal(two.dimensions.ci.runs.length, 2);
  assert.ok(two.dimensions.ci.runs.every((run) => run.freshness === 'fresh'));
  assert.equal(two.dimensions.ci.runs.filter((run) => run.current === true).length, 1);
  assert.equal(two.freshness.freshEvidenceCount, 5, 'only the current CI run is tallied');
});

// ---------------------------------------------------------------------------
// W509-O1 — summary classification counters and dimension sums.
// ---------------------------------------------------------------------------
test('W509-O1: summary classification counters must equal the reason classification counts and the eight-dimension sums', () => {
  const report = fixture.report;
  const counts = countedReasons(report);
  const cases = [];
  for (const classification of CLASSES) {
    const countKey = COUNT_BY_CLASS[classification];
    const actual = counts[classification];
    assert.equal(report.summary[countKey], actual);
    cases.push([`summary.${countKey} = ${actual - 1}`, (p) => { p.report.summary[countKey] = actual - 1; }]);
    cases.push([`summary.${countKey} = ${actual + 1}`, (p) => { p.report.summary[countKey] = actual + 1; }]);
    cases.push([`summary.${countKey} = 99`, (p) => { p.report.summary[countKey] = 99; }]);
  }
  cases.push(['summary.reasonCount = 7', (p) => { p.report.summary.reasonCount = 7; }]);
  cases.push(['summary.reasonCount = 9', (p) => { p.report.summary.reasonCount = 9; }]);
  cases.push(['summary.reasonCount = 0', (p) => { p.report.summary.reasonCount = 0; }]);
  for (const [name, mutate] of cases) rejectionOf(mutate, name);
});

test('W509-O1: classification buckets are exactly report.reasons filtered by classification (same entries, same order, same shape)', () => {
  const report = fixture.report;
  for (const classification of CLASSES) {
    const bucket = report[BUCKET_BY_CLASS[classification]];
    const filtered = report.reasons.filter((reason) => reason.classification === classification);
    assert.equal(bucket.length, filtered.length, `${classification}: bucket length`);
    assert.deepEqual(bucket, filtered, `${classification}: bucket deep-equals the filtered reasons`);
  }
  // Object key order is not part of the value: the same JSON with reversed key
  // order must still be accepted (structural equality, not text equality).
  const reordered = clone(fixture);
  const warning = reordered.report.warningReasons[0];
  const reversed = {};
  for (const key of Object.keys(warning).reverse()) reversed[key] = warning[key];
  reordered.report.warningReasons[0] = reversed;
  accepted(reordered, 'bucket entry with a different object key order');
});

function bucketMutationCases() {
  const cases = [];
  for (const classification of CLASSES) {
    const bucketKey = BUCKET_BY_CLASS[classification];
    cases.push([`${bucketKey}: drop the last entry (missing)`, (p) => { p.report[bucketKey].pop(); }]);
    cases.push([`${bucketKey}: append a duplicate entry (duplicate)`, (p) => {
      const bucket = p.report[bucketKey];
      bucket.push(clone(bucket[0]));
    }]);
    cases.push([`${bucketKey}: add an extra key to an entry`, (p) => { p.report[bucketKey][0].forgedField = true; }]);
    cases.push([`${bucketKey}: delete an existing key from an entry`, (p) => { delete p.report[bucketKey][0].owner; }]);
    cases.push([`${bucketKey}: classification field changed`, (p) => {
      p.report[bucketKey][0].classification = classification === 'warning' ? 'blocker' : 'warning';
    }]);
    cases.push([`${bucketKey}: code rewritten`, (p) => { p.report[bucketKey][0].code = 'forged_code_524'; }]);
    cases.push([`${bucketKey}: category rewritten`, (p) => {
      p.report[bucketKey][0].category = p.report[bucketKey][0].category === 'ci' ? 'checks' : 'ci';
    }]);
    cases.push([`${bucketKey}: severity rewritten`, (p) => { p.report[bucketKey][0].severity = 'critical'; }]);
    cases.push([`${bucketKey}: message rewritten`, (p) => { p.report[bucketKey][0].message = 'rewritten by SW-524'; }]);
    cases.push([`${bucketKey}: evidenceIds rewritten`, (p) => { p.report[bucketKey][0].evidenceIds = ['forged-evidence-524']; }]);
    cases.push([`${bucketKey}: owner rewritten`, (p) => {
      p.report[bucketKey][0].owner = p.report[bucketKey][0].owner === null ? { id: 'forged-owner' } : null;
    }]);
    cases.push([`${bucketKey}: one entry replaced by a duplicate sibling`, (p) => {
      const bucket = p.report[bucketKey];
      if (bucket.length > 1) bucket[bucket.length - 1] = clone(bucket[0]);
      else bucket[0].message = 'rewritten by SW-524';
    }]);
    cases.push([`${bucketKey}: entries reordered`, (p) => {
      const bucket = p.report[bucketKey];
      if (bucket.length > 1) bucket.reverse();
      else bucket.push(clone(bucket[0]));
    }]);
  }
  return cases;
}

test('W509-O1: duplicate/missing/reordered/rewritten/extra-key bucket entries are all refused', () => {
  const cases = bucketMutationCases();
  for (const [name, mutate] of cases) rejectionOf(mutate, name);
  // The baseline and the reordered-object-key control stay accepted.
  accepted(fixture, 'unchanged baseline');
});

test('W509-O1: rewriting or reordering report.reasons without the bucket is refused (the bucket must be the filtered reasons)', () => {
  const rewrite = clone(fixture);
  rewrite.report.reasons[0].message = 'rewritten reason, bucket unchanged';
  rejection(rewrite, 'reason message rewritten');

  const reclassify = clone(fixture);
  reclassify.report.reasons[0].classification = 'warning';
  rejection(reclassify, 'reason classification rewritten, buckets unchanged');

  const swap = clone(fixture);
  const reasons = swap.report.reasons;
  [reasons[1], reasons[2]] = [reasons[2], reasons[1]];
  rejection(swap, 'two same-classification reasons swapped in reasons, buckets unchanged');
});

test('W509-O1: colluding summary+buckets (and dimension counts) cannot hide a blocker from reasons or the dimension sum', () => {
  const hidden = clone(fixture);
  hidden.report.summary.blockerCount = 0;
  hidden.report.summary.warningCount = 4;
  hidden.report.unhealthyReasons = [];
  hidden.report.warningReasons.push(clone(hidden.report.warningReasons[0]));
  assert.equal(hidden.report.reasons.length, 8, 'reasons are untouched (still 1 blocker)');
  assert.equal(hidden.report.summary.reasonCount, 8);
  assert.equal(hidden.report.dimensions.checks.blockerCount, 1, 'the checks dimension still reports the blocker');
  assert.deepEqual(dimensionCountSums(hidden.report), { blocker: 1, unknown: 4, warning: 3 },
    'the dimension sum still shows the blocker the summary/buckets tried to hide');
  rejection(hidden, 'W509-O1 forged summary+buckets pair');

  const fullCollusion = clone(hidden);
  fullCollusion.report.dimensions.checks.blockerCount = 0;
  fullCollusion.report.dimensions.checks.warningCount = 1;
  rejection(fullCollusion, 'W509-O1 collusion with the checks dimension counters rewritten');

  const summaryAndDimensionOnly = clone(fixture);
  summaryAndDimensionOnly.report.summary.blockerCount = 0;
  summaryAndDimensionOnly.report.summary.warningCount = 4;
  summaryAndDimensionOnly.report.dimensions.checks.blockerCount = 0;
  summaryAndDimensionOnly.report.dimensions.checks.warningCount = 1;
  rejection(summaryAndDimensionOnly, 'W509-O1 summary+dimension counts rewritten, reasons/buckets untouched');

  accepted(fixture, 'the coherent baseline is still accepted');
});

test('W509-O1: every dimension classification count must equal its own filtered reasons; the eight-dimension sum must equal the summary', () => {
  const report = fixture.report;
  assert.deepEqual(dimensionCountSums(report), countedReasons(report));
  assert.deepEqual(dimensionCountSums(report), {
    blocker: report.summary.blockerCount,
    unknown: report.summary.unknownCount,
    warning: report.summary.warningCount,
  });
  const cases = [];
  for (const key of DIMENSION_KEYS) {
    for (const classification of CLASSES) {
      const countKey = COUNT_BY_CLASS[classification];
      const actual = report.dimensions[key][countKey];
      cases.push([`dimensions.${key}.${countKey} + 1`, (p) => { p.report.dimensions[key][countKey] += 1; }]);
      cases.push([`dimensions.${key}.${countKey} = 99`, (p) => { p.report.dimensions[key][countKey] = 99; }]);
      if (actual > 0) {
        cases.push([`dimensions.${key}.${countKey} - 1`, (p) => { p.report.dimensions[key][countKey] -= 1; }]);
      }
    }
  }
  for (const [name, mutate] of cases) rejectionOf(mutate, name);
  // Transfer one count between two dimensions: the dimension sum is unchanged
  // and the summary still matches it, but each dimension now disagrees with its
  // own filtered reasons.
  const transfer = clone(fixture);
  transfer.report.dimensions.risks.warningCount -= 1;
  transfer.report.dimensions.checks.warningCount += 1;
  assert.deepEqual(dimensionCountSums(transfer.report), countedReasons(transfer.report),
    'the transfer keeps the dimension sum equal to the summary and reason count');
  rejection(transfer, 'warning count transferred between dimensions with the total unchanged');
});

// ---------------------------------------------------------------------------
// W509-O2 — freshness counters, evidence arrays, item observations and state.
// ---------------------------------------------------------------------------
test('W509-O2: stale/undated/future counts must match both the evidence-array lengths and the item observations (both directions)', () => {
  const scenarios = [
    ['w478 fixture', fixture],
    ['healthy', scenario('healthy').envelope],
    ['stale', scenario('stale').envelope],
    ['undated', scenario('undated').envelope],
    ['future', scenario('future').envelope],
  ];
  for (const [name, envelope] of scenarios) {
    const freshness = envelope.report.freshness;
    for (const [countKey, arrayKey, summaryKey] of EVIDENCE_PAIRS) {
      const value = freshness[countKey];
      for (const forged of [value + 1, value - 1, 99]) {
        const payload = clone(envelope);
        payload.report.freshness[countKey] = forged;
        rejection(payload, `${name}: freshness.${countKey}=${forged} (array length ${freshness[arrayKey].length})`);
      }
      const summary = clone(envelope);
      summary.report.summary[summaryKey] += 1;
      rejection(summary, `${name}: summary.${summaryKey} + 1`);

      const pushed = clone(envelope);
      const rows = pushed.report.freshness[arrayKey];
      rows.push(rows.length ? clone(rows[0]) : { category: 'coverage', id: 'forged-524' });
      rejection(pushed, `${name}: ${arrayKey} row added while ${countKey} is unchanged`);

      if (freshness[arrayKey].length > 0) {
        const cleared = clone(envelope);
        cleared.report.freshness[arrayKey] = [];
        rejection(cleared, `${name}: ${arrayKey} cleared while ${countKey} is ${value}`);

        // Length and count agree after this mutation, but the item tally does not.
        const doubled = clone(envelope);
        doubled.report.freshness[arrayKey].push(clone(doubled.report.freshness[arrayKey][0]));
        doubled.report.freshness[countKey] = value + 1;
        doubled.report.summary[summaryKey] += 1;
        rejection(doubled, `${name}: duplicated ${arrayKey} row with ${countKey}+1 (item tally unchanged)`);

        const dropped = clone(envelope);
        dropped.report.freshness[arrayKey].pop();
        dropped.report.freshness[countKey] = value - 1;
        dropped.report.summary[summaryKey] -= 1;
        rejection(dropped, `${name}: dropped ${arrayKey} row with ${countKey}-1 (item tally unchanged)`);
      }
    }
    for (const forged of [freshness.freshEvidenceCount + 1, freshness.freshEvidenceCount - 1, 99]) {
      const payload = clone(envelope);
      payload.report.freshness.freshEvidenceCount = forged;
      rejection(payload, `${name}: freshEvidenceCount=${forged}`);
    }
  }
});

test('W509-O2: freshEvidenceCount is the fresh item-observation tally, not a free-standing number', () => {
  assert.equal(fixture.report.freshness.freshEvidenceCount, 2);
  assert.deepEqual(observedFreshness(fixture.report), { fresh: 2, stale: 0, undated: 0, future: 0 });
  for (const value of [0, 1, 3, 99]) {
    rejectionOf((p) => { p.report.freshness.freshEvidenceCount = value; }, `fixture freshEvidenceCount=${value}`);
  }

  const healthy = scenario('healthy');
  assert.equal(healthy.report.freshness.freshEvidenceCount, 5);
  assert.deepEqual(observedFreshness(healthy.report), { fresh: 5, stale: 0, undated: 0, future: 0 });
  for (const value of [0, 1, 4, 6, 99]) {
    const payload = clone(healthy.envelope);
    payload.report.freshness.freshEvidenceCount = value;
    rejection(payload, `healthy freshEvidenceCount=${value}`);
  }

  {
    const hide = clone(fixture);
    hide.report.freshness.state = 'unknown';
    hide.report.freshness.freshEvidenceCount = 0;
    rejection(hide, 'unknown state + fresh 0 cannot hide the two fresh checks');
  }

  const relabels = [
    ['check relabelled stale', (p) => { p.report.dimensions.checks.checks[0].freshness = 'stale'; }],
    ['check relabelled undated', (p) => { p.report.dimensions.checks.checks[0].freshness = 'undated'; }],
    ['check relabelled future', (p) => { p.report.dimensions.checks.checks[0].freshness = 'future'; }],
    ['check freshness deleted', (p) => { delete p.report.dimensions.checks.checks[0].freshness; }],
    ['check freshness nonsense', (p) => { p.report.dimensions.checks.checks[0].freshness = 'great'; }],
  ];
  for (const [name, mutate] of relabels) rejectionOf(mutate, name);

  const currentOff = clone(healthy.envelope);
  currentOff.report.dimensions.ci.runs[0].current = false;
  rejection(currentOff, 'only a current CI run counts as a fresh observation');

  const two = scenario('two-ci-runs');
  accepted(two.envelope, 'two fresh CI runs in one workflow, exactly one current');
  assert.equal(two.report.freshness.freshEvidenceCount, 5);
  const bothCurrent = clone(two.envelope);
  bothCurrent.report.dimensions.ci.runs.forEach((run) => { run.current = true; });
  rejection(bothCurrent, 'two fresh CI runs both marked current while freshEvidenceCount stays 5');
});

test('W509-O2: freshness.state is fully determined by the reconciled counts for every evidence scenario', () => {
  const scenarios = [
    ['w478 fixture', fixture, fixture.report],
    ...SCENARIOS.map(([name, { envelope, report }]) => [name, envelope, report]),
  ];
  for (const [name, envelope, report] of scenarios) {
    const expected = expectedStateFromCounts(report.freshness);
    assert.equal(report.freshness.state, expected, `${name}: evaluator state equals the independent rule`);
    for (const candidate of ['fresh', 'stale', 'unknown']) {
      const payload = clone(envelope);
      payload.report.freshness.state = candidate;
      const checked = ph.v7PhCheckedPayload(payload, 'p1');
      if (candidate === expected) {
        assert.equal(checked.error, undefined, `${name}: the matching state ${candidate} is accepted`);
      } else {
        assert.ok(checked.error, `${name}: the non-matching state ${candidate} is refused`);
      }
    }
  }
});

// ---------------------------------------------------------------------------
// Pre-fix sensitivity — the SW-515 parent accepts these counter forgeries.
// ---------------------------------------------------------------------------
function preFixCounterCases() {
  const cases = [];
  cases.push(['W509-O1: summary+buckets hide the blocker behind a duplicated warning', (p) => {
    p.report.summary.blockerCount = 0;
    p.report.summary.warningCount = 4;
    p.report.unhealthyReasons = [];
    p.report.warningReasons.push(clone(p.report.warningReasons[0]));
  }]);
  cases.push(['W509-O1: summary+buckets hide an unknown (unknownCount 3, warningCount 4)', (p) => {
    p.report.summary.unknownCount = 3;
    p.report.summary.warningCount = 4;
    p.report.unknownReasons.pop();
    p.report.warningReasons.push(clone(p.report.warningReasons[0]));
  }]);
  cases.push(['W509-O1: a warning bucket entry is rewritten (message)', (p) => {
    p.report.warningReasons[0].message = 'rewritten by SW-524';
  }]);
  cases.push(['W509-O1: a warning bucket entry is rewritten (severity)', (p) => {
    p.report.warningReasons[0].severity = 'critical';
  }]);
  cases.push(['W509-O1: a warning bucket entry is rewritten (evidenceIds)', (p) => {
    p.report.warningReasons[0].evidenceIds = ['forged-evidence-524'];
  }]);
  cases.push(['W509-O1: warning bucket reordered', (p) => { p.report.warningReasons.reverse(); }]);
  cases.push(['W509-O1: warning duplicate replaces a sibling (same length)', (p) => {
    p.report.warningReasons[2] = clone(p.report.warningReasons[0]);
  }]);
  cases.push(['W509-O1: unknown duplicate replaces a sibling (same length)', (p) => {
    p.report.unknownReasons[3] = clone(p.report.unknownReasons[0]);
  }]);
  cases.push(['W509-O1: blocker bucket entry rewritten', (p) => {
    p.report.unhealthyReasons[0].message = 'rewritten by SW-524';
  }]);
  for (const [countKey, arrayKey, summaryKey] of EVIDENCE_PAIRS) {
    cases.push([`W509-O2: ${countKey}=1 with empty ${arrayKey}, summary mirrored`, (p) => {
      p.report.freshness[countKey] = 1;
      p.report.summary[summaryKey] = 1;
    }]);
  }
  cases.push(['W509-O2: freshEvidenceCount=99', (p) => { p.report.freshness.freshEvidenceCount = 99; }]);
  cases.push(['W509-O2: freshEvidenceCount=0 with state fresh', (p) => { p.report.freshness.freshEvidenceCount = 0; }]);
  cases.push(['W509-O2: state stale with no stale/future evidence', (p) => { p.report.freshness.state = 'stale'; }]);
  cases.push(['W509-O2: state unknown with fresh evidence and no undated evidence', (p) => {
    p.report.freshness.state = 'unknown';
  }]);
  cases.push(['W509-O2: staleEvidence row added while staleCount stays 0', (p) => {
    p.report.freshness.staleEvidence.push({ category: 'coverage', id: 'forged-524' });
  }]);
  cases.push(['W509-O2: staleCount=1 with staleEvidence cleared, summary mirrored', (p) => {
    p.report.freshness.staleCount = 1;
    p.report.summary.staleEvidenceCount = 1;
    p.report.freshness.staleEvidence = [];
    p.report.freshness.state = 'stale';
  }]);
  cases.push(['W509-O2: freshEvidenceCount=3 against the two fresh checks', (p) => {
    p.report.freshness.freshEvidenceCount = 3;
  }]);
  cases.push(['W509-O2/new: a fresh check relabelled stale without changing counters', (p) => {
    p.report.dimensions.checks.checks[0].freshness = 'stale';
  }]);
  cases.push(['W509-O2/new: a fresh check relabelled undated without changing counters', (p) => {
    p.report.dimensions.checks.checks[0].freshness = 'undated';
  }]);
  cases.push(['W509-O2/new: a fresh check freshness deleted', (p) => {
    delete p.report.dimensions.checks.checks[0].freshness;
  }]);
  cases.push(['W509-O2/new: an evidence array row added while count stays 0', (p) => {
    p.report.freshness.undatedEvidence.push({ category: 'checks', id: 'forged-524' });
  }]);
  return cases;
}

test('pre-fix sensitivity: the 139107d5 parent leaks every W509-O1/O2 counter forgery while the fixed source refuses all', (t) => {
  const parent = execFileSync('git', ['rev-parse', `${FIX_COMMIT}^`], { cwd: REPO_ROOT, encoding: 'utf8' }).trim();
  assert.equal(parent, PRE_FIX_COMMIT, 'the SW-515 fix parent is the recorded pre-fix commit');
  const oldSource = execFileSync('git', ['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/v3-client.js`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(oldSource.includes('function v7PhSameJson'), false, 'the pre-fix source has no structural bucket equality helper');
  const old = loadChecker(oldSource);
  accepted(clone(fixture), 'pre-fix baseline');
  assert.equal(old.v7PhCheckedPayload(clone(fixture), 'p1').error, undefined, 'pre-fix accepts the coherent baseline');

  const cases = preFixCounterCases();
  const oldLeaks = [];
  const fixedLeaks = [];
  for (const [name, mutate] of cases) {
    const oldPayload = clone(fixture);
    mutate(oldPayload);
    if (!old.v7PhCheckedPayload(oldPayload, 'p1').error) oldLeaks.push(name);
    const fixedPayload = clone(fixture);
    mutate(fixedPayload);
    if (!ph.v7PhCheckedPayload(fixedPayload, 'p1').error) fixedLeaks.push(name);
  }
  t.diagnostic(`pre-fix leaks ${oldLeaks.length}/${cases.length}; fixed leaks ${fixedLeaks.length}/${cases.length}`);
  assert.deepEqual(fixedLeaks, [], 'the fixed source refuses every counter forgery');
  assert.equal(oldLeaks.length, cases.length,
    `pre-fix parent accepts every counter forgery (leaked ${oldLeaks.length}/${cases.length})`);
});

// ---------------------------------------------------------------------------
// Residual limits — recorded, not fixed by this validation-only slice.
// ---------------------------------------------------------------------------
test('residual limit (documented): the browser checker does not recompute the report digest; the route does', () => {
  const block = extractBlock(SOURCE);
  assert.equal(/createHash|digestProjectHealth|subtle\.digest|sha256/i.test(block), false,
    'the Project Health client block has no digest recomputation');
  const healthy = realEnvelope();
  assert.equal(digestProjectHealth(healthy.report), healthy.report.digest, 'the evaluator digest is canonical');
  const forged = clone(healthy.envelope);
  forged.report.project.name = 'Renamed without re-digesting (SW-524 probe)';
  assert.notEqual(digestProjectHealth(forged.report), forged.report.digest, 'the rename makes the digest stale');
  accepted(forged, 'browser checker: coherent rewrite with a stale digest');
  assert.match(ROUTE_SOURCE, /function hasValidReportDigest\(report\)/);
  assert.match(ROUTE_SOURCE, /digestProjectHealth\(report\) === report\.digest/);
  assert.match(ROUTE_SOURCE, /if \(!hasValidReportDigest\(body\.report\)\)/,
    'the real route recomputes and compares the canonical digest before serving');
});

test('residual W524-O1 (Low, defense-in-depth): nulling dimensions.coverage.freshness drops a real stale observation from the tally/state', () => {
  const stale = scenario('stale');
  assert.equal(stale.report.freshness.state, 'stale');
  assert.equal(stale.report.freshness.staleCount, 1);
  assert.equal(stale.report.dimensions.coverage.stale, true);
  assert.ok(stale.report.reasons.some((reason) => reason.code === 'coverage_evidence_stale'));
  accepted(clone(stale.envelope), 'coherent stale evaluator report');

  const hidden = clone(stale.envelope);
  hidden.report.dimensions.coverage.freshness = null;
  hidden.report.freshness.staleEvidence = [];
  hidden.report.freshness.staleCount = 0;
  hidden.report.summary.staleEvidenceCount = 0;
  hidden.report.freshness.state = 'fresh';
  const checked = ph.v7PhCheckedPayload(hidden, 'p1');
  assert.equal(checked.error, undefined,
    'current checker accepts the nulled coverage freshness even though the stale observation is still in the details');
  assert.equal(hidden.report.dimensions.coverage.stale, true, 'the coverage detail still says stale');
  assert.equal(hidden.report.dimensions.coverage.observedAt, OLD, 'the stale observedAt is still shown');
  assert.ok(hidden.report.reasons.some((reason) => reason.code === 'coverage_evidence_stale'),
    'the stale-coverage reason is still reported');
  const html = ph.v7PhViewHtml(hidden);
  assert.match(html, /stale 0 · undated 0 · future 0 · fresh 4/);
  assert.match(html, /<strong>fresh<\/strong>/);

  // The same hole adds a phantom fresh coverage observation to the w478
  // fixture even though coverage is missing (percent null, freshness null).
  const phantom = clone(fixture);
  phantom.report.dimensions.coverage.freshness = 'fresh';
  phantom.report.freshness.freshEvidenceCount = 3;
  const phantomChecked = ph.v7PhCheckedPayload(phantom, 'p1');
  assert.equal(phantomChecked.error, undefined, 'current checker accepts a phantom fresh coverage observation');
  assert.equal(phantom.report.dimensions.coverage.percent, null);
  assert.ok(phantom.report.reasons.some((reason) => reason.code === 'coverage_missing'));
});

test('residual W524-O2 (Low, defense-in-depth): freshness evidence-array entry shapes are not validated once length/count/tally agree', () => {
  const stale = scenario('stale');
  const entries = [42, {}, { category: 'checks', id: 'forged-524', reason: 'forged' }, ['x']];
  for (const entry of entries) {
    const payload = clone(stale.envelope);
    payload.report.freshness.staleEvidence = [entry];
    assert.equal(payload.report.freshness.staleEvidence.length, payload.report.freshness.staleCount,
      'the tailored array length still equals staleCount');
    const checked = ph.v7PhCheckedPayload(payload, 'p1');
    assert.equal(checked.error, undefined,
      `current checker accepts the non-evidence entry ${JSON.stringify(entry)}`);
    const html = ph.v7PhViewHtml(payload);
    assert.match(html, /data-v7ph-freshness-issues="1"/, 'the accepted entry is painted in the freshness-issues list');
  }
  const painted = clone(stale.envelope);
  painted.report.freshness.staleEvidence = [42];
  assert.match(ph.v7PhViewHtml(painted), /<li>42<\/li>/, 'the primitive entry is rendered via String(entry)');
});

// SW-553 / P1-08 / H05 / R05 — independent validation of the SW-548 Project
// Health browser-checker fix (CI current tied to latest-per-workflow + CI
// counts, ci_evidence_missing iff runs empty, delivery undated/future tally).
//
// This file is independent of the SW-548 test (v10-p108-project-health-ui-
// ci-freshness.test.js), the SW-541 validation test and the SW-524 validation
// test: it imports no helper from them, has its own Project Health VM loader,
// its own synthetic evaluator inputs (injected now 2026-12-23T00:00:00.000Z),
// its own response envelope and its own independent derivation of the CI
// selection, CI counts and freshness tally from the report's own rows.
//
// The checker loaded into the VM is the REAL Project Health block of
// apps/local-runtime/src/v3-client.js (marker to `function v7StopKindMeta(`).
// The real evaluateProjectHealth evaluator produces every positive report.
// ac8a380f (the SW-548 pre-fix base) is loaded only as the pre-fix sensitivity
// baseline. VM/static only: no browser, network, credentials or owner data.
//
// Default run (from apps/local-runtime):
//   node --test test/v10-p108-project-health-ui-ci-freshness-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { evaluateProjectHealth } from '../../../packages/shall-product/src/projectHealth.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../../..');
const SOURCE = readFileSync(new URL('../src/v3-client.js', import.meta.url), 'utf8');
const W478_SOURCE = readFileSync(new URL('./v10-p108-project-health-ui.test.js', import.meta.url), 'utf8');
const PRE_FIX_COMMIT = 'ac8a380facc6abb35d3107c5b8014e73d0c4c331';
const SW548_FIX_COMMIT = '3181aa43d3f70b5185fe07a982a5e6f2b345442d';

const clone = (value) => JSON.parse(JSON.stringify(value));
const PH_BLOCK_MARKER = '// ---- V7.1 P1-08 Project Health (read-only, on demand)';

// ---------------------------------------------------------------------------
// VM loader — own minimal stubs for the block's non-checker helpers.
// ---------------------------------------------------------------------------
function extractBlock(source) {
  const start = source.indexOf(PH_BLOCK_MARKER);
  assert.ok(start >= 0, 'Project Health block marker exists');
  const end = source.indexOf('function v7StopKindMeta(', start);
  assert.ok(end > start, 'Project Health block is bounded');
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
    'globalThis.__ph = { v7PhCheckedPayload, v7PhViewHtml, v7PhFreshnessEvidenceOk };',
  ].join('\n');
  vm.runInContext(script, context, { filename: 'w553-project-health-block.js' });
  return context.__ph;
}

function loadPreFixChecker() {
  const oldSource = execFileSync('git', ['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/v3-client.js`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  return loadChecker(oldSource);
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
const old = loadPreFixChecker();
const fixture = w478Fixture();

function rejected(value, label) {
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
  assert.equal(checked.error, undefined,
    `${label}: expected acceptance${checked.error ? ` (${checked.error.message})` : ''}`);
  return checked.value;
}

function oldAccepts(payload) {
  return old.v7PhCheckedPayload(clone(payload), 'p1').error === undefined;
}

// ---------------------------------------------------------------------------
// Independent synthetic inputs for the REAL evaluator. All values invented.
// ---------------------------------------------------------------------------
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const RECENT = new Date(NOW - 2 * HOUR).toISOString();
const RECENT_DAY = new Date(NOW - 24 * HOUR).toISOString();
const OLD = new Date(NOW - 50 * HOUR).toISOString();
const FUTURE = new Date(NOW + 5 * HOUR).toISOString();

function ciRun(id, workflow, completedAt) {
  const run = { id, workflow, mandatory: true, status: 'success' };
  if (completedAt !== undefined) run.completedAt = completedAt;
  return run;
}

function baseInput() {
  return {
    project: { id: 'p1', name: 'Synthetic Independent Validation', repository: 'acme/w553-synthetic', defaultBranch: 'main' },
    owner: { id: 'owner-1', name: 'Avery Owner', role: 'owner' },
    ci: { runs: [ciRun('ci-build', 'build', RECENT)] },
    checks: [{ id: 'check-unit', name: 'unit tests', mandatory: true, status: 'passed', completedAt: RECENT }],
    risks: [],
    delivery: { deliveries: [{ id: 'delivery-1', version: '1.4.0', status: 'succeeded', deployedAt: RECENT_DAY }] },
    dependencies: [{ id: 'dep-json', name: 'json-lib', version: '2.0.0', latestVersion: '2.0.0', lastCheckedAt: RECENT }],
    coverage: { percent: 82, observedAt: RECENT },
    security: { posture: 'passing', criticalFindings: 0, highFindings: 0, observedAt: RECENT },
  };
}

function envelopeFor(report) {
  const sections = {};
  for (const key of ['project', 'ci', 'checks', 'risks', 'delivery', 'dependencies', 'ownership', 'coverage', 'security']) {
    sections[key] = { supplied: true, reason: null, sources: ['synthetic_w553_fixture'] };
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
    limitations: ['Synthetic Project Health fixture produced by the real evaluator; no route was called.'],
  };
}

function make(mutate) {
  const input = baseInput();
  if (mutate) mutate(input);
  const report = evaluateProjectHealth(input, { now: NOW });
  return { report, envelope: envelopeFor(report) };
}

// ---------------------------------------------------------------------------
// Independent reconciliation helpers — they read the evaluator's rows only and
// never trust the report's own freshness/CI counters.
// ---------------------------------------------------------------------------
function runMs(run) {
  return run.observedAt === null ? -Infinity : Date.parse(run.observedAt);
}

function assertCiSelection(report, label) {
  const runs = report.dimensions.ci.runs;
  const groups = new Map();
  for (const run of runs) {
    if (!groups.has(run.workflow)) groups.set(run.workflow, []);
    groups.get(run.workflow).push(run);
  }
  const derived = { runs: runs.length, workflows: groups.size, currentRuns: 0, superseded: 0, stale: 0, undated: 0, future: 0 };
  for (const [workflow, group] of groups) {
    const currents = group.filter((run) => run.current === true);
    assert.equal(currents.length, 1, `${label}: workflow ${workflow} must have exactly one current run`);
    let best = group[0];
    for (const run of group.slice(1)) {
      if (runMs(run) > runMs(best) || (runMs(run) === runMs(best) && run.id > best.id)) best = run;
    }
    assert.equal(runMs(currents[0]), runMs(best), `${label}: workflow ${workflow}: current is not the latest observedAt`);
    assert.equal(currents[0].id, best.id, `${label}: workflow ${workflow}: current is not the greatest-id tie-break`);
    derived.currentRuns += 1;
    if (currents[0].freshness === 'fresh') derived.fresh = (derived.fresh ?? 0) + 1;
    else if (currents[0].freshness === 'stale') derived.stale += 1;
    else if (currents[0].freshness === 'undated') derived.undated += 1;
    else if (currents[0].freshness === 'future') derived.future += 1;
    else assert.fail(`${label}: current run has unknown freshness ${currents[0].freshness}`);
  }
  derived.superseded = runs.length - derived.currentRuns;
  for (const key of ['runs', 'workflows', 'currentRuns', 'superseded', 'stale', 'undated', 'future']) {
    assert.equal(report.dimensions.ci.counts[key], derived[key], `${label}: ci.counts.${key} disagrees with the current-run selection`);
  }
  assert.equal(report.dimensions.ci.reasonCodes.includes('ci_evidence_missing'), runs.length === 0,
    `${label}: ci_evidence_missing must be present exactly when runs is empty`);
  return derived;
}

function deriveTally(report) {
  const tally = { fresh: 0, stale: 0, undated: 0, future: 0 };
  const bump = (freshness) => {
    assert.ok(Object.prototype.hasOwnProperty.call(tally, freshness), `unknown freshness ${freshness}`);
    tally[freshness] += 1;
  };
  for (const run of report.dimensions.ci.runs) if (run.current === true) bump(run.freshness);
  for (const check of report.dimensions.checks.checks) bump(check.freshness);
  for (const dependency of report.dimensions.dependencies.dependencies) bump(dependency.freshness);
  for (const key of ['coverage', 'security']) {
    const freshness = report.dimensions[key].freshness;
    if (freshness !== null && freshness !== undefined) bump(freshness);
  }
  for (const delivery of report.dimensions.delivery.deliveries) {
    if (delivery.observedAt === null) tally.undated += 1;
    else if (Date.parse(delivery.observedAt) > Date.parse(report.evaluatedAt)) tally.future += 1;
  }
  return tally;
}

function derivedState(tally) {
  if (tally.stale > 0 || tally.future > 0) return 'stale';
  if (tally.undated > 0 || tally.fresh === 0) return 'unknown';
  return 'fresh';
}

function assertFreshness(report, label) {
  const tally = deriveTally(report);
  assert.deepEqual(
    { fresh: report.freshness.freshEvidenceCount, stale: report.freshness.staleCount, undated: report.freshness.undatedCount, future: report.freshness.futureCount },
    tally,
    `${label}: freshness counters disagree with the rows`,
  );
  assert.equal(report.freshness.state, derivedState(tally), `${label}: freshness state disagrees with the tally`);
  assert.equal(report.freshness.staleEvidence.length, report.freshness.staleCount, `${label}: staleEvidence length`);
  assert.equal(report.freshness.undatedEvidence.length, report.freshness.undatedCount, `${label}: undatedEvidence length`);
  assert.equal(report.freshness.futureEvidence.length, report.freshness.futureCount, `${label}: futureEvidence length`);
  return tally;
}

function assertDeliveryFreshnessCounts(report, label) {
  let undated = 0; let future = 0;
  for (const delivery of report.dimensions.delivery.deliveries) {
    if (delivery.observedAt === null) undated += 1;
    else if (Date.parse(delivery.observedAt) > Date.parse(report.evaluatedAt)) future += 1;
  }
  assert.equal(report.dimensions.delivery.counts.undated, undated, `${label}: delivery.counts.undated must equal the undated rows`);
  assert.equal(report.dimensions.delivery.counts.future, future, `${label}: delivery.counts.future must equal the future rows`);
  return { undated, future };
}

// ---------------------------------------------------------------------------
// Real-evaluator CI scenarios (positives).
// ---------------------------------------------------------------------------
const CI_SCENARIOS = [
  {
    id: 'healthy', mutate() {},
    expect: { current: ['ci-build'], fresh: 5, stale: 0, undated: 0, future: 0, state: 'fresh', missing: false },
  },
  {
    id: 'stale-ci', mutate(input) { input.ci.runs[0].completedAt = OLD; },
    expect: { current: ['ci-build'], fresh: 4, stale: 1, undated: 0, future: 0, state: 'stale', missing: false },
  },
  {
    id: 'two-runs', mutate(input) {
      input.ci.runs = [ciRun('ci-build-old', 'build', OLD), ciRun('ci-build-new', 'build', RECENT)];
    },
    expect: { current: ['ci-build-new'], fresh: 5, stale: 0, undated: 0, future: 0, state: 'fresh', missing: false },
  },
  {
    id: 'multi-workflow', mutate(input) {
      input.ci.runs = [
        ciRun('ci-build-old', 'build', OLD), ciRun('ci-build-new', 'build', RECENT),
        ciRun('ci-tests-old', 'tests', OLD), ciRun('ci-tests-new', 'tests', RECENT),
        ciRun('ci-lint', 'lint', OLD),
      ];
    },
    expect: { current: ['ci-build-new', 'ci-lint', 'ci-tests-new'], fresh: 6, stale: 1, undated: 0, future: 0, state: 'stale', missing: false },
  },
  {
    id: 'tie-id', mutate(input) {
      input.ci.runs = [ciRun('ci-a', 'build', RECENT), ciRun('ci-z', 'build', RECENT)];
    },
    expect: { current: ['ci-z'], fresh: 5, stale: 0, undated: 0, future: 0, state: 'fresh', missing: false },
  },
  {
    id: 'tie-id-numeric-strings', mutate(input) {
      input.ci.runs = [ciRun('ci-10', 'build', RECENT), ciRun('ci-9', 'build', RECENT)];
    },
    expect: { current: ['ci-9'], fresh: 5, stale: 0, undated: 0, future: 0, state: 'fresh', missing: false },
  },
  {
    id: 'tie-duplicate', mutate(input) {
      input.ci.runs = [ciRun('ci-same', 'build', RECENT), ciRun('ci-same', 'build', RECENT)];
    },
    expect: { current: ['ci-same'], fresh: 5, stale: 0, undated: 0, future: 0, state: 'fresh', missing: false, currentRuns: 1 },
  },
  {
    id: 'null-only', mutate(input) {
      input.ci.runs = [ciRun('n1', 'build'), ciRun('n2', 'build')];
    },
    expect: { current: ['n2'], fresh: 4, stale: 0, undated: 1, future: 0, state: 'unknown', missing: false },
  },
  {
    id: 'null-vs-dated', mutate(input) {
      input.ci.runs = [ciRun('a', 'build', RECENT), ciRun('b', 'build')];
    },
    expect: { current: ['a'], fresh: 5, stale: 0, undated: 0, future: 0, state: 'fresh', missing: false },
  },
  {
    id: 'cross-workflow-same-id', mutate(input) {
      input.ci.runs = [ciRun('same', 'build', RECENT), ciRun('same', 'tests', RECENT)];
    },
    expect: { current: ['same', 'same'], fresh: 6, stale: 0, undated: 0, future: 0, state: 'fresh', missing: false, currentRuns: 2 },
  },
  {
    id: 'undated', mutate(input) { delete input.ci.runs[0].completedAt; },
    expect: { current: ['ci-build'], fresh: 4, stale: 0, undated: 1, future: 0, state: 'unknown', missing: false },
  },
  {
    id: 'future', mutate(input) { input.ci.runs[0].completedAt = FUTURE; },
    expect: { current: ['ci-build'], fresh: 4, stale: 0, undated: 0, future: 1, state: 'stale', missing: false },
  },
  {
    id: 'empty', mutate(input) { input.ci.runs = []; },
    expect: { current: [], fresh: 4, stale: 0, undated: 0, future: 0, state: 'fresh', missing: true },
  },
  {
    id: 'missing', mutate(input) { delete input.ci; },
    expect: { current: [], fresh: 4, stale: 0, undated: 0, future: 0, state: 'fresh', missing: true },
  },
];
for (const scenario of CI_SCENARIOS) {
  Object.assign(scenario, make(scenario.mutate));
}
const CI = Object.fromEntries(CI_SCENARIOS.map((scenario) => [scenario.id, scenario]));

// ---------------------------------------------------------------------------
// Real-evaluator delivery scenarios (positives).
// ---------------------------------------------------------------------------
const DELIVERY_SCENARIOS = [
  {
    id: 'undated', mutate(input) { delete input.delivery.deliveries[0].deployedAt; },
    expect: { fresh: 5, stale: 0, undated: 1, future: 0, state: 'unknown' }, view: 'delivery-1',
  },
  {
    id: 'future', mutate(input) { input.delivery.deliveries[0].deployedAt = FUTURE; },
    expect: { fresh: 5, stale: 0, undated: 0, future: 1, state: 'stale' }, view: 'delivery-1',
  },
  {
    id: 'mixed', mutate(input) {
      input.delivery.deliveries.push(
        { id: 'delivery-2', version: '1.4.1', status: 'succeeded' },
        { id: 'delivery-3', version: '1.4.2', status: 'succeeded', deployedAt: FUTURE },
      );
    },
    expect: { fresh: 5, stale: 0, undated: 1, future: 1, state: 'stale' }, view: 'delivery-2',
  },
  {
    id: 'old-dated', mutate(input) { input.delivery.deliveries[0].deployedAt = OLD; },
    expect: { fresh: 5, stale: 0, undated: 0, future: 0, state: 'fresh' },
  },
  {
    id: 'only-undated', mutate(input) {
      for (const key of ['ci', 'checks', 'risks', 'dependencies', 'coverage', 'security']) delete input[key];
      input.delivery.deliveries = [{ id: 'delivery-undated', version: '1.4.3', status: 'succeeded' }];
    },
    expect: { fresh: 0, stale: 0, undated: 1, future: 0, state: 'unknown' }, view: 'delivery-undated',
  },
  {
    id: 'only-future', mutate(input) {
      for (const key of ['ci', 'checks', 'risks', 'dependencies', 'coverage', 'security']) delete input[key];
      input.delivery.deliveries = [{ id: 'delivery-future', version: '1.4.4', status: 'succeeded', deployedAt: FUTURE }];
    },
    expect: { fresh: 0, stale: 0, undated: 0, future: 1, state: 'stale' }, view: 'delivery-future',
  },
  {
    id: 'stale-ci-future-delivery', mutate(input) {
      input.ci.runs[0].completedAt = OLD;
      input.delivery.deliveries[0].deployedAt = FUTURE;
    },
    expect: { fresh: 4, stale: 1, undated: 0, future: 1, state: 'stale' },
  },
  {
    id: 'boundary-equals-evaluatedAt', mutate(input) { input.delivery.deliveries[0].deployedAt = new Date(NOW).toISOString(); },
    expect: { fresh: 5, stale: 0, undated: 0, future: 0, state: 'fresh' },
  },
  {
    id: 'boundary-one-ms-future', mutate(input) { input.delivery.deliveries[0].deployedAt = new Date(NOW + 1).toISOString(); },
    expect: { fresh: 5, stale: 0, undated: 0, future: 1, state: 'stale' },
  },
  {
    id: 'two-undated', mutate(input) {
      delete input.delivery.deliveries[0].deployedAt;
      input.delivery.deliveries.push({ id: 'delivery-2', version: '1.4.1', status: 'succeeded' });
    },
    expect: { fresh: 5, stale: 0, undated: 2, future: 0, state: 'unknown' },
  },
  {
    id: 'two-future', mutate(input) {
      input.delivery.deliveries.push({ id: 'delivery-2', version: '1.4.1', status: 'succeeded', deployedAt: FUTURE });
      input.delivery.deliveries[0].deployedAt = FUTURE;
    },
    expect: { fresh: 5, stale: 0, undated: 0, future: 2, state: 'stale' },
  },
];
for (const scenario of DELIVERY_SCENARIOS) {
  Object.assign(scenario, make(scenario.mutate));
}
const DEL = Object.fromEntries(DELIVERY_SCENARIOS.map((scenario) => [scenario.id, scenario]));

// ---------------------------------------------------------------------------
// Positive controls.
// ---------------------------------------------------------------------------
test('positive: real-evaluator CI reports are accepted and independent latest-per-workflow selection, counts and tally reconcile', () => {
  for (const scenario of CI_SCENARIOS) {
    accepted(clone(scenario.envelope), `${scenario.id} real evaluator report`);
    const report = scenario.report;
    const derived = assertCiSelection(report, scenario.id);
    const tally = assertFreshness(report, scenario.id);
    assert.deepEqual(tally, {
      fresh: scenario.expect.fresh, stale: scenario.expect.stale,
      undated: scenario.expect.undated, future: scenario.expect.future,
    }, `${scenario.id}: evaluator tally`);
    assert.equal(report.freshness.state, scenario.expect.state, `${scenario.id}: evaluator freshness state`);
    assert.deepEqual(report.dimensions.ci.runs.filter((run) => run.current === true).map((run) => run.id),
      scenario.expect.current, `${scenario.id}: independent current selection (evaluator output)`);
    assert.equal(report.dimensions.ci.reasonCodes.includes('ci_evidence_missing'), scenario.expect.missing,
      `${scenario.id}: evaluator ci_evidence_missing`);
    if (scenario.expect.currentRuns !== undefined) {
      assert.equal(derived.currentRuns, scenario.expect.currentRuns, `${scenario.id}: current run count`);
    }
    assert.equal(derived.runs, report.dimensions.ci.counts.runs, `${scenario.id}: count tie`);
  }
  assert.equal(CI['multi-workflow'].report.dimensions.ci.counts.workflows, 3, 'multi-workflow: workflows');
  assert.equal(CI['multi-workflow'].report.dimensions.ci.counts.superseded, 2, 'multi-workflow: superseded');
  assert.equal(CI['multi-workflow'].report.dimensions.ci.counts.stale, 1, 'multi-workflow: stale current runs');
});

test('positive: real-evaluator delivery undated/future reports are accepted and their rows enter the freshness tally', () => {
  for (const scenario of DELIVERY_SCENARIOS) {
    accepted(clone(scenario.envelope), `${scenario.id} real evaluator report`);
    const report = scenario.report;
    const tally = assertFreshness(report, scenario.id);
    assert.deepEqual(tally, {
      fresh: scenario.expect.fresh, stale: scenario.expect.stale,
      undated: scenario.expect.undated, future: scenario.expect.future,
    }, `${scenario.id}: evaluator tally`);
    assert.equal(report.freshness.state, scenario.expect.state, `${scenario.id}: evaluator freshness state`);
    assert.equal(report.freshness.undatedCount, report.freshness.undatedEvidence.filter((e) => e.category === 'delivery').length,
      `${scenario.id}: delivery undated evidence rows are part of the count`);
    assert.equal(report.freshness.futureCount, report.freshness.futureEvidence.filter((e) => e.category === 'delivery').length,
      `${scenario.id}: delivery future evidence rows are part of the count`);
    assertDeliveryFreshnessCounts(report, scenario.id);
    if (scenario.view) {
      assert.ok(ph.v7PhViewHtml(clone(scenario.envelope)).includes(`<li>delivery ${scenario.view}</li>`),
        `${scenario.id}: view renders the delivery entry`);
    }
  }
  const undated = DEL.undated.report.freshness.undatedEvidence;
  assert.equal(undated.length, 1, 'delivery undated evidence entry present');
  assert.equal(undated[0].category, 'delivery', 'delivery undated evidence category');
  assert.equal(undated[0].reason, 'timestamp_missing_or_invalid', 'delivery undated evidence reason');
});

test('positive: unchanged w478 fixture and delivery boundary timestamps stay accepted', () => {
  accepted(clone(fixture), 'unchanged w478 PH_FIXTURE');
  assert.equal(fixture.report.freshness.state, 'fresh', 'w478 fixture state');
  assert.equal(fixture.report.freshness.freshEvidenceCount, 2, 'w478 fixture fresh count');
  assert.equal(fixture.report.dimensions.ci.runs.length, 0, 'w478 fixture empty CI runs');
  assert.ok(fixture.report.dimensions.ci.reasonCodes.includes('ci_evidence_missing'), 'w478 fixture has ci_evidence_missing');
  assertFreshness(fixture.report, 'w478 fixture');
  assertCiSelection(fixture.report, 'w478 fixture');

  const atNow = DEL['boundary-equals-evaluatedAt'].report;
  assert.equal(Date.parse(atNow.dimensions.delivery.deliveries[0].observedAt), Date.parse(atNow.evaluatedAt),
    'boundary: delivery observedAt equals evaluatedAt and is not future');
  const oneMs = DEL['boundary-one-ms-future'].report;
  assert.equal(Date.parse(oneMs.dimensions.delivery.deliveries[0].observedAt), Date.parse(oneMs.evaluatedAt) + 1,
    'boundary: delivery one millisecond after evaluatedAt is future');
});

// ---------------------------------------------------------------------------
// Rejection matrices. [name, build, preFixAccepted]
// ---------------------------------------------------------------------------
function clearStaleAudit(report) {
  report.freshness.staleEvidence = [];
  report.freshness.staleCount = 0;
  report.summary.staleEvidenceCount = 0;
  report.freshness.state = 'fresh';
}

const SELECTION_PROBES = [
  ['W541-O1 original: stale CI run current:false with stale evidence/count/state cleared', () => {
    const payload = clone(CI['stale-ci'].envelope);
    payload.report.dimensions.ci.runs[0].current = false;
    clearStaleAudit(payload.report);
    return payload;
  }, true],
  ['stale CI run current:false, current counters zeroed and stale audit cleared', () => {
    const payload = clone(CI['stale-ci'].envelope);
    const report = payload.report;
    report.dimensions.ci.runs[0].current = false;
    Object.assign(report.dimensions.ci.counts, { workflows: 0, currentRuns: 0, superseded: 1, stale: 0 });
    clearStaleAudit(report);
    return payload;
  }, true],
  ['stale CI run current:false with the stale audit left in place (tally must catch)', () => {
    const payload = clone(CI['stale-ci'].envelope);
    payload.report.dimensions.ci.runs[0].current = false;
    return payload;
  }, false],
  ['older run made current while the newer latest run is current:false, tally rebalanced', () => {
    const payload = clone(CI['two-runs'].envelope);
    const report = payload.report;
    const oldRun = report.dimensions.ci.runs.find((run) => run.id === 'ci-build-old');
    const newRun = report.dimensions.ci.runs.find((run) => run.id === 'ci-build-new');
    oldRun.current = true;
    newRun.current = false;
    report.freshness.freshEvidenceCount -= 1;
    report.freshness.staleCount = 1;
    report.freshness.staleEvidence = [{
      category: 'ci', id: oldRun.id, observedAt: oldRun.observedAt,
      ageHours: oldRun.ageHours, reason: 'evidence_older_than_policy',
    }];
    report.summary.staleEvidenceCount = 1;
    report.freshness.state = 'stale';
    report.dimensions.ci.counts.stale = 1;
    return payload;
  }, true],
  ['two runs in one workflow both current:true with counts/tally rebalanced', () => {
    const payload = clone(CI['two-runs'].envelope);
    const report = payload.report;
    const oldRun = report.dimensions.ci.runs.find((run) => run.id === 'ci-build-old');
    oldRun.current = true;
    report.freshness.staleCount = 1;
    report.freshness.staleEvidence = [{
      category: 'ci', id: oldRun.id, observedAt: oldRun.observedAt,
      ageHours: oldRun.ageHours, reason: 'evidence_older_than_policy',
    }];
    report.summary.staleEvidenceCount = 1;
    report.freshness.state = 'stale';
    Object.assign(report.dimensions.ci.counts, { currentRuns: 2, superseded: 0, stale: 1 });
    return payload;
  }, true],
  ['two runs in one workflow with no current run, tally and counts rebalanced', () => {
    const payload = clone(CI['two-runs'].envelope);
    const report = payload.report;
    for (const run of report.dimensions.ci.runs) run.current = false;
    report.freshness.freshEvidenceCount = 4;
    Object.assign(report.dimensions.ci.counts, { currentRuns: 0, superseded: 2, stale: 0 });
    return payload;
  }, true],
  ['equal-timestamp tie: lexicographically smaller id made current instead of the greater id', () => {
    const payload = clone(CI['tie-id'].envelope);
    const report = payload.report;
    report.dimensions.ci.runs.find((run) => run.id === 'ci-a').current = true;
    report.dimensions.ci.runs.find((run) => run.id === 'ci-z').current = false;
    return payload;
  }, true],
  ['equal-timestamp tie: both tied runs current:true with counts/tally rebalanced', () => {
    const payload = clone(CI['tie-id'].envelope);
    const report = payload.report;
    for (const run of report.dimensions.ci.runs) run.current = true;
    report.freshness.freshEvidenceCount = 6;
    Object.assign(report.dimensions.ci.counts, { currentRuns: 2, superseded: 0 });
    return payload;
  }, true],
  ['duplicate id + equal timestamp: both duplicate rows current:true with counts/tally rebalanced', () => {
    const payload = clone(CI['tie-duplicate'].envelope);
    const report = payload.report;
    for (const run of report.dimensions.ci.runs) run.current = true;
    report.freshness.freshEvidenceCount = 6;
    Object.assign(report.dimensions.ci.counts, { currentRuns: 2, superseded: 0 });
    return payload;
  }, true],
  ['null observedAt run made current over a dated latest run, tally rebalanced', () => {
    const payload = clone(CI['null-vs-dated'].envelope);
    const report = payload.report;
    report.dimensions.ci.runs.find((run) => run.id === 'a').current = false;
    report.dimensions.ci.runs.find((run) => run.id === 'b').current = true;
    report.freshness.freshEvidenceCount = 4;
    report.freshness.undatedCount = 1;
    report.freshness.undatedEvidence = [{
      category: 'ci', id: 'b', observedAt: null, ageHours: null, reason: 'timestamp_missing_or_invalid',
    }];
    report.summary.undatedEvidenceCount = 1;
    report.freshness.state = 'unknown';
    report.dimensions.ci.counts.undated = 1;
    return payload;
  }, true],
  ['null-only tie: lexicographically smaller null run made current instead of the greater id', () => {
    const payload = clone(CI['null-only'].envelope);
    const report = payload.report;
    report.dimensions.ci.runs.find((run) => run.id === 'n1').current = true;
    report.dimensions.ci.runs.find((run) => run.id === 'n2').current = false;
    return payload;
  }, true],
  ['one of three workflows left with no current run (lint current:false, stale audit and counts cleared)', () => {
    const payload = clone(CI['multi-workflow'].envelope);
    const report = payload.report;
    report.dimensions.ci.runs.find((run) => run.workflow === 'lint').current = false;
    clearStaleAudit(report);
    Object.assign(report.dimensions.ci.counts, { currentRuns: 2, superseded: 3, stale: 0 });
    return payload;
  }, true],
];

const COUNT_PROBES = [
  ['ci.counts.runs', 4],
  ['ci.counts.workflows', 2],
  ['ci.counts.currentRuns', 2],
  ['ci.counts.superseded', 1],
  ['ci.counts.stale', 0],
  ['ci.counts.undated', 1],
  ['ci.counts.future', 1],
].map(([key, value]) => [
  `forged ${key}=${value} on a five-run/three-workflow CI report`,
  () => {
    const payload = clone(CI['multi-workflow'].envelope);
    payload.report.dimensions.ci.counts[key.replace('ci.counts.', '')] = value;
    return payload;
  },
  true,
]);

const MISSING_PROBES = [
  ['healthy CI runs emptied to [] but freshEvidenceCount left at 5 (including CI)', () => {
    const payload = clone(CI.healthy.envelope);
    payload.report.dimensions.ci.runs = [];
    return payload;
  }, false],
  ['healthy CI runs emptied to [] with freshEvidenceCount lowered to 4', () => {
    const payload = clone(CI.healthy.envelope);
    payload.report.dimensions.ci.runs = [];
    payload.report.freshness.freshEvidenceCount = 4;
    return payload;
  }, true],
  ['healthy CI runs emptied to [] and every CI counter zeroed (no ci_evidence_missing) — only the xor tie catches it', () => {
    const payload = clone(CI.healthy.envelope);
    const report = payload.report;
    report.dimensions.ci.runs = [];
    report.dimensions.ci.latestWorkflowRuns = [];
    report.dimensions.ci.failingMandatoryRunIds = [];
    report.dimensions.ci.staleRunIds = [];
    Object.assign(report.dimensions.ci.counts, {
      runs: 0, workflows: 0, currentRuns: 0, superseded: 0, stale: 0, undated: 0, future: 0,
    });
    report.freshness.freshEvidenceCount = 4;
    return payload;
  }, true],
  ['empty runs with ci_evidence_missing removed from the report reasons, buckets, action and dimension', () => {
    const payload = clone(CI.empty.envelope);
    const report = payload.report;
    report.reasons = report.reasons.filter((reason) => reason.code !== 'ci_evidence_missing');
    report.unknownReasons = report.unknownReasons.filter((reason) => reason.code !== 'ci_evidence_missing');
    report.nextActions = report.nextActions.filter((action) => action.code !== 'ci_evidence_missing');
    report.summary.reasonCount -= 1;
    report.summary.unknownCount -= 1;
    report.dimensions.ci.reasonCodes = [];
    report.dimensions.ci.unknownCount = 0;
    report.dimensions.ci.status = 'healthy';
    report.dimensions.ci.severity = 'none';
    report.status = 'healthy';
    report.severity = 'none';
    report.healthy = true;
    return payload;
  }, true],
  ['non-empty runs still carrying ci_evidence_missing (one fresh current run added to the empty report)', () => {
    const payload = clone(CI.empty.envelope);
    const report = payload.report;
    report.dimensions.ci.runs.push(clone(CI.healthy.report.dimensions.ci.runs[0]));
    Object.assign(report.dimensions.ci.counts, {
      runs: 1, workflows: 1, currentRuns: 1, superseded: 0, stale: 0, undated: 0, future: 0,
    });
    report.freshness.freshEvidenceCount += 1;
    return payload;
  }, true],
];

const SHAPE_PROBES = [
  ['CI run has no workflow', (run) => { delete run.workflow; }, 'healthy', true],
  ['CI run has an empty workflow', (run) => { run.workflow = ''; }, 'healthy', true],
  ['CI run has a numeric workflow', (run) => { run.workflow = 7; }, 'healthy', true],
  ['CI run has no id', (run) => { delete run.id; }, 'healthy', true],
  ['CI run has an empty id', (run) => { run.id = ''; }, 'healthy', true],
  ['CI run has a numeric id', (run) => { run.id = 7; }, 'healthy', true],
  ['fresh CI run has no ageHours', (run) => { delete run.ageHours; }, 'healthy', true],
  ['fresh CI run has negative ageHours', (run) => { run.ageHours = -1; }, 'healthy', true],
  ['fresh CI run has a string ageHours', (run) => { run.ageHours = '2'; }, 'healthy', true],
  ['fresh CI run has null ageHours', (run) => { run.ageHours = null; }, 'healthy', true],
  ['fresh CI run has null observedAt', (run) => { run.observedAt = null; }, 'healthy', true],
  ['fresh CI run has an invalid observedAt', (run) => { run.observedAt = 'not-a-date'; }, 'healthy', true],
  ['undated CI run has a dated observedAt', (run) => { run.observedAt = RECENT; }, 'undated', true],
  ['undated CI run has an ageHours value', (run) => { run.ageHours = 1; }, 'undated', true],
  ['future CI run has an ageHours value', (run) => { run.ageHours = 1; }, 'future', true],
  ['future CI run has an invalid observedAt', (run) => { run.observedAt = 'x'; }, 'future', true],
  ['stale CI run has null ageHours', (run) => { run.ageHours = null; }, 'stale-ci', true],
  ['stale CI run has null observedAt', (run) => { run.observedAt = null; }, 'stale-ci', true],
  ['CI run current is the string "true" (W524-O1 regression)', (run) => { run.current = 'true'; }, 'healthy', false],
  ['CI run has no current flag', (run) => { delete run.current; }, 'healthy', false],
  ['CI run has an unknown freshness value', (run) => { run.freshness = 'bogus'; }, 'healthy', false],
  ['CI run has no freshness field', (run) => { delete run.freshness; }, 'healthy', false],
].map(([name, mutate, scenario, preFix]) => [
  name,
  () => {
    const payload = clone(CI[scenario].envelope);
    mutate(payload.report.dimensions.ci.runs[0]);
    return payload;
  },
  preFix,
]);

const DELIVERY_PROBES = [
  ['delivery undated audit cleared while the delivery row is still undated', () => {
    const payload = clone(DEL.undated.envelope);
    const report = payload.report;
    report.freshness.undatedEvidence = [];
    report.freshness.undatedCount = 0;
    report.summary.undatedEvidenceCount = 0;
    report.freshness.state = 'fresh';
    return payload;
  }, true],
  ['delivery future audit cleared while the delivery row is still future', () => {
    const payload = clone(DEL.future.envelope);
    const report = payload.report;
    report.freshness.futureEvidence = [];
    report.freshness.futureCount = 0;
    report.summary.futureEvidenceCount = 0;
    report.freshness.state = 'fresh';
    return payload;
  }, true],
  ['undated and future delivery audits both cleared while both delivery rows remain', () => {
    const payload = clone(DEL.mixed.envelope);
    const report = payload.report;
    report.freshness.undatedEvidence = [];
    report.freshness.futureEvidence = [];
    report.freshness.undatedCount = 0;
    report.freshness.futureCount = 0;
    report.summary.undatedEvidenceCount = 0;
    report.summary.futureEvidenceCount = 0;
    report.freshness.state = 'fresh';
    return payload;
  }, true],
  ['dated delivery row has a numeric observedAt', () => {
    const payload = clone(DEL['old-dated'].envelope);
    payload.report.dimensions.delivery.deliveries[0].observedAt = 12345;
    return payload;
  }, true],
  ['dated delivery row has a non-ISO observedAt string', () => {
    const payload = clone(DEL['old-dated'].envelope);
    payload.report.dimensions.delivery.deliveries[0].observedAt = 'not-a-date';
    return payload;
  }, true],
  ['delivery row is null', () => {
    const payload = clone(DEL['old-dated'].envelope);
    payload.report.dimensions.delivery.deliveries[0] = null;
    return payload;
  }, true],
  ['delivery row is a primitive', () => {
    const payload = clone(DEL['old-dated'].envelope);
    payload.report.dimensions.delivery.deliveries[0] = 'delivery-1';
    return payload;
  }, true],
  ['dimensions.delivery.deliveries is not an array', () => {
    const payload = clone(DEL['old-dated'].envelope);
    payload.report.dimensions.delivery.deliveries = {};
    return payload;
  }, true],
  ['dimensions.delivery.counts is missing', () => {
    const payload = clone(DEL['old-dated'].envelope);
    delete payload.report.dimensions.delivery.counts;
    return payload;
  }, true],
  ['delivery counts.undated disagrees with an undated delivery row', () => {
    const payload = clone(DEL.undated.envelope);
    payload.report.dimensions.delivery.counts.undated = 0;
    return payload;
  }, false],
  ['delivery counts.future disagrees with a future delivery row', () => {
    const payload = clone(DEL.future.envelope);
    payload.report.dimensions.delivery.counts.future = 0;
    return payload;
  }, false],
  ['delivery counts.undated is the string "1" for one undated row', () => {
    const payload = clone(DEL.undated.envelope);
    payload.report.dimensions.delivery.counts.undated = '1';
    return payload;
  }, false],
  ['delivery counts.future is the string "1" for one future row', () => {
    const payload = clone(DEL.future.envelope);
    payload.report.dimensions.delivery.counts.future = '1';
    return payload;
  }, false],
];

// ---------------------------------------------------------------------------
// Rejection tests.
// ---------------------------------------------------------------------------
function runProbes(label, probes, t) {
  let oldLeaks = 0;
  for (const [name, build, preFixExpected] of probes) {
    const payload = build();
    rejected(payload, name);
    const leak = oldAccepts(payload);
    if (leak) oldLeaks += 1;
    assert.equal(leak, preFixExpected, `${name}: ac8a380f pre-fix acceptance expectation`);
  }
  t.diagnostic(`${label}: ${probes.length}/${probes.length} rejected by the fixed checker; ac8a380f accepted ${oldLeaks}/${probes.length}`);
  return oldLeaks;
}

test('W541-O1: CI current must be exactly the latest run per workflow (latest observedAt, null lowest, tie by greater id)', (t) => {
  const leaks = runProbes('W553 selection probes', SELECTION_PROBES, t);
  assert.ok(leaks >= SELECTION_PROBES.length - 1, 'the W541-O1 selection probes must be pre-fix leaks');
});

test('W541-O1: CI counts runs/workflows/currentRuns/superseded/stale/undated/future are tied to the selection', (t) => {
  runProbes('W553 CI count probes', COUNT_PROBES, t);
});

test('W541-O1: ci_evidence_missing holds exactly when CI runs is empty, and empty runs cannot carry CI fresh evidence', (t) => {
  runProbes('W553 ci_evidence_missing probes', MISSING_PROBES, t);
});

test('W541-O1: CI run shapes required for the latest-per-workflow derivation are validated', (t) => {
  runProbes('W553 CI shape probes', SHAPE_PROBES, t);
});

test('delivery residual: delivery rows must be records with null/ISO observedAt and their undated/future tally and counts must agree', (t) => {
  runProbes('W553 delivery probes', DELIVERY_PROBES, t);
});

// ---------------------------------------------------------------------------
// Pre-fix sensitivity — the same rejection probes through ac8a380f.
// ---------------------------------------------------------------------------
test('pre-fix sensitivity: every pre-fix leak is rejected by the fixed checker; the fixed checker closes all known W541-O1 hide vectors', (t) => {
  const all = [
    ['selection', SELECTION_PROBES],
    ['counts', COUNT_PROBES],
    ['missing', MISSING_PROBES],
    ['shape', SHAPE_PROBES],
    ['delivery', DELIVERY_PROBES],
  ];
  let total = 0;
  let leaks = 0;
  for (const [label, probes] of all) {
    for (const [name, build, preFixExpected] of probes) {
      const payload = build();
      rejected(payload, name);
      const leak = oldAccepts(payload);
      if (leak) leaks += 1;
      total += 1;
      assert.equal(leak, preFixExpected, `${name}: pre-fix expectation (${label})`);
    }
  }
  const expectedLeaks = all.reduce((sum, [, probes]) => sum + probes.filter(([, , preFix]) => preFix).length, 0);
  assert.equal(leaks, expectedLeaks, `pre-fix leaks ${leaks}/${total} must equal the declared ${expectedLeaks}/${total}`);
  t.diagnostic(`W553 pre-fix sensitivity: ${leaks}/${total} probes are accepted by ac8a380f and 0/${total} by the fixed checker`);
});

// ---------------------------------------------------------------------------
// Recorded limits (shape-only trust boundary; pre-existing documented limits).
// ---------------------------------------------------------------------------
test('documented limit (not a W541-O1 regression): the freshness label is shape-checked, not recomputed from ageHours/policy', (t) => {
  // 1. A stale CI run (observedAt 50h ago, ageHours 50, policy.staleAfterHours
  //    24) may be relabelled fresh while staying current:true, with the stale
  //    audit and CI stale counter cleared and freshEvidenceCount +1. This is
  //    the documented "ages are not recomputed from the clock" limit (SW-548
  //    record limit #2); the W541-O1 current:false hide is refused, this
  //    relabel is the remaining defense-in-depth trust boundary.
  const relabel = clone(CI['stale-ci'].envelope);
  const report = relabel.report;
  report.dimensions.ci.runs[0].freshness = 'fresh';
  report.dimensions.ci.counts.stale = 0;
  clearStaleAudit(report);
  report.freshness.freshEvidenceCount = 5;
  accepted(relabel, 'stale CI relabelled fresh with the freshness enum and counts rebalanced');
  assert.ok(report.dimensions.ci.runs[0].ageHours > report.policy.staleAfterHours,
    'relabelled run ageHours really is over the stale threshold');

  // 2. A future delivery row can be reclassified as dated by moving
  //    report.evaluatedAt forward; the checker does not tie
  //    report.evaluatedAt to report.freshness.evaluatedAt or recompute ages.
  const movedClock = clone(DEL.future.envelope);
  const moved = movedClock.report;
  moved.evaluatedAt = new Date(NOW + 6 * HOUR).toISOString();
  moved.freshness.futureEvidence = [];
  moved.freshness.futureCount = 0;
  moved.summary.futureEvidenceCount = 0;
  moved.dimensions.delivery.counts.future = 0;
  moved.freshness.state = 'fresh';
  accepted(movedClock, 'future delivery reclassified by moving report.evaluatedAt forward');
  assert.notEqual(moved.evaluatedAt, moved.freshness.evaluatedAt, 'the checker does not tie the two evaluatedAt fields');

  t.diagnostic('documented SW-548 limit #2 reconfirmed: freshness enum/ageHours are shape-only and report.evaluatedAt is trusted for delivery future classification');
});

test('documented limit: CI ancillary arrays and outcome counters are outside the W541-O1 freshness/current tie', (t) => {
  const payload = clone(CI['multi-workflow'].envelope);
  payload.report.dimensions.ci.latestWorkflowRuns = [];
  payload.report.dimensions.ci.staleRunIds = [];
  accepted(payload, 'latestWorkflowRuns/staleRunIds emptied while the current flags, counts and tally stay correct');
  t.diagnostic('W541-O1 / SW-548 tie scope is current flags + counts.runs/workflows/currentRuns/superseded/stale/undated/future + ci_evidence_missing; ancillary CI arrays remain outside it');
});

// Sanity: this validation test's commit constants describe the sources it read.
test('source identity: the fixed block is not the pre-fix ac8a380f block', () => {
  assert.match(PRE_FIX_COMMIT, /^[0-9a-f]{40}$/);
  assert.match(SW548_FIX_COMMIT, /^[0-9a-f]{40}$/);
  const oldSource = execFileSync('git', ['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/v3-client.js`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  assert.notEqual(oldSource, SOURCE, 'the current v3-client.js differs from the ac8a380f pre-fix source');
  assert.ok(SOURCE.includes('ci_evidence_missing') && SOURCE.includes('deliveryUndated'), 'the fixed checker contains the SW-548 ties');
});

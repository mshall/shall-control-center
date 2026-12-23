// SW-541 / P1-08 / H05 / R05 — independent validation of SW-532's
// W524-O1 / W524-O2 Project Health UI freshness-low fixes.
//
// This file is validation-only: it does not import helpers from the SW-532
// test or the SW-524 validation test. It loads the REAL Project Health block
// of apps/local-runtime/src/v3-client.js into a Node VM with its own loader,
// builds its own synthetic evaluator inputs, and derives the expected
// freshness tally/state itself from the report's dimension observations.
//
// Targets:
//   W524-O1 — coverage/security freshness must be non-null exactly when the
//             dimension carries evidence (coverage.percent is set; security
//             has no security_evidence_missing), the observation fields must
//             follow the fresh/stale/undated/future shape, and CI `current`
//             must be a strict boolean.
//   W524-O2 — every stale/undated/future evidence entry must be a record
//             with exactly the evaluator's five fields and the bucket's
//             category/reason/timestamp shape; the view must not stringify
//             arbitrary values.
//
// Also recorded honestly (not fixed by this validation-only slice):
//   - the pre-existing delivery-category undated/future tally residual;
//   - a residual W541-O1 observation: CI `current` is type-checked but is
//     not tied to latest-per-workflow, so flipping a stale/current run to
//     `current:false` (with the tally/state rebalanced) is still accepted.
//
// Default run (from apps/local-runtime):
//   node --test test/v10-p108-project-health-ui-freshness-lows-validation.test.js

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
const PRE_FIX_COMMIT = '46310499f3951fc0a4348201c060296d07b456ce';

const clone = (value) => JSON.parse(JSON.stringify(value));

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
  vm.runInContext([
    'function v7IsRecord(value) { return value !== null && typeof value === "object" && !Array.isArray(value); }',
    'function v7ShapeError(label) { return { kind: "invalid", status: 200, code: "ui/unexpected-shape", message: label + " returned an unexpected payload; it is treated as unavailable." }; }',
    escLine,
    'function v7FmtInt(value) { return value === null || value === undefined ? "not reported" : String(value); }',
    'function v7FmtWhen(value) { return typeof value === "string" ? value : "not reported"; }',
    'function v7SectionShell(key, title, description, content) { return "<section data-v7-section=\\"" + key + "\\">" + content + "</section>"; }',
    extractBlock(source),
    'globalThis.__ph = { v7PhCheckedPayload, v7PhViewHtml };',
    'if (typeof v7PhFreshnessEvidenceOk === "function") globalThis.__ph.v7PhFreshnessEvidenceOk = v7PhFreshnessEvidenceOk;',
  ].join('\n'), context, { filename: 'v3-client-project-health-block.js' });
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
}

// ---------------------------------------------------------------------------
// Synthetic inputs for the REAL evaluator. All values are invented; no owner,
// provider, credential or external network is used.
// ---------------------------------------------------------------------------
const NOW = Date.parse('2026-12-23T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const RECENT = new Date(NOW - 2 * HOUR).toISOString();
const RECENT_DAY = new Date(NOW - 24 * HOUR).toISOString();
const OLD = new Date(NOW - 50 * HOUR).toISOString();
const FUTURE = new Date(NOW + 5 * HOUR).toISOString();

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
    limitations: ['Synthetic Project Health fixture produced by the real evaluator; no route was called.'],
  };
}

function realEnvelope(mutateInput) {
  const input = healthyInput();
  if (mutateInput) mutateInput(input);
  const report = evaluateProjectHealth(input, { now: NOW });
  return { report, envelope: envelopeFor(report) };
}

const SCENARIO_DEFINITIONS = [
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
const SCENARIOS = SCENARIO_DEFINITIONS.map(([name, mutate]) => [name, realEnvelope(mutate)]);

const EXPECTED_SCENARIOS = {
  healthy: { status: 'healthy', state: 'fresh', counts: { fresh: 5, stale: 0, undated: 0, future: 0 } },
  degraded: { status: 'degraded', state: 'fresh', counts: { fresh: 5, stale: 0, undated: 0, future: 0 } },
  'coverage-missing': { status: 'unknown', state: 'fresh', counts: { fresh: 4, stale: 0, undated: 0, future: 0 } },
  'no-evidence': { status: 'unknown', state: 'unknown', counts: { fresh: 0, stale: 0, undated: 0, future: 0 } },
  stale: { status: 'degraded', state: 'stale', counts: { fresh: 4, stale: 1, undated: 0, future: 0 } },
  undated: { status: 'unknown', state: 'unknown', counts: { fresh: 4, stale: 0, undated: 1, future: 0 } },
  future: { status: 'unknown', state: 'stale', counts: { fresh: 4, stale: 0, undated: 0, future: 1 } },
  'mixed-stale-undated': { status: 'unhealthy', state: 'stale', counts: { fresh: 3, stale: 1, undated: 1, future: 0 } },
  'two-ci-runs': { status: 'healthy', state: 'fresh', counts: { fresh: 5, stale: 0, undated: 0, future: 0 } },
};

function scenario(name) {
  const found = SCENARIOS.find(([candidate]) => candidate === name);
  assert.ok(found, `scenario ${name} exists`);
  return found[1];
}

function forgedFrom(envelope, mutate) {
  const payload = clone(envelope);
  mutate(payload.report, payload);
  return payload;
}

function forged(name, mutate) {
  return forgedFrom(scenario(name).envelope, mutate);
}

function forgedFixture(mutate) {
  const payload = clone(fixture);
  mutate(payload.report, payload);
  return payload;
}

const ENTRY_FIELDS = ['category', 'id', 'observedAt', 'ageHours', 'reason'];
const ENTRY_CATEGORIES = ['ci', 'checks', 'dependencies', 'coverage', 'security', 'delivery'];

function isIso(value) {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(Date.parse(value));
}

// Independent re-derivation of the evaluator's freshness tally from the
// report's own dimension observations (not from the report's freshness
// counters). CI counts only a current run; checks/dependencies count every
// row; coverage and security contribute one observation when their freshness
// is non-null.
function deriveTally(report) {
  const tally = { fresh: 0, stale: 0, undated: 0, future: 0 };
  for (const run of report.dimensions.ci.runs) if (run.current === true) tally[run.freshness] += 1;
  for (const check of report.dimensions.checks.checks) tally[check.freshness] += 1;
  for (const dependency of report.dimensions.dependencies.dependencies) tally[dependency.freshness] += 1;
  for (const key of ['coverage', 'security']) {
    if (report.dimensions[key].freshness !== null && report.dimensions[key].freshness !== undefined) {
      tally[report.dimensions[key].freshness] += 1;
    }
  }
  return tally;
}

function deriveState(tally) {
  if (tally.stale > 0 || tally.future > 0) return 'stale';
  if (tally.undated > 0 || tally.fresh === 0) return 'unknown';
  return 'fresh';
}

function assertEntryShape(entry, bucket, label) {
  assert.deepEqual(Object.keys(entry).sort(), [...ENTRY_FIELDS].sort(),
    `${label}: entry must have exactly the evaluator's five fields`);
  assert.ok(ENTRY_CATEGORIES.includes(entry.category), `${label}: category enum`);
  assert.ok(typeof entry.id === 'string' && entry.id.length > 0 && entry.id.length <= 160, `${label}: id shape`);
  assert.equal(typeof entry.reason, 'string', `${label}: reason is a string`);
  if (bucket === 'stale') {
    assert.notEqual(entry.category, 'delivery', `${label}: stale entries never have the delivery category`);
    assert.ok(['evidence_older_than_policy', 'caller_marked_stale'].includes(entry.reason), `${label}: stale reason enum`);
    assert.ok(isIso(entry.observedAt), `${label}: stale observedAt is ISO`);
    assert.ok(typeof entry.ageHours === 'number' && Number.isFinite(entry.ageHours) && entry.ageHours >= 0,
      `${label}: stale ageHours is finite non-negative`);
  } else if (bucket === 'undated') {
    assert.equal(entry.reason, 'timestamp_missing_or_invalid', `${label}: undated reason`);
    assert.equal(entry.observedAt, null, `${label}: undated observedAt null`);
    assert.equal(entry.ageHours, null, `${label}: undated ageHours null`);
  } else {
    assert.equal(entry.reason, 'timestamp_in_future', `${label}: future reason`);
    assert.ok(isIso(entry.observedAt), `${label}: future observedAt is ISO`);
    assert.equal(entry.ageHours, null, `${label}: future ageHours null`);
  }
}

// ---------------------------------------------------------------------------
// Positive controls — the fix must keep every coherent real-evaluator report.
// ---------------------------------------------------------------------------
test('positive: unchanged w478 fixture and all nine real-evaluator scenarios are accepted and reconcile', () => {
  accepted(clone(fixture), 'unchanged w478 real-shape fixture');
  assert.equal(fixture.report.status, 'unhealthy', 'w478 fixture status');
  assert.equal(fixture.report.summary.reasonCount, 8, 'w478 fixture reason count');
  assert.equal(fixture.report.summary.blockerCount, 1, 'w478 fixture blocker count');
  assert.equal(fixture.report.summary.unknownCount, 4, 'w478 fixture unknown count');
  assert.equal(fixture.report.summary.warningCount, 3, 'w478 fixture warning count');
  assert.equal(fixture.report.freshness.freshEvidenceCount, 2, 'w478 fixture fresh count');
  assert.equal(fixture.report.freshness.state, 'fresh', 'w478 fixture freshness state');
  assert.ok(ph.v7PhViewHtml(clone(fixture)).includes('fresh 2'), 'w478 view still paints fresh 2');

  assert.equal(SCENARIOS.length, 9, 'nine real-evaluator scenarios');
  assert.equal(new Set(SCENARIOS.map(([name]) => name)).size, 9, 'scenario names are unique');
  for (const [name, { report, envelope }] of SCENARIOS) {
    accepted(clone(envelope), `${name} real-evaluator report`);
    const expected = EXPECTED_SCENARIOS[name];
    assert.equal(report.status, expected.status, `${name}: status`);
    assert.equal(report.freshness.state, expected.state, `${name}: expected freshness state`);

    const tally = deriveTally(report);
    assert.equal(report.freshness.freshEvidenceCount, tally.fresh, `${name}: fresh count equals the tally`);
    assert.equal(report.freshness.staleCount, tally.stale, `${name}: stale count equals the tally`);
    assert.equal(report.freshness.undatedCount, tally.undated, `${name}: undated count equals the tally`);
    assert.equal(report.freshness.futureCount, tally.future, `${name}: future count equals the tally`);
    assert.deepEqual(
      {
        fresh: report.freshness.freshEvidenceCount,
        stale: report.freshness.staleCount,
        undated: report.freshness.undatedCount,
        future: report.freshness.futureCount,
      },
      expected.counts,
      `${name}: independently expected counts`,
    );
    assert.equal(report.freshness.state, deriveState(tally), `${name}: state equals the tally rule`);
    assert.equal(report.summary.staleEvidenceCount, report.freshness.staleCount, `${name}: summary stale mirror`);
    assert.equal(report.summary.undatedEvidenceCount, report.freshness.undatedCount, `${name}: summary undated mirror`);
    assert.equal(report.summary.futureEvidenceCount, report.freshness.futureCount, `${name}: summary future mirror`);

    for (const bucket of ['stale', 'undated', 'future']) {
      const entries = report.freshness[`${bucket}Evidence`];
      assert.equal(entries.length, report.freshness[`${bucket}Count`], `${name}: ${bucket} array length equals count`);
      for (const [index, entry] of entries.entries()) {
        assertEntryShape(entry, bucket, `${name} ${bucket}[${index}]`);
      }
    }
  }
});

test('positive: evaluator edge cases (caller-marked stale, percent 0, empty/invalid security or coverage) stay accepted', () => {
  const callerCoverage = realEnvelope((input) => {
    input.coverage = { percent: 82, observedAt: RECENT, stale: true };
  });
  assert.equal(callerCoverage.report.freshness.staleCount, 1);
  assert.equal(callerCoverage.report.freshness.staleEvidence[0].reason, 'caller_marked_stale');
  accepted(clone(callerCoverage.envelope), 'caller-marked-stale coverage');

  const callerDependency = realEnvelope((input) => { input.dependencies[0].stale = true; });
  assert.equal(callerDependency.report.freshness.staleEvidence[0].category, 'dependencies');
  assert.equal(callerDependency.report.freshness.staleEvidence[0].reason, 'caller_marked_stale');
  accepted(clone(callerDependency.envelope), 'caller-marked-stale dependency');

  const zeroCoverage = realEnvelope((input) => { input.coverage.percent = 0; });
  assert.equal(zeroCoverage.report.dimensions.coverage.percent, 0);
  assert.equal(zeroCoverage.report.dimensions.coverage.freshness, 'fresh');
  accepted(clone(zeroCoverage.envelope), 'coverage percent 0 is real evidence (not a null/absent value)');

  const emptySecurity = realEnvelope((input) => { input.security = {}; });
  assert.equal(emptySecurity.report.dimensions.security.freshness, 'undated');
  assert.equal(emptySecurity.report.dimensions.security.reasonCodes.includes('security_evidence_missing'), false);
  accepted(clone(emptySecurity.envelope), 'present-but-empty security evidence is undated, not missing');

  const invalidCoverage = realEnvelope((input) => {
    input.coverage = { percent: 150, observedAt: RECENT };
  });
  assert.equal(invalidCoverage.report.dimensions.coverage.percent, null);
  assert.equal(invalidCoverage.report.dimensions.coverage.freshness, null);
  assert.ok(invalidCoverage.report.dimensions.coverage.reasonCodes.includes('coverage_invalid'));
  accepted(clone(invalidCoverage.envelope), 'invalid coverage is honestly null freshness');

  const undatedSecurity = realEnvelope((input) => { input.security = { posture: 'passing' }; });
  assert.equal(undatedSecurity.report.dimensions.security.freshness, 'undated');
  assert.equal(undatedSecurity.report.freshness.undatedCount, 1);
  accepted(clone(undatedSecurity.envelope), 'undated security evidence');

  const futureSecurity = realEnvelope((input) => {
    input.security = { posture: 'passing', observedAt: FUTURE };
  });
  assert.equal(futureSecurity.report.dimensions.security.freshness, 'future');
  assert.equal(futureSecurity.report.freshness.futureCount, 1);
  accepted(clone(futureSecurity.envelope), 'future security evidence');
});

// ---------------------------------------------------------------------------
// W524-O1 — coverage freshness must be non-null iff coverage.percent is set.
// ---------------------------------------------------------------------------
test('W524-O1 coverage: freshness cannot be nulled to hide an observation nor invented without evidence', () => {
  for (const name of ['healthy', 'stale', 'undated', 'future', 'coverage-missing']) {
    accepted(clone(scenario(name).envelope), `${name} coherent baseline`);
  }

  // The original W524-O1 probe: null the stale coverage freshness, drop the
  // stale audit row/counter, and call the state fresh while the detail still
  // shows the old observation and stale flag.
  rejected(forged('stale', (report) => {
    report.dimensions.coverage.freshness = null;
    report.freshness.staleEvidence = [];
    report.freshness.staleCount = 0;
    report.summary.staleEvidenceCount = 0;
    report.freshness.state = 'fresh';
  }), 'W524-O1 original: nulled stale coverage freshness with rebalanced tally/state');

  rejected(forged('stale', (report) => { report.dimensions.coverage.freshness = null; }),
    'stale coverage freshness null while its stale counter/row is left');

  rejected(forged('undated', (report) => {
    report.dimensions.coverage.freshness = null;
    report.freshness.undatedEvidence = [];
    report.freshness.undatedCount = 0;
    report.summary.undatedEvidenceCount = 0;
    report.freshness.state = 'fresh';
  }), 'hidden undated coverage with rebalanced tally/state');

  rejected(forged('future', (report) => {
    report.dimensions.coverage.freshness = null;
    report.freshness.futureEvidence = [];
    report.freshness.futureCount = 0;
    report.summary.futureEvidenceCount = 0;
    report.freshness.state = 'fresh';
  }), 'hidden future coverage with rebalanced tally/state');

  rejected(forged('healthy', (report) => {
    report.dimensions.coverage.freshness = null;
    report.freshness.freshEvidenceCount = 4;
  }), 'fresh coverage freshness null with rebalanced fresh count');

  rejected(forged('healthy', (report) => { report.dimensions.coverage.percent = null; report.summary.coveragePercent = null; }),
    'coverage percent null while freshness is still fresh');

  rejected(forged('healthy', (report) => {
    report.dimensions.coverage.percent = null;
    report.summary.coveragePercent = null;
    report.dimensions.coverage.freshness = null;
    report.freshness.freshEvidenceCount = 4;
  }), 'coverage evidence removed while the dimension stays healthy (not the honest unknown branch)');

  rejected(forged('coverage-missing', (report) => {
    report.dimensions.coverage.freshness = 'fresh';
    report.freshness.freshEvidenceCount = 5;
    report.freshness.state = 'fresh';
  }), 'phantom fresh coverage on the coverage-missing evaluator report');

  rejected(forged('coverage-missing', (report) => { report.dimensions.coverage.freshness = 'stale'; }),
    'phantom stale coverage on the coverage-missing evaluator report');

  rejected(forgedFixture((report) => {
    report.dimensions.coverage.freshness = 'fresh';
    report.freshness.freshEvidenceCount = 3;
  }), 'phantom fresh coverage on the missing-coverage w478 fixture');

  // Missing-coverage branch must look honestly absent.
  for (const [label, mutate] of [
    ['stale true', (report) => { report.dimensions.coverage.stale = true; }],
    ['observedAt set', (report) => { report.dimensions.coverage.observedAt = RECENT; }],
    ['ageHours set', (report) => { report.dimensions.coverage.ageHours = 0; }],
  ]) {
    rejected(forged('coverage-missing', mutate), `missing coverage evidence with ${label}`);
  }
});

test('W524-O1 coverage: fresh/stale/undated/future observation fields follow the evaluator shape', () => {
  const fieldCases = [
    ['healthy', 'fresh observedAt null', (report) => { report.dimensions.coverage.observedAt = null; }],
    ['healthy', 'fresh observedAt not a date', (report) => { report.dimensions.coverage.observedAt = 'not-a-date'; }],
    ['healthy', 'fresh ageHours missing', (report) => { delete report.dimensions.coverage.ageHours; }],
    ['healthy', 'fresh ageHours negative', (report) => { report.dimensions.coverage.ageHours = -1; }],
    ['healthy', 'fresh ageHours string', (report) => { report.dimensions.coverage.ageHours = '2'; }],
    ['healthy', 'fresh ageHours NaN', (report) => { report.dimensions.coverage.ageHours = Number.NaN; }],
    ['healthy', 'fresh ageHours Infinity', (report) => { report.dimensions.coverage.ageHours = Number.POSITIVE_INFINITY; }],
    ['healthy', 'fresh with stale true', (report) => { report.dimensions.coverage.stale = true; }],
    ['stale', 'stale flag false', (report) => { report.dimensions.coverage.stale = false; }],
    ['stale', 'stale observedAt null', (report) => { report.dimensions.coverage.observedAt = null; }],
    ['stale', 'stale ageHours null', (report) => { report.dimensions.coverage.ageHours = null; }],
    ['stale', 'stale ageHours negative', (report) => { report.dimensions.coverage.ageHours = -1; }],
    ['stale', 'stale ageHours missing', (report) => { delete report.dimensions.coverage.ageHours; }],
    ['undated', 'undated observedAt set', (report) => { report.dimensions.coverage.observedAt = RECENT; }],
    ['undated', 'undated ageHours set', (report) => { report.dimensions.coverage.ageHours = 0; }],
    ['undated', 'undated with stale true', (report) => { report.dimensions.coverage.stale = true; }],
    ['future', 'future observedAt null', (report) => { report.dimensions.coverage.observedAt = null; }],
    ['future', 'future ageHours set', (report) => { report.dimensions.coverage.ageHours = 0; }],
    ['future', 'future with stale true', (report) => { report.dimensions.coverage.stale = true; }],
  ];
  for (const [name, label, mutate] of fieldCases) {
    rejected(forged(name, mutate), `coverage ${label}`);
  }
});

// ---------------------------------------------------------------------------
// W524-O1 — security freshness is tied to security_evidence_missing.
// ---------------------------------------------------------------------------
test('W524-O1 security: freshness cannot hide evidence or be invented on a missing security section', () => {
  for (const name of ['healthy', 'stale', 'undated', 'future', 'mixed-stale-undated', 'no-evidence']) {
    accepted(clone(scenario(name).envelope), `${name} coherent baseline`);
  }

  rejected(forged('healthy', (report) => { report.dimensions.security.freshness = null; }),
    'security evidence with freshness null (counter left)');

  rejected(forged('healthy', (report) => {
    report.dimensions.security.freshness = null;
    report.freshness.freshEvidenceCount = 4;
  }), 'security evidence hidden by null freshness with rebalanced fresh count');

  rejected(forged('healthy', (report) => { delete report.dimensions.security.freshness; }),
    'security evidence with freshness deleted');

  // Mixed stale/undated: security is the only stale observation.
  rejected(forged('mixed-stale-undated', (report) => {
    report.dimensions.security.freshness = null;
    report.freshness.staleEvidence = [];
    report.freshness.staleCount = 0;
    report.summary.staleEvidenceCount = 0;
    report.freshness.state = 'unknown';
  }), 'W524-O1 original: nulled security freshness hides the stale security observation');

  rejected(forged('no-evidence', (report) => {
    report.dimensions.security.freshness = 'fresh';
    report.freshness.freshEvidenceCount = 1;
    report.freshness.state = 'fresh';
  }), 'phantom fresh security observation with security_evidence_missing');

  rejected(forged('no-evidence', (report) => { report.dimensions.security.freshness = 'stale'; }),
    'phantom stale security observation with security_evidence_missing');

  for (const [label, mutate] of [
    ['posture passing', (report) => { report.dimensions.security.posture = 'passing'; }],
    ['criticalFindings 1', (report) => { report.dimensions.security.criticalFindings = 1; }],
    ['highFindings 1', (report) => { report.dimensions.security.highFindings = 1; }],
    ['secretScan object', (report) => { report.dimensions.security.secretScan = {}; }],
    ['stale true', (report) => { report.dimensions.security.stale = true; }],
    ['observedAt set', (report) => { report.dimensions.security.observedAt = RECENT; }],
    ['ageHours set', (report) => { report.dimensions.security.ageHours = 0; }],
  ]) {
    rejected(forged('no-evidence', mutate), `missing security evidence with ${label}`);
  }
});

test('W524-O1 security: evidence-bearing security observation fields follow the freshness shape', () => {
  const fieldCases = [
    ['healthy', 'fresh observedAt null', (report) => { report.dimensions.security.observedAt = null; }],
    ['healthy', 'fresh observedAt not a date', (report) => { report.dimensions.security.observedAt = 'not-a-date'; }],
    ['healthy', 'fresh ageHours missing', (report) => { delete report.dimensions.security.ageHours; }],
    ['healthy', 'fresh ageHours negative', (report) => { report.dimensions.security.ageHours = -1; }],
    ['healthy', 'fresh with stale true', (report) => { report.dimensions.security.stale = true; }],
    ['mixed-stale-undated', 'stale flag false', (report) => { report.dimensions.security.stale = false; }],
    ['mixed-stale-undated', 'stale observedAt null', (report) => { report.dimensions.security.observedAt = null; }],
    ['mixed-stale-undated', 'stale ageHours null', (report) => { report.dimensions.security.ageHours = null; }],
    ['mixed-stale-undated', 'stale ageHours negative', (report) => { report.dimensions.security.ageHours = -1; }],
  ];
  for (const [name, label, mutate] of fieldCases) {
    rejected(forged(name, mutate), `security ${label}`);
  }

  const undatedSecurity = realEnvelope((input) => { input.security = { posture: 'passing' }; });
  assert.equal(undatedSecurity.report.dimensions.security.freshness, 'undated');
  accepted(clone(undatedSecurity.envelope), 'undated security baseline');
  rejected(forgedFrom(undatedSecurity.envelope, (report) => {
    report.dimensions.security.observedAt = RECENT;
  }), 'security undated observedAt set');
  rejected(forgedFrom(undatedSecurity.envelope, (report) => {
    report.dimensions.security.ageHours = 0;
  }), 'security undated ageHours set');
  rejected(forgedFrom(undatedSecurity.envelope, (report) => {
    report.dimensions.security.stale = true;
  }), 'security undated with stale true');

  const futureSecurity = realEnvelope((input) => {
    input.security = { posture: 'passing', observedAt: FUTURE };
  });
  assert.equal(futureSecurity.report.dimensions.security.freshness, 'future');
  accepted(clone(futureSecurity.envelope), 'future security baseline');
  rejected(forgedFrom(futureSecurity.envelope, (report) => {
    report.dimensions.security.observedAt = null;
  }), 'security future observedAt null');
  rejected(forgedFrom(futureSecurity.envelope, (report) => {
    report.dimensions.security.ageHours = 0;
  }), 'security future ageHours set');
  rejected(forgedFrom(futureSecurity.envelope, (report) => {
    report.dimensions.security.stale = true;
  }), 'security future with stale true');
});

// ---------------------------------------------------------------------------
// W524-O1 — CI current must be a strict boolean.
// ---------------------------------------------------------------------------
test('W524-O1 CI: every run current is a strict boolean and only boolean true contributes to the tally', () => {
  accepted(clone(scenario('healthy').envelope), 'healthy evaluator report');
  accepted(clone(scenario('two-ci-runs').envelope), 'two-ci-runs evaluator report');
  const two = scenario('two-ci-runs').report;
  assert.deepEqual(two.dimensions.ci.runs.map((run) => run.current), [false, true],
    'evaluator marks exactly the latest run current');
  assert.equal(two.freshness.freshEvidenceCount, 5, 'only the current CI run is counted as fresh');

  for (const [label, value] of [
    ['string "true"', 'true'],
    ['string "false"', 'false'],
    ['number 1', 1],
    ['number 0', 0],
    ['null', null],
    ['object', {}],
    ['array', []],
  ]) {
    rejected(forged('healthy', (report) => {
      report.dimensions.ci.runs[0].current = value;
      report.freshness.freshEvidenceCount = 4;
    }), `CI run current = ${label} (tally rebalanced so only a type check can refuse it)`);
  }
  rejected(forged('healthy', (report) => {
    delete report.dimensions.ci.runs[0].current;
    report.freshness.freshEvidenceCount = 4;
  }), 'CI run current deleted (tally rebalanced)');
});

// ---------------------------------------------------------------------------
// W524-O2 — freshness evidence entry shape validation.
// ---------------------------------------------------------------------------
function withBucketEntry(name, bucket, entry) {
  const payload = clone(scenario(name).envelope);
  payload.report.freshness[`${bucket}Evidence`] = [entry];
  assert.equal(payload.report.freshness[`${bucket}Count`], 1,
    `${bucket}: evaluator scenario has a count of 1 so the array length stays aligned`);
  return payload;
}

test('W524-O2 staleEvidence: entries must have exactly the five evaluator fields in stale shape', () => {
  const real = scenario('stale').report.freshness.staleEvidence[0];
  assert.deepEqual(Object.keys(real).sort(), [...ENTRY_FIELDS].sort());
  assert.equal(real.category, 'coverage');
  assert.equal(real.id, 'coverage');
  assert.equal(real.reason, 'evidence_older_than_policy');

  const malformed = [
    ['number 42', 42],
    ['string', 'evidence'],
    ['null', null],
    ['array', ['x']],
    ['empty object', {}],
    ['partial forged record', { category: 'checks', id: 'forged-541', reason: 'forged' }],
    ['extra field', { ...real, extra: 'x' }],
    ['invalid category', { ...real, category: 'assets' }],
    ['delivery category in stale bucket', { ...real, category: 'delivery', id: 'delivery-1' }],
    ['numeric category', { ...real, category: 42 }],
    ['empty id', { ...real, id: '' }],
    ['numeric id', { ...real, id: 42 }],
    ['id longer than 160', { ...real, id: 'x'.repeat(161) }],
    ['forged reason', { ...real, reason: 'forged' }],
    ['undated reason in stale bucket', { ...real, reason: 'timestamp_missing_or_invalid' }],
    ['future reason in stale bucket', { ...real, reason: 'timestamp_in_future' }],
    ['observedAt null', { ...real, observedAt: null }],
    ['invalid observedAt', { ...real, observedAt: 'not-a-date' }],
    ['ageHours null', { ...real, ageHours: null }],
    ['ageHours string', { ...real, ageHours: '50' }],
    ['ageHours negative', { ...real, ageHours: -1 }],
    ['ageHours NaN', { ...real, ageHours: Number.NaN }],
    ['ageHours Infinity', { ...real, ageHours: Number.POSITIVE_INFINITY }],
  ];
  for (const field of ENTRY_FIELDS) {
    const missing = clone(real);
    delete missing[field];
    malformed.push([`missing ${field}`, missing]);
  }
  for (const [label, entry] of malformed) {
    rejected(withBucketEntry('stale', 'stale', entry), `W524-O2 staleEvidence ${label}`);
  }

  // Boundaries that are still the evaluator's stale shape are accepted.
  accepted(withBucketEntry('stale', 'stale', { ...real, reason: 'caller_marked_stale' }),
    'stale entry with the caller_marked_stale reason');
  accepted(withBucketEntry('stale', 'stale', { ...real, ageHours: 0 }), 'stale entry with ageHours 0');
  accepted(withBucketEntry('stale', 'stale', { ...real, id: 'x'.repeat(160) }),
    'stale entry with a 160-character id');
  for (const category of ['ci', 'checks', 'dependencies', 'coverage', 'security']) {
    accepted(withBucketEntry('stale', 'stale', { ...real, category }),
      `stale entry with the allowed category ${category}`);
  }
});

test('W524-O2 undatedEvidence: entries are validated against the undated shape', () => {
  const real = scenario('undated').report.freshness.undatedEvidence[0];
  assert.deepEqual(Object.keys(real).sort(), [...ENTRY_FIELDS].sort());
  assert.equal(real.observedAt, null);
  assert.equal(real.ageHours, null);
  assert.equal(real.reason, 'timestamp_missing_or_invalid');

  const malformed = [
    ['number 42', 42],
    ['string', 'evidence'],
    ['null', null],
    ['array', ['x']],
    ['empty object', {}],
    ['partial forged record', { category: 'checks', id: 'forged-541', reason: 'timestamp_missing_or_invalid' }],
    ['extra field', { ...real, extra: 'x' }],
    ['stale-shaped entry', {
      category: 'coverage', id: 'coverage', observedAt: OLD, ageHours: 50, reason: 'evidence_older_than_policy',
    }],
    ['observedAt set', { ...real, observedAt: RECENT }],
    ['ageHours set', { ...real, ageHours: 0 }],
    ['wrong reason future', { ...real, reason: 'timestamp_in_future' }],
    ['wrong reason stale', { ...real, reason: 'evidence_older_than_policy' }],
    ['numeric category', { ...real, category: 42 }],
    ['invalid category', { ...real, category: 'nothing' }],
    ['numeric id', { ...real, id: 42 }],
    ['empty id', { ...real, id: '' }],
    ['id longer than 160', { ...real, id: 'x'.repeat(161) }],
    ['numeric reason', { ...real, reason: 42 }],
  ];
  for (const field of ENTRY_FIELDS) {
    const missing = clone(real);
    delete missing[field];
    malformed.push([`missing ${field}`, missing]);
  }
  for (const [label, entry] of malformed) {
    rejected(withBucketEntry('undated', 'undated', entry), `W524-O2 undatedEvidence ${label}`);
  }

  for (const category of ENTRY_CATEGORIES) {
    accepted(withBucketEntry('undated', 'undated', { ...real, category }),
      `undated entry with the allowed category ${category}`);
  }
});

test('W524-O2 futureEvidence: entries are validated against the future shape', () => {
  const real = scenario('future').report.freshness.futureEvidence[0];
  assert.deepEqual(Object.keys(real).sort(), [...ENTRY_FIELDS].sort());
  assert.equal(real.ageHours, null);
  assert.equal(real.reason, 'timestamp_in_future');
  assert.ok(isIso(real.observedAt));

  const malformed = [
    ['number 42', 42],
    ['string', 'evidence'],
    ['null', null],
    ['array', ['x']],
    ['empty object', {}],
    ['partial forged record', { category: 'checks', id: 'forged-541', reason: 'timestamp_in_future' }],
    ['extra field', { ...real, extra: 'x' }],
    ['undated-shaped entry', {
      category: 'coverage', id: 'coverage', observedAt: null, ageHours: null, reason: 'timestamp_missing_or_invalid',
    }],
    ['observedAt null', { ...real, observedAt: null }],
    ['observedAt not a date', { ...real, observedAt: 'not-a-date' }],
    ['ageHours set', { ...real, ageHours: 0 }],
    ['wrong reason stale', { ...real, reason: 'evidence_older_than_policy' }],
    ['wrong reason undated', { ...real, reason: 'timestamp_missing_or_invalid' }],
    ['numeric category', { ...real, category: 42 }],
    ['invalid category', { ...real, category: 'nothing' }],
    ['numeric id', { ...real, id: 42 }],
    ['empty id', { ...real, id: '' }],
    ['id longer than 160', { ...real, id: 'x'.repeat(161) }],
    ['numeric reason', { ...real, reason: 42 }],
  ];
  for (const field of ENTRY_FIELDS) {
    const missing = clone(real);
    delete missing[field];
    malformed.push([`missing ${field}`, missing]);
  }
  for (const [label, entry] of malformed) {
    rejected(withBucketEntry('future', 'future', entry), `W524-O2 futureEvidence ${label}`);
  }

  for (const category of ENTRY_CATEGORIES) {
    accepted(withBucketEntry('future', 'future', { ...real, category }),
      `future entry with the allowed category ${category}`);
  }
});

test('W524-O2 view: arbitrary evidence values render through the safe string-only fallback', () => {
  const strayCount = (html) => (html.match(/<li>42<\/li>/g) || []).length;

  for (const [label, entry] of [
    ['number', 42],
    ['string', '42'],
    ['null', null],
    ['array', ['x']],
  ]) {
    const html = ph.v7PhViewHtml(withBucketEntry('stale', 'stale', entry));
    assert.match(html, /data-v7ph-freshness-issues="1"/, `${label}: issue list is painted`);
    assert.match(html, /<li>unrecognized evidence entry<\/li>/, `${label}: safe placeholder`);
    assert.equal(strayCount(html), 0, `${label}: primitive is not coerced into <li>42</li>`);
    assert.doesNotMatch(html, /\[object Object\]/, `${label}: no object coercion`);
  }

  const emptyRecord = ph.v7PhViewHtml(withBucketEntry('stale', 'stale', {}));
  assert.match(emptyRecord, /<li>evidence<\/li>/, 'empty record falls back to the fixed word evidence');
  assert.doesNotMatch(emptyRecord, /\[object Object\]/);

  const objectFields = ph.v7PhViewHtml(withBucketEntry('stale', 'stale', {
    category: 42, id: {}, reason: ['x'],
  }));
  assert.match(objectFields, /<li>evidence<\/li>/, 'non-string category falls back to the fixed word evidence');
  assert.doesNotMatch(objectFields, /\[object Object\]/, 'object fields are never stringified');
  assert.equal(strayCount(objectFields), 0, 'numeric fields are not rendered');

  const objectId = ph.v7PhViewHtml(withBucketEntry('stale', 'stale', { category: 'checks', id: {} }));
  assert.match(objectId, /<li>checks<\/li>/, 'non-string id is omitted');
  assert.doesNotMatch(objectId, /\[object Object\]/);

  const emptyStrings = ph.v7PhViewHtml(withBucketEntry('stale', 'stale', {
    category: '', id: '', reason: '',
  }));
  assert.match(emptyStrings, /<li>evidence<\/li>/, 'empty strings use the fixed fallback');

  const htmlInjection = ph.v7PhViewHtml(withBucketEntry('stale', 'stale', {
    category: '<img src=x onerror=alert(1)>',
    id: '"><script>alert(1)</script>',
    reason: 'x',
  }));
  assert.doesNotMatch(htmlInjection, /<img /, 'category HTML is escaped');
  assert.doesNotMatch(htmlInjection, /<script>alert/, 'id HTML is escaped');
  assert.match(htmlInjection, /&lt;img src=x onerror=alert\(1\)&gt;/, 'category is entity-escaped');
  assert.match(htmlInjection, /&quot;&gt;&lt;script&gt;alert\(1\)&lt;\/script&gt;/, 'id is entity-escaped');

  // Real evaluator entries still paint their category + id text.
  for (const [name, bucket] of [['stale', 'stale'], ['undated', 'undated'], ['future', 'future']]) {
    const html = ph.v7PhViewHtml(clone(scenario(name).envelope));
    assert.match(html, /<li>coverage coverage<\/li>/, `${name}: real entry is painted`);
  }
  const mixedHtml = ph.v7PhViewHtml(clone(scenario('mixed-stale-undated').envelope));
  assert.match(mixedHtml, /<li>security security<\/li>/, 'mixed: stale security entry is painted');
  assert.match(mixedHtml, /<li>coverage coverage<\/li>/, 'mixed: undated coverage entry is painted');

  assert.equal(/\bString\(entry\)/.test(extractBlock(SOURCE)), false,
    'the Project Health block no longer coerces an evidence entry with String(entry)');
});

// ---------------------------------------------------------------------------
// Pre-fix sensitivity: the same forgeries leak on 46310499, zero leak now.
// ---------------------------------------------------------------------------
test('pre-fix sensitivity: 46310499 accepts every W524-O1/O2 forgery the fixed source refuses', (t) => {
  const old = loadPreFixChecker();
  assert.equal(typeof old.v7PhCheckedPayload, 'function', 'pre-fix checker loaded');
  assert.equal(old.v7PhCheckedPayload(clone(fixture), 'p1').error, undefined,
    'pre-fix accepts the coherent w478 baseline');
  accepted(clone(fixture), 'fixed accepts the coherent w478 baseline');

  const probes = [
    // --- W524-O1 coverage freshness / evidence -----------------------------
    ['coverage stale freshness nulled with rebalanced tally/state', () => forged('stale', (report) => {
      report.dimensions.coverage.freshness = null;
      report.freshness.staleEvidence = [];
      report.freshness.staleCount = 0;
      report.summary.staleEvidenceCount = 0;
      report.freshness.state = 'fresh';
    })],
    ['coverage undated freshness nulled with rebalanced tally/state', () => forged('undated', (report) => {
      report.dimensions.coverage.freshness = null;
      report.freshness.undatedEvidence = [];
      report.freshness.undatedCount = 0;
      report.summary.undatedEvidenceCount = 0;
      report.freshness.state = 'fresh';
    })],
    ['coverage future freshness nulled with rebalanced tally/state', () => forged('future', (report) => {
      report.dimensions.coverage.freshness = null;
      report.freshness.futureEvidence = [];
      report.freshness.futureCount = 0;
      report.summary.futureEvidenceCount = 0;
      report.freshness.state = 'fresh';
    })],
    ['coverage fresh freshness nulled with rebalanced fresh count', () => forged('healthy', (report) => {
      report.dimensions.coverage.freshness = null;
      report.freshness.freshEvidenceCount = 4;
    })],
    ['phantom fresh coverage on the w478 fixture', () => forgedFixture((report) => {
      report.dimensions.coverage.freshness = 'fresh';
      report.freshness.freshEvidenceCount = 3;
    })],
    ['phantom fresh coverage on coverage-missing', () => forged('coverage-missing', (report) => {
      report.dimensions.coverage.freshness = 'fresh';
      report.freshness.freshEvidenceCount = 5;
      report.freshness.state = 'fresh';
    })],
    ['coverage percent nulled while freshness stays fresh', () => forged('healthy', (report) => {
      report.dimensions.coverage.percent = null;
      report.summary.coveragePercent = null;
    })],
    ['coverage evidence removed while the dimension stays healthy', () => forged('healthy', (report) => {
      report.dimensions.coverage.percent = null;
      report.summary.coveragePercent = null;
      report.dimensions.coverage.freshness = null;
      report.freshness.freshEvidenceCount = 4;
    })],
    // --- W524-O1 security freshness / no-evidence fields --------------------
    ['security stale freshness nulled with rebalanced tally/state', () => forged('mixed-stale-undated', (report) => {
      report.dimensions.security.freshness = null;
      report.freshness.staleEvidence = [];
      report.freshness.staleCount = 0;
      report.summary.staleEvidenceCount = 0;
      report.freshness.state = 'unknown';
    })],
    ['security fresh freshness nulled with rebalanced fresh count', () => forged('healthy', (report) => {
      report.dimensions.security.freshness = null;
      report.freshness.freshEvidenceCount = 4;
    })],
    ['phantom fresh security on no-evidence', () => forged('no-evidence', (report) => {
      report.dimensions.security.freshness = 'fresh';
      report.freshness.freshEvidenceCount = 1;
      report.freshness.state = 'fresh';
    })],
    ['missing security evidence with posture passing', () => forged('no-evidence', (report) => {
      report.dimensions.security.posture = 'passing';
    })],
    ['missing security evidence with observedAt set', () => forged('no-evidence', (report) => {
      report.dimensions.security.observedAt = RECENT;
    })],
    ['missing security evidence with stale true', () => forged('no-evidence', (report) => {
      report.dimensions.security.stale = true;
    })],
    // --- W524-O1 CI current strict boolean ----------------------------------
    ['CI current string "true"', () => forged('healthy', (report) => {
      report.dimensions.ci.runs[0].current = 'true';
      report.freshness.freshEvidenceCount = 4;
    })],
    ['CI current number 1', () => forged('healthy', (report) => {
      report.dimensions.ci.runs[0].current = 1;
      report.freshness.freshEvidenceCount = 4;
    })],
    ['CI current number 0', () => forged('healthy', (report) => {
      report.dimensions.ci.runs[0].current = 0;
      report.freshness.freshEvidenceCount = 4;
    })],
    ['CI current null', () => forged('healthy', (report) => {
      report.dimensions.ci.runs[0].current = null;
      report.freshness.freshEvidenceCount = 4;
    })],
    ['CI current deleted', () => forged('healthy', (report) => {
      delete report.dimensions.ci.runs[0].current;
      report.freshness.freshEvidenceCount = 4;
    })],
    ['CI current object', () => forged('healthy', (report) => {
      report.dimensions.ci.runs[0].current = {};
      report.freshness.freshEvidenceCount = 4;
    })],
    // --- W524-O2 staleEvidence entries --------------------------------------
    ['staleEvidence [42]', () => withBucketEntry('stale', 'stale', 42)],
    ['staleEvidence [{}]', () => withBucketEntry('stale', 'stale', {})],
    ['staleEvidence [[\"x\"]]', () => withBucketEntry('stale', 'stale', ['x'])],
    ['staleEvidence [null]', () => withBucketEntry('stale', 'stale', null)],
    ['staleEvidence [\"evidence\"]', () => withBucketEntry('stale', 'stale', 'evidence')],
    ['staleEvidence partial forged record', () => withBucketEntry('stale', 'stale', {
      category: 'checks', id: 'forged-541', reason: 'forged',
    })],
    ['staleEvidence extra field', () => withBucketEntry('stale', 'stale', {
      ...clone(scenario('stale').report.freshness.staleEvidence[0]), extra: 'x',
    })],
    ['staleEvidence invalid category', () => withBucketEntry('stale', 'stale', {
      ...clone(scenario('stale').report.freshness.staleEvidence[0]), category: 'assets',
    })],
    ['staleEvidence observedAt null', () => withBucketEntry('stale', 'stale', {
      ...clone(scenario('stale').report.freshness.staleEvidence[0]), observedAt: null,
    })],
    ['staleEvidence ageHours negative', () => withBucketEntry('stale', 'stale', {
      ...clone(scenario('stale').report.freshness.staleEvidence[0]), ageHours: -1,
    })],
    ['staleEvidence missing reason', () => {
      const entry = clone(scenario('stale').report.freshness.staleEvidence[0]);
      delete entry.reason;
      return withBucketEntry('stale', 'stale', entry);
    }],
    // --- W524-O2 undatedEvidence entries ------------------------------------
    ['undatedEvidence [42]', () => withBucketEntry('undated', 'undated', 42)],
    ['undatedEvidence [{}]', () => withBucketEntry('undated', 'undated', {})],
    ['undatedEvidence observedAt set', () => withBucketEntry('undated', 'undated', {
      ...clone(scenario('undated').report.freshness.undatedEvidence[0]), observedAt: RECENT,
    })],
    ['undatedEvidence ageHours set', () => withBucketEntry('undated', 'undated', {
      ...clone(scenario('undated').report.freshness.undatedEvidence[0]), ageHours: 0,
    })],
    ['undatedEvidence wrong reason', () => withBucketEntry('undated', 'undated', {
      ...clone(scenario('undated').report.freshness.undatedEvidence[0]), reason: 'timestamp_in_future',
    })],
    ['undatedEvidence invalid category', () => withBucketEntry('undated', 'undated', {
      ...clone(scenario('undated').report.freshness.undatedEvidence[0]), category: 'nothing',
    })],
    // --- W524-O2 futureEvidence entries -------------------------------------
    ['futureEvidence [42]', () => withBucketEntry('future', 'future', 42)],
    ['futureEvidence [{}]', () => withBucketEntry('future', 'future', {})],
    ['futureEvidence ageHours set', () => withBucketEntry('future', 'future', {
      ...clone(scenario('future').report.freshness.futureEvidence[0]), ageHours: 0,
    })],
    ['futureEvidence observedAt null', () => withBucketEntry('future', 'future', {
      ...clone(scenario('future').report.freshness.futureEvidence[0]), observedAt: null,
    })],
    ['futureEvidence wrong reason', () => withBucketEntry('future', 'future', {
      ...clone(scenario('future').report.freshness.futureEvidence[0]), reason: 'evidence_older_than_policy',
    })],
    ['futureEvidence invalid category', () => withBucketEntry('future', 'future', {
      ...clone(scenario('future').report.freshness.futureEvidence[0]), category: 'nothing',
    })],
  ];

  const oldLeaks = [];
  const fixedLeaks = [];
  for (const [name, build] of probes) {
    if (!old.v7PhCheckedPayload(build(), 'p1').error) oldLeaks.push(name);
    if (!ph.v7PhCheckedPayload(build(), 'p1').error) fixedLeaks.push(name);
  }
  t.diagnostic(`pre-fix leaks ${oldLeaks.length}/${probes.length}; fixed leaks ${fixedLeaks.length}/${probes.length}`);
  assert.deepEqual(fixedLeaks, [], 'the fixed source refuses every W524-O1/O2 probe');
  assert.deepEqual(
    probes.map(([name]) => name).filter((name) => !oldLeaks.includes(name)),
    [],
    'the unfixed 46310499 source accepts every probe',
  );
  assert.equal(oldLeaks.length, probes.length,
    `pre-fix 46310499 leaks ${oldLeaks.length}/${probes.length}: ${oldLeaks.join(', ')}`);
});

// ---------------------------------------------------------------------------
// Recorded residuals / limits (not fixed, no source edits in this slice).
// ---------------------------------------------------------------------------
test('residual (pre-existing): evaluator delivery undated/future rows are shape-valid but the browser tally still rejects them', (t) => {
  const old = loadPreFixChecker();
  const undatedDelivery = realEnvelope((input) => { delete input.delivery.deliveries[0].deployedAt; });
  const futureDelivery = realEnvelope((input) => {
    input.delivery.deliveries[0].deployedAt = FUTURE;
  });

  for (const [label, item, bucket] of [
    ['undated', undatedDelivery, 'undated'],
    ['future', futureDelivery, 'future'],
  ]) {
    const report = item.report;
    assert.equal(report.freshness[`${bucket}Count`], 1, `delivery ${label}: evaluator count`);
    assert.equal(report.freshness[`${bucket}Evidence`].length, 1, `delivery ${label}: evaluator array`);
    const entry = report.freshness[`${bucket}Evidence`][0];
    assert.equal(entry.category, 'delivery', `delivery ${label}: evaluator category`);
    assert.deepEqual(Object.keys(entry).sort(), [...ENTRY_FIELDS].sort(),
      `delivery ${label}: evaluator entry has exactly the five fields`);
    assert.equal(ph.v7PhFreshnessEvidenceOk(entry, bucket), true,
      `delivery ${label}: the new entry shape validator accepts the evaluator's delivery entry`);
    assert.equal(ph.v7PhCheckedPayload(clone(item.envelope), 'p1').error?.code, 'ui/unexpected-shape',
      `delivery ${label}: the full report is still rejected by the browser checker`);
    assert.equal(old.v7PhCheckedPayload(clone(item.envelope), 'p1')?.error?.code, 'ui/unexpected-shape',
      `delivery ${label}: 46310499 also rejects it — pre-existing, not introduced by SW-532`);
    assert.match(ph.v7PhViewHtml(clone(item.envelope)), /<li>delivery delivery-1<\/li>/,
      `delivery ${label}: the view itself still renders the entry safely`);
  }
  t.diagnostic('delivery-category undated/future tally residual: evaluator entries shape-valid, full report rejected by current and 46310499; pre-existing, out of SW-532 scope');
});

test('residual observation W541-O1: CI current is boolean but not tied to latest-per-workflow, so current:false can hide a stale run', (t) => {
  const staleCi = realEnvelope((input) => { input.ci.runs[0].completedAt = OLD; });
  assert.equal(staleCi.report.freshness.state, 'stale');
  assert.equal(staleCi.report.freshness.staleCount, 1);
  assert.ok(staleCi.report.reasons.some((reason) => reason.code === 'ci_evidence_stale'));
  accepted(clone(staleCi.envelope), 'coherent stale-CI evaluator report');

  // W524-O1's stated requirement (current strictly boolean) is met; however a
  // boolean false is accepted without any proof that it is the latest run.
  const hidden = forgedFrom(staleCi.envelope, (report) => {
    report.dimensions.ci.runs[0].current = false;
    report.freshness.staleEvidence = [];
    report.freshness.staleCount = 0;
    report.summary.staleEvidenceCount = 0;
    report.freshness.state = 'fresh';
  });
  accepted(hidden, 'stale CI run relabelled current:false with stale row/counter/state rebalanced');

  const emptied = forged('healthy', (report) => {
    report.dimensions.ci.runs = [];
    report.freshness.freshEvidenceCount = 4;
  });
  accepted(emptied, 'healthy CI runs emptied with fresh count lowered to 4');

  t.diagnostic('W541-O1 residual: CI current type is strict boolean, but latest-per-workflow/current-run consistency is not enforced; a stale CI run can be hidden by current:false with a rebalanced tally (defense-in-depth, not fixed)');
});

test('limit (documented): evidence entries are shape-validated only, not cross-matched to dimension detail rows', (t) => {
  const real = scenario('stale').report.freshness.staleEvidence[0];
  accepted(withBucketEntry('stale', 'stale', { ...real, category: 'checks', id: 'invented-541' }),
    'shape-valid stale entry with a different allowed category/id');
  t.diagnostic('documented SW-532 limit #2 confirmed: shape-valid entry category/id are not cross-matched to the stale dimension detail (ageHours is not recomputed either)');
});

// SW-532 / P1-08 / H05 — Project Health UI freshness low findings
// (W524-O1, W524-O2) from the SW-524 independent validation.
//
// W524-O1: coverage/security freshness was only read from
//   dimensions.coverage.freshness / dimensions.security.freshness and skipped
//   when null/undefined, and CI contributed only when current === true.
//   A real stale evaluator report could be made to paint "fresh 4 / stale 0"
//   by nulling coverage freshness; the missing w478 coverage could be given a
//   phantom fresh observation. Now freshness must be non-null exactly when the
//   dimension carries usable evidence (coverage.percent is set / security has
//   no security_evidence_missing reason), must agree with its own
//   observedAt/ageHours/stale fields, and CI current must be a boolean.
// W524-O2: staleEvidence/undatedEvidence/futureEvidence entries were never
//   shape-validated, so [42], [{}], a partial forged record or [['x']] was
//   accepted and the view painted String(entry) (<li>42</li>). Now every
//   entry is a record with exactly the evaluator's five fields
//   (category, id, observedAt, ageHours, reason) whose value shapes match the
//   bucket, and the view only renders string-typed fields.
//
// The checker is the REAL Project Health block of
// apps/local-runtime/src/v3-client.js loaded into a Node VM; coherent positive
// reports come from the REAL evaluateProjectHealth evaluator. The unfixed
// 46310499 block is loaded via `git show` only to show the probes leak before
// this fix. VM/static only: no browser, network or credentials.
//
// Default run (from apps/local-runtime):
//   node --test test/v10-p108-project-health-ui-freshness-lows.test.js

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

// ---------------------------------------------------------------------------
// Real evaluator fixtures (synthetic inputs, shipped evaluator, injected clock).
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
    limitations: ['Synthetic Project Health fixture produced by the real evaluator; no route was called.'],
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

function forgedScenario(name, mutateReport) {
  const payload = clone(scenario(name).envelope);
  mutateReport(payload.report, payload);
  return payload;
}

function forgedFixture(mutateReport) {
  const payload = clone(fixture);
  mutateReport(payload.report, payload);
  return payload;
}

const EVIDENCE_FIELDS = ['category', 'id', 'observedAt', 'ageHours', 'reason'];

// ---------------------------------------------------------------------------
// Positive controls — the fix must not over-reject any coherent real report.
// ---------------------------------------------------------------------------
test('positive controls: w478 fixture and all nine coherent real-evaluator scenarios are accepted with honest freshness', () => {
  accepted(clone(fixture), 'w478 fixture');
  const expected = {
    healthy: ['healthy', 'fresh'],
    degraded: ['degraded', 'fresh'],
    'coverage-missing': ['unknown', 'fresh'],
    'no-evidence': ['unknown', 'unknown'],
    stale: ['degraded', 'stale'],
    undated: ['unknown', 'unknown'],
    future: ['unknown', 'stale'],
    'mixed-stale-undated': ['unhealthy', 'stale'],
    'two-ci-runs': ['healthy', 'fresh'],
  };
  for (const [name, { report, envelope }] of SCENARIOS) {
    accepted(clone(envelope), `${name} evaluator report`);
    assert.equal(report.status, expected[name][0], `${name}: status`);
    assert.equal(report.freshness.state, expected[name][1], `${name}: freshness state`);
    for (const bucket of ['staleEvidence', 'undatedEvidence', 'futureEvidence']) {
      for (const entry of report.freshness[bucket]) {
        assert.deepEqual(Object.keys(entry).sort(), [...EVIDENCE_FIELDS].sort(), `${name}: ${bucket} entry has exactly the evaluator fields`);
      }
    }
  }

  // Coverage/security freshness is non-null iff the report shows that evidence.
  const healthy = scenario('healthy').report;
  assert.equal(healthy.dimensions.coverage.freshness, 'fresh');
  assert.equal(healthy.dimensions.security.freshness, 'fresh');
  const missing = scenario('coverage-missing').report;
  assert.equal(missing.dimensions.coverage.percent, null);
  assert.equal(missing.dimensions.coverage.freshness, null);
  assert.equal(missing.dimensions.security.freshness, 'fresh');
  const none = scenario('no-evidence').report;
  assert.equal(none.dimensions.coverage.freshness, null);
  assert.equal(none.dimensions.security.freshness, null);
  assert.ok(none.dimensions.security.reasonCodes.includes('security_evidence_missing'));
  assert.equal(fixture.report.dimensions.coverage.freshness, null);
  assert.equal(fixture.report.dimensions.security.freshness, null);
});

test('positive controls: evaluator reports with present-but-empty security and invalid coverage stay accepted', () => {
  // A supplied security record with no posture/time is still evidence: the
  // evaluator gives it freshness "undated" and security_evidence_undated,
  // never security_evidence_missing.
  const emptySecurity = realEnvelope((input) => { input.security = {}; });
  assert.equal(emptySecurity.report.dimensions.security.freshness, 'undated');
  assert.ok(emptySecurity.report.dimensions.security.reasonCodes.includes('security_evidence_undated'));
  assert.equal(emptySecurity.report.dimensions.security.reasonCodes.includes('security_evidence_missing'), false);
  accepted(clone(emptySecurity.envelope), 'present-but-empty security evidence is undated, not missing');

  // Coverage supplied with an invalid percent is honestly no evidence
  // (coverage_invalid, percent null, freshness null).
  const invalidCoverage = realEnvelope((input) => { input.coverage = { percent: 150, observedAt: RECENT }; });
  assert.equal(invalidCoverage.report.dimensions.coverage.percent, null);
  assert.equal(invalidCoverage.report.dimensions.coverage.freshness, null);
  assert.ok(invalidCoverage.report.dimensions.coverage.reasonCodes.includes('coverage_invalid'));
  accepted(clone(invalidCoverage.envelope), 'invalid coverage is honestly null freshness');
});

// ---------------------------------------------------------------------------
// W524-O1 — coverage freshness / evidence equivalence and observation shape.
// ---------------------------------------------------------------------------
test('W524-O1: nulling coverage freshness or inventing it on missing coverage is refused', () => {
  const stale = scenario('stale');
  assert.equal(stale.report.dimensions.coverage.freshness, 'stale');
  assert.equal(stale.report.freshness.staleCount, 1);
  accepted(clone(stale.envelope), 'coherent stale evaluator report');

  // The original W524-O1 probe: null freshness + drop the stale audit row and
  // count + call state fresh. The coverage detail still shows stale/observedAt.
  rejection(forgedScenario('stale', (report) => {
    report.dimensions.coverage.freshness = null;
    report.freshness.staleEvidence = [];
    report.freshness.staleCount = 0;
    report.summary.staleEvidenceCount = 0;
    report.freshness.state = 'fresh';
  }), 'nulled coverage freshness drops a real stale observation');

  // Even with only the freshness field nulled (counts left as the evaluator
  // produced them) the report is refused.
  rejection(forgedScenario('stale', (report) => {
    report.dimensions.coverage.freshness = null;
  }), 'coverage freshness null while the stale row/count is still present');

  // Phantom fresh coverage on the w478 fixture (coverage missing, percent
  // null, freshness null) is the reverse forgery from W524-O1.
  rejection(forgedFixture((report) => {
    report.dimensions.coverage.freshness = 'fresh';
    report.freshness.freshEvidenceCount = 3;
  }), 'phantom fresh coverage on the missing-coverage w478 fixture');

  // Same phantom on the real evaluator coverage-missing scenario (the now
  // stale-proof evaluator has fresh 4 -> 5).
  rejection(forgedScenario('coverage-missing', (report) => {
    report.dimensions.coverage.freshness = 'fresh';
    report.freshness.freshEvidenceCount = 5;
  }), 'phantom fresh coverage on the coverage-missing evaluator report');

  // Coverage evidence (percent set) with freshness forced null.
  rejection(forgedScenario('healthy', (report) => {
    report.dimensions.coverage.freshness = null;
    report.freshness.freshEvidenceCount = 4;
  }), 'coverage percent set but freshness null');

  // Coverage evidence cannot keep freshness while percent is removed.
  rejection(forgedScenario('healthy', (report) => {
    report.dimensions.coverage.percent = null;
    report.summary.coveragePercent = null;
  }), 'coverage percent null while freshness is still fresh');
});

test('W524-O1: coverage observation fields must match its freshness state', () => {
  // fresh/stale require observedAt and a non-negative finite ageHours
  rejection(forgedScenario('healthy', (report) => {
    report.dimensions.coverage.observedAt = null;
  }), 'fresh coverage with observedAt null');
  rejection(forgedScenario('healthy', (report) => {
    delete report.dimensions.coverage.ageHours;
  }), 'fresh coverage with ageHours missing');
  rejection(forgedScenario('stale', (report) => {
    report.dimensions.coverage.stale = false;
  }), 'stale coverage whose stale flag says false');
  rejection(forgedScenario('stale', (report) => {
    report.dimensions.coverage.ageHours = -1;
  }), 'stale coverage with negative ageHours');
  // undated has neither observedAt nor ageHours
  rejection(forgedScenario('undated', (report) => {
    report.dimensions.coverage.observedAt = RECENT;
  }), 'undated coverage with an observedAt');
  rejection(forgedScenario('undated', (report) => {
    report.dimensions.coverage.ageHours = 0;
  }), 'undated coverage with an ageHours');
  // future has observedAt but no ageHours
  rejection(forgedScenario('future', (report) => {
    report.dimensions.coverage.ageHours = 0;
  }), 'future coverage with an ageHours');
  rejection(forgedScenario('future', (report) => {
    report.dimensions.coverage.observedAt = null;
  }), 'future coverage with observedAt null');
});

// ---------------------------------------------------------------------------
// W524-O1 — security freshness / evidence equivalence.
// ---------------------------------------------------------------------------
test('W524-O1: security freshness can be neither nulled to hide stale evidence nor invented without evidence', () => {
  const healthy = scenario('healthy');
  assert.equal(healthy.report.dimensions.security.freshness, 'fresh');
  accepted(clone(healthy.envelope), 'coherent healthy evaluator report');

  rejection(forgedScenario('healthy', (report) => {
    report.dimensions.security.freshness = null;
    report.freshness.freshEvidenceCount = 4;
  }), 'healthy security evidence with freshness nulled');

  // Mixed stale/undated report: security is the only stale observation.
  const mixed = scenario('mixed-stale-undated');
  assert.equal(mixed.report.dimensions.security.freshness, 'stale');
  assert.deepEqual(mixed.report.freshness.staleEvidence.map((entry) => entry.category), ['security']);
  rejection(forgedScenario('mixed-stale-undated', (report) => {
    report.dimensions.security.freshness = null;
    report.freshness.staleEvidence = [];
    report.freshness.staleCount = 0;
    report.summary.staleEvidenceCount = 0;
    report.freshness.state = 'unknown';
  }), 'nulled security freshness hides the stale security observation');

  // No-evidence report: security has reason security_evidence_missing, so a
  // phantom fresh observation (and a phantom posture) is refused.
  accepted(clone(scenario('no-evidence').envelope), 'honest no-evidence evaluator report');
  rejection(forgedScenario('no-evidence', (report) => {
    report.dimensions.security.freshness = 'fresh';
    report.freshness.freshEvidenceCount = 1;
    report.freshness.state = 'fresh';
  }), 'phantom fresh security observation with security_evidence_missing');
  rejection(forgedScenario('no-evidence', (report) => {
    report.dimensions.security.posture = 'passing';
  }), 'missing security evidence cannot claim a passing posture');

  // No-evidence branch also refuses a stale flag/observedAt left behind.
  rejection(forgedScenario('no-evidence', (report) => {
    report.dimensions.security.stale = true;
  }), 'missing security evidence with stale true');
  rejection(forgedScenario('no-evidence', (report) => {
    report.dimensions.security.observedAt = RECENT;
  }), 'missing security evidence with an observedAt');
});

// ---------------------------------------------------------------------------
// W524-O1 — CI current must be a boolean, not only "=== true".
// ---------------------------------------------------------------------------
test('W524-O1: CI run current must be a boolean', () => {
  const healthy = scenario('healthy');
  assert.equal(typeof healthy.report.dimensions.ci.runs[0].current, 'boolean');
  accepted(clone(healthy.envelope), 'coherent healthy evaluator report');

  for (const [name, current] of [
    ['string "true"', 'true'],
    ['number 1', 1],
    ['number 0', 0],
    ['null', null],
    ['empty string', ''],
    ['object', {}],
  ]) {
    rejection(forgedScenario('healthy', (report) => {
      report.dimensions.ci.runs[0].current = current;
      report.freshness.freshEvidenceCount = 4;
    }), `CI run current = ${name}`);
  }

  rejection(forgedScenario('healthy', (report) => {
    delete report.dimensions.ci.runs[0].current;
    report.freshness.freshEvidenceCount = 4;
  }), 'CI run current deleted');
});

// ---------------------------------------------------------------------------
// W524-O2 — freshness evidence entry shape validation.
// ---------------------------------------------------------------------------
test('W524-O2: every staleEvidence entry must be a record with the five evaluator fields in stale shape', () => {
  const real = scenario('stale').report.freshness.staleEvidence[0];
  assert.deepEqual(Object.keys(real).sort(), [...EVIDENCE_FIELDS].sort());
  assert.ok(real.category && real.id && typeof real.reason === 'string');

  const malformed = [
    ['number 42', 42],
    ['string', 'evidence'],
    ['null', null],
    ['array', ['x']],
    ['empty object', {}],
    ['partial forged record', { category: 'checks', id: 'forged-524', reason: 'forged' }],
    ['extra field', { ...real, extra: 'x' }],
    ['invalid category', { ...real, category: 'assets' }],
    ['delivery category in stale bucket', { ...real, category: 'delivery', id: 'delivery-1' }],
    ['empty id', { ...real, id: '' }],
    ['numeric id', { ...real, id: 42 }],
    ['forged reason', { ...real, reason: 'forged' }],
    ['future reason in stale bucket', { ...real, reason: 'timestamp_in_future' }],
    ['observedAt null', { ...real, observedAt: null }],
    ['invalid observedAt', { ...real, observedAt: 'not-a-date' }],
    ['ageHours null', { ...real, ageHours: null }],
    ['ageHours string', { ...real, ageHours: '50' }],
    ['ageHours negative', { ...real, ageHours: -1 }],
  ];
  for (const field of EVIDENCE_FIELDS) {
    const missing = clone(real);
    delete missing[field];
    malformed.push([`missing ${field}`, missing]);
  }

  for (const [name, entry] of malformed) {
    const payload = clone(scenario('stale').envelope);
    payload.report.freshness.staleEvidence = [entry];
    assert.equal(payload.report.freshness.staleEvidence.length, payload.report.freshness.staleCount,
      `${name}: length still equals staleCount`);
    rejection(payload, `W524-O2 staleEvidence ${name}`);
  }

  // A correct-shape stale entry is still accepted and painted safely.
  const html = ph.v7PhViewHtml(clone(scenario('stale').envelope));
  assert.match(html, new RegExp(`<li>${real.category} ${real.id}</li>`), 'real stale entry text is painted');
});

test('W524-O2: undatedEvidence and futureEvidence entries are validated too', () => {
  const undatedReal = scenario('undated').report.freshness.undatedEvidence[0];
  assert.deepEqual(Object.keys(undatedReal).sort(), [...EVIDENCE_FIELDS].sort());
  assert.equal(undatedReal.observedAt, null);
  assert.equal(undatedReal.ageHours, null);

  const undatedBad = [
    ['number 42', 42],
    ['empty object', {}],
    ['array', ['x']],
    ['stale-shaped entry', { category: 'coverage', id: 'coverage', observedAt: OLD, ageHours: 50, reason: 'evidence_older_than_policy' }],
    ['observedAt set', { ...undatedReal, observedAt: RECENT }],
    ['ageHours set', { ...undatedReal, ageHours: 0 }],
    ['wrong reason', { ...undatedReal, reason: 'timestamp_in_future' }],
    ['invalid category', { ...undatedReal, category: 'nothing' }],
    ['missing reason', (() => { const entry = clone(undatedReal); delete entry.reason; return entry; })()],
  ];
  for (const [name, entry] of undatedBad) {
    const payload = clone(scenario('undated').envelope);
    payload.report.freshness.undatedEvidence = [entry];
    rejection(payload, `W524-O2 undatedEvidence ${name}`);
  }

  const futureReal = scenario('future').report.freshness.futureEvidence[0];
  assert.deepEqual(Object.keys(futureReal).sort(), [...EVIDENCE_FIELDS].sort());
  assert.equal(futureReal.ageHours, null);
  const futureBad = [
    ['number 42', 42],
    ['empty object', {}],
    ['array', ['x']],
    ['undated-shaped entry', { category: 'coverage', id: 'coverage', observedAt: null, ageHours: null, reason: 'timestamp_missing_or_invalid' }],
    ['observedAt null', { ...futureReal, observedAt: null }],
    ['ageHours set', { ...futureReal, ageHours: 0 }],
    ['wrong reason', { ...futureReal, reason: 'evidence_older_than_policy' }],
    ['invalid category', { ...futureReal, category: 'nothing' }],
    ['missing category', (() => { const entry = clone(futureReal); delete entry.category; return entry; })()],
  ];
  for (const [name, entry] of futureBad) {
    const payload = clone(scenario('future').envelope);
    payload.report.freshness.futureEvidence = [entry];
    rejection(payload, `W524-O2 futureEvidence ${name}`);
  }

  accepted(clone(scenario('undated').envelope), 'coherent undated evaluator report');
  accepted(clone(scenario('future').envelope), 'coherent future evaluator report');
});

test('W524-O2: the view renders only string-typed fields, never String(entry)', () => {
  const painted = clone(scenario('stale').envelope);
  painted.report.freshness.staleEvidence = [42];
  const primitiveHtml = ph.v7PhViewHtml(painted);
  assert.match(primitiveHtml, /data-v7ph-freshness-issues="1"/, 'the forged entry list is still rendered');
  assert.doesNotMatch(primitiveHtml, /<li>42<\/li>/, 'a primitive entry is not coerced into list text');
  assert.match(primitiveHtml, /<li>unrecognized evidence entry<\/li>/, 'safe placeholder is rendered instead');

  const weird = clone(scenario('stale').envelope);
  weird.report.freshness.staleEvidence = [{ category: 42, id: {}, reason: ['x'] }];
  const weirdHtml = ph.v7PhViewHtml(weird);
  assert.doesNotMatch(weirdHtml, /\[object Object\]/, 'object fields are never stringified');
  assert.doesNotMatch(weirdHtml, /<li>42<\/li>/, 'numeric fields are not rendered');
  assert.match(weirdHtml, /<li>evidence<\/li>/, 'non-string category falls back to the fixed word evidence');

  const block = extractBlock(SOURCE);
  assert.equal(/String\(entry\)/.test(block), false, 'the Project Health block no longer coerces an evidence entry with String(entry)');
});

// ---------------------------------------------------------------------------
// Pre-fix sensitivity: the same probes leak on 46310499 and are refused now.
// ---------------------------------------------------------------------------
test('pre-fix sensitivity: 46310499 accepts the W524-O1/O2 forgeries while the fixed source refuses all of them', (t) => {
  const oldSource = execFileSync('git', ['show', `${PRE_FIX_COMMIT}:apps/local-runtime/src/v3-client.js`], {
    cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  const old = loadChecker(oldSource);
  assert.equal(old.v7PhCheckedPayload(clone(fixture), 'p1').error, undefined, 'pre-fix accepts the coherent w478 baseline');
  accepted(clone(fixture), 'fixed accepts the coherent w478 baseline');

  const probes = [
    ['W524-O1 nulled coverage freshness', () => forgedScenario('stale', (report) => {
      report.dimensions.coverage.freshness = null;
      report.freshness.staleEvidence = [];
      report.freshness.staleCount = 0;
      report.summary.staleEvidenceCount = 0;
      report.freshness.state = 'fresh';
    })],
    ['W524-O1 phantom coverage freshness', () => forgedFixture((report) => {
      report.dimensions.coverage.freshness = 'fresh';
      report.freshness.freshEvidenceCount = 3;
    })],
    ['W524-O1 nulled security freshness', () => forgedScenario('mixed-stale-undated', (report) => {
      report.dimensions.security.freshness = null;
      report.freshness.staleEvidence = [];
      report.freshness.staleCount = 0;
      report.summary.staleEvidenceCount = 0;
      report.freshness.state = 'unknown';
    })],
    ['W524-O1 phantom security freshness', () => forgedScenario('no-evidence', (report) => {
      report.dimensions.security.freshness = 'fresh';
      report.freshness.freshEvidenceCount = 1;
      report.freshness.state = 'fresh';
    })],
    ['W524-O1 CI current string "true"', () => forgedScenario('healthy', (report) => {
      report.dimensions.ci.runs[0].current = 'true';
      report.freshness.freshEvidenceCount = 4;
    })],
    ['W524-O2 staleEvidence [42]', () => forgedScenario('stale', (report) => {
      report.freshness.staleEvidence = [42];
    })],
    ['W524-O2 staleEvidence [{}]', () => forgedScenario('stale', (report) => {
      report.freshness.staleEvidence = [{}];
    })],
    ['W524-O2 staleEvidence partial forged record', () => forgedScenario('stale', (report) => {
      report.freshness.staleEvidence = [{ category: 'checks', id: 'forged-524', reason: 'forged' }];
    })],
    ['W524-O2 staleEvidence [["x"]]', () => forgedScenario('stale', (report) => {
      report.freshness.staleEvidence = [['x']];
    })],
    ['W524-O2 undatedEvidence [42]', () => forgedScenario('undated', (report) => {
      report.freshness.undatedEvidence = [42];
    })],
    ['W524-O2 futureEvidence [42]', () => forgedScenario('future', (report) => {
      report.freshness.futureEvidence = [42];
    })],
  ];

  const oldLeaks = [];
  const fixedLeaks = [];
  for (const [name, build] of probes) {
    const oldPayload = build();
    if (!old.v7PhCheckedPayload(oldPayload, 'p1').error) oldLeaks.push(name);
    const fixedPayload = build();
    if (!ph.v7PhCheckedPayload(fixedPayload, 'p1').error) fixedLeaks.push(name);
  }
  t.diagnostic(`pre-fix leaks ${oldLeaks.length}/${probes.length}; fixed leaks ${fixedLeaks.length}/${probes.length}`);
  assert.deepEqual(fixedLeaks, [], 'the fixed source refuses every W524-O1/O2 probe');
  assert.equal(oldLeaks.length, probes.length,
    `pre-fix 46310499 accepts every probe (leaked ${oldLeaks.length}/${probes.length})`);
});

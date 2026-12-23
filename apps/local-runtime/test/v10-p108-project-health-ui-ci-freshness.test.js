// SW-548 / P1-08 / H05 — Project Health UI CI current + delivery freshness tally
//
// W541-O1: CI current was a strict boolean but was not tied to the
//   evaluator's latest-per-workflow selection or to the CI counts. A stale
//   latest run could be relabelled current:false (with the stale row/count
//   cleared and state fresh) and still pass; an older run could be made
//   current; two runs in one workflow could both be current; counts.currentRuns
//   could disagree with the flags; and a healthy report could keep fresh
//   evidence with dimensions.ci.runs=[] and no ci_evidence_missing. Now the
//   checker mirrors evaluateCi: group by workflow, pick the latest observedAt
//   (null first, equal timestamps by greater run id), require exactly one
//   current per workflow and that it is that latest run, tie counts.runs /
//   workflows / currentRuns / superseded / stale / undated / future to that
//   selection, and tie an empty run list to ci_evidence_missing.
// Delivery tally residual: the evaluator registers undated/future delivery
//   rows in freshness evidence/counts, but the browser tally ignored them and
//   rejected every real evaluator report carrying one. Now delivery rows
//   contribute undated (observedAt null) or future (observedAt > evaluatedAt)
//   only, mirroring evaluateDelivery, and the delivery detail counters must
//   agree.
//
// The checker is the REAL Project Health block of
// apps/local-runtime/src/v3-client.js loaded into a Node VM; positive reports
// come from the REAL evaluateProjectHealth evaluator. ac8a380f (this branch's
// base) is loaded only as the pre-fix sensitivity baseline. VM/static only: no
// browser, network or credentials.
//
// Default run (from apps/local-runtime):
//   node --test test/v10-p108-project-health-ui-ci-freshness.test.js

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

const BASE = realEnvelope();
const STALE_CI = realEnvelope((input) => { input.ci.runs[0].completedAt = OLD; });
const TWO_RUN = realEnvelope((input) => {
  input.ci.runs = [
    { id: 'ci-build-old', workflow: 'build', mandatory: true, status: 'success', completedAt: OLD },
    { id: 'ci-build-new', workflow: 'build', mandatory: true, status: 'success', completedAt: RECENT },
  ];
});
const MULTI_WORKFLOW = realEnvelope((input) => {
  input.ci.runs = [
    { id: 'ci-build-old', workflow: 'build', mandatory: true, status: 'success', completedAt: OLD },
    { id: 'ci-build-new', workflow: 'build', mandatory: true, status: 'success', completedAt: RECENT },
    { id: 'ci-test-old', workflow: 'tests', mandatory: true, status: 'success', completedAt: OLD },
    { id: 'ci-test-new', workflow: 'tests', mandatory: true, status: 'success', completedAt: RECENT },
    { id: 'ci-lint', workflow: 'lint', mandatory: true, status: 'success', completedAt: OLD },
  ];
});
const TIE_ID = realEnvelope((input) => {
  input.ci.runs = [
    { id: 'ci-a', workflow: 'build', mandatory: true, status: 'success', completedAt: RECENT },
    { id: 'ci-z', workflow: 'build', mandatory: true, status: 'success', completedAt: RECENT },
  ];
});
const TIE_DUPLICATE = realEnvelope((input) => {
  input.ci.runs = [
    { id: 'ci-same', workflow: 'build', mandatory: true, status: 'success', completedAt: RECENT },
    { id: 'ci-same', workflow: 'build', mandatory: true, status: 'success', completedAt: RECENT },
  ];
});
const CI_UNDATED = realEnvelope((input) => { delete input.ci.runs[0].completedAt; });
const CI_FUTURE = realEnvelope((input) => { input.ci.runs[0].completedAt = FUTURE; });
const CI_EMPTY = realEnvelope((input) => { input.ci.runs = []; });
const NO_EVIDENCE = realEnvelope((input) => {
  for (const key of ['ci', 'checks', 'risks', 'delivery', 'dependencies', 'coverage', 'security']) delete input[key];
});

const DELIVERY_UNDATED = realEnvelope((input) => { delete input.delivery.deliveries[0].deployedAt; });
const DELIVERY_FUTURE = realEnvelope((input) => { input.delivery.deliveries[0].deployedAt = FUTURE; });
const DELIVERY_OLD = realEnvelope((input) => { input.delivery.deliveries[0].deployedAt = OLD; });
const DELIVERY_MIXED = realEnvelope((input) => {
  input.delivery.deliveries.push(
    { id: 'delivery-2', version: '1.4.1', status: 'succeeded' },
    { id: 'delivery-3', version: '1.4.2', status: 'succeeded', deployedAt: FUTURE },
  );
});
const DELIVERY_UNDATED_ONLY = realEnvelope((input) => {
  for (const key of ['ci', 'checks', 'risks', 'dependencies', 'coverage', 'security']) delete input[key];
  input.delivery.deliveries = [{ id: 'delivery-undated', version: '1.4.3', status: 'succeeded' }];
});
const DELIVERY_FUTURE_ONLY = realEnvelope((input) => {
  for (const key of ['ci', 'checks', 'risks', 'dependencies', 'coverage', 'security']) delete input[key];
  input.delivery.deliveries = [{ id: 'delivery-future', version: '1.4.4', status: 'succeeded', deployedAt: FUTURE }];
});

// ---------------------------------------------------------------------------
// Positive controls — every coherent real-evaluator shape stays accepted.
// ---------------------------------------------------------------------------
test('positive: coherent real-evaluator CI reports keep latest-per-workflow current flags and are accepted', () => {
  for (const [name, item] of [
    ['healthy baseline', BASE],
    ['stale current CI', STALE_CI],
    ['two runs in one workflow', TWO_RUN],
    ['three workflows with superseded runs', MULTI_WORKFLOW],
    ['equal timestamp broken by greater run id', TIE_ID],
    ['equal timestamp and equal run id', TIE_DUPLICATE],
    ['undated CI run', CI_UNDATED],
    ['future CI run', CI_FUTURE],
    ['empty CI run list', CI_EMPTY],
    ['no evidence', NO_EVIDENCE],
  ]) accepted(clone(item.envelope), `${name} real evaluator report`);

  accepted(clone(fixture), 'unchanged w478 fixture');
  assert.equal(fixture.report.freshness.freshEvidenceCount, 2, 'w478 fixture fresh count');
  assert.equal(fixture.report.dimensions.ci.runs.length, 0, 'w478 fixture has empty CI runs');
  assert.ok(fixture.report.dimensions.ci.reasonCodes.includes('ci_evidence_missing'), 'w478 fixture has honest missing CI evidence');

  const multi = MULTI_WORKFLOW.report;
  assert.deepEqual(
    multi.dimensions.ci.runs.filter((run) => run.current).map((run) => `${run.workflow}:${run.id}`).sort(),
    ['build:ci-build-new', 'lint:ci-lint', 'tests:ci-test-new'],
    'exactly the latest run per workflow is current',
  );
  assert.equal(multi.dimensions.ci.counts.runs, 5, 'CI counts.runs');
  assert.equal(multi.dimensions.ci.counts.workflows, 3, 'CI counts.workflows');
  assert.equal(multi.dimensions.ci.counts.currentRuns, 3, 'CI counts.currentRuns');
  assert.equal(multi.dimensions.ci.counts.superseded, 2, 'CI counts.superseded');
  assert.equal(multi.dimensions.ci.counts.stale, 1, 'CI counts.stale');
  assert.deepEqual(
    {
      fresh: multi.freshness.freshEvidenceCount, stale: multi.freshness.staleCount,
      undated: multi.freshness.undatedCount, future: multi.freshness.futureCount,
    },
    { fresh: 6, stale: 1, undated: 0, future: 0 },
    'multi-workflow evaluator tally counts two fresh current runs plus the four other fresh observations and one stale current run',
  );

  assert.deepEqual(TIE_ID.report.dimensions.ci.runs.filter((run) => run.current).map((run) => run.id),
    ['ci-z'], 'equal timestamps: greater run id is current');
  assert.equal(TIE_DUPLICATE.report.dimensions.ci.runs.filter((run) => run.current).length, 1,
    'equal timestamp and equal run id: the evaluator still marks exactly one run current');
  assert.equal(CI_UNDATED.report.freshness.undatedCount, 1, 'undated CI contributes one undated observation');
  assert.equal(CI_UNDATED.report.dimensions.ci.counts.undated, 1, 'undated CI count');
  assert.equal(CI_FUTURE.report.freshness.futureCount, 1, 'future CI contributes one future observation');
  assert.equal(CI_FUTURE.report.dimensions.ci.counts.future, 1, 'future CI count');
  assert.deepEqual(CI_EMPTY.report.dimensions.ci.counts, {
    runs: 0, workflows: 0, currentRuns: 0, failedMandatory: 0, failedOptional: 0,
    pendingMandatory: 0, pendingOptional: 0, unknownMandatory: 0, stale: 0,
    undated: 0, future: 0, superseded: 0,
  }, 'empty CI has all-zero counts');
  assert.equal(CI_EMPTY.report.freshness.freshEvidenceCount, 4, 'empty CI contributes no fresh observation');
  assert.ok(CI_EMPTY.report.dimensions.ci.reasonCodes.includes('ci_evidence_missing'), 'empty CI is honestly missing');
});

test('positive: real evaluator delivery undated/future reports are accepted with matching tally and view', () => {
  for (const [name, item, expected, state] of [
    ['delivery undated', DELIVERY_UNDATED, { fresh: 5, stale: 0, undated: 1, future: 0 }, 'unknown'],
    ['delivery future', DELIVERY_FUTURE, { fresh: 5, stale: 0, undated: 0, future: 1 }, 'stale'],
    ['delivery undated and future', DELIVERY_MIXED, { fresh: 5, stale: 0, undated: 1, future: 1 }, 'stale'],
    ['delivery old and dated', DELIVERY_OLD, { fresh: 5, stale: 0, undated: 0, future: 0 }, 'fresh'],
    ['delivery only, undated', DELIVERY_UNDATED_ONLY, { fresh: 0, stale: 0, undated: 1, future: 0 }, 'unknown'],
    ['delivery only, future', DELIVERY_FUTURE_ONLY, { fresh: 0, stale: 0, undated: 0, future: 1 }, 'stale'],
  ]) {
    accepted(clone(item.envelope), `${name} real evaluator report`);
    const report = item.report;
    assert.deepEqual({
      fresh: report.freshness.freshEvidenceCount, stale: report.freshness.staleCount,
      undated: report.freshness.undatedCount, future: report.freshness.futureCount,
    }, expected, `${name}: evaluator tally`);
    assert.equal(report.freshness.state, state, `${name}: evaluator freshness state`);
    assert.equal(report.dimensions.delivery.counts.undated, expected.undated, `${name}: delivery counts.undated`);
    assert.equal(report.dimensions.delivery.counts.future, expected.future, `${name}: delivery counts.future`);
  }

  for (const [name, item, id] of [
    ['delivery undated', DELIVERY_UNDATED, 'delivery-1'],
    ['delivery future', DELIVERY_FUTURE, 'delivery-1'],
    ['delivery undated and future', DELIVERY_MIXED, 'delivery-2'],
  ]) {
    const html = ph.v7PhViewHtml(clone(item.envelope));
    assert.ok(html.includes(`<li>delivery ${id}</li>`), `${name}: view renders the delivery entry ${id}`);
  }
});

// ---------------------------------------------------------------------------
// W541-O1 — current flags are tied to latest-per-workflow and the CI counts.
// ---------------------------------------------------------------------------
test('W541-O1: current flags must be the latest run per workflow and agree with the CI counts', (t) => {
  accepted(clone(STALE_CI.envelope), 'coherent stale-CI evaluator report');

  const old = loadPreFixChecker();
  const probes = [];
  const add = (name, build) => probes.push([name, build]);
  const clearStaleAudit = (report) => {
    report.freshness.staleEvidence = [];
    report.freshness.staleCount = 0;
    report.summary.staleEvidenceCount = 0;
    report.freshness.state = 'fresh';
  };

  // W541-O1 original probe: relabel the stale latest run non-current, clear
  // the stale audit row/counter/summary and call the state fresh.
  add('W541-O1 original: stale CI run current:false with stale row/count/state cleared', () => {
    const payload = clone(STALE_CI.envelope);
    payload.report.dimensions.ci.runs[0].current = false;
    clearStaleAudit(payload.report);
    return payload;
  });

  // The corresponding "coherent" rebalance: also lower the CI counters so no
  // workflow claims a current run at all.
  add('W541-O1 rebalanced: stale CI run current:false with every current-run counter zeroed', () => {
    const payload = clone(STALE_CI.envelope);
    payload.report.dimensions.ci.runs[0].current = false;
    Object.assign(payload.report.dimensions.ci.counts, {
      workflows: 0, currentRuns: 0, superseded: 1, stale: 0,
    });
    clearStaleAudit(payload.report);
    return payload;
  });

  // An older, stale run made current while the newer fresh latest run is
  // relabelled non-current; the tally is fully rebalanced to match.
  add('W541-O1 latest: older run current, newer latest run current:false with tally rebalanced', () => {
    const payload = clone(TWO_RUN.envelope);
    const report = payload.report;
    const oldRun = report.dimensions.ci.runs.find((run) => run.id === 'ci-build-old');
    const newRun = report.dimensions.ci.runs.find((run) => run.id === 'ci-build-new');
    assert.equal(oldRun.current, false, 'evaluator: old run is not current');
    assert.equal(newRun.current, true, 'evaluator: new run is current');
    assert.equal(oldRun.freshness, 'stale', 'evaluator: old run is stale');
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
  });

  // Both runs of one workflow current (the counts and tally both follow them).
  add('W541-O1 exactly one current: two runs in one workflow both current:true', () => {
    const payload = clone(TWO_RUN.envelope);
    const report = payload.report;
    const oldRun = report.dimensions.ci.runs.find((run) => run.id === 'ci-build-old');
    const newRun = report.dimensions.ci.runs.find((run) => run.id === 'ci-build-new');
    assert.equal(newRun.current, true, 'evaluator: new run is current');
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
  });

  // Every CI count tied to the current-run selection must agree.
  for (const [key, value] of [
    ['runs', 4], ['workflows', 2], ['currentRuns', 2], ['superseded', 1],
    ['stale', 0], ['undated', 1], ['future', 1],
  ]) {
    add(`W541-O1 count tie: ci.counts.${key} disagrees with the current runs`, () => {
      const payload = clone(MULTI_WORKFLOW.envelope);
      payload.report.dimensions.ci.counts[key] = value;
      return payload;
    });
  }

  // The W541-O1 "empty runs with fresh evidence" probe, as reported, plus a
  // fully zeroed CI detail that only the empty-runs/ci_evidence_missing tie
  // still catches.
  add('W541-O1 emptied: healthy ci.runs=[] with freshEvidenceCount lowered by one', () => {
    const payload = clone(BASE.envelope);
    payload.report.dimensions.ci.runs = [];
    payload.report.freshness.freshEvidenceCount = 4;
    return payload;
  });
  add('W541-O1 emptied and zeroed: healthy ci.runs=[] with every CI counter zeroed and no ci_evidence_missing', () => {
    const payload = clone(BASE.envelope);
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
  });

  // Shape requirements used by the latest-per-workflow derivation.
  add('W541-O1 shape: a run has no workflow', () => {
    const payload = clone(MULTI_WORKFLOW.envelope);
    delete payload.report.dimensions.ci.runs[0].workflow;
    return payload;
  });
  add('W541-O1 shape: a run has no id', () => {
    const payload = clone(MULTI_WORKFLOW.envelope);
    delete payload.report.dimensions.ci.runs[0].id;
    return payload;
  });
  add('W541-O1 shape: a fresh run has no ageHours', () => {
    const payload = clone(BASE.envelope);
    delete payload.report.dimensions.ci.runs[0].ageHours;
    return payload;
  });
  add('W541-O1 shape: a fresh run has a null observedAt', () => {
    const payload = clone(BASE.envelope);
    payload.report.dimensions.ci.runs[0].observedAt = null;
    return payload;
  });

  for (const [name, build] of probes) {
    const payload = build();
    rejected(payload, name);
    assert.equal(old.v7PhCheckedPayload(clone(payload), 'p1').error, undefined,
      `${name}: ac8a380f pre-fix accepted the probe`);
  }

  const nonBoolean = clone(BASE.envelope);
  nonBoolean.report.dimensions.ci.runs[0].current = 'true';
  rejected(nonBoolean, 'W524-O1 regression: CI current stays a strict boolean');

  t.diagnostic(`W541-O1 pre-fix leaks ${probes.length}/${probes.length}; fixed leaks 0/${probes.length}`);
});

// ---------------------------------------------------------------------------
// Delivery tally residual — hidden delivery audits cannot outrun the tally.
// ---------------------------------------------------------------------------
test('delivery residual: hidden delivery audits and conflicting delivery rows/counters are rejected', (t) => {
  const old = loadPreFixChecker();
  const probes = [];

  // Clearing the freshness row/counter/state while the delivery row itself is
  // still undated or future must not hide the observation.
  probes.push(['delivery undated audit cleared while the delivery row is still undated', () => {
    const payload = clone(DELIVERY_UNDATED.envelope);
    const report = payload.report;
    report.freshness.undatedEvidence = [];
    report.freshness.undatedCount = 0;
    report.summary.undatedEvidenceCount = 0;
    report.freshness.state = 'fresh';
    return payload;
  }, true]);
  probes.push(['delivery future audit cleared while the delivery row is still future', () => {
    const payload = clone(DELIVERY_FUTURE.envelope);
    const report = payload.report;
    report.freshness.futureEvidence = [];
    report.freshness.futureCount = 0;
    report.summary.futureEvidenceCount = 0;
    report.freshness.state = 'fresh';
    return payload;
  }, true]);

  // The delivery detail counters must match the same undated/future rows.
  probes.push(['delivery counts.undated disagrees with an undated delivery row', () => {
    const payload = clone(DELIVERY_UNDATED.envelope);
    payload.report.dimensions.delivery.counts.undated = 0;
    return payload;
  }, false]);
  probes.push(['delivery counts.future disagrees with a future delivery row', () => {
    const payload = clone(DELIVERY_FUTURE.envelope);
    payload.report.dimensions.delivery.counts.future = 0;
    return payload;
  }, false]);

  // A delivery row used for the tally must carry a null or ISO observedAt.
  probes.push(['delivery row has a numeric observedAt', () => {
    const payload = clone(DELIVERY_OLD.envelope);
    payload.report.dimensions.delivery.deliveries[0].observedAt = 12345;
    return payload;
  }, true]);
  probes.push(['delivery row has a non-ISO string observedAt', () => {
    const payload = clone(DELIVERY_OLD.envelope);
    payload.report.dimensions.delivery.deliveries[0].observedAt = 'not-a-date';
    return payload;
  }, true]);

  for (const [name, build, oldAccepts] of probes) {
    const payload = build();
    rejected(payload, name);
    const oldRejected = Boolean(old.v7PhCheckedPayload(clone(payload), 'p1').error);
    assert.equal(!oldRejected, oldAccepts,
      `${name}: ac8a380f ${oldAccepts ? 'accepted' : 'rejected'} the pre-fix probe`);
  }

  t.diagnostic(`delivery tally probes ${probes.length}/${probes.length} rejected by the fixed checker; ${
    probes.filter((entry) => entry[2]).length} were accepted by ac8a380f`);
});

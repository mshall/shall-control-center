import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PERFORMANCE_BUDGET_SCHEMA,
  PERFORMANCE_EVALUATION_SCHEMA,
  PERFORMANCE_BUDGET_CATALOG,
  PERFORMANCE_BUDGET_IDS,
  PERFORMANCE_REQUIRED_BUDGET_IDS,
  PERFORMANCE_OPTIONAL_BUDGET_IDS,
  PERFORMANCE_CONTEXTS,
  PERFORMANCE_ENDURANCE_WINDOWS,
  PERFORMANCE_ENDURANCE_WINDOW_IDS,
  PERFORMANCE_LIMITS,
  PERFORMANCE_CAPABILITIES,
  PerformanceEvidenceError,
  createPerformanceBudget,
  validatePerformanceBudget,
  digestPerformanceBudget,
  digestPerformanceEvidence,
  percentileNearestRank,
  summarizePerformanceSamples,
  evaluatePerformanceEvidence,
  evaluatePerformanceEnduranceWindow,
  resolvePerformanceEnduranceWindow,
  performanceTimeMs,
} from '../src/performanceEvidence.js';

import { QUALIFICATION_WINDOWS } from '../src/qualificationRunner.js';

const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const DECLARED_AT = '2026-12-23T08:00:00.000Z';
const ENDURANCE_DECLARED_AT = '2026-12-01T00:00:00.000Z';
const MEASURED_AT = '2026-12-23T11:00:00.000Z';
const BASELINE_AT = '2026-12-22T11:00:00.000Z';
const HOUR = 60 * 60 * 1000;
const MINUTE = 60 * 1000;
const DAY = 24 * HOUR;
const MiB = 1024 * 1024;
const COMMIT = 'a'.repeat(40);
const SHA256 = 'b'.repeat(64);

const DEFAULT_CONTEXT = {
  warm_feedback: 'headless',
  cold_composer: 'headless',
  persisted_stop_barrier: 'in_process',
  memory_growth: 'in_process',
  cpu_usage: 'headless',
  storage_growth: 'in_process',
  long_chat_render: 'headless',
  search_latency: 'headless',
  resource_contention: 'headless',
  network_cancellation: 'network',
};

function warmSamples() {
  return Array.from({ length: 20 }, (_, index) => (index + 1) * 10); // p50 100, p95 190, max 200
}
function coldSamples() {
  return Array.from({ length: 12 }, (_, index) => (index + 1) * 100); // p95 = max = 1200
}
function stopSamples() {
  return Array.from({ length: 12 }, (_, index) => index + 1); // p95 = max = 12
}

function hardware(overrides = {}) {
  return {
    hardwareId: 'test-m5pro-64g',
    cpuModel: 'Apple M5 Pro',
    logicalCpuCount: 18,
    memoryBytes: 64 * 1024 ** 3,
    os: 'macOS 27.0.1',
    arch: 'arm64',
    ...overrides,
  };
}

function environment(overrides = {}) {
  return {
    hardware: hardware(overrides.hardware ?? {}),
    build: {
      buildId: 'shall-control-center-7.0.0+test',
      commit: COMMIT,
      flags: { SHALL_TEST_FLAG: '0' },
      ...(overrides.build ?? {}),
    },
    fixtureId: overrides.fixtureId ?? 'fixture-test-1',
    conditions: overrides.conditions ?? { kind: 'synthetic-fixture', schedulerStarted: false },
  };
}

function makeRecord(metricId, samples, options = {}) {
  const { evidenceId, context, measuredAt, environment: env, ...rest } = options;
  return {
    evidenceId: evidenceId ?? `${metricId}-evidence`,
    metricId,
    context: context ?? DEFAULT_CONTEXT[metricId],
    measuredAt: measuredAt ?? MEASURED_AT,
    samples,
    environment: env ?? environment(),
    ...rest,
  };
}

function passingEvidence() {
  return [
    makeRecord('warm_feedback', warmSamples()),
    makeRecord('cold_composer', coldSamples()),
    makeRecord('persisted_stop_barrier', stopSamples()),
  ];
}

function packagedEvidence() {
  return [
    makeRecord('warm_feedback', warmSamples(), { context: 'packaged' }),
    makeRecord('cold_composer', coldSamples(), { context: 'packaged' }),
    makeRecord('persisted_stop_barrier', stopSamples(), { context: 'packaged' }),
  ];
}

function baselineEvidence() {
  return [
    makeRecord('warm_feedback', warmSamples(), { measuredAt: BASELINE_AT }),
    makeRecord('cold_composer', coldSamples(), { measuredAt: BASELINE_AT }),
    makeRecord('persisted_stop_barrier', stopSamples(), { measuredAt: BASELINE_AT }),
  ];
}

function makeBudget(extra = {}) {
  return createPerformanceBudget({ declaredAt: DECLARED_AT, declaredBy: 'test-owner', ...extra });
}

function codes(report) {
  return report.blockers.map((blocker) => blocker.code);
}

function enduranceRecord(windowId, overrides = {}) {
  const durationMs = resolvePerformanceEnduranceWindow(windowId).durationMs;
  const endedAtMs = NOW_MS;
  const startedAtMs = endedAtMs - durationMs;
  return {
    evidenceId: `endurance-${windowId}-evidence`,
    windowId,
    context: 'packaged',
    startedAt: new Date(startedAtMs).toISOString(),
    endedAt: new Date(endedAtMs).toISOString(),
    recordedAt: NOW,
    activeMs: durationMs,
    pausedMs: 0,
    sleepGapMs: 0,
    interruptedMs: 0,
    gaps: [],
    environment: environment(),
    ...overrides,
  };
}

test('nearest-rank p50/p95/max are computed from the actual samples only', () => {
  const ascending = Array.from({ length: 20 }, (_, index) => index + 1);
  assert.equal(percentileNearestRank(ascending, 50), 10);
  assert.equal(percentileNearestRank(ascending, 95), 19);
  assert.equal(percentileNearestRank([...ascending].reverse(), 95), 19);
  assert.equal(percentileNearestRank(ascending, 100), 20);
  assert.equal(percentileNearestRank([1, 2, 3, 4], 50), 2, 'nearest-rank lower median, not interpolated');
  assert.equal(percentileNearestRank([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 95), 12);
  assert.equal(percentileNearestRank([5], 95), 5);
  assert.equal(percentileNearestRank([], 95), null, 'empty stays null, never 0');
  assert.throws(() => percentileNearestRank([1, Number.NaN], 95), /non-negative/);
  assert.throws(() => percentileNearestRank([-1], 95), /non-negative/);
  assert.throws(() => percentileNearestRank([1], 0), /percentile/);
  assert.throws(() => percentileNearestRank('1,2', 95), /samples/);

  const summary = summarizePerformanceSamples([40, 10, 30, 20]);
  assert.equal(summary.n, 4);
  assert.equal(summary.min, 10);
  assert.equal(summary.p50, 20);
  assert.equal(summary.p95, 40);
  assert.equal(summary.max, 40);
  assert.equal(summary.mean, 25);
  assert.equal(summary.method, 'nearest-rank');

  const warm = summarizePerformanceSamples(warmSamples());
  assert.deepEqual({ ...warm }, {
    n: 20, min: 10, p50: 100, p95: 190, max: 200, mean: 105, method: 'nearest-rank',
  });

  const empty = summarizePerformanceSamples([]);
  assert.deepEqual({ ...empty }, {
    n: 0, min: null, p50: null, p95: null, max: null, mean: null, method: 'nearest-rank',
  });
  assert.equal(summarizePerformanceSamples([{ value: 7 }, { value: 9 }]).p50, 7);
  assert.throws(() => summarizePerformanceSamples(['9']), /number/);
});

test('the three required budgets are predeclared critical with the stated thresholds', () => {
  const budget = makeBudget();
  assert.equal(budget.schema, PERFORMANCE_BUDGET_SCHEMA);
  assert.deepEqual(PERFORMANCE_REQUIRED_BUDGET_IDS, ['warm_feedback', 'cold_composer', 'persisted_stop_barrier']);
  assert.deepEqual(budget.budgets.map((item) => item.budgetId), PERFORMANCE_REQUIRED_BUDGET_IDS);
  const [warm, cold, stop] = budget.budgets;
  assert.equal(warm.threshold, 200);
  assert.equal(warm.statistic, 'p95');
  assert.equal(warm.minSamples, 20);
  assert.equal(warm.unit, 'ms');
  assert.equal(warm.critical, true);
  assert.equal(warm.required, true);
  assert.deepEqual(warm.allowedContexts, ['headless', 'packaged']);
  assert.equal(cold.threshold, 5000);
  assert.equal(cold.minSamples, 12);
  assert.deepEqual(cold.allowedContexts, ['headless', 'packaged']);
  assert.equal(stop.threshold, 1000);
  assert.equal(stop.minSamples, 12);
  assert.deepEqual(stop.allowedContexts, ['in_process', 'packaged']);
  assert.equal(validatePerformanceBudget(budget).ok, true);
  const optional = makeBudget({ optionalBudgets: [...PERFORMANCE_OPTIONAL_BUDGET_IDS] });
  assert.equal(optional.budgets.length, PERFORMANCE_BUDGET_IDS.length);
  for (const id of ['memory_growth', 'cpu_usage', 'storage_growth', 'long_chat_render', 'search_latency', 'resource_contention']) {
    assert.ok(PERFORMANCE_OPTIONAL_BUDGET_IDS.includes(id), `optional catalog covers ${id}`);
  }
  assert.ok(PERFORMANCE_CAPABILITIES.measuresAnything === false);
  assert.ok(PERFORMANCE_CAPABILITIES.isWired === false);
  assert.equal(PERFORMANCE_LIMITS.percentileMethod, 'nearest-rank');
});

test('all three required budgets pass on representative samples and report observed percentiles', () => {
  const report = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: passingEvidence() });
  assert.equal(report.schema, PERFORMANCE_EVALUATION_SCHEMA);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.passed, true);
  assert.equal(report.releaseBlocked, false);
  assert.equal(report.criticalGateFailed, false);
  assert.equal(report.allDeclaredGatesPassed, true);
  assert.equal(report.contextsUsed.includes('headless'), true);
  assert.equal(report.contextsUsed.includes('in_process'), true);

  const warm = report.gates.find((gate) => gate.gateId === 'warm_feedback');
  assert.equal(warm.status, 'pass');
  assert.equal(warm.met, true);
  assert.equal(warm.context, 'headless');
  assert.equal(warm.observed.n, 20);
  assert.equal(warm.observed.p50, 100);
  assert.equal(warm.observed.p95, 190);
  assert.equal(warm.observed.max, 200);
  assert.equal(warm.statisticValue, 190);
  assert.equal(warm.threshold, 200);

  const cold = report.gates.find((gate) => gate.gateId === 'cold_composer');
  assert.equal(cold.observed.p95, 1200);
  assert.equal(cold.context, 'headless');

  const stop = report.gates.find((gate) => gate.gateId === 'persisted_stop_barrier');
  assert.equal(stop.observed.p95, 12);
  assert.equal(stop.context, 'in_process');
  assert.equal(report.counts.critical.total, 3);
  assert.equal(report.counts.critical.pass, 3);
  assert.equal(report.baseline.comparedGates, 0);
  assert.equal(warm.comparison.reason, 'baseline_not_provided');
});

test('threshold exceedance fails the critical gate; exactly at threshold passes', () => {
  const failing = passingEvidence();
  failing[0].samples = Array(20).fill(201);
  const report = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: failing });
  assert.equal(report.verdict, 'fail');
  assert.equal(report.passed, false);
  assert.equal(report.releaseBlocked, true);
  assert.equal(report.criticalGateFailed, true);
  const warm = report.gates.find((gate) => gate.gateId === 'warm_feedback');
  assert.equal(warm.status, 'fail');
  assert.equal(warm.met, false);
  assert.equal(warm.observed.p95, 201);
  assert.ok(report.blockers.some((blocker) => blocker.code === 'threshold_exceeded' && blocker.gateId === 'warm_feedback'));

  const boundary = passingEvidence();
  boundary[0].samples = Array(20).fill(200);
  const boundaryReport = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: boundary });
  assert.equal(boundaryReport.verdict, 'pass');
  assert.equal(boundaryReport.gates.find((gate) => gate.gateId === 'warm_feedback').observed.p95, 200);
});

test('declared targets and headline summary fields never stand in for computed sample statistics', () => {
  const evidence = passingEvidence();
  evidence[0].samples = Array(20).fill(250);
  Object.assign(evidence[0], {
    p95: 1,
    p95Ms: 1,
    observed: { p95: 1, max: 1 },
    summary: { p95: 1 },
    target: 200,
    verdict: 'pass',
    met: true,
  });
  const report = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence });
  assert.equal(report.gates[0].observed.p95, 250);
  assert.equal(report.gates[0].observed.max, 250);
  assert.equal(report.verdict, 'fail');
  assert.equal(report.passed, false);
  assert.ok(report.blockers.some((blocker) => blocker.code === 'threshold_exceeded'));
});

test('missing, empty, insufficient and invalid samples block instead of passing', () => {
  const missing = passingEvidence().slice(0, 2);
  const missingReport = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: missing });
  assert.equal(missingReport.verdict, 'incomplete');
  assert.equal(missingReport.passed, false);
  assert.ok(missingReport.blockers.some((blocker) => blocker.code === 'missing_evidence' && blocker.gateId === 'persisted_stop_barrier'));

  const empty = passingEvidence();
  empty[0].samples = [];
  const emptyReport = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: empty });
  assert.equal(emptyReport.verdict, 'incomplete');
  assert.ok(codes(emptyReport).includes('missing_samples'));
  assert.equal(emptyReport.gates[0].observed.p95, null);
  assert.equal(emptyReport.gates[0].observed.n, 0);
  assert.equal(emptyReport.gates[0].met, false);

  const short = passingEvidence();
  short[0].samples = Array(19).fill(10);
  const shortReport = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: short });
  assert.equal(shortReport.verdict, 'incomplete');
  const shortBlocker = shortReport.blockers.find((blocker) => blocker.code === 'insufficient_samples');
  assert.equal(shortBlocker.observedSamples, 19);
  assert.equal(shortBlocker.requiredSamples, 20);
  assert.equal(shortReport.gates[0].observed.p95, 10);

  const invalid = passingEvidence();
  invalid[2].samples = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, -1];
  const invalidReport = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: invalid });
  assert.equal(invalidReport.verdict, 'incomplete');
  assert.ok(codes(invalidReport).includes('invalid_sample'));
  assert.equal(invalidReport.gates[2].status, 'incomplete');
});

test('missing hardware, build, commit, flags, conditions or fixture blocks', async (t) => {
  const cases = [
    ['hardware object', (record) => { delete record.environment.hardware; }, 'missing_hardware'],
    ['hardware field', (record) => { delete record.environment.hardware.cpuModel; }, 'missing_hardware'],
    ['build object', (record) => { delete record.environment.build; }, 'missing_build'],
    ['buildId', (record) => { delete record.environment.build.buildId; }, 'missing_build_id'],
    ['commit', (record) => { delete record.environment.build.commit; }, 'missing_commit'],
    ['invalid commit', (record) => { record.environment.build.commit = 'not-a-commit'; }, 'invalid_commit'],
    ['flags', (record) => { delete record.environment.build.flags; }, 'missing_flags'],
    ['conditions', (record) => { delete record.environment.conditions; }, 'missing_conditions'],
    ['empty conditions', (record) => { record.environment.conditions = {}; }, 'missing_conditions'],
    ['fixture', (record) => { delete record.environment.fixtureId; }, 'missing_fixture'],
  ];
  for (const [label, mutate, expectedCode] of cases) {
    await t.test(label, () => {
      const evidence = passingEvidence();
      mutate(evidence[0]);
      const report = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence });
      assert.equal(report.verdict, 'incomplete');
      assert.equal(report.passed, false);
      assert.ok(report.blockers.some((blocker) => blocker.code === expectedCode), `expected ${expectedCode}`);
      assert.equal(report.gates[0].status, 'incomplete');
    });
  }
});

test('stale, future and post-measurement budget declarations block', () => {
  const staleBudget = makeBudget({ maxEvidenceAgeMs: 30 * MINUTE });
  const staleReport = evaluatePerformanceEvidence({ budget: staleBudget, now: NOW, evidence: passingEvidence() });
  assert.equal(staleReport.verdict, 'incomplete');
  assert.ok(codes(staleReport).includes('stale_evidence'));
  assert.equal(staleReport.gates[0].status, 'incomplete');

  const futureReport = evaluatePerformanceEvidence({
    budget: makeBudget(), now: '2026-12-23T10:00:00.000Z', evidence: passingEvidence(),
  });
  assert.equal(futureReport.verdict, 'incomplete');
  assert.ok(codes(futureReport).includes('evidence_from_future'));

  const lateBudget = makeBudget({ declaredAt: '2026-12-23T11:30:00.000Z' });
  const lateReport = evaluatePerformanceEvidence({ budget: lateBudget, now: NOW, evidence: passingEvidence() });
  assert.equal(lateReport.verdict, 'incomplete');
  assert.ok(codes(lateReport).includes('budget_declared_after_measurement'));
  assert.equal(lateReport.gates[0].status, 'incomplete');
});

test('reused evidence requires complete provenance or the report is unverified', () => {
  const noProvenance = passingEvidence();
  noProvenance[1] = makeRecord('cold_composer', coldSamples(), { reused: true });
  const unverified = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: noProvenance });
  assert.equal(unverified.verdict, 'unverified');
  assert.equal(unverified.passed, false);
  assert.ok(unverified.blockers.some((blocker) => blocker.code === 'provenance_missing' && blocker.gateId === 'cold_composer'));
  assert.equal(unverified.gates[1].status, 'unverified');

  const withProvenance = passingEvidence();
  withProvenance[1] = makeRecord('cold_composer', coldSamples(), {
    reused: true,
    provenance: {
      sourceEvidenceId: 'evidence-original-1',
      sourcePath: 'reports/evidence/v7-perf-targets-2026-12-22.json',
      sourceSha256: SHA256,
      capturedAt: '2026-12-22T16:17:08.709Z',
      capturedBy: 'owner',
    },
  });
  const verified = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: withProvenance });
  assert.equal(verified.verdict, 'pass');
  assert.equal(verified.passed, true);

  const badProvenance = passingEvidence();
  badProvenance[1] = makeRecord('cold_composer', coldSamples(), {
    reused: true,
    provenance: { sourceEvidenceId: 'evidence-original-1', sourcePath: 'x.json', sourceSha256: 'not-a-sha', capturedAt: '2026-12-22T16:17:08.709Z', capturedBy: 'owner' },
  });
  const bad = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: badProvenance });
  assert.equal(bad.verdict, 'unverified');
  assert.ok(codes(bad).includes('provenance_invalid'));
});

test('baseline comparison requires same hardware, fixture and context; regression threshold fails the gate', () => {
  const budget = makeBudget({ requireBaseline: true });
  const baseline = baselineEvidence();

  const same = evaluatePerformanceEvidence({ budget, now: NOW, evidence: passingEvidence(), baseline });
  assert.equal(same.verdict, 'pass');
  const warmSame = same.gates.find((gate) => gate.gateId === 'warm_feedback');
  assert.equal(warmSame.comparison.compared, true);
  assert.equal(warmSame.comparison.comparable, true);
  assert.equal(warmSame.comparison.baselineValue, 190);
  assert.equal(warmSame.comparison.candidateValue, 190);
  assert.equal(warmSame.comparison.regressionPercent, 0);
  assert.equal(warmSame.comparison.exceeded, false);
  assert.equal(same.baseline.comparedGates, 3);

  // Candidate p95 111 is under the absolute 200ms budget but 11% above a 100ms baseline (10% allowed).
  const regressedBaseline = baselineEvidence();
  regressedBaseline[0].samples = Array(20).fill(100);
  const regressedCandidate = passingEvidence();
  regressedCandidate[0].samples = [...Array(18).fill(100), 111, 111];
  const regressed = evaluatePerformanceEvidence({ budget, now: NOW, evidence: regressedCandidate, baseline: regressedBaseline });
  assert.equal(regressed.verdict, 'fail');
  assert.equal(regressed.releaseBlocked, true);
  const warmRegressed = regressed.gates.find((gate) => gate.gateId === 'warm_feedback');
  assert.equal(warmRegressed.comparison.compared, true);
  assert.equal(warmRegressed.comparison.exceeded, true);
  assert.equal(warmRegressed.comparison.regressionPercent, 11);
  assert.equal(warmRegressed.observed.p95, 111);
  assert.ok(regressed.blockers.some((blocker) => blocker.code === 'regression_exceeded' && blocker.gateId === 'warm_feedback'));

  const noBaseline = evaluatePerformanceEvidence({ budget, now: NOW, evidence: passingEvidence() });
  assert.equal(noBaseline.verdict, 'incomplete');
  assert.ok(noBaseline.blockers.some((blocker) => blocker.code === 'baseline_missing'));

  const wrongHardware = baselineEvidence();
  wrongHardware[0].environment.hardware.cpuModel = 'Some Other CPU';
  const hardwareReport = evaluatePerformanceEvidence({ budget, now: NOW, evidence: passingEvidence(), baseline: wrongHardware });
  assert.equal(hardwareReport.verdict, 'incomplete');
  assert.ok(hardwareReport.blockers.some((blocker) => blocker.code === 'hardware_mismatch' && blocker.gateId === 'warm_feedback'));
  assert.equal(hardwareReport.gates.find((gate) => gate.gateId === 'warm_feedback').comparison.compared, false);

  const wrongFixture = baselineEvidence();
  wrongFixture[0].environment.fixtureId = 'fixture-test-2';
  const fixtureReport = evaluatePerformanceEvidence({ budget, now: NOW, evidence: passingEvidence(), baseline: wrongFixture });
  assert.equal(fixtureReport.verdict, 'incomplete');
  assert.ok(fixtureReport.blockers.some((blocker) => blocker.code === 'fixture_mismatch'));

  const wrongContext = baselineEvidence();
  wrongContext[0].context = 'packaged';
  const contextReport = evaluatePerformanceEvidence({ budget, now: NOW, evidence: passingEvidence(), baseline: wrongContext });
  assert.equal(contextReport.verdict, 'incomplete');
  assert.ok(contextReport.blockers.some((blocker) => blocker.code === 'baseline_context_mismatch'));
});

test('optional budgets are evaluated but only critical gate failures block', () => {
  const budget = makeBudget({ optionalBudgets: ['memory_growth'] });
  const evidence = passingEvidence();
  evidence.push(makeRecord('memory_growth', Array(12).fill(32 * MiB), { context: 'in_process' }));
  const passing = evaluatePerformanceEvidence({ budget, now: NOW, evidence });
  assert.equal(passing.verdict, 'pass');
  assert.equal(passing.gates.length, 4);
  assert.equal(passing.counts.optional.total, 1);
  assert.equal(passing.gates.find((gate) => gate.gateId === 'memory_growth').status, 'pass');

  const failingEvidence = passingEvidence();
  failingEvidence.push(makeRecord('memory_growth', Array(12).fill(100 * MiB), { context: 'in_process' }));
  const advisory = evaluatePerformanceEvidence({ budget, now: NOW, evidence: failingEvidence });
  assert.equal(advisory.verdict, 'pass');
  assert.equal(advisory.releaseBlocked, false);
  assert.equal(advisory.allDeclaredGatesPassed, false);
  assert.ok(advisory.optionalFailures.some((item) => item.gateId === 'memory_growth' && item.status === 'fail'));
  assert.ok(advisory.advisories.some((item) => item.code === 'threshold_exceeded' && item.gateId === 'memory_growth'));

  const criticalBudget = makeBudget({
    optionalBudgets: [{ budgetId: 'memory_growth', threshold: 16 * MiB, critical: true }],
  });
  const critical = evaluatePerformanceEvidence({ budget: criticalBudget, now: NOW, evidence: failingEvidence });
  assert.equal(critical.verdict, 'fail');
  assert.equal(critical.releaseBlocked, true);
  assert.equal(critical.criticalGateFailed, true);

  const noOptionalEvidence = evaluatePerformanceEvidence({ budget, now: NOW, evidence: passingEvidence() });
  assert.equal(noOptionalEvidence.verdict, 'pass');
  assert.ok(noOptionalEvidence.optionalFailures.some((item) => item.gateId === 'memory_growth' && item.status === 'incomplete'));
});

test('contexts stay separate: packaged claim cannot use headless or in-process evidence', () => {
  const headless = evaluatePerformanceEvidence({
    budget: makeBudget(), now: NOW, evidence: passingEvidence(), context: 'packaged',
  });
  assert.equal(headless.verdict, 'incomplete');
  assert.equal(headless.passed, false);
  assert.equal(headless.claimContext, 'packaged');
  assert.equal(headless.blockers.filter((blocker) => blocker.code === 'nonrepresentative_context').length, 3);
  assert.equal(headless.excludedEvidence.length, 3);
  assert.ok(headless.excludedEvidence.every((item) => item.reason === 'outside_claim_context'));

  const packaged = evaluatePerformanceEvidence({
    budget: makeBudget(), now: NOW, evidence: packagedEvidence(), context: 'packaged',
  });
  assert.equal(packaged.verdict, 'pass');
  assert.deepEqual(packaged.contextsUsed, ['packaged']);

  const packagedThresholdFail = packagedEvidence();
  packagedThresholdFail[0].samples = Array(20).fill(201);
  const failedPackaged = evaluatePerformanceEvidence({
    budget: makeBudget(), now: NOW, evidence: packagedThresholdFail, context: 'packaged',
  });
  assert.equal(failedPackaged.verdict, 'fail');
});

test('in-process, headless and network evidence is never substituted for another context', () => {
  const headlessStop = passingEvidence();
  headlessStop[2] = makeRecord('persisted_stop_barrier', stopSamples(), { context: 'headless' });
  const headlessReport = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: headlessStop });
  assert.equal(headlessReport.verdict, 'incomplete');
  const stopGate = headlessReport.gates.find((gate) => gate.gateId === 'persisted_stop_barrier');
  assert.equal(stopGate.context, 'headless');
  assert.ok(stopGate.blockers.some((blocker) => blocker.code === 'nonrepresentative_context'));

  const networkStop = passingEvidence();
  networkStop[2] = makeRecord('persisted_stop_barrier', stopSamples(), { context: 'network' });
  const networkReport = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: networkStop });
  assert.equal(networkReport.verdict, 'incomplete');
  assert.ok(networkReport.gates.find((gate) => gate.gateId === 'persisted_stop_barrier').blockers
    .some((blocker) => blocker.code === 'nonrepresentative_context'));

  const allowed = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: passingEvidence() });
  assert.equal(allowed.verdict, 'pass');
  assert.deepEqual(allowed.contextsUsed, ['headless', 'in_process']);

  const networkBudget = makeBudget({ optionalBudgets: ['network_cancellation'] });
  const wrongNetwork = passingEvidence();
  wrongNetwork.push(makeRecord('network_cancellation', Array(12).fill(10), { context: 'headless' }));
  const wrongNetworkReport = evaluatePerformanceEvidence({ budget: networkBudget, now: NOW, evidence: wrongNetwork });
  assert.equal(wrongNetworkReport.gates.find((gate) => gate.gateId === 'network_cancellation').status, 'incomplete');
  assert.ok(wrongNetworkReport.advisories.some((item) => item.code === 'nonrepresentative_context' && item.gateId === 'network_cancellation'));

  const rightNetwork = passingEvidence();
  rightNetwork.push(makeRecord('network_cancellation', Array(12).fill(10), { context: 'network' }));
  const rightNetworkReport = evaluatePerformanceEvidence({ budget: networkBudget, now: NOW, evidence: rightNetwork });
  assert.equal(rightNetworkReport.gates.find((gate) => gate.gateId === 'network_cancellation').status, 'pass');
});

test('endurance window catalog keeps the real elapsed 30m/2h/8h/24h/7d/14d durations', () => {
  assert.deepEqual(PERFORMANCE_ENDURANCE_WINDOW_IDS, ['30m', '2h', '8h', '24h', '7d', '14d']);
  const expected = {
    '30m': 30 * MINUTE,
    '2h': 2 * HOUR,
    '8h': 8 * HOUR,
    '24h': 24 * HOUR,
    '7d': 7 * DAY,
    '14d': 14 * DAY,
  };
  for (const windowDef of PERFORMANCE_ENDURANCE_WINDOWS) {
    assert.equal(windowDef.durationMs, expected[windowDef.windowId]);
    assert.equal(resolvePerformanceEnduranceWindow(windowDef.windowId).durationMs, expected[windowDef.windowId]);
  }
  const qualificationDurations = Object.fromEntries(QUALIFICATION_WINDOWS.map((windowDef) => [windowDef.id, windowDef.durationMs]));
  for (const windowId of PERFORMANCE_ENDURANCE_WINDOW_IDS) {
    assert.equal(expected[windowId], qualificationDurations[windowId], `matches P0-12 ${windowId}`);
  }
});

test('all six real elapsed windows complete only with both wall time and active time', () => {
  for (const windowId of PERFORMANCE_ENDURANCE_WINDOW_IDS) {
    const gate = evaluatePerformanceEnduranceWindow(windowId, enduranceRecord(windowId), { now: NOW });
    assert.equal(gate.status, 'pass', windowId);
    assert.equal(gate.met, true);
    assert.equal(gate.elapsed.wallMs, gate.requiredDurationMs);
    assert.equal(gate.elapsed.activeMs, gate.requiredDurationMs);
    assert.equal(gate.elapsed.accountingHolds, true);
  }
});

test('14d fails early even with abundant passing samples; a full 14d window passes', () => {
  const budget = makeBudget({ declaredAt: ENDURANCE_DECLARED_AT, enduranceWindows: ['14d'] });
  const evidence = passingEvidence();
  evidence[0].samples = Array.from({ length: 1000 }, () => 50);

  const oneHour = 60 * MINUTE;
  const early = enduranceRecord('14d', {
    startedAt: new Date(NOW_MS - oneHour).toISOString(),
    activeMs: oneHour,
  });
  const earlyReport = evaluatePerformanceEvidence({ budget, now: NOW, evidence, endurance: [early] });
  assert.equal(earlyReport.verdict, 'incomplete');
  assert.equal(earlyReport.passed, false);
  assert.equal(earlyReport.releaseBlocked, true);
  assert.equal(earlyReport.counts.critical.pass, 3);
  const earlyGate = earlyReport.gates.find((gate) => gate.gateId === 'endurance:14d');
  assert.equal(earlyGate.status, 'incomplete');
  assert.equal(earlyGate.met, false);
  assert.ok(earlyGate.blockers.some((blocker) => blocker.code === 'endurance_wall_time_short'));
  assert.ok(earlyGate.blockers.some((blocker) => blocker.code === 'endurance_active_time_short'));
  assert.equal(earlyGate.elapsed.wallMs, oneHour);

  const full = evaluatePerformanceEvidence({ budget, now: NOW, evidence, endurance: [enduranceRecord('14d')] });
  assert.equal(full.verdict, 'pass');
  const fullGate = full.gates.find((gate) => gate.gateId === 'endurance:14d');
  assert.equal(fullGate.status, 'pass');
  assert.equal(fullGate.elapsed.wallMs, 14 * DAY);
  assert.equal(fullGate.elapsed.activeMs, 14 * DAY);
});

test('sample count, sample-supplied wallMs or a claimed durationMs cannot accelerate an elapsed window', () => {
  const budget = makeBudget({ declaredAt: ENDURANCE_DECLARED_AT, enduranceWindows: ['14d'] });
  const evidence = passingEvidence();
  for (const record of evidence) record.samples = Array.from({ length: 500 }, () => record === evidence[0] ? 50 : record === evidence[1] ? 100 : 1);
  const forged = enduranceRecord('14d', {
    startedAt: new Date(NOW_MS - HOUR).toISOString(),
    endedAt: NOW,
    activeMs: HOUR,
    wallMs: 14 * DAY,
    durationMs: 14 * DAY,
    elapsedMs: 14 * DAY,
  });
  const report = evaluatePerformanceEvidence({ budget, now: NOW, evidence, endurance: [forged] });
  assert.equal(report.verdict, 'incomplete');
  const gate = report.gates.find((item) => item.gateId === 'endurance:14d');
  assert.equal(gate.status, 'incomplete');
  assert.equal(gate.elapsed.wallMs, HOUR, 'wall time derives from startedAt/endedAt only');
  assert.ok(gate.blockers.some((blocker) => blocker.code === 'endurance_wall_time_short'));
});

test('gap accounting: sleep reduces active time, buckets must equal gaps and wall, overlaps block', () => {
  const durationMs = 14 * DAY;
  const sleepMs = 2 * HOUR;
  const startMs = NOW_MS - durationMs - sleepMs;

  // wall = 14d+2h, active = 14d, sleep gap = 2h -> passes only because wall covers the gap
  const covered = enduranceRecord('14d', {
    startedAt: new Date(startMs).toISOString(),
    endedAt: NOW,
    activeMs: durationMs,
    sleepGapMs: sleepMs,
    gaps: [{
      kind: 'sleep',
      startedAt: new Date(startMs + HOUR).toISOString(),
      endedAt: new Date(startMs + HOUR + sleepMs).toISOString(),
    }],
  });
  const coveredGate = evaluatePerformanceEnduranceWindow('14d', covered, { now: NOW });
  assert.equal(coveredGate.status, 'pass');
  assert.equal(coveredGate.elapsed.wallMs, durationMs + sleepMs);
  assert.equal(coveredGate.elapsed.activeMs, durationMs);
  assert.equal(coveredGate.elapsed.sleepGapMs, sleepMs);
  assert.equal(coveredGate.elapsed.accountingHolds, true);

  // wall = 14d with a 2h sleep gap: active = 14d-2h, so the window is incomplete.
  const gapStartMs = NOW_MS - durationMs + HOUR;
  const shortActive = enduranceRecord('14d', {
    activeMs: durationMs - sleepMs,
    sleepGapMs: sleepMs,
    gaps: [{ kind: 'sleep', startedAt: new Date(gapStartMs).toISOString(), endedAt: new Date(gapStartMs + sleepMs).toISOString() }],
  });
  const shortGate = evaluatePerformanceEnduranceWindow('14d', shortActive, { now: NOW });
  assert.equal(shortGate.status, 'incomplete');
  assert.equal(shortGate.elapsed.accountingHolds, true);
  assert.equal(shortGate.elapsed.activeMs, durationMs - sleepMs);
  assert.ok(shortGate.blockers.some((blocker) => blocker.code === 'endurance_active_time_short'));
  assert.equal(shortGate.blockers.some((blocker) => blocker.code === 'elapsed_accounting_mismatch'), false);

  // A sleep bucket without a recorded gap is an accounting mismatch.
  const missingGap = enduranceRecord('14d');
  missingGap.sleepGapMs = HOUR;
  missingGap.activeMs = durationMs - HOUR;
  missingGap.gaps = [];
  const missingGapGate = evaluatePerformanceEnduranceWindow('14d', missingGap, { now: NOW });
  assert.equal(missingGapGate.status, 'incomplete');
  assert.equal(missingGapGate.elapsed.accountingHolds, false);
  assert.ok(missingGapGate.blockers.some((blocker) => blocker.code === 'elapsed_accounting_mismatch'));
  assert.ok(missingGapGate.blockers.some((blocker) => blocker.code === 'missing_gaps' || blocker.code === 'elapsed_accounting_mismatch'));

  // Overlapping gaps are rejected and cannot be double-counted as active/clean accounting.
  const overlapStart = NOW_MS - durationMs;
  const overlap = enduranceRecord('14d', {
    activeMs: durationMs - 2 * HOUR,
    pausedMs: 2 * HOUR,
    gaps: [
      { kind: 'paused', startedAt: new Date(overlapStart).toISOString(), endedAt: new Date(overlapStart + 2 * HOUR).toISOString() },
      { kind: 'paused', startedAt: new Date(overlapStart + HOUR).toISOString(), endedAt: new Date(overlapStart + 3 * HOUR).toISOString() },
    ],
  });
  const overlapGate = evaluatePerformanceEnduranceWindow('14d', overlap, { now: NOW });
  assert.equal(overlapGate.status, 'incomplete');
  assert.ok(overlapGate.blockers.some((blocker) => blocker.code === 'gap_overlap'));
  assert.equal(overlapGate.elapsed.accountingHolds, false);

  // A gap outside the window is rejected.
  const outside = enduranceRecord('14d', {
    gaps: [{ kind: 'sleep', startedAt: new Date(NOW_MS - 2 * HOUR).toISOString(), endedAt: new Date(NOW_MS + HOUR).toISOString() }],
  });
  const outsideGate = evaluatePerformanceEnduranceWindow('14d', outside, { now: NOW });
  assert.equal(outsideGate.status, 'incomplete');
  assert.ok(outsideGate.blockers.some((blocker) => blocker.code === 'gap_out_of_window'));
});

test('missing endurance evidence blocks the declared window', () => {
  const budget = makeBudget({ declaredAt: ENDURANCE_DECLARED_AT, enduranceWindows: ['14d'] });
  const report = evaluatePerformanceEvidence({ budget, now: NOW, evidence: passingEvidence() });
  assert.equal(report.verdict, 'incomplete');
  assert.ok(report.blockers.some((blocker) => blocker.code === 'missing_endurance_evidence' && blocker.gateId === 'endurance:14d'));
});

test('required budgets cannot be weakened, removed or edited without failing validation', () => {
  const budget = makeBudget();
  assert.equal(validatePerformanceBudget(budget).ok, true);

  const weaker = structuredClone(budget);
  weaker.budgets[0].threshold = 201;
  weaker.digest = digestPerformanceBudget(weaker);
  const weakerValidation = validatePerformanceBudget(weaker);
  assert.equal(weakerValidation.ok, false);
  assert.ok(weakerValidation.blockers.some((blocker) => blocker.code === 'invalid-budget-definition' && blocker.reason === 'weakened-required-budget'));

  const weakerSamples = structuredClone(budget);
  weakerSamples.budgets[0].minSamples = 5;
  weakerSamples.digest = digestPerformanceBudget(weakerSamples);
  assert.equal(validatePerformanceBudget(weakerSamples).ok, false);

  const stronger = structuredClone(budget);
  stronger.budgets[0].threshold = 150;
  stronger.budgets[0].minSamples = 25;
  stronger.digest = digestPerformanceBudget(stronger);
  assert.equal(validatePerformanceBudget(stronger).ok, true);

  assert.throws(
    () => createPerformanceBudget({
      declaredAt: DECLARED_AT, declaredBy: 'test-owner', budgets: [budget.budgets[0], budget.budgets[1]],
    }),
    (error) => error instanceof PerformanceEvidenceError && error.code === 'missing-required-budget',
  );
  assert.throws(
    () => createPerformanceBudget({
      declaredAt: DECLARED_AT,
      declaredBy: 'test-owner',
      budgets: [{ ...budget.budgets[0], threshold: 300 }, budget.budgets[1], budget.budgets[2]],
    }),
    (error) => error.code === 'weakened-required-budget',
  );
  assert.throws(
    () => createPerformanceBudget({
      declaredAt: DECLARED_AT, declaredBy: 'test-owner', optionalBudgets: ['warm_feedback'],
    }),
    (error) => error.code === 'duplicate-budget',
  );

  const tampered = structuredClone(budget);
  tampered.budgets[0].threshold = 201;
  const tamperedValidation = validatePerformanceBudget(tampered);
  assert.equal(tamperedValidation.ok, false);
  assert.ok(tamperedValidation.blockers.some((blocker) => blocker.code === 'digest-mismatch' || blocker.code === 'invalid-budget-definition'));
  assert.throws(
    () => evaluatePerformanceEvidence({ budget: tampered, now: NOW, evidence: passingEvidence() }),
    (error) => error.code === 'invalid-budget',
  );

  assert.throws(() => createPerformanceBudget({ declaredAt: DECLARED_AT, declaredBy: 'test-owner', optionalBudgets: ['nope'] }), /unknown budget/);
  assert.throws(() => createPerformanceBudget({ declaredBy: 'test-owner' }), (error) => error.code === 'declared-at-required');
  assert.throws(() => createPerformanceBudget({ declaredAt: DECLARED_AT }), (error) => error.code === 'declared-by-required');
});

test('evaluation is deterministic, deeply frozen and does not mutate its inputs', () => {
  const budget = makeBudget({ optionalBudgets: ['memory_growth'] });
  const evidence = passingEvidence();
  const inputBefore = JSON.stringify(evidence);
  const budgetBefore = JSON.stringify(budget);

  const first = evaluatePerformanceEvidence({ budget, now: NOW, evidence });
  const second = evaluatePerformanceEvidence({ budget, now: NOW, evidence });
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(first.reportDigest, second.reportDigest);
  assert.equal(JSON.stringify(evidence), inputBefore);
  assert.equal(JSON.stringify(budget), budgetBefore);
  assert.ok(Object.isFrozen(first));
  assert.ok(Object.isFrozen(first.gates));
  assert.ok(Object.isFrozen(first.gates[0]));
  assert.ok(Object.isFrozen(first.gates[0].observed));
  assert.ok(Object.isFrozen(first.blockers));
  assert.equal(digestPerformanceBudget(budget), budget.digest);
  const evidenceDigest = digestPerformanceEvidence(evidence[0]);
  assert.equal(evidenceDigest, digestPerformanceEvidence({ ...evidence[0] }));
  assert.match(evidenceDigest, /^sha256:[0-9a-f]{64}$/);

  // An explicit claim context also round-trips deterministically.
  const packaged = evaluatePerformanceEvidence({ budget: makeBudget(), now: NOW, evidence: packagedEvidence(), context: 'packaged' });
  assert.equal(packaged.verdict, 'pass');
  assert.equal(performanceTimeMs(packaged.evaluatedAt), NOW_MS);
  assert.ok(!JSON.stringify(packaged).includes('"verdict":"incomplete"'));
});

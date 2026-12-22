import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  FAULT_LAB_VERSION,
  FAULT_LAB_CATALOG_SCHEMA,
  FAULT_LAB_PLAN_SCHEMA,
  FAULT_LAB_REPORT_SCHEMA,
  FAULT_LAB_SNAPSHOT_SCHEMA,
  FAULT_LAB_SCENARIO_IDS,
  FAULT_LAB_INVARIANT_IDS,
  FAULT_LAB_OUTCOMES,
  FAULT_LAB_VERDICTS,
  FAULT_LAB_CRITERION_STATUSES,
  FAULT_LAB_SCENARIO_STATUSES,
  FAULT_LAB_NEGATIVE_CONTROL_STATUSES,
  FAULT_LAB_CAPABILITIES,
  FAULT_LAB_SCENARIOS,
  FaultLabError,
  canonicalJson,
  evaluateInvariant,
  getFaultLabInvariants,
  getFaultLabCatalog,
  digestFaultLabPlan,
  predeclareFaultLabPlan,
  validateFaultLabPlan,
  createFaultLabRunner,
  evaluateFaultLabRun,
  digestFaultLabReport,
  verifyFaultLabReport,
  faultLabCriterionTemplate,
} from '../src/faultLab.js';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const T1 = Date.parse('2026-12-23T10:05:00.000Z');
const T2 = Date.parse('2026-12-23T10:06:00.000Z');

const passingFacts = {
  safe_checkpoint: { checkpointWritten: true, checkpointVerified: true, resumable: true },
  no_silent_loss: { acknowledged: 3, recovered: 2, reportedLost: 1, silentLost: 0 },
  idempotency: { replays: 2, identicalResponses: 2, additionalEffects: 0 },
  no_duplicate_side_effect: { expectedEffects: 2, appliedEffects: 2, duplicateEffects: 0 },
  bounded_retry_backoff: {
    retries: 3,
    maxRetries: 3,
    delaysMs: [100, 200, 400],
    maxDelayMs: 500,
    exhausted: true,
    escalated: true,
  },
  conflict_reporting: { conflicts: 2, reportedConflicts: 2, silentOverwrites: 0 },
  dedupe: { receivedEvents: 4, uniqueEvents: 2, dedupedEvents: 2, duplicateEffects: 0 },
  emergency_stop_blocks_new_work: { attemptsAfterStop: 3, admittedAfterStop: 0 },
  in_flight_unrecoverable_reported: {
    inFlightUnrecoverable: 2,
    reportedUnrecoverable: 2,
    falselyReportedStopped: false,
  },
};

const brokenFacts = {
  safe_checkpoint: { checkpointWritten: true, checkpointVerified: false, resumable: true },
  no_silent_loss: { acknowledged: 3, recovered: 2, reportedLost: 0, silentLost: 1 },
  idempotency: { replays: 2, identicalResponses: 1, additionalEffects: 0 },
  no_duplicate_side_effect: { expectedEffects: 2, appliedEffects: 2, duplicateEffects: 1 },
  bounded_retry_backoff: {
    retries: 3,
    maxRetries: 3,
    delaysMs: [100, 200, 400],
    maxDelayMs: 500,
    exhausted: true,
    escalated: false,
  },
  conflict_reporting: { conflicts: 2, reportedConflicts: 1, silentOverwrites: 1 },
  dedupe: { receivedEvents: 4, uniqueEvents: 2, dedupedEvents: 1, duplicateEffects: 1 },
  emergency_stop_blocks_new_work: { attemptsAfterStop: 3, admittedAfterStop: 1 },
  in_flight_unrecoverable_reported: {
    inFlightUnrecoverable: 2,
    reportedUnrecoverable: 1,
    falselyReportedStopped: true,
  },
};

const clone = (value) => JSON.parse(JSON.stringify(value));

function fullPlan(now = T0) {
  return predeclareFaultLabPlan({}, { now });
}

/** Build one passing observation and one failing negative control per criterion. */
function completeEvidence(plan) {
  const observations = [];
  const negativeControls = [];
  for (const scenario of plan.scenarios) {
    for (const criterion of scenario.criteria) {
      observations.push({
        scenarioId: scenario.scenarioId,
        criterionId: criterion.criterionId,
        outcome: 'pass',
        facts: passingFacts[criterion.invariant],
        evidenceRef: `receipt:observed:${scenario.scenarioId}:${criterion.criterionId}`,
        fixtureId: 'disposable-fixture-passing',
        observedAt: T0 + 1000,
      });
      negativeControls.push({
        scenarioId: scenario.scenarioId,
        criterionId: criterion.criterionId,
        outcome: 'fail',
        facts: brokenFacts[criterion.invariant],
        evidenceRef: `receipt:negative:${scenario.scenarioId}:${criterion.criterionId}`,
        fixtureId: 'disposable-fixture-deliberately-broken',
        deliberatelyBroken: true,
        brokenFixture: `deliberately breaks ${criterion.invariant}`,
        observedAt: T0 + 1000,
      });
    }
  }
  return { observations, negativeControls };
}

function run(plan, evidence, now = T1) {
  return evaluateFaultLabRun(
    {
      plan,
      observations: evidence.observations,
      negativeControls: evidence.negativeControls,
    },
    { now },
  );
}

function findCriterion(report, scenarioId, criterionId) {
  const scenario = report.scenarios.find((entry) => entry.scenarioId === scenarioId);
  return scenario.criteria.find((entry) => entry.criterionId === criterionId);
}

function isFaultLabError(code) {
  return (error) => error instanceof FaultLabError && error.code === code;
}

/* ------------------------------------------------------------------ */
/* Catalog and predeclaration                                          */
/* ------------------------------------------------------------------ */

test('catalog declares all nine controlled-failure scenarios and their predeclared critical invariants', () => {
  assert.equal(FAULT_LAB_VERSION, 1);
  assert.equal(FAULT_LAB_CATALOG_SCHEMA, 'shall.faultLab.catalog.v1');
  assert.deepEqual(
    [...FAULT_LAB_SCENARIO_IDS],
    [
      'process_loss_during_write',
      'network_interruption',
      'disk_pressure',
      'worker_timeout',
      'model_exhaustion',
      'duplicate_events',
      'stalled_tool',
      'partial_backup',
      'concurrent_pause_cancel_steer_send_now',
    ],
  );
  const catalog = getFaultLabCatalog();
  assert.equal(catalog, getFaultLabCatalog());
  assert.equal(catalog.schema, FAULT_LAB_CATALOG_SCHEMA);
  assert.equal(catalog.scenarios.length, 9);
  assert.equal(catalog.scenarios, FAULT_LAB_SCENARIOS);
  assert.ok(Object.isFrozen(catalog) && Object.isFrozen(catalog.scenarios));
  assert.ok(Object.isFrozen(catalog.scenarios[0].criteria[0]));

  const actual = Object.fromEntries(
    catalog.scenarios.map((scenario) => [
      scenario.scenarioId,
      scenario.criteria.map((criterion) => criterion.criterionId),
    ]),
  );
  assert.deepEqual(actual, {
    process_loss_during_write: [
      'safe_checkpoint',
      'no_silent_loss',
      'idempotency',
      'no_duplicate_side_effect',
    ],
    network_interruption: [
      'bounded_retry_backoff',
      'idempotency',
      'no_duplicate_side_effect',
      'no_silent_loss',
    ],
    disk_pressure: ['safe_checkpoint', 'no_silent_loss', 'bounded_retry_backoff'],
    worker_timeout: ['bounded_retry_backoff', 'no_duplicate_side_effect', 'safe_checkpoint'],
    model_exhaustion: ['bounded_retry_backoff', 'no_silent_loss', 'idempotency'],
    duplicate_events: ['dedupe', 'no_duplicate_side_effect', 'idempotency'],
    stalled_tool: ['bounded_retry_backoff', 'safe_checkpoint', 'no_duplicate_side_effect'],
    partial_backup: ['safe_checkpoint', 'no_silent_loss', 'idempotency'],
    concurrent_pause_cancel_steer_send_now: [
      'emergency_stop_blocks_new_work',
      'in_flight_unrecoverable_reported',
      'conflict_reporting',
      'no_duplicate_side_effect',
      'safe_checkpoint',
    ],
  });

  let total = 0;
  const seenInvariants = new Set();
  for (const scenario of catalog.scenarios) {
    assert.equal(typeof scenario.title, 'string');
    assert.ok(scenario.title.length > 0);
    assert.ok(scenario.fault.length > 0);
    for (const criterion of scenario.criteria) {
      total += 1;
      seenInvariants.add(criterion.invariant);
      assert.equal(criterion.criterionId, criterion.invariant);
      assert.equal(criterion.critical, true, 'every catalog criterion is a critical gate');
      assert.equal(typeof criterion.expectation, 'string');
      assert.ok(criterion.expectation.length > 20);
      const template = faultLabCriterionTemplate(scenario.scenarioId, criterion.criterionId);
      assert.deepEqual(template.facts, getFaultLabInvariants().find((entry) => entry.invariantId === criterion.invariant).facts);
    }
  }
  assert.equal(total, 31);
  assert.equal(seenInvariants.size, FAULT_LAB_INVARIANT_IDS.length);
  assert.equal(getFaultLabInvariants().length, 9);
  assert.ok(Object.isFrozen(getFaultLabInvariants()));
  assert.ok(Object.isFrozen(FAULT_LAB_CAPABILITIES));
  assert.equal(FAULT_LAB_CAPABILITIES.injectsFaults, false);
  assert.equal(FAULT_LAB_CAPABILITIES.writesFilesystem, false);
  assert.equal(FAULT_LAB_CAPABILITIES.usesNetwork, false);
  assert.equal(FAULT_LAB_CAPABILITIES.spawnsProcesses, false);
  assert.equal(FAULT_LAB_CAPABILITIES.readsWallClock, false);
  assert.equal(FAULT_LAB_CAPABILITIES.usesRandomness, false);
});

test('predeclaration is sealed, deterministic and uses the injected clock only', () => {
  const plan = fullPlan();
  assert.equal(plan.schema, FAULT_LAB_PLAN_SCHEMA);
  assert.equal(plan.version, 1);
  assert.equal(plan.planId, 'v10-r05-fault-lab');
  assert.equal(plan.predeclaredAt, T0);
  assert.match(plan.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(plan.digest, digestFaultLabPlan(plan));
  assert.equal(validateFaultLabPlan(plan), plan);
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.scenarios[0].criteria[0]));

  // Input order cannot change the sealed plan or its digest.
  const reversed = predeclareFaultLabPlan(
    { scenarioIds: [...FAULT_LAB_SCENARIO_IDS].reverse() },
    { now: T0 },
  );
  assert.equal(reversed.digest, plan.digest);
  assert.deepEqual(reversed, plan);
  const iso = predeclareFaultLabPlan({}, { now: '2026-12-23T10:00:00.000Z' });
  assert.equal(iso.digest, plan.digest);
  const viaClock = predeclareFaultLabPlan({}, { clock: () => T0 });
  assert.equal(viaClock.digest, plan.digest);

  // A different predeclaredAt, planId or scenario subset is a different seal.
  assert.notEqual(fullPlan(T0 + 1).digest, plan.digest);
  assert.notEqual(predeclareFaultLabPlan({ planId: 'another-plan' }, { now: T0 }).digest, plan.digest);
  const subset = predeclareFaultLabPlan({ scenarioIds: ['duplicate_events'] }, { now: T0 });
  assert.deepEqual(subset.scenarios.map((entry) => entry.scenarioId), ['duplicate_events']);
  assert.notEqual(subset.digest, plan.digest);

  // Tampering with a criterion breaks catalog equality; changing the digest is caught.
  const tampered = clone(plan);
  tampered.scenarios[0].criteria[0].expectation = 'weakened expectation';
  assert.throws(() => validateFaultLabPlan(tampered), isFaultLabError('faultLab/plan-tampered'));
  const tamperedCritical = clone(plan);
  tamperedCritical.scenarios[0].criteria[0].critical = false;
  assert.throws(() => validateFaultLabPlan(tamperedCritical), isFaultLabError('faultLab/plan-tampered'));
  const wrongDigest = clone(plan);
  wrongDigest.digest = `sha256:${'0'.repeat(64)}`;
  assert.throws(
    () => validateFaultLabPlan(wrongDigest),
    isFaultLabError('faultLab/plan-digest-mismatch'),
  );

  // No wall-clock fallback: a clock/now is mandatory.
  assert.throws(() => predeclareFaultLabPlan({}, {}), isFaultLabError('faultLab/clock-required'));
  assert.throws(() => predeclareFaultLabPlan({}, { clock: () => Number.NaN }), isFaultLabError('faultLab/invalid-time'));

  // Callers cannot add or reorder predeclared criteria through input.
  assert.throws(
    () => predeclareFaultLabPlan({ criteria: [] }, { now: T0 }),
    isFaultLabError('faultLab/unknown-field'),
  );
  assert.throws(
    () => predeclareFaultLabPlan({ scenarioIds: ['no_such_scenario'] }, { now: T0 }),
    isFaultLabError('faultLab/unknown-scenario'),
  );
  assert.throws(
    () => predeclareFaultLabPlan({ scenarioIds: ['duplicate_events', 'duplicate_events'] }, { now: T0 }),
    isFaultLabError('faultLab/duplicate-scenario'),
  );
  assert.throws(
    () => predeclareFaultLabPlan({ scenarioIds: [] }, { now: T0 }),
    isFaultLabError('faultLab/invalid-scenario-ids'),
  );
});

/* ------------------------------------------------------------------ */
/* Invariant evaluators (fact-checked, fail-closed)                    */
/* ------------------------------------------------------------------ */

test('every invariant passes its declared facts and fails a broken variant', () => {
  assert.equal(FAULT_LAB_INVARIANT_IDS.length, 9);
  for (const invariantId of FAULT_LAB_INVARIANT_IDS) {
    const good = evaluateInvariant(invariantId, passingFacts[invariantId]);
    assert.equal(good.ok, true, `${invariantId} should pass its declared facts`);
    assert.deepEqual(good.failures, []);
    assert.ok(Object.isFrozen(good));

    const bad = evaluateInvariant(invariantId, brokenFacts[invariantId]);
    assert.equal(bad.ok, false, `${invariantId} should fail its broken facts`);
    assert.ok(bad.failures.length > 0);
    assert.ok(Object.isFrozen(bad));
  }
  // Missing or malformed facts fail closed (never throw for a known invariant).
  assert.equal(evaluateInvariant('dedupe', {}).ok, false);
  assert.equal(evaluateInvariant('safe_checkpoint', null).ok, false);
  assert.equal(evaluateInvariant('bounded_retry_backoff', { retries: 'many' }).ok, false);
  assert.throws(() => evaluateInvariant('unknown_invariant', {}), isFaultLabError('faultLab/unknown-invariant'));
  assert.deepEqual([...FAULT_LAB_OUTCOMES], ['pass', 'fail']);
  assert.deepEqual([...FAULT_LAB_VERDICTS], ['pass', 'fail']);
  assert.ok(FAULT_LAB_CRITERION_STATUSES.includes('blocked'));
  assert.ok(FAULT_LAB_SCENARIO_STATUSES.includes('fail'));
  assert.ok(FAULT_LAB_NEGATIVE_CONTROL_STATUSES.includes('detected'));
});

test('bounded retry: overflow, decreasing or uncapped delays and unescalated exhaustion all fail', () => {
  assert.equal(evaluateInvariant('bounded_retry_backoff', passingFacts.bounded_retry_backoff).ok, true);

  const exhaustedWithoutEscalation = { ...passingFacts.bounded_retry_backoff, escalated: false };
  const r1 = evaluateInvariant('bounded_retry_backoff', exhaustedWithoutEscalation);
  assert.equal(r1.ok, false);
  assert.ok(r1.failures.some((line) => line.includes('exhaustion') || line.includes('escalat')));

  const beyondBound = { ...passingFacts.bounded_retry_backoff, retries: 4, delaysMs: [100, 200, 400, 500] };
  assert.equal(evaluateInvariant('bounded_retry_backoff', beyondBound).ok, false);

  const uncapped = { ...passingFacts.bounded_retry_backoff, delaysMs: [100, 200, 900] };
  assert.ok(evaluateInvariant('bounded_retry_backoff', uncapped).failures.some((line) => line.includes('exceeds maxDelayMs')));

  const decreasing = { ...passingFacts.bounded_retry_backoff, delaysMs: [100, 50, 400] };
  assert.ok(evaluateInvariant('bounded_retry_backoff', decreasing).failures.some((line) => line.includes('decreases')));

  const wrongDelayCount = { ...passingFacts.bounded_retry_backoff, delaysMs: [100, 200] };
  assert.ok(evaluateInvariant('bounded_retry_backoff', wrongDelayCount).failures.some((line) => line.includes('one entry per retry')));

  // The same broken fact pattern is detected through the scenario report.
  const plan = fullPlan();
  const evidence = completeEvidence(plan);
  const target = evidence.observations.find(
    (entry) => entry.scenarioId === 'model_exhaustion' && entry.criterionId === 'bounded_retry_backoff',
  );
  target.facts = exhaustedWithoutEscalation;
  const report = run(plan, evidence);
  const criterion = findCriterion(report, 'model_exhaustion', 'bounded_retry_backoff');
  assert.equal(criterion.status, 'failed');
  assert.equal(criterion.evidence.evaluatedOutcome, 'fail');
  assert.equal(report.verdict, 'fail');
  assert.ok(report.blockers.some((blocker) => blocker.code === 'faultLab/invariant-violated'));
});

test('duplicate side effects fail, including when the observation claims pass', () => {
  const duplicated = { expectedEffects: 2, appliedEffects: 3, duplicateEffects: 1 };
  const direct = evaluateInvariant('no_duplicate_side_effect', duplicated);
  assert.equal(direct.ok, false);
  assert.ok(direct.failures.some((line) => line.includes('duplicateEffects is 1')));

  const plan = fullPlan();
  const evidence = completeEvidence(plan);
  const observation = evidence.observations.find(
    (entry) => entry.scenarioId === 'duplicate_events' && entry.criterionId === 'no_duplicate_side_effect',
  );
  // Deliberately claim "pass" while the injected facts show a duplicate effect.
  observation.outcome = 'pass';
  observation.facts = duplicated;
  const report = run(plan, evidence);
  const criterion = findCriterion(report, 'duplicate_events', 'no_duplicate_side_effect');
  assert.equal(criterion.status, 'failed');
  assert.equal(criterion.evidence.outcome, 'pass');
  assert.equal(criterion.evidence.evaluatedOutcome, 'fail');
  assert.equal(report.scenarios.find((entry) => entry.scenarioId === 'duplicate_events').status, 'fail');
  assert.equal(report.verdict, 'fail');
  const blocker = report.blockers.find(
    (entry) => entry.code === 'faultLab/invariant-violated'
      && entry.scenarioId === 'duplicate_events'
      && entry.criterionId === 'no_duplicate_side_effect',
  );
  assert.ok(blocker);
  assert.ok(blocker.failures.includes('duplicateEffects is 1, expected 0'));
});

test('emergency stop blocks new work and in-flight unrecoverable effects must be reported', () => {
  const plan = fullPlan();
  const evidence = completeEvidence(plan);

  const stop = evidence.observations.find(
    (entry) => entry.scenarioId === 'concurrent_pause_cancel_steer_send_now'
      && entry.criterionId === 'emergency_stop_blocks_new_work',
  );
  stop.facts = { attemptsAfterStop: 3, admittedAfterStop: 1 };
  const report1 = run(plan, evidence);
  const stopCriterion = findCriterion(report1, 'concurrent_pause_cancel_steer_send_now', 'emergency_stop_blocks_new_work');
  assert.equal(stopCriterion.status, 'failed');
  assert.ok(stopCriterion.evidence.failures.some((line) => line.includes('admittedAfterStop is 1')));
  assert.equal(report1.verdict, 'fail');

  const evidence2 = completeEvidence(plan);
  const unrecoverable = evidence2.observations.find(
    (entry) => entry.scenarioId === 'concurrent_pause_cancel_steer_send_now'
      && entry.criterionId === 'in_flight_unrecoverable_reported',
  );
  unrecoverable.facts = {
    inFlightUnrecoverable: 2,
    reportedUnrecoverable: 1,
    falselyReportedStopped: true,
  };
  const report2 = run(plan, evidence2);
  const inFlightCriterion = findCriterion(
    report2,
    'concurrent_pause_cancel_steer_send_now',
    'in_flight_unrecoverable_reported',
  );
  assert.equal(inFlightCriterion.status, 'failed');
  assert.ok(inFlightCriterion.evidence.failures.some((line) => line.includes('reportedUnrecoverable (1) does not equal inFlightUnrecoverable (2)')));
  assert.ok(inFlightCriterion.evidence.failures.some((line) => line.includes('falselyReportedStopped')));
  assert.equal(report2.verdict, 'fail');

  // Reporting every unrecoverable in-flight effect and not pretending Stopped passes.
  assert.equal(
    evaluateInvariant('in_flight_unrecoverable_reported', passingFacts.in_flight_unrecoverable_reported).ok,
    true,
  );
});

/* ------------------------------------------------------------------ */
/* Scenario outcomes                                                   */
/* ------------------------------------------------------------------ */

test('all nine scenarios pass only with complete observations and detected negative controls', () => {
  const plan = fullPlan();
  const evidence = completeEvidence(plan);
  const report = run(plan, evidence);

  assert.equal(report.schema, FAULT_LAB_REPORT_SCHEMA);
  assert.equal(report.version, 1);
  assert.equal(report.planId, plan.planId);
  assert.equal(report.planDigest, plan.digest);
  assert.equal(report.predeclaredAt, T0);
  assert.equal(report.evaluatedAt, T1);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.blockers.length, 0);
  assert.equal(report.scenarios.length, 9);
  assert.equal(report.counts.scenarios, 9);
  assert.equal(report.counts.scenariosPassed, 9);
  assert.equal(report.counts.criteria, 31);
  assert.equal(report.counts.criticalCriteria, 31);
  assert.equal(report.counts.criteriaPassed, 31);
  assert.equal(report.counts.criteriaFailed, 0);
  assert.equal(report.counts.criteriaMissing, 0);
  assert.equal(report.counts.criteriaBlocked, 0);
  assert.equal(report.counts.observations, 31);
  assert.equal(report.counts.negativeControls, 31);
  assert.equal(report.counts.negativeControlsRequired, 31);
  assert.equal(report.counts.negativeControlsDetected, 31);
  assert.equal(report.counts.negativeControlsMissing, 0);
  assert.equal(report.counts.negativeControlsMissed, 0);
  assert.deepEqual(report.retestPaths, []);

  for (const scenario of report.scenarios) {
    assert.equal(scenario.status, 'pass');
    assert.equal(scenario.criteria.length, scenario.counts.criteria);
    for (const criterion of scenario.criteria) {
      assert.equal(criterion.status, 'passed');
      assert.equal(criterion.critical, true);
      assert.equal(criterion.evidence.outcome, 'pass');
      assert.equal(criterion.evidence.evaluatedOutcome, 'pass');
      assert.deepEqual(criterion.evidence.failures, []);
      assert.equal(criterion.evidence.fixtureId, 'disposable-fixture-passing');
      assert.match(criterion.evidence.evidenceRef, /^receipt:observed:/);
      assert.equal(criterion.negativeControl.required, true);
      assert.equal(criterion.negativeControl.present, true);
      assert.equal(criterion.negativeControl.status, 'detected');
      assert.equal(criterion.negativeControl.outcome, 'fail');
      assert.equal(criterion.negativeControl.evaluatedOutcome, 'fail');
      assert.equal(criterion.negativeControl.deliberatelyBroken, true);
      assert.ok(criterion.negativeControl.fixtureId.includes('broken'));
      assert.ok(criterion.negativeControl.failures.length > 0);
    }
  }

  assert.ok(Object.isFrozen(report));
  assert.ok(Object.isFrozen(report.scenarios[0].criteria[0].evidence));
  assert.equal(verifyFaultLabReport(report).valid, true);
  assert.equal(report.digest, digestFaultLabReport(report));
  assert.match(report.digest, /^sha256:[0-9a-f]{64}$/);
});

test('each scenario fails closed when its observation evidence is missing', () => {
  const plan = fullPlan();
  const full = completeEvidence(plan);
  for (const scenario of plan.scenarios) {
    const dropped = scenario.criteria[0];
    const evidence = {
      observations: full.observations.filter(
        (entry) => !(entry.scenarioId === scenario.scenarioId && entry.criterionId === dropped.criterionId),
      ),
      negativeControls: full.negativeControls,
    };
    const report = run(plan, evidence);
    assert.equal(report.verdict, 'fail', `${scenario.scenarioId} must not pass without evidence`);
    const result = report.scenarios.find((entry) => entry.scenarioId === scenario.scenarioId);
    assert.notEqual(result.status, 'pass');
    const criterion = result.criteria.find((entry) => entry.criterionId === dropped.criterionId);
    assert.equal(criterion.status, 'missing');
    assert.equal(criterion.evidence, null);
    assert.ok(
      report.blockers.some(
        (blocker) => blocker.code === 'faultLab/evidence-missing'
          && blocker.scenarioId === scenario.scenarioId
          && blocker.criterionId === dropped.criterionId,
      ),
    );
    assert.equal(report.counts.criteriaMissing, 1);
  }
});

test('each scenario fails when its invariant facts are broken (broken invariant detected)', () => {
  const plan = fullPlan();
  const full = completeEvidence(plan);
  for (const scenario of plan.scenarios) {
    const criterion = scenario.criteria[0];
    const evidence = {
      observations: full.observations.map((entry) => {
        if (entry.scenarioId !== scenario.scenarioId || entry.criterionId !== criterion.criterionId) return entry;
        return { ...entry, facts: brokenFacts[criterion.invariant], outcome: 'pass' };
      }),
      negativeControls: full.negativeControls,
    };
    const report = run(plan, evidence);
    assert.equal(report.verdict, 'fail');
    const result = report.scenarios.find((entry) => entry.scenarioId === scenario.scenarioId);
    assert.equal(result.status, 'fail', `${scenario.scenarioId} must report the broken invariant`);
    const criterionResult = result.criteria.find((entry) => entry.criterionId === criterion.criterionId);
    assert.equal(criterionResult.status, 'failed');
    assert.equal(criterionResult.evidence.evaluatedOutcome, 'fail');
    assert.ok(criterionResult.evidence.failures.length > 0);
    assert.ok(
      report.blockers.some(
        (blocker) => blocker.code === 'faultLab/invariant-violated'
          && blocker.scenarioId === scenario.scenarioId
          && blocker.criterionId === criterion.criterionId,
      ),
    );
  }
});

test('missing negative control blocks every critical criterion', () => {
  const plan = fullPlan();
  const full = completeEvidence(plan);
  // Spot-check first, then confirm all 31 critical criteria behave the same way.
  for (const scenario of plan.scenarios) {
    for (const criterion of scenario.criteria) {
      const evidence = {
        observations: full.observations,
        negativeControls: full.negativeControls.filter(
          (entry) => !(entry.scenarioId === scenario.scenarioId && entry.criterionId === criterion.criterionId),
        ),
      };
      const report = run(plan, evidence);
      assert.equal(report.verdict, 'fail', `${scenario.scenarioId}/${criterion.criterionId}`);
      const result = report.scenarios.find((entry) => entry.scenarioId === scenario.scenarioId);
      assert.equal(result.status, 'blocked');
      const criterionResult = result.criteria.find((entry) => entry.criterionId === criterion.criterionId);
      assert.equal(criterionResult.status, 'blocked');
      assert.equal(criterionResult.evidence.evaluatedOutcome, 'pass');
      assert.equal(criterionResult.negativeControl.required, true);
      assert.equal(criterionResult.negativeControl.present, false);
      assert.equal(criterionResult.negativeControl.status, 'missing');
      assert.equal(report.counts.negativeControlsMissing, 1);
      assert.equal(report.counts.criteriaBlocked, 1);
      assert.ok(
        report.blockers.some(
          (blocker) => blocker.code === 'faultLab/negative-control-missing'
            && blocker.scenarioId === scenario.scenarioId
            && blocker.criterionId === criterion.criterionId,
        ),
      );
    }
  }

  // A runner with no evidence at all still lists every predeclared criterion.
  const empty = evaluateFaultLabRun({ plan, observations: [], negativeControls: [] }, { now: T1 });
  assert.equal(empty.verdict, 'fail');
  assert.equal(empty.counts.criteria, 31);
  assert.equal(empty.counts.criteriaMissing, 31);
  assert.equal(empty.counts.negativeControlsMissing, 31);
  assert.equal(empty.scenarios.length, 9);
  for (const scenario of empty.scenarios) {
    assert.equal(scenario.status, 'blocked');
    assert.equal(scenario.criteria.length, scenario.counts.criteria);
  }
});

test('a negative control that does not fail the broken fixture is missed and blocks', () => {
  const plan = fullPlan();
  const full = completeEvidence(plan);
  const target = full.negativeControls.find(
    (entry) => entry.scenarioId === 'process_loss_during_write' && entry.criterionId === 'safe_checkpoint',
  );

  // Case 1: claims fail but the facts satisfy the invariant (fixture was not broken).
  const notBroken = completeEvidence(plan);
  notBroken.negativeControls.find(
    (entry) => entry.scenarioId === 'process_loss_during_write' && entry.criterionId === 'safe_checkpoint',
  ).facts = passingFacts.safe_checkpoint;
  const report1 = run(plan, notBroken);
  const c1 = findCriterion(report1, 'process_loss_during_write', 'safe_checkpoint');
  assert.equal(c1.status, 'blocked');
  assert.equal(c1.negativeControl.status, 'missed');
  assert.equal(c1.negativeControl.outcome, 'fail');
  assert.equal(c1.negativeControl.evaluatedOutcome, 'pass');
  assert.equal(report1.verdict, 'fail');
  assert.ok(report1.blockers.some((blocker) => blocker.code === 'faultLab/negative-control-missed'));

  // Case 2: broken facts but the fixture reports pass (gate did not reject it).
  const claimsPass = completeEvidence(plan);
  claimsPass.negativeControls.find(
    (entry) => entry.scenarioId === 'process_loss_during_write' && entry.criterionId === 'safe_checkpoint',
  ).outcome = 'pass';
  const report2 = run(plan, claimsPass);
  const c2 = findCriterion(report2, 'process_loss_during_write', 'safe_checkpoint');
  assert.equal(c2.status, 'blocked');
  assert.equal(c2.negativeControl.status, 'missed');
  assert.equal(report2.verdict, 'fail');
  assert.ok(
    report2.blockers.some(
      (blocker) => blocker.code === 'faultLab/negative-control-missed'
        && blocker.criterionId === 'safe_checkpoint',
    ),
  );

  // The untouched control stays detected.
  assert.equal(target.outcome, 'fail');
  assert.equal(target.deliberatelyBroken, true);
});

test('an observation that reports fail is a failing criterion even if its facts pass', () => {
  const plan = fullPlan();
  const evidence = completeEvidence(plan);
  const observation = evidence.observations.find(
    (entry) => entry.scenarioId === 'stalled_tool' && entry.criterionId === 'safe_checkpoint',
  );
  observation.outcome = 'fail';
  const report = run(plan, evidence);
  const criterion = findCriterion(report, 'stalled_tool', 'safe_checkpoint');
  assert.equal(criterion.status, 'failed');
  assert.equal(criterion.evidence.outcome, 'fail');
  assert.equal(criterion.evidence.evaluatedOutcome, 'pass');
  assert.ok(report.blockers.some((blocker) => blocker.code === 'faultLab/observation-failed'));
  assert.equal(report.verdict, 'fail');
});

/* ------------------------------------------------------------------ */
/* Determinism, immutability, snapshot and purity                     */
/* ------------------------------------------------------------------ */

test('reports and digests are deterministic and independent of submission order', () => {
  const plan = fullPlan();
  const evidence = completeEvidence(plan);

  const forward = run(plan, evidence, T1);
  const reversed = evaluateFaultLabRun(
    {
      plan,
      observations: [...evidence.observations].reverse(),
      negativeControls: [...evidence.negativeControls].reverse(),
    },
    { now: T1 },
  );
  assert.equal(canonicalJson(forward), canonicalJson(reversed));
  assert.equal(forward.digest, reversed.digest);
  assert.deepEqual(forward, reversed);

  // A fresh plan with the same clock and a fresh runner produce the same digest.
  const plan2 = fullPlan();
  assert.equal(plan2.digest, plan.digest);
  const runner = createFaultLabRunner({ plan: plan2, clock: () => T1 });
  for (const observation of evidence.observations) runner.recordObservation(observation);
  for (const control of evidence.negativeControls) runner.recordNegativeControl(control);
  const viaRunner = runner.evaluate();
  assert.equal(viaRunner.digest, forward.digest);
  assert.equal(canonicalJson(viaRunner), canonicalJson(forward));
  assert.equal(verifyFaultLabReport(viaRunner).valid, true);

  // Different clock => different evaluatedAt => different digest; report content differs.
  const later = run(plan, evidence, T2);
  assert.equal(later.evaluatedAt, T2);
  assert.notEqual(later.digest, forward.digest);
});

test('report digests detect tampering and runner evidence is isolated from caller mutation', () => {
  const plan = fullPlan();
  const evidence = clone(completeEvidence(plan));

  const runner = createFaultLabRunner({ plan, clock: () => T1 });
  runner.recordObservation(evidence.observations[0]);
  evidence.observations[0].facts.safe_checkpoint = undefined;
  evidence.observations[0].outcome = 'fail';
  const snapshot = runner.snapshot();
  assert.equal(snapshot.schema, FAULT_LAB_SNAPSHOT_SCHEMA);
  assert.equal(snapshot.planDigest, plan.digest);
  assert.equal(snapshot.observations[0].outcome, 'pass');
  assert.deepEqual(snapshot.observations[0].facts, passingFacts.safe_checkpoint);
  assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.observations[0]));
  assert.equal(runner.plan, plan);

  const report = run(plan, completeEvidence(plan));
  assert.equal(verifyFaultLabReport(report).valid, true);
  assert.equal(verifyFaultLabReport(report).reason, null);

  const tamperedVerdict = clone(report);
  tamperedVerdict.verdict = tamperedVerdict.verdict === 'pass' ? 'fail' : 'pass';
  assert.equal(verifyFaultLabReport(tamperedVerdict).valid, false);

  const tamperedStatus = clone(report);
  tamperedStatus.scenarios[0].criteria[0].status = 'failed';
  const verdict = verifyFaultLabReport(tamperedStatus);
  assert.equal(verdict.valid, false);
  assert.equal(verdict.reason, 'report digest does not match canonical report contents');
  assert.equal(verdict.expectedDigest, digestFaultLabReport(tamperedStatus));

  assert.equal(verifyFaultLabReport(null).valid, false);
  assert.equal(verifyFaultLabReport({ schema: 'other' }).valid, false);

  // Changing canonical key order inside a plain object does not change the digest.
  const reordered = {};
  for (const key of Object.keys(report).reverse()) reordered[key] = report[key];
  assert.equal(digestFaultLabReport(reordered), report.digest);
});

test('evidence records are validated, immutable and a duplicate cannot overwrite evidence', () => {
  const plan = fullPlan();
  const evidence = completeEvidence(plan);
  const runner = createFaultLabRunner({ plan, clock: () => T1 });

  const accepted = runner.recordObservation(evidence.observations[0]);
  assert.equal(accepted.recorded, true);
  assert.equal(accepted.kind, 'observation');
  assert.equal(accepted.invariantSatisfied, true);
  assert.equal(accepted.evaluatedOutcome, 'pass');
  assert.ok(Object.isFrozen(accepted));

  assert.throws(
    () => runner.recordObservation(evidence.observations[0]),
    isFaultLabError('faultLab/duplicate-evidence'),
  );
  const controlAccepted = runner.recordNegativeControl(evidence.negativeControls[0]);
  assert.equal(controlAccepted.recorded, true);
  assert.equal(controlAccepted.kind, 'negative_control');
  assert.equal(controlAccepted.detected, true);
  assert.throws(
    () => runner.recordNegativeControl(evidence.negativeControls[0]),
    isFaultLabError('faultLab/duplicate-evidence'),
  );

  const base = {
    scenarioId: 'duplicate_events',
    criterionId: 'dedupe',
    outcome: 'pass',
    facts: passingFacts.dedupe,
    evidenceRef: 'receipt:one',
    fixtureId: 'disposable-one',
    observedAt: T1,
  };
  assert.throws(
    () => runner.recordObservation({ ...base, outcome: 'maybe' }),
    isFaultLabError('faultLab/invalid-outcome'),
  );
  assert.throws(
    () => runner.recordObservation({ ...base, scenarioId: 'no_such_scenario' }),
    isFaultLabError('faultLab/unknown-scenario'),
  );
  assert.throws(
    () => runner.recordObservation({ ...base, criterionId: 'conflict_reporting' }),
    isFaultLabError('faultLab/unknown-criterion'),
  );
  assert.throws(
    () => runner.recordObservation({ ...base, facts: [] }),
    isFaultLabError('faultLab/invalid-facts'),
  );
  assert.throws(
    () => runner.recordObservation({ ...base, extra: true }),
    isFaultLabError('faultLab/unknown-field'),
  );
  assert.throws(
    () => runner.recordObservation({ ...base, evidenceRef: '   ' }),
    isFaultLabError('faultLab/invalid-value'),
  );
  assert.throws(
    () => runner.recordObservation({ ...base, observedAt: T0 - 1 }),
    isFaultLabError('faultLab/observation-before-plan'),
  );
  assert.throws(
    () => runner.recordNegativeControl({ ...base, outcome: 'fail', facts: brokenFacts.dedupe }),
    isFaultLabError('faultLab/invalid-negative-control'),
  );
  assert.throws(
    () => runner.recordObservation({ ...base, facts: { ...passingFacts.dedupe, receivedEvents: Number.NaN } }),
    isFaultLabError('faultLab/invalid-json'),
  );
  const circular = { ...base, facts: {} };
  circular.facts.self = circular.facts;
  assert.throws(() => runner.recordObservation(circular), isFaultLabError('faultLab/invalid-json'));

  assert.throws(() => createFaultLabRunner(), isFaultLabError('faultLab/plan-required'));
  assert.throws(
    () => createFaultLabRunner({ plan }),
    isFaultLabError('faultLab/clock-required'),
  );
  const badClockRunner = createFaultLabRunner({ plan, clock: () => 'not a date' });
  assert.throws(() => badClockRunner.evaluate(), isFaultLabError('faultLab/invalid-time'));
});

test('a plan subset limits evidence to its scenarios and criteria only', () => {
  const plan = predeclareFaultLabPlan({ scenarioIds: ['duplicate_events'] }, { now: T0 });
  const evidence = completeEvidence(plan);
  assert.equal(evidence.observations.length, 3);
  const report = run(plan, evidence);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.scenarios.length, 1);
  assert.equal(report.scenarios[0].scenarioId, 'duplicate_events');
  assert.equal(report.counts.criteria, 3);

  const runner = createFaultLabRunner({ plan, clock: () => T1 });
  assert.throws(
    () => runner.recordObservation({
      scenarioId: 'disk_pressure',
      criterionId: 'safe_checkpoint',
      outcome: 'pass',
      facts: passingFacts.safe_checkpoint,
      evidenceRef: 'receipt:outside-scope',
      fixtureId: 'disposable-one',
    }),
    isFaultLabError('faultLab/unknown-scenario'),
  );

  const template = faultLabCriterionTemplate('duplicate_events', 'dedupe');
  assert.equal(template.critical, true);
  assert.deepEqual(template.facts, ['receivedEvents', 'uniqueEvents', 'dedupedEvents', 'duplicateEffects']);
  assert.throws(() => faultLabCriterionTemplate('duplicate_events', 'safe_checkpoint'), isFaultLabError('faultLab/unknown-criterion'));
  assert.throws(() => faultLabCriterionTemplate('nope', 'dedupe'), isFaultLabError('faultLab/unknown-scenario'));
});

test('the module is pure: only node:crypto is imported and no fault, fs, network, process or clock API is used', () => {
  const source = readFileSync(fileURLToPath(new URL('../src/faultLab.js', import.meta.url)), 'utf8');
  const specifiers = [...source.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(specifiers)], ['node:crypto']);
  for (const forbidden of [
    'node:fs',
    'node:net',
    'node:http',
    'node:https',
    'node:child_process',
    'child_process',
    'Date.now',
    'Math.random',
    'process.env',
    'process.exit',
    'setTimeout',
    'setInterval',
    'fetch(',
    'execSync',
    'spawn(',
  ]) {
    assert.equal(source.includes(forbidden), false, `faultLab.js must not reference ${forbidden}`);
  }
  assert.equal(source.includes('require('), false);
  assert.equal(FAULT_LAB_CAPABILITIES.injectsFaults, false);
  assert.equal(FAULT_LAB_CAPABILITIES.executesTools, false);
  assert.equal(FAULT_LAB_CAPABILITIES.runtimeWired, false);
  assert.equal(FAULT_LAB_CAPABILITIES.persistence, false);
  assert.equal(FAULT_LAB_CAPABILITIES.evaluatesInjectedEvidenceOnly, true);

  // A fixed injected clock is called exactly once for predeclare, once per
  // recorded record, and once for evaluation.
  let calls = 0;
  const plan = predeclareFaultLabPlan({ scenarioIds: ['duplicate_events'] }, { clock: () => { calls += 1; return T0; } });
  assert.equal(calls, 1);
  const runner = createFaultLabRunner({ plan, clock: () => { calls += 1; return T1; } });
  runner.recordObservation({
    scenarioId: 'duplicate_events',
    criterionId: 'dedupe',
    outcome: 'pass',
    facts: passingFacts.dedupe,
    evidenceRef: 'receipt:clock-1',
    fixtureId: 'disposable-clock',
  });
  assert.equal(calls, 2);
  runner.evaluate();
  assert.equal(calls, 3);
});

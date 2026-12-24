// V10 QA-01 / SW-357-F2 — fifth pure core wiring: faultLab.
//
// GET /api/v1/v7/qualification/evidence now also reads ONE persisted bundle at
// workforce_settings key `v7.qualification.faultLab.v1` (schema
// shall.v7QualificationFaultLabInput.v1) and evaluates it through the pure
// faultLab evaluateFaultLabRun with the injected runtime clock.
//
// This suite covers the persisted input contract, the sanitized response,
// corrupt input handling, full sealed-catalog coverage, the five-core overall
// pass gate, the zero-argument owner-only read route and static wiring
// boundaries.
//
// Every fixture is synthetic and in-memory. No fault is injected, no live
// fault run, browser, network, Keychain or real account is used.
//
//   node --test --test-reporter=spec apps/local-runtime/test/v10-qa01-faultlab-wiring.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import {
  V7_QUALIFICATION_EVIDENCE_LIMITATIONS,
  V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD,
  V7_QUALIFICATION_EVIDENCE_ROUTE_PATH,
  V7_QUALIFICATION_EVIDENCE_STATUSES,
  V7_QUALIFICATION_FAULT_LAB_INPUT_KEYS,
  V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA,
  V7_QUALIFICATION_FAULT_LAB_INPUT_VERSION,
  V7_QUALIFICATION_FAULT_LAB_REQUIRED_INPUT_KEYS,
  V7_QUALIFICATION_FAULT_LAB_STATE_KEY,
  aggregateQualificationStatus,
  createV7QualificationEvidenceReader,
  createV7QualificationEvidenceRouteHandler,
  digestV7QualificationFaultLabInput,
} from '../src/v7QualificationWiring.js';
import {
  FAULT_LAB_INVARIANT_IDS,
  FAULT_LAB_REPORT_SCHEMA,
  FAULT_LAB_SCENARIO_IDS,
  FAULT_LAB_VERSION,
  canonicalJson,
  evaluateFaultLabRun,
  getFaultLabCatalog,
  predeclareFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';

const T0 = Date.parse('2026-12-23T10:00:00.000Z');
const T1 = Date.parse('2026-12-23T10:05:00.000Z');
const KEY = V7_QUALIFICATION_FAULT_LAB_STATE_KEY;
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const WIRING_SOURCE = readFileSync(join(THIS_DIR, '../src/v7QualificationWiring.js'), 'utf8');
const CLIENT_SOURCE = readFileSync(join(THIS_DIR, '../src/v3-client.js'), 'utf8');

const CATALOG = getFaultLabCatalog();
const ALL_CRITERIA = CATALOG.scenarios.flatMap((scenario) => scenario.criteria);
const CRITERIA_BY_INVARIANT = new Map(ALL_CRITERIA.map((criterion) => [criterion.invariant, criterion]));
const CRITICAL_CRITERIA = ALL_CRITERIA.filter((criterion) => criterion.critical === true).length;

const SENTINELS = Object.freeze({
  planId: 'W652_PLAN_ID_SENTINEL_MUST_NOT_ECHO',
  evidenceRef: 'W652_EVIDENCE_REF_SENTINEL_MUST_NOT_ECHO',
  fixtureId: 'W652_FIXTURE_ID_SENTINEL_MUST_NOT_ECHO',
  brokenFixture: 'W652_BROKEN_FIXTURE_SENTINEL_MUST_NOT_ECHO',
  notes: 'W652_NOTES_SENTINEL_MUST_NOT_ECHO',
});
const SENTINEL_VALUES = Object.freeze(Object.values(SENTINELS));

const PASSING_FACTS = Object.freeze({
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
});

const BROKEN_FACTS = Object.freeze({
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
});

const clone = (value) => JSON.parse(JSON.stringify(value));

function makePlan(scenarioIds = [...FAULT_LAB_SCENARIO_IDS]) {
  return predeclareFaultLabPlan({ planId: SENTINELS.planId, scenarioIds }, { now: T0 });
}

/** Complete passing observations + detected negative controls for a plan. */
function evidenceFor(plan) {
  const observations = [];
  const negativeControls = [];
  for (const scenario of plan.scenarios) {
    for (const criterion of scenario.criteria) {
      observations.push({
        scenarioId: scenario.scenarioId,
        criterionId: criterion.criterionId,
        outcome: 'pass',
        facts: PASSING_FACTS[criterion.invariant],
        evidenceRef: SENTINELS.evidenceRef,
        fixtureId: SENTINELS.fixtureId,
        notes: SENTINELS.notes,
        observedAt: T0 + 1000,
      });
      negativeControls.push({
        scenarioId: scenario.scenarioId,
        criterionId: criterion.criterionId,
        outcome: 'fail',
        facts: BROKEN_FACTS[criterion.invariant],
        evidenceRef: SENTINELS.evidenceRef,
        fixtureId: SENTINELS.fixtureId,
        brokenFixture: SENTINELS.brokenFixture,
        notes: SENTINELS.notes,
        deliberatelyBroken: true,
        observedAt: T0 + 1000,
      });
    }
  }
  return { observations, negativeControls };
}

function makeBundle(overrides = {}, { plan = makePlan() } = {}) {
  const evidence = evidenceFor(plan);
  const bundle = {
    schema: V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA,
    version: V7_QUALIFICATION_FAULT_LAB_INPUT_VERSION,
    plan,
    observations: evidence.observations,
    negativeControls: evidence.negativeControls,
    ...overrides,
  };
  delete bundle.digest;
  bundle.digest = digestV7QualificationFaultLabInput(bundle);
  return bundle;
}

function reseal(bundle) {
  const copy = clone(bundle);
  delete copy.digest;
  copy.digest = digestV7QualificationFaultLabInput(copy);
  return copy;
}

function pureInputOf(bundle) {
  return {
    plan: bundle.plan,
    observations: bundle.observations,
    negativeControls: bundle.negativeControls,
  };
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return db;
}

function seedRow(db, valueJson, key = KEY) {
  db.prepare(
    'INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
  ).run(key, valueJson, new Date(T1).toISOString());
}

function snapshot(db) {
  return JSON.stringify(db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all());
}

function readWith(db, now = () => T1) {
  return createV7QualificationEvidenceReader({ db, now })();
}

function readFaultLab(db) {
  return readWith(db).faultLab;
}

function coreById(bundle, id) {
  return bundle.cores.find((core) => core.id === id);
}

/** Full passing summary objects for aggregateQualificationStatus gating. */
function rehearsalPassSummary() {
  return {
    coverageComplete: true,
    catalogScenarios: 68,
    scenarioCount: 68,
    missingCatalogScenarioCount: 0,
    unexpectedScenarioCount: 0,
    duplicateScenarioCount: 0,
  };
}

function faultLabPassSummary(overrides = {}) {
  return {
    coverageComplete: true,
    catalogScenarios: FAULT_LAB_SCENARIO_IDS.length,
    catalogInvariants: FAULT_LAB_INVARIANT_IDS.length,
    catalogCriteria: ALL_CRITERIA.length,
    catalogCriticalCriteria: CRITICAL_CRITERIA,
    scenarioCount: FAULT_LAB_SCENARIO_IDS.length,
    invariantCount: FAULT_LAB_INVARIANT_IDS.length,
    criterionCount: ALL_CRITERIA.length,
    criticalCriteriaCount: CRITICAL_CRITERIA,
    missingCatalogScenarioCount: 0,
    missingCatalogCriterionCount: 0,
    missingCatalogInvariantCount: 0,
    unexpectedScenarioCount: 0,
    duplicateScenarioCount: 0,
    unexpectedCriterionCount: 0,
    duplicateCriterionCount: 0,
    ...overrides,
  };
}

function core(status = 'pass', report = null) {
  return { status, statusReasons: status === 'pass' ? [] : [`${status}_reason`], report };
}

function allPassArgs() {
  return {
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: core('pass'),
    dossier: core('pass'),
    rehearsal: core('pass', rehearsalPassSummary()),
    faultLab: core('pass', faultLabPassSummary()),
  };
}

/* ------------------------------------------------------------------ */
/* Static contract and absent input                                    */
/* ------------------------------------------------------------------ */

test('W652 static contract: strict three-field pure input, sealed digest, duplicate scanner, full coverage gate, five wired cores and UI copy', () => {
  assert.deepEqual([...V7_QUALIFICATION_FAULT_LAB_INPUT_KEYS], [
    'schema', 'version', 'plan', 'observations', 'negativeControls', 'digest',
  ]);
  assert.deepEqual([...V7_QUALIFICATION_FAULT_LAB_REQUIRED_INPUT_KEYS], [
    'schema', 'version', 'plan', 'observations', 'negativeControls', 'digest',
  ]);
  // The pure API accepts only plan/observations/negativeControls; no other
  // persisted input field is invented or forwarded.
  assert.deepEqual(
    V7_QUALIFICATION_FAULT_LAB_REQUIRED_INPUT_KEYS.filter((key) => !['schema', 'version', 'digest'].includes(key)).sort(),
    ['negativeControls', 'observations', 'plan'],
  );
  assert.equal(FAULT_LAB_SCENARIO_IDS.length, 9);
  assert.equal(FAULT_LAB_INVARIANT_IDS.length, 9);
  assert.equal(ALL_CRITERIA.length, 31);
  assert.equal(CRITICAL_CRITERIA, 31);
  assert.equal(CRITERIA_BY_INVARIANT.size, 9);
  assert.ok(ALL_CRITERIA.every((criterion) => criterion.critical === true));

  for (const needle of [
    'evaluateFaultLabRun(pureInput, { now: nowMs })',
    'validateFaultLabPlan(bundle.plan)',
    'verifyFaultLabReport(report)',
    "scanV7QualificationDossierInputJson(row.value_json) === 'duplicate'",
    'digestV7QualificationFaultLabInput',
    'faultLabCoverage',
    'faultLabCoverageComplete',
    'all five wired cores',
    'none is left unwired',
  ]) assert.ok(WIRING_SOURCE.includes(needle), `wiring contains ${needle}`);
  assert.equal(WIRING_SOURCE.includes('faultLab is reported not wired'), false);
  assert.equal(WIRING_SOURCE.includes('all four wired cores'), false);
  assert.equal(WIRING_SOURCE.includes('this is still a partial qualification surface'), false);

  assert.ok(CLIENT_SOURCE.includes("const V7_QE_WIRED_CORE_IDS = ['evidenceGate', 'ownerReadinessReport', 'verificationDossier', 'permissionRehearsal', 'faultLab'];"));
  assert.ok(CLIENT_SOURCE.includes('Passed — all five wired cores evaluated and passed'));
  assert.equal(CLIENT_SOURCE.includes('all four wired cores'), false);
  assert.equal(CLIENT_SOURCE.includes('faultLab remains unwired'), false);
  assert.ok(CLIENT_SOURCE.includes('faultLab over the persisted v7.qualification.faultLab.v1 bundle'));
  assert.ok(CLIENT_SOURCE.includes('a pass requires all five wired cores to be evaluated and pass'));
  assert.equal(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, '/api/v1/v7/qualification/evidence');
  assert.equal(V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD, 'GET');
});

test('W652 reader (absent faultLab row): wired:false, not_run, report:null, no_fault_lab_input; five cores listed and no core is unwired', () => {
  const db = makeDb();
  const bundle = readWith(db);
  assert.equal(bundle.status, 'not_run');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input',
    'no_lifecycle_runs',
    'no_permission_rehearsal_input',
    'no_qualification_plans',
    'no_verification_dossier_input',
  ]);
  assert.equal(bundle.cores.length, 5);
  assert.deepEqual(bundle.cores.map((item) => item.id), [
    'evidenceGate', 'verificationDossier', 'ownerReadinessReport', 'permissionRehearsal', 'faultLab',
  ]);
  assert.equal(bundle.cores.some((item) => item.wired === true), false);

  const fl = bundle.faultLab;
  assert.equal(fl.wired, false);
  assert.equal(fl.status, 'not_run');
  assert.deepEqual(fl.statusReasons, ['no_fault_lab_input']);
  assert.equal(fl.report, null);
  assert.equal(fl.verdict, null);
  assert.equal(fl.reportStatus, null);
  assert.equal(fl.corruptionReason, null);
  assert.equal(fl.evaluationErrorCode, null);
  assert.equal(fl.coverageComplete, null);
  assert.deepEqual(fl.source, {
    key: 'v7.qualification.faultLab.v1',
    schema: 'shall.v7QualificationFaultLabInput.v1',
    statePresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
  });
  assert.equal(fl.catalogScenarios, 9);
  assert.equal(fl.catalogInvariants, 9);
  assert.equal(fl.catalogCriteria, 31);
  assert.equal(fl.catalogCriticalCriteria, 31);
  assert.equal(fl.scenarioCount, null);

  const desc = coreById(bundle, 'faultLab');
  assert.equal(desc.wired, false);
  assert.equal(desc.status, 'not_run');
  assert.equal(desc.via, 'evaluateFaultLabRun');
  assert.deepEqual(desc.statusReasons, ['no_fault_lab_input']);
  assert.deepEqual(desc.sizes, { scenarios: 9, invariants: 9, criticalCriteria: 31 });
  assert.equal(desc.reportDigest, null);
  assert.equal(desc.inputDigest, null);
  assert.equal(desc.corruptionReason, null);
  assert.equal(desc.evaluationErrorCode, null);
  assert.equal(desc.coverageComplete, false);
  assert.equal(desc.catalogScenarios, 9);
  assert.equal(desc.catalogInvariants, 9);
  assert.equal(desc.catalogCriticalCriteria, 31);
  assert.equal(desc.note.includes('not_run, not wired'), true);

  assert.equal(bundle.gaps.length, 5);
  assert.ok(bundle.gaps.some((line) => /^faultLab: wired only when/.test(line)));
  assert.equal(bundle.gaps.some((line) => /^faultLab: pure core only/.test(line)), false);
  assert.equal(bundle.limitations.length, V7_QUALIFICATION_EVIDENCE_LIMITATIONS.length);
  assert.ok(bundle.limitations.some((line) => /all five pure qualification cores are wired/.test(line)));
  assert.ok(bundle.limitations.some((line) => /faultLab full-catalog coverage/.test(line)));
  assert.ok(bundle.limitations.some((line) => /all five wired cores to be evaluated/.test(line)));
  assert.equal(bundle.limitations.some((line) => /faultLab is reported not wired/.test(line)), false);

  const p = bundle.provenance;
  assert.equal(p.faultLabStateKey, KEY);
  assert.equal(p.faultLabStateSchema, V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA);
  assert.equal(p.faultLabDigest, 'sha256_canonical_json_without_digest');
  assert.equal(p.faultLabCoverage, 'full_catalog_required_for_pass');
  assert.equal(p.faultLabCatalogScenarios, 9);
  assert.equal(p.faultLabCatalogInvariants, 9);
  assert.equal(p.faultLabCatalogCriteria, 31);
  assert.equal(p.faultLabCatalogCriticalCriteria, 31);
  assert.equal(p.faultLabSizeSemantics, 'sizes.scenarios_is_catalog_size_not_evaluated_scope');
  assert.deepEqual(p.requestReads, []);
  assert.ok(p.source.includes('fault_lab'));
});

/* ------------------------------------------------------------------ */
/* Valid sealed full bundle: pass / fail / blocked                    */
/* ------------------------------------------------------------------ */

test('W652 valid sealed full bundle: wired:true, pure verdict pass, full coverage, deterministic digest and a sanitized summary', () => {
  const db = makeDb();
  const bundle = makeBundle();
  seedRow(db, JSON.stringify(bundle));
  const before = snapshot(db);

  const ev = readWith(db);
  const pure = evaluateFaultLabRun(pureInputOf(bundle), { now: T1 });
  const fl = ev.faultLab;

  assert.equal(fl.wired, true);
  assert.equal(fl.status, 'pass');
  assert.deepEqual(fl.statusReasons, []);
  assert.equal(fl.verdict, 'pass');
  assert.equal(fl.reportStatus, 'pass');
  assert.equal(fl.corruptionReason, null);
  assert.equal(fl.evaluationErrorCode, null);
  assert.equal(fl.source.inputDigest, bundle.digest);
  assert.equal(fl.source.inputIntegrityVerified, true);
  assert.equal(fl.coverageComplete, true);
  assert.equal(fl.catalogScenarios, 9);
  assert.equal(fl.catalogInvariants, 9);
  assert.equal(fl.catalogCriteria, 31);
  assert.equal(fl.catalogCriticalCriteria, 31);
  assert.equal(fl.scenarioCount, 9);
  assert.equal(fl.criterionCount, 31);
  assert.equal(fl.invariantCount, 9);
  assert.equal(fl.criticalCriteriaCount, 31);
  assert.equal(fl.missingCatalogScenarioCount, 0);
  assert.equal(fl.missingCatalogCriterionCount, 0);
  assert.equal(fl.missingCatalogInvariantCount, 0);
  assert.equal(fl.unexpectedScenarioCount, 0);
  assert.equal(fl.duplicateScenarioCount, 0);
  assert.equal(fl.unexpectedCriterionCount, 0);
  assert.equal(fl.duplicateCriterionCount, 0);

  assert.equal(fl.report.schema, FAULT_LAB_REPORT_SCHEMA);
  assert.equal(fl.report.version, FAULT_LAB_VERSION);
  assert.equal(fl.report.planDigest, bundle.plan.digest);
  assert.equal(fl.report.digest, pure.digest);
  assert.equal(fl.report.verdict, 'pass');
  assert.equal(fl.report.reportVerified, true);
  assert.equal(fl.report.coverageComplete, true);
  assert.deepEqual(fl.report.counts, {
    scenarios: 9,
    scenariosPassed: 9,
    scenariosFailed: 0,
    scenariosBlocked: 0,
    criteria: 31,
    criteriaPassed: 31,
    criteriaFailed: 0,
    criteriaMissing: 0,
    criteriaBlocked: 0,
    criticalCriteria: 31,
    observations: 31,
    negativeControls: 31,
    negativeControlsRequired: 31,
    negativeControlsDetected: 31,
    negativeControlsMissing: 0,
    negativeControlsMissed: 0,
  });
  assert.equal(fl.report.blockerCount, 0);
  assert.deepEqual(fl.report.blockerCodes, []);
  assert.equal(fl.report.retestPathCount, 0);
  // The compact report carries no scenario detail, evidence refs, fixture ids,
  // plan id or prose.
  assert.equal('scenarios' in fl.report, false);
  assert.equal('blockers' in fl.report, false);
  assert.equal('retestPaths' in fl.report, false);
  assert.equal('planId' in fl.report, false);

  const desc = coreById(ev, 'faultLab');
  assert.equal(desc.wired, true);
  assert.equal(desc.status, 'pass');
  assert.equal(desc.via, 'evaluateFaultLabRun');
  assert.equal(desc.schema, FAULT_LAB_REPORT_SCHEMA);
  assert.equal(desc.version, FAULT_LAB_VERSION);
  assert.equal(desc.inputDigest, bundle.digest);
  assert.equal(desc.planDigest, bundle.plan.digest);
  assert.equal(desc.reportDigest, pure.digest);
  assert.equal(desc.verdict, 'pass');
  assert.equal(desc.reportStatus, 'pass');
  assert.deepEqual(desc.counts, fl.report.counts);
  assert.equal(desc.coverageComplete, true);
  assert.equal(desc.catalogScenarios, 9);
  assert.equal(desc.catalogInvariants, 9);
  assert.equal(desc.catalogCriticalCriteria, 31);
  assert.equal(desc.scenarioCount, 9);
  assert.equal(desc.criterionCount, 31);
  assert.equal(desc.invariantCount, 9);
  assert.equal(desc.criticalCriteriaCount, 31);
  assert.equal(desc.corruptionReason, null);
  assert.equal(desc.evaluationErrorCode, null);
  assert.equal(desc.note.includes('coverageComplete is true'), true);

  // A faultLab pass alone never makes the overall status pass: the other four
  // wired cores are still absent in this store.
  assert.equal(ev.status, 'blocked');
  assert.equal(ev.statusReasons.includes('fault_lab_failed'), false);
  assert.equal(ev.statusReasons.includes('fault_lab_incomplete_coverage'), false);

  // Sanitization: no sentinel value and no catalog title/fault/expectation text
  // is echoed by the reader response or the faultLab core descriptor.
  const serialized = JSON.stringify(ev);
  for (const sentinel of SENTINEL_VALUES) {
    assert.equal(serialized.includes(sentinel), false, `sentinel must not be echoed: ${sentinel}`);
  }
  for (const scenario of CATALOG.scenarios) {
    assert.equal(serialized.includes(scenario.title), false, 'scenario title must not be echoed');
    assert.equal(serialized.includes(scenario.fault), false, 'fault description must not be echoed');
    for (const criterion of scenario.criteria) {
      assert.equal(serialized.includes(criterion.expectation), false, 'criterion expectation must not be echoed');
    }
  }

  // Deterministic and read-only: identical twice and the row is byte-identical.
  assert.deepEqual(readWith(db), ev);
  assert.equal(snapshot(db), before);
});

test('W652 fail: a sealed observation that violates its invariant is wired:true, blocked with fault_lab_failed, full coverage, no sentinel text', () => {
  const bundle = makeBundle();
  const first = bundle.observations[0];
  const firstScenario = bundle.plan.scenarios.find((scenario) => scenario.scenarioId === first.scenarioId);
  const firstCriterion = firstScenario.criteria.find((criterion) => criterion.criterionId === first.criterionId);
  first.facts = clone(BROKEN_FACTS[firstCriterion.invariant]);
  const sealed = reseal(bundle);
  const db = makeDb();
  seedRow(db, JSON.stringify(sealed));
  const ev = readWith(db);
  const fl = ev.faultLab;

  assert.equal(fl.wired, true);
  assert.equal(fl.status, 'blocked');
  assert.deepEqual(fl.statusReasons, ['fault_lab_failed']);
  assert.equal(fl.verdict, 'fail');
  assert.equal(fl.coverageComplete, true);
  assert.equal(fl.report.verdict, 'fail');
  assert.equal(fl.report.counts.criteriaFailed, 1);
  assert.equal(fl.report.counts.criteriaPassed, 30);
  assert.equal(fl.report.blockerCount, 1);
  assert.deepEqual(fl.report.blockerCodes, ['faultLab/invariant-violated']);
  assert.deepEqual(fl.report.retestCodes, ['faultLab/invariant-violated']);
  assert.equal(fl.report.counts.negativeControlsDetected, 31);
  const serialized = JSON.stringify(ev);
  for (const sentinel of SENTINEL_VALUES) assert.equal(serialized.includes(sentinel), false);
  assert.equal(serialized.includes('invariant-violated:'), false);
  assert.equal(coreById(ev, 'faultLab').status, 'blocked');
  assert.equal(ev.status, 'blocked');
  assert.ok(ev.statusReasons.includes('fault_lab_failed'));
});

test('W652 blocked: a full sealed plan with no observations is wired:true, verdict fail, blocked and still full plan coverage', () => {
  const sealed = makeBundle({ observations: [], negativeControls: [] });
  const db = makeDb();
  seedRow(db, JSON.stringify(sealed));
  const fl = readFaultLab(db);
  assert.equal(fl.wired, true);
  assert.equal(fl.status, 'blocked');
  assert.deepEqual(fl.statusReasons, ['fault_lab_failed']);
  assert.equal(fl.verdict, 'fail');
  assert.equal(fl.report.verdict, 'fail');
  assert.equal(fl.coverageComplete, true);
  assert.equal(fl.report.counts.criteriaMissing, 31);
  assert.equal(fl.report.counts.criteriaPassed, 0);
  assert.equal(fl.report.counts.observations, 0);
  assert.equal(fl.report.counts.negativeControlsMissing, 31);
  assert.deepEqual(fl.report.blockerCodes, [
    'faultLab/evidence-missing', 'faultLab/negative-control-missing',
  ]);
  assert.equal(fl.report.blockerCount, 62);
});

/* ------------------------------------------------------------------ */
/* Coverage: a subset plan may evaluate honestly, never pass           */
/* ------------------------------------------------------------------ */

test('W652 partial coverage: a sealed subset plan with a pure pass is wired:true but blocked with fault_lab_incomplete_coverage and safe coverage counts', () => {
  // Drop process_loss_during_write: all nine invariant ids still appear, but
  // one catalog scenario and its criteria are missing from the evaluated scope.
  const subset = FAULT_LAB_SCENARIO_IDS.filter((id) => id !== 'process_loss_during_write');
  const plan = makePlan(subset);
  const sealed = makeBundle({}, { plan });
  const pure = evaluateFaultLabRun(pureInputOf(sealed), { now: T1 });
  assert.equal(pure.verdict, 'pass');
  const db = makeDb();
  seedRow(db, JSON.stringify(sealed));
  const ev = readWith(db);
  const fl = ev.faultLab;

  assert.equal(fl.wired, true);
  assert.equal(fl.status, 'blocked');
  assert.deepEqual(fl.statusReasons, ['fault_lab_incomplete_coverage']);
  assert.equal(fl.verdict, 'pass');
  assert.equal(fl.report.verdict, 'pass');
  assert.equal(fl.coverageComplete, false);
  assert.equal(fl.catalogScenarios, 9);
  assert.equal(fl.catalogInvariants, 9);
  assert.equal(fl.catalogCriteria, 31);
  assert.equal(fl.catalogCriticalCriteria, 31);
  assert.equal(fl.scenarioCount, 8);
  assert.equal(fl.criterionCount, 27);
  assert.equal(fl.invariantCount, 9);
  assert.equal(fl.missingCatalogScenarioCount, 1);
  assert.equal(fl.missingCatalogCriterionCount, 4);
  assert.equal(fl.missingCatalogInvariantCount, 0);
  assert.equal(fl.unexpectedScenarioCount, 0);
  assert.equal(fl.duplicateScenarioCount, 0);
  assert.equal(fl.unexpectedCriterionCount, 0);
  assert.equal(fl.duplicateCriterionCount, 0);
  assert.equal(fl.report.coverageComplete, false);
  assert.equal(fl.report.scenarioCount, 8);
  assert.equal(fl.report.catalogScenarios, 9);
  assert.equal(fl.report.catalogCriticalCriteria, 31);
  assert.equal(fl.report.digest, pure.digest);
  assert.equal(fl.corruptionReason, null);
  assert.equal(coreById(ev, 'faultLab').coverageComplete, false);
  assert.equal(coreById(ev, 'faultLab').status, 'blocked');
  assert.ok(ev.statusReasons.includes('fault_lab_incomplete_coverage'));
  assert.equal(ev.status, 'blocked');
});

test('W652 partial coverage: dropping the last scenario loses three invariant ids and is reported honestly as missing invariants', () => {
  const subset = FAULT_LAB_SCENARIO_IDS.filter((id) => id !== 'concurrent_pause_cancel_steer_send_now');
  const sealed = makeBundle({}, { plan: makePlan(subset) });
  const pure = evaluateFaultLabRun(pureInputOf(sealed), { now: T1 });
  assert.equal(pure.verdict, 'pass');
  const db = makeDb();
  seedRow(db, JSON.stringify(sealed));
  const fl = readFaultLab(db);
  assert.equal(fl.wired, true);
  assert.equal(fl.status, 'blocked');
  assert.deepEqual(fl.statusReasons, ['fault_lab_incomplete_coverage']);
  assert.equal(fl.invariantCount, 6);
  assert.equal(fl.catalogInvariants, 9);
  assert.equal(fl.missingCatalogInvariantCount, 3);
  assert.equal(fl.scenarioCount, 8);
  assert.equal(fl.missingCatalogScenarioCount, 1);
  assert.equal(fl.criterionCount, 26);
  assert.equal(fl.missingCatalogCriterionCount, 5);
  assert.equal(fl.coverageComplete, false);
});

/* ------------------------------------------------------------------ */
/* Corruption, tamper, duplicate member, plan and evaluate failures    */
/* ------------------------------------------------------------------ */

function assertBlockedCorrupt(db, {
  corruptionReason, statusReason = 'fault_lab_unreadable', evaluationErrorCode,
}) {
  const before = snapshot(db);
  const ev = readWith(db);
  const fl = ev.faultLab;
  assert.equal(fl.wired, false);
  assert.equal(fl.status, 'blocked');
  assert.equal(fl.report, null);
  assert.equal(fl.verdict, null);
  assert.equal(fl.reportStatus, null);
  assert.equal(fl.corruptionReason, corruptionReason);
  assert.equal(fl.statusReasons[0], statusReason);
  assert.equal(fl.statusReasons.length, 1);
  if (evaluationErrorCode !== undefined) assert.equal(fl.evaluationErrorCode, evaluationErrorCode);
  assert.equal(fl.coverageComplete, null);
  const desc = coreById(ev, 'faultLab');
  assert.equal(desc.wired, false);
  assert.equal(desc.status, 'blocked');
  assert.equal(desc.corruptionReason, corruptionReason);
  assert.equal(desc.evaluationErrorCode, fl.evaluationErrorCode);
  assert.equal(desc.reportDigest, null);
  assert.equal(desc.coverageComplete, false);
  assert.equal(snapshot(db), before, 'the persisted row is never repaired or rewritten');
  return ev;
}

test('W652 corrupt persisted bundle: parse/schema/digest failures block with fixed safe corruptionReason, report:null and never repair', () => {
  const cases = [];

  {
    const db = makeDb();
    seedRow(db, '{not json');
    cases.push({ db, corruptionReason: 'input_parse' });
  }
  {
    const db = makeDb();
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(KEY, new Uint8Array([123, 125]), new Date(T1).toISOString());
    cases.push({ db, corruptionReason: 'input_parse' });
  }
  {
    const db = makeDb();
    seedRow(db, '[]');
    cases.push({ db, corruptionReason: 'input_schema' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.schema = 'shall.v7QualificationFaultLabInput.v2';
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({ db, corruptionReason: 'input_schema' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.version = 2;
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({ db, corruptionReason: 'input_schema' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    delete bundle.plan;
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({ db, corruptionReason: 'input_schema' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.extra = { injected: true };
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({ db, corruptionReason: 'input_schema' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.observations = {};
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({ db, corruptionReason: 'input_schema' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    delete bundle.digest;
    seedRow(db, JSON.stringify(bundle));
    cases.push({ db, corruptionReason: 'input_digest' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.digest = 'not-a-digest';
    seedRow(db, JSON.stringify(bundle));
    cases.push({ db, corruptionReason: 'input_digest' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.observations[0].fixtureId = 'tampered-after-seal';
    seedRow(db, JSON.stringify(bundle));
    cases.push({ db, corruptionReason: 'input_digest_mismatch' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.plan.planId = 'changed-after-plan-seal';
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({ db, corruptionReason: 'plan_invalid', evaluationErrorCode: 'faultLab/plan-digest-mismatch' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.plan.scenarios[0].criteria[0].critical = false;
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({ db, corruptionReason: 'plan_invalid', evaluationErrorCode: 'faultLab/plan-tampered' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.plan = {};
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({ db, corruptionReason: 'plan_invalid', evaluationErrorCode: 'faultLab/invalid-plan' });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.observations = [];
    bundle.negativeControls = [];
    bundle.observations.push({
      scenarioId: 'not_a_catalog_scenario',
      criterionId: 'not_a_criterion',
      outcome: 'pass',
      facts: {},
      evidenceRef: 'receipt:x',
      fixtureId: 'fixture-x',
    });
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({
      db,
      corruptionReason: 'evaluate_failed',
      statusReason: 'fault_lab_evaluation_failed',
      evaluationErrorCode: 'faultLab/unknown-scenario',
    });
  }
  {
    const db = makeDb();
    const bundle = clone(makeBundle());
    bundle.observations.push(clone(bundle.observations[0]));
    seedRow(db, JSON.stringify(reseal(bundle)));
    cases.push({
      db,
      corruptionReason: 'evaluate_failed',
      statusReason: 'fault_lab_evaluation_failed',
      evaluationErrorCode: 'faultLab/duplicate-evidence',
    });
  }

  for (const entry of cases) {
    assertBlockedCorrupt(entry.db, entry);
  }
});

test('W652 raw duplicate JSON object member names are rejected before parse with input_duplicate_member (top-level and nested), never last-wins', () => {
  const bundle = makeBundle();
  const raw = JSON.stringify(bundle);
  const topDuplicate = raw.replace(
    `"schema":"${V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA}"`,
    `"schema":"${V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA}","schema":"${V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA}"`,
  );
  assert.notEqual(topDuplicate, raw);
  {
    const db = makeDb();
    seedRow(db, topDuplicate);
    const fl = readFaultLab(db);
    assert.equal(fl.corruptionReason, 'input_duplicate_member');
  }

  // Escaped spelling of a top-level member name collides too.
  const escapedDuplicate = raw.replace(
    `"schema":"${V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA}"`,
    `"schema":"${V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA}","\\u0073chema":"${V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA}"`,
  );
  assert.notEqual(escapedDuplicate, raw);
  {
    const db = makeDb();
    seedRow(db, escapedDuplicate);
    const fl = readFaultLab(db);
    assert.equal(fl.corruptionReason, 'input_duplicate_member');
  }

  // Duplicate member at depth inside the first observation's facts object.
  const marker = '"facts":{';
  const at = raw.indexOf(marker);
  assert.ok(at > 0);
  const nestedDuplicate = `${raw.slice(0, at)}${marker}"checkpointWritten":true,${raw.slice(at + marker.length)}`;
  assert.notEqual(nestedDuplicate, raw);
  {
    const db = makeDb();
    seedRow(db, nestedDuplicate);
    const fl = readFaultLab(db);
    assert.equal(fl.wired, false);
    assert.equal(fl.status, 'blocked');
    assert.equal(fl.report, null);
    assert.equal(fl.corruptionReason, 'input_duplicate_member');
  }
});

/* ------------------------------------------------------------------ */
/* Read-only SQL and the owner-only zero-argument route                 */
/* ------------------------------------------------------------------ */

test('W652 reader issues SELECT-only statements, evaluates with the injected clock, takes no request input and leaves the row byte-identical', () => {
  const db = makeDb();
  const bundle = makeBundle();
  seedRow(db, JSON.stringify(bundle));
  const before = snapshot(db);
  const statements = [];
  const realPrepare = db.prepare.bind(db);
  const tracked = {
    prepare(sql) {
      statements.push(sql);
      return realPrepare(sql);
    },
  };
  const fixed = createV7QualificationEvidenceReader({ db: tracked, now: () => T1 })();
  assert.ok(statements.length > 0);
  for (const sql of statements) {
    assert.match(sql.trim(), /^SELECT\b/i, `reader statement must be SELECT-only: ${sql}`);
    assert.equal(/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i.test(sql), false);
  }
  assert.equal(fixed.faultLab.wired, true);
  assert.equal(fixed.faultLab.report.digest, evaluateFaultLabRun(pureInputOf(bundle), { now: T1 }).digest);
  assert.equal(fixed.faultLab.report.evaluatedAt, new Date(T1).toISOString());
  assert.equal(fixed.faultLab.report.predeclaredAt, new Date(T0).toISOString());
  assert.equal(snapshot(db), before);
  assert.deepEqual(fixed, readWith(db));
});

test('W652 owner-only route handler: signed-out 401, invalid context 401, non-owner 403, non-GET 405, owner GET 200, zero-argument read, forged request fields ignored', async () => {
  const db = makeDb();
  const bundle = makeBundle();
  seedRow(db, JSON.stringify(bundle));
  const reader = createV7QualificationEvidenceReader({ db, now: () => T1 });
  let readCalls = 0;
  const readEvidence = (...args) => {
    readCalls += 1;
    assert.equal(args.length, 0, 'readEvidence is called with zero arguments');
    return reader();
  };
  const ownerAuth = {
    kind: 'session',
    principal: { userId: 'owner-1', accountId: 'acct-1', status: 'active' },
    session: { accountId: 'acct-1' },
  };
  const handler = createV7QualificationEvidenceRouteHandler({
    readEvidence,
    isOwner: async (auth) => auth?.principal?.userId === 'owner-1',
  });

  const signedOut = await handler({ method: 'GET' });
  assert.equal(signedOut.status, 401);
  assert.equal(signedOut.body.code, 'auth/not-signed-in');
  const badContext = await handler({ method: 'GET', authContext: { kind: 'other' } });
  assert.equal(badContext.status, 401);
  assert.equal(badContext.body.code, 'auth/invalid-context');
  const revoked = await handler({
    method: 'GET',
    authContext: { ...ownerAuth, session: { accountId: 'acct-1', revokedAt: new Date(T1).toISOString() } },
  });
  assert.equal(revoked.status, 401);

  const nonOwner = await handler({
    method: 'GET',
    authContext: { ...ownerAuth, principal: { ...ownerAuth.principal, userId: 'other-user' } },
  });
  assert.equal(nonOwner.status, 403);
  assert.equal(nonOwner.body.code, 'authz/route-not-wired');
  assert.equal(readCalls, 0, 'rejected callers never reach the reader');

  const forged = {
    method: 'GET',
    authContext: ownerAuth,
    query: { status: 'pass', faultLab: 'bundle', now: '1999-01-01T00:00:00.000Z' },
    body: { status: 'pass', report: { verdict: 'pass' }, observations: [] },
    headers: { 'x-status': 'pass' },
    input: { key: 'v7.qualification.faultLab.v1', verdict: 'pass' },
    status: 'pass',
    clock: 0,
    faultLab: { wired: true, status: 'pass' },
  };
  const ok = await handler(forged);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.equal(ok.body.readOnly, true);
  assert.equal(ok.body.autoApply, false);
  assert.equal(ok.body.evidence.faultLab.status, 'pass');
  assert.equal(ok.body.evidence.faultLab.wired, true);
  assert.equal(ok.body.evidence.faultLab.report.verdict, 'pass');
  assert.equal(ok.body.evidence.evaluatedAt, new Date(T1).toISOString());
  assert.equal(readCalls, 1);
  assert.deepEqual(ok.body.actor, { source: 'verified_session', userId: 'owner-1', accountId: 'acct-1' });

  const wrongMethod = await handler({ ...forged, method: 'POST' });
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.body.code, 'qualification_evidence_route/method_not_allowed');
  assert.equal(wrongMethod.headers.allow, 'GET');
  assert.equal(readCalls, 1, 'a non-GET request does not read evidence');

  // A request that tries to force a pass still gets the actual bundle.
  const emptyDb = makeDb();
  const emptyReader = createV7QualificationEvidenceReader({ db: emptyDb, now: () => T1 });
  const emptyHandler = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => emptyReader(),
    isOwner: async () => true,
  });
  const empty = await emptyHandler({ ...forged });
  assert.equal(empty.status, 200);
  assert.equal(empty.body.evidence.status, 'not_run');
  assert.equal(empty.body.evidence.faultLab.status, 'not_run');
  assert.equal(empty.body.evidence.faultLab.report, null);
  assert.ok(V7_QUALIFICATION_EVIDENCE_STATUSES.includes(empty.body.evidence.status));
  assert.equal(ok.body.route.path, V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
  assert.equal(ok.body.route.method, V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD);
});

/* ------------------------------------------------------------------ */
/* Five-core overall pass gating and full-coverage enforcement         */
/* ------------------------------------------------------------------ */

test('W652 overall gate: pass only when all five wired cores are evaluated and pass with full rehearsal and faultLab coverage', () => {
  const allPass = allPassArgs();
  assert.deepEqual(aggregateQualificationStatus(allPass), { status: 'pass', statusReasons: [] });

  // Missing / not_run / fail / blocked for any one of the five blocks pass.
  for (const id of ['owner', 'dossier', 'rehearsal', 'faultLab']) {
    const notRun = { ...allPassArgs(), [id]: core('not_run') };
    assert.equal(aggregateQualificationStatus(notRun).status, 'blocked', `${id} not_run blocks`);
    const failed = { ...allPassArgs(), [id]: { status: 'fail', statusReasons: [`${id}_failed`] } };
    assert.equal(aggregateQualificationStatus(failed).status, 'blocked', `${id} fail blocks`);
    assert.ok(aggregateQualificationStatus(failed).statusReasons.includes(`${id}_failed`));
  }
  const noLifecycle = { ...allPassArgs(), lifecycle: { totalRunCount: 0, status: 'not_run', statusReasons: ['no_lifecycle_runs'] } };
  assert.equal(aggregateQualificationStatus(noLifecycle).status, 'blocked');
  assert.ok(aggregateQualificationStatus(noLifecycle).statusReasons.includes('no_lifecycle_runs'));

  const noFaultLabArg = { ...allPassArgs() };
  delete noFaultLabArg.faultLab;
  const missingFault = aggregateQualificationStatus(noFaultLabArg);
  assert.equal(missingFault.status, 'blocked');
  assert.equal(missingFault.statusReasons.includes('wired_cores_incomplete'), true);

  const allNotRun = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 0, status: 'not_run', statusReasons: ['no_lifecycle_runs'] },
    owner: core('not_run'),
    dossier: core('not_run'),
    rehearsal: core('not_run'),
    faultLab: core('not_run'),
  });
  assert.equal(allNotRun.status, 'not_run');
});

test('W652 overall gate: faultLab pass with incomplete or inconsistent coverage blocks, even with the other four cores passing', () => {
  const passArgs = allPassArgs();

  const incomplete = aggregateQualificationStatus({
    ...passArgs,
    faultLab: core('pass', faultLabPassSummary({ coverageComplete: false })),
  });
  assert.equal(incomplete.status, 'blocked');
  assert.ok(incomplete.statusReasons.includes('fault_lab_incomplete_coverage'));

  const inconsistent = aggregateQualificationStatus({
    ...passArgs,
    faultLab: core('pass', faultLabPassSummary({ coverageComplete: true, scenarioCount: 8 })),
  });
  assert.equal(inconsistent.status, 'blocked');
  assert.ok(inconsistent.statusReasons.includes('fault_lab_incomplete_coverage'));

  const missingInvariant = aggregateQualificationStatus({
    ...passArgs,
    faultLab: core('pass', faultLabPassSummary({ invariantCount: 8, missingCatalogInvariantCount: 1 })),
  });
  assert.equal(missingInvariant.status, 'blocked');
  assert.ok(missingInvariant.statusReasons.includes('fault_lab_incomplete_coverage'));

  const wrongCritical = aggregateQualificationStatus({
    ...passArgs,
    faultLab: core('pass', faultLabPassSummary({ criticalCriteriaCount: 30 })),
  });
  assert.equal(wrongCritical.status, 'blocked');
  assert.ok(wrongCritical.statusReasons.includes('fault_lab_incomplete_coverage'));

  const noCoverageReport = aggregateQualificationStatus({
    ...passArgs,
    faultLab: core('pass', null),
  });
  assert.equal(noCoverageReport.status, 'blocked');
  assert.ok(noCoverageReport.statusReasons.includes('fault_lab_incomplete_coverage'));

  // The same protective rule still applies to permissionRehearsal coverage.
  const rehearsalIncomplete = aggregateQualificationStatus({
    ...passArgs,
    rehearsal: core('pass', { ...rehearsalPassSummary(), scenarioCount: 67 }),
  });
  assert.equal(rehearsalIncomplete.status, 'blocked');
  assert.ok(rehearsalIncomplete.statusReasons.includes('permission_rehearsal_incomplete_coverage'));
});

test('W652 no-fault-run boundary: the wiring source never invokes fault injection/execution and never writes to workforce_settings', () => {
  assert.equal(WIRING_SOURCE.includes('createFaultLabRunner'), false);
  assert.equal(WIRING_SOURCE.includes('recordObservation('), false);
  assert.equal(WIRING_SOURCE.includes('recordNegativeControl('), false);
  assert.equal(WIRING_SOURCE.includes('predeclareFaultLabPlan'), false);
  // The only faultLab functions it calls are the pure read/evaluate/verify ones.
  for (const call of ['evaluateFaultLabRun(', 'validateFaultLabPlan(', 'verifyFaultLabReport(', 'getFaultLabCatalog(']) {
    assert.ok(WIRING_SOURCE.includes(call), `wiring calls ${call}`);
  }
  assert.equal(/(INSERT\s+INTO|UPDATE\s+workforce_settings|DELETE\s+FROM|REPLACE\s+INTO)/i.test(WIRING_SOURCE), false);
});

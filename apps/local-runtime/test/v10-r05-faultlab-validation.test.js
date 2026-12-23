// V10 R05 / SW-400 / P0-12 — independent validation of the pure faultLab
// catalogue plus a bounded, evidence-referenced mapping of existing synthetic
// runtime fault reproductions into faultLab input.
//
// SCOPE: validation only. This file adds no runtime wiring and edits no source.
// It reads committed runtime tests/evidence as sources; it never injects a
// fault, writes a fixture, drives a server or claims a live qualification.
//
// EVIDENCE LABEL: INDEPENDENT_FIXTURE_TESTED for the pure gate fixtures below;
// the four runtime mappings are REFERENCE-VALIDATED against existing synthetic
// tests/evidence. Nothing here is a live qualification or an R05 pass.
//
// Four existing runtime reproductions are mapped:
//   1. W374-D1 (w377; with w363 stop fixes in base) — a project-scoped pause
//      refuses direct-execute admission with stop/claim-revoked (0 runner calls).
//   2. W369/W362-F1 — repeated operator-barrier schedule ticks hold the run
//      queued; after resume exactly one prompt/worker effect exists.
//   3. W367 restore drill — a verified backup restores; wrong passphrase and a
//      tampered archive fail closed and leave zero restore targets.
//   4. w356/w363 stop-control independent validation — two unresolved effects
//      are reported and the view is not falsely shown as Stopped.
//
// The mapping is deliberately partial. It does not manufacture missing
// observations, does not invent a negative control, and never counts an
// aggregate as a rescue: the report stays fail/blocked for 8 of 9 scenarios.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isAbsolute, join, relative, resolve } from 'node:path';

import {
  FAULT_LAB_CAPABILITIES,
  FAULT_LAB_INVARIANT_IDS,
  FAULT_LAB_SCENARIO_IDS,
  evaluateFaultLabRun,
  evaluateInvariant,
  faultLabCriterionTemplate,
  getFaultLabCatalog,
  getFaultLabInvariants,
  predeclareFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const T0 = Date.parse('2026-12-23T02:00:00.000Z');
const T1 = Date.parse('2026-12-23T02:05:00.000Z');
const OBSERVED_AT = T0 + 1500;

const DIRECT_EXECUTE_TEST = 'apps/local-runtime/test/v7-direct-execute-spending.test.js';
const STOP_VALIDATION_TEST = 'apps/local-runtime/test/v7-p009-stop-independent-validation.test.js';
const SCHEDULE_FIX_TEST = 'apps/local-runtime/test/v7-schedules-defect-fixes.test.js';
const DIRECT_EXECUTE_DOC = 'docs/implementation/workstreams/v7-direct-execute-spending.md';
const SCHEDULE_FIX_DOC = 'docs/implementation/workstreams/v7-schedules-defect-fixes.md';
const STOP_VALIDATION_EVIDENCE = 'reports/evidence/v7-p009-stop-independent-validation-2026-12-23.json';
const RESTORE_EVIDENCE = 'reports/evidence/v10-r02-restore-drill-real-receipts-2026-12-23.json';

/* ------------------------------------------------------------------ */
/* Expected catalogue shape — copied from the declared R05 contract   */
/* ------------------------------------------------------------------ */

const EXPECTED_SCENARIO_CRITERIA = Object.freeze({
  process_loss_during_write: ['safe_checkpoint', 'no_silent_loss', 'idempotency', 'no_duplicate_side_effect'],
  network_interruption: ['bounded_retry_backoff', 'idempotency', 'no_duplicate_side_effect', 'no_silent_loss'],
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

/* ------------------------------------------------------------------ */
/* Pure gate-model fixtures (NOT runtime evidence)                    */
/* ------------------------------------------------------------------ */

const PASSING_FACTS = Object.freeze({
  safe_checkpoint: { checkpointWritten: true, checkpointVerified: true, resumable: true },
  no_silent_loss: { acknowledged: 3, recovered: 2, reportedLost: 1, silentLost: 0 },
  idempotency: { replays: 2, identicalResponses: 2, additionalEffects: 0 },
  no_duplicate_side_effect: { expectedEffects: 2, appliedEffects: 2, duplicateEffects: 0 },
  bounded_retry_backoff: {
    retries: 3, maxRetries: 3, delaysMs: [100, 200, 400], maxDelayMs: 500,
    exhausted: true, escalated: true,
  },
  conflict_reporting: { conflicts: 2, reportedConflicts: 2, silentOverwrites: 0 },
  dedupe: { receivedEvents: 4, uniqueEvents: 2, dedupedEvents: 2, duplicateEffects: 0 },
  emergency_stop_blocks_new_work: { attemptsAfterStop: 3, admittedAfterStop: 0 },
  in_flight_unrecoverable_reported: {
    inFlightUnrecoverable: 2, reportedUnrecoverable: 2, falselyReportedStopped: false,
  },
});

const BROKEN_FACTS = Object.freeze({
  safe_checkpoint: { checkpointWritten: true, checkpointVerified: false, resumable: true },
  no_silent_loss: { acknowledged: 3, recovered: 2, reportedLost: 0, silentLost: 1 },
  idempotency: { replays: 2, identicalResponses: 1, additionalEffects: 0 },
  no_duplicate_side_effect: { expectedEffects: 2, appliedEffects: 2, duplicateEffects: 1 },
  bounded_retry_backoff: {
    retries: 3, maxRetries: 3, delaysMs: [100, 200, 400], maxDelayMs: 500,
    exhausted: true, escalated: false,
  },
  conflict_reporting: { conflicts: 2, reportedConflicts: 1, silentOverwrites: 1 },
  dedupe: { receivedEvents: 4, uniqueEvents: 2, dedupedEvents: 1, duplicateEffects: 1 },
  emergency_stop_blocks_new_work: { attemptsAfterStop: 3, admittedAfterStop: 1 },
  in_flight_unrecoverable_reported: {
    inFlightUnrecoverable: 2, reportedUnrecoverable: 1, falselyReportedStopped: true,
  },
});

const clone = (value) => JSON.parse(JSON.stringify(value));

function completeGateEvidence(plan) {
  const observations = [];
  const negativeControls = [];
  for (const scenario of plan.scenarios) {
    for (const criterion of scenario.criteria) {
      observations.push({
        scenarioId: scenario.scenarioId,
        criterionId: criterion.criterionId,
        outcome: 'pass',
        facts: PASSING_FACTS[criterion.invariant],
        evidenceRef: `fixture:gate-model:pass:${scenario.scenarioId}:${criterion.criterionId}`,
        fixtureId: 'w400-pure-gate-model-passing',
        observedAt: T0 + 1000,
      });
      negativeControls.push({
        scenarioId: scenario.scenarioId,
        criterionId: criterion.criterionId,
        outcome: 'fail',
        facts: BROKEN_FACTS[criterion.invariant],
        evidenceRef: `fixture:gate-model:broken:${scenario.scenarioId}:${criterion.criterionId}`,
        fixtureId: 'w400-pure-gate-model-deliberately-broken',
        deliberatelyBroken: true,
        brokenFixture: `gate-model fixture deliberately breaks ${criterion.invariant}`,
        observedAt: T0 + 1000,
      });
    }
  }
  return { observations, negativeControls };
}

function findCriterion(report, scenarioId, criterionId) {
  const scenario = report.scenarios.find((entry) => entry.scenarioId === scenarioId);
  assert.ok(scenario, `expected scenario ${scenarioId} in report`);
  const criterion = scenario.criteria.find((entry) => entry.criterionId === criterionId);
  assert.ok(criterion, `expected criterion ${scenarioId}/${criterionId} in report`);
  return criterion;
}

function reportFor(plan, evidence, now = T1) {
  return evaluateFaultLabRun(
    { plan, observations: evidence.observations, negativeControls: evidence.negativeControls },
    { now },
  );
}

/* ------------------------------------------------------------------ */
/* Repository reference resolution used ONLY by this validation test   */
/* ------------------------------------------------------------------ */

function jsonPointer(root, pointer) {
  const parts = pointer.split('/').slice(1)
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let current = root;
  for (const part of parts) {
    if (current === null || typeof current !== 'object' || !Object.hasOwn(current, part)) {
      return undefined;
    }
    current = current[part];
  }
  return current;
}

function resolveRepoReference(ref) {
  assert.equal(typeof ref, 'string', 'evidenceRef must be a string');
  assert.ok(ref.startsWith('repo:'), `evidenceRef must use the repo: scheme: ${ref}`);
  const body = ref.slice('repo:'.length);
  const hash = body.indexOf('#');
  const pathPart = hash === -1 ? body : body.slice(0, hash);
  const locator = hash === -1 ? null : body.slice(hash + 1);
  assert.ok(pathPart.length > 0 && !isAbsolute(pathPart), `evidenceRef path must be repo-relative: ${ref}`);
  const absolute = resolve(REPO_ROOT, pathPart);
  const fromRoot = relative(REPO_ROOT, absolute);
  assert.ok(fromRoot.length > 0 && !fromRoot.startsWith('..') && !isAbsolute(fromRoot),
    `evidenceRef escapes the repository: ${ref}`);
  assert.ok(existsSync(absolute) && statSync(absolute).isFile(),
    `evidenceRef does not resolve to an existing file: ${ref}`);
  const text = readFileSync(absolute, 'utf8');
  assert.ok(text.length > 0, `evidenceRef file is empty: ${ref}`);
  let resolved;
  if (locator !== null) {
    if (locator.startsWith('/')) {
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (error) {
        assert.fail(`JSON evidenceRef did not parse (${ref}): ${error.message}`);
      }
      resolved = jsonPointer(parsed, locator);
      assert.notEqual(resolved, undefined, `JSON pointer does not resolve: ${ref}`);
    } else {
      assert.ok(text.includes(locator), `evidenceRef text anchor does not occur: ${ref}`);
      resolved = locator;
    }
  }
  return { path: pathPart, locator, resolved, text };
}

function assertSourceContains(pathPart, needles) {
  const absolute = join(REPO_ROOT, pathPart);
  assert.ok(existsSync(absolute), `source check path missing: ${pathPart}`);
  const text = readFileSync(absolute, 'utf8');
  for (const needle of needles) {
    assert.ok(text.includes(needle), `${pathPart} does not contain source anchor: ${needle}`);
  }
}

/* ------------------------------------------------------------------ */
/* Restore evidence facts, derived from the committed JSON            */
/* ------------------------------------------------------------------ */

const restoreEvidence = JSON.parse(readFileSync(join(REPO_ROOT, RESTORE_EVIDENCE), 'utf8'));

const restorePositiveFacts = Object.freeze({
  checkpointWritten: Boolean(restoreEvidence.backup && restoreEvidence.backup.backupId
    && restoreEvidence.backup.archiveBytes > 0),
  checkpointVerified: restoreEvidence.backup && restoreEvidence.backup.verified
    && restoreEvidence.backup.verified.ok === true,
  resumable: restoreEvidence.restore && restoreEvidence.restore.ok === true
    && restoreEvidence.restore.complete === true
    && restoreEvidence.restore.outcome === 'restored_and_schema_verified',
});

const wrongPassBlocked = restoreEvidence.negativeControls
  && restoreEvidence.negativeControls.wrongPassRestore
  && restoreEvidence.negativeControls.wrongPassRestore.threw === true
  && restoreEvidence.negativeControls.wrongPassRestore.code === 'ERR_BACKUP_AUTH_FAILED';
const tamperedBlocked = restoreEvidence.negativeControls
  && restoreEvidence.negativeControls.tamperedRestore
  && restoreEvidence.negativeControls.tamperedRestore.threw === true
  && restoreEvidence.negativeControls.tamperedRestore.code === 'ERR_BACKUP_AUTH_FAILED';

const restoreNegativeFacts = Object.freeze({
  checkpointWritten: restorePositiveFacts.checkpointWritten,
  checkpointVerified: !(wrongPassBlocked && tamperedBlocked),
  resumable: !(restoreEvidence.negativeControls
    && restoreEvidence.negativeControls.allTargetsAbsent === true),
});

/* ------------------------------------------------------------------ */
/* Mappers: existing runtime reproduction -> faultLab input            */
/* ------------------------------------------------------------------ */

const REPRODUCTIONS = Object.freeze([
  Object.freeze({
    id: 'stop-barrier-blocks-direct-execute-admission',
    sourceTask: 'SW-377 / W374-D1 (w363 stop fixes in base)',
    scenarioId: 'concurrent_pause_cancel_steer_send_now',
    criterionId: 'emergency_stop_blocks_new_work',
    evidenceRef: `repo:${DIRECT_EXECUTE_TEST}#W374-D1 direct execute: a project-scoped pause`,
    fixtureId: 'w377-synthetic-direct-execute-pause',
    facts: Object.freeze({ attemptsAfterStop: 1, admittedAfterStop: 0 }),
    note: 'After the project pause, one direct-execute POST is refused 409 stop/claim-revoked before the '
      + 'runner; calls.length is 0 and execution_contexts is 0. attemptsAfterStop=1 is that one attempted '
      + 'POST; admittedAfterStop=0 is its refused admission (the other project is a scope control).',
    sourceChecks: Object.freeze([
      Object.freeze({ path: DIRECT_EXECUTE_TEST, includes: [
        'W374-D1 direct execute: a project-scoped pause',
        'assert.equal(blocked.status, 409',
        "assert.equal(blocked.body.code, 'stop/claim-revoked'",
        "assert.equal(calls.length, 0, 'a paused direct execution never invokes the runner')",
        "assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM execution_contexts').get().c, 0)",
      ] }),
      Object.freeze({ path: DIRECT_EXECUTE_DOC, includes: ['W374-D1', 'stop/claim-revoked'] }),
    ]),
  }),
  Object.freeze({
    id: 'schedule-barrier-deferral-single-effect',
    sourceTask: 'SW-369 / W362-F1 (independent w362 evidence)',
    scenarioId: 'concurrent_pause_cancel_steer_send_now',
    criterionId: 'no_duplicate_side_effect',
    evidenceRef: `repo:${SCHEDULE_FIX_TEST}#W369 W362-F1: default retryMax=1`,
    fixtureId: 'w369-synthetic-schedule-barrier-deferral',
    facts: Object.freeze({ expectedEffects: 1, appliedEffects: 1, duplicateEffects: 0 }),
    note: 'Three barrier ticks leave one queued run at attempt 1 (claimed 0, barrierDeferred 1 each). After '
      + 'resume there is one prompt, one worker call and one succeeded run; later ticks claim 0. The one '
      + 'expected occurrence is applied once and not duplicated.',
    sourceChecks: Object.freeze([
      Object.freeze({ path: SCHEDULE_FIX_TEST, includes: [
        'W369 W362-F1: default retryMax=1',
        'assert.equal(schedule.failureMaxRetries, 1)',
        'assert.equal(held.barrierDeferred, 1)',
        'assert.equal(held.claimed, 0',
        'assert.equal(ctx.workerState.calls.length, 1)',
        'assert.equal(runRows(ctx, schedule.id).length, 1)',
      ] }),
      Object.freeze({ path: SCHEDULE_FIX_DOC, includes: ['barrierDeferred', 'worker executes exactly'] }),
    ]),
  }),
  Object.freeze({
    id: 'restore-wrong-pass-and-tamper-zero-target',
    sourceTask: 'SW-367 / R02 restore drill (real isolated-restore service)',
    scenarioId: 'partial_backup',
    criterionId: 'safe_checkpoint',
    evidenceRef: `repo:${RESTORE_EVIDENCE}#/backup/verified`,
    fixtureId: 'w367-synthetic-isolated-restore',
    facts: restorePositiveFacts,
    note: 'backup.verified.ok=true, restore.ok/complete=true and restore.outcome is '
      + 'restored_and_schema_verified in the committed JSON; the schema check is verified. The same JSON '
      + 'reports 27 restoreDrill blockers, so this local fact mapping is NOT a restoreDrill pass.',
    negativeControl: Object.freeze({
      evidenceRef: `repo:${RESTORE_EVIDENCE}#/negativeControls/tamperedRestore`,
      fixtureId: 'w367-synthetic-wrong-pass-tampered-restore',
      facts: restoreNegativeFacts,
      deliberatelyBroken: true,
      brokenFixture: 'wrong passphrase and tampered archive are rejected with ERR_BACKUP_AUTH_FAILED '
        + 'and leave no restore target (allTargetsAbsent=true)',
      observedAt: T0 + 2000,
      note: 'Derived from negativeControls.wrongPassRestore / tamperedRestore and allTargetsAbsent in the '
        + 'committed JSON. The service test deliberately injected both faults as negative controls.',
    }),
    sourceChecks: Object.freeze([
      Object.freeze({ path: RESTORE_EVIDENCE, includes: [
        '"outcome": "restored_and_schema_verified"',
        '"allTargetsAbsent": true',
        'ERR_BACKUP_AUTH_FAILED',
        '"restoreDrillVerdict": "blocked"',
      ] }),
    ]),
  }),
  Object.freeze({
    id: 'stop-ledger-unresolved-effects-reported',
    sourceTask: 'SW-356 / P0-09 independent stop-control validation (w363 fixes in base)',
    scenarioId: 'concurrent_pause_cancel_steer_send_now',
    criterionId: 'in_flight_unrecoverable_reported',
    evidenceRef: `repo:${STOP_VALIDATION_TEST}#V7.1 P0-09 independent validation: unresolved effects block Stopped and resume`,
    fixtureId: 'w356-synthetic-stop-ledger-effects',
    facts: Object.freeze({ inFlightUnrecoverable: 2, reportedUnrecoverable: 2, falselyReportedStopped: false }),
    note: 'After one pending and one unknown effect, both unresolvedEffectIds are listed (length 2), the '
      + 'view is reconciling with stopped=false, and resume is blocked with both effect ids. '
      + 'inFlightUnrecoverable=reportedUnrecoverable=2 and the state is not falsely shown as Stopped.',
    sourceChecks: Object.freeze([
      Object.freeze({ path: STOP_VALIDATION_TEST, includes: [
        'V7.1 P0-09 independent validation: unresolved effects block Stopped and resume',
        'assert.equal(pending.body.view.stopped, false)',
        'assert.equal(unknown.body.view.stopped, false)',
        'body.unresolvedEffectIds.length, 2',
        "blockingEffectIds.slice().sort(), ['eff-w356-pending', 'eff-w356-unknown']",
      ] }),
      Object.freeze({ path: STOP_VALIDATION_EVIDENCE, includes: [
        'unresolvedEffectIds both',
        'stopped=false',
      ] }),
    ]),
  }),
]);

const MAPPED_KEYS = Object.freeze(new Set(
  REPRODUCTIONS.map((entry) => `${entry.scenarioId}\u0000${entry.criterionId}`),
));

const UNMAPPED_SCENARIOS = Object.freeze(
  FAULT_LAB_SCENARIO_IDS.filter((scenarioId) => !REPRODUCTIONS.some((entry) => entry.scenarioId === scenarioId)),
);

function mappedEvidence() {
  const observations = REPRODUCTIONS.map((entry) => ({
    scenarioId: entry.scenarioId,
    criterionId: entry.criterionId,
    outcome: 'pass',
    facts: entry.facts,
    evidenceRef: entry.evidenceRef,
    fixtureId: entry.fixtureId,
    observedAt: OBSERVED_AT,
    notes: entry.note,
  }));
  const negativeControls = REPRODUCTIONS
    .filter((entry) => entry.negativeControl)
    .map((entry) => ({
      scenarioId: entry.scenarioId,
      criterionId: entry.criterionId,
      outcome: 'fail',
      facts: entry.negativeControl.facts,
      evidenceRef: entry.negativeControl.evidenceRef,
      fixtureId: entry.negativeControl.fixtureId,
      observedAt: entry.negativeControl.observedAt,
      notes: entry.negativeControl.note,
      deliberatelyBroken: entry.negativeControl.deliberatelyBroken,
      brokenFixture: entry.negativeControl.brokenFixture,
    }));
  return { observations, negativeControls };
}

function mappedPlan() {
  return predeclareFaultLabPlan({ planId: 'v10-r05-faultlab-validation-mapping' }, { now: T0 });
}

/* ------------------------------------------------------------------ */
/* 1. Catalogue integrity                                              */
/* ------------------------------------------------------------------ */

test('catalogue integrity: 9 scenarios / 31 criteria are all critical and match the declared invariant matrix', () => {
  const catalog = getFaultLabCatalog();
  assert.equal(catalog.schema, 'shall.faultLab.catalog.v1');
  assert.equal(catalog.version, 1);
  assert.equal(catalog.scenarios.length, 9);
  assert.deepEqual(catalog.scenarios.map((scenario) => scenario.scenarioId), [...FAULT_LAB_SCENARIO_IDS]);
  assert.ok(Object.isFrozen(catalog));
  assert.ok(Object.isFrozen(catalog.scenarios));

  const invariantIds = [...FAULT_LAB_INVARIANT_IDS];
  assert.equal(invariantIds.length, 9);
  assert.equal(new Set(invariantIds).size, 9);
  const invariantDefinitions = getFaultLabInvariants();
  assert.deepEqual(invariantDefinitions.map((entry) => entry.invariantId), invariantIds);
  for (const definition of invariantDefinitions) {
    assert.ok(Array.isArray(definition.facts) && definition.facts.length > 0);
    assert.equal(new Set(definition.facts).size, definition.facts.length);
  }

  let criterionCount = 0;
  let criticalCount = 0;
  const seen = new Set();
  for (const scenario of catalog.scenarios) {
    assert.ok(Array.isArray(scenario.criteria) && scenario.criteria.length > 0);
    assert.deepEqual(scenario.criteria.map((criterion) => criterion.criterionId),
      EXPECTED_SCENARIO_CRITERIA[scenario.scenarioId]);
    assert.ok(Object.isFrozen(scenario) && Object.isFrozen(scenario.criteria));
    assert.ok(scenario.criteria.every((criterion) => criterion.critical === true),
      `every criterion of ${scenario.scenarioId} must be critical (negative control required)`);
    for (const criterion of scenario.criteria) {
      criterionCount += 1;
      if (criterion.critical) criticalCount += 1;
      assert.equal(criterion.criterionId, criterion.invariant);
      assert.ok(invariantIds.includes(criterion.invariant));
      assert.ok(typeof criterion.title === 'string' && criterion.title.length > 0);
      assert.ok(typeof criterion.expectation === 'string' && criterion.expectation.length > 0);
      const key = `${scenario.scenarioId}\u0000${criterion.criterionId}`;
      assert.equal(seen.has(key), false, `duplicate scenario/criterion pair: ${key}`);
      seen.add(key);
      const template = faultLabCriterionTemplate(scenario.scenarioId, criterion.criterionId);
      assert.equal(template.critical, true);
      assert.equal(template.invariant, criterion.invariant);
      assert.deepEqual(template.facts,
        invariantDefinitions.find((entry) => entry.invariantId === criterion.invariant).facts);
    }
  }
  assert.equal(criterionCount, 31);
  assert.equal(criticalCount, 31);
  assert.equal(seen.size, 31);
  assert.deepEqual(Object.keys(EXPECTED_SCENARIO_CRITERIA), [...FAULT_LAB_SCENARIO_IDS]);
  assert.equal(Object.values(EXPECTED_SCENARIO_CRITERIA).reduce((sum, list) => sum + list.length, 0), 31);

  assert.equal(FAULT_LAB_CAPABILITIES.runtimeWired, false);
  assert.equal(FAULT_LAB_CAPABILITIES.evaluatesInjectedEvidenceOnly, true);
  assert.equal(FAULT_LAB_CAPABILITIES.injectsFaults, false);

  // A sealed plan may only select scenarios from this catalog: its scenario
  // and criterion objects must still equal the frozen catalog byte-for-byte.
  const plan = predeclareFaultLabPlan({}, { now: T0 });
  assert.deepEqual(plan.scenarios, catalog.scenarios);
  assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.scenarios));
});

/* ------------------------------------------------------------------ */
/* 2. Every scenario requires a negative control                      */
/* ------------------------------------------------------------------ */

test('every scenario requires a negative control: complete passing observations alone stay blocked in all 9 scenarios', () => {
  for (const scenarioId of FAULT_LAB_SCENARIO_IDS) {
    const plan = predeclareFaultLabPlan({ scenarioIds: [scenarioId] }, { now: T0 });
    const evidence = completeGateEvidence(plan);
    const report = reportFor(plan, { observations: evidence.observations, negativeControls: [] });
    const criterionTotal = plan.scenarios[0].criteria.length;

    assert.equal(report.verdict, 'fail', scenarioId);
    assert.equal(report.counts.scenarios, 1);
    assert.equal(report.counts.scenariosBlocked, 1);
    assert.equal(report.counts.criteriaBlocked, criterionTotal);
    assert.equal(report.counts.criteriaPassed, 0);
    assert.equal(report.counts.observations, criterionTotal);
    assert.equal(report.counts.negativeControls, 0);
    assert.equal(report.counts.negativeControlsRequired, criterionTotal);
    assert.equal(report.counts.negativeControlsMissing, criterionTotal);
    assert.ok(report.blockers.every((blocker) => blocker.code === 'faultLab/negative-control-missing'));
    for (const criterion of report.scenarios[0].criteria) {
      assert.equal(criterion.critical, true);
      assert.equal(criterion.status, 'blocked');
      assert.equal(criterion.evidence.present, true);
      assert.equal(criterion.evidence.evaluatedOutcome, 'pass');
      assert.equal(criterion.negativeControl.required, true);
      assert.equal(criterion.negativeControl.present, false);
      assert.equal(criterion.negativeControl.status, 'missing');
    }
  }
});

/* ------------------------------------------------------------------ */
/* 3. Missing / failed critical blocks; no aggregate rescues           */
/* ------------------------------------------------------------------ */

test('negative-control gate: missing or missed blocks, a failed critical fails, and 30/31 passing never rescues the verdict', () => {
  const plan = predeclareFaultLabPlan({}, { now: T0 });
  const complete = completeGateEvidence(plan);
  const baseline = reportFor(plan, complete);
  assert.equal(baseline.verdict, 'pass');
  assert.equal(baseline.counts.criteriaPassed, 31);
  assert.equal(baseline.counts.negativeControlsDetected, 31);
  assert.equal(baseline.counts.scenariosPassed, 9);
  assert.equal(baseline.blockers.length, 0);

  const targetScenario = 'concurrent_pause_cancel_steer_send_now';
  const targetCriterion = 'emergency_stop_blocks_new_work';

  // (a) Remove one required negative control: the criterion is blocked even
  // though its observation has passing facts; 30/31 passes cannot rescue it.
  const noControl = clone(complete);
  noControl.negativeControls = noControl.negativeControls.filter((record) => !(
    record.scenarioId === targetScenario && record.criterionId === targetCriterion));
  const blockedReport = reportFor(plan, noControl);
  const blockedCriterion = findCriterion(blockedReport, targetScenario, targetCriterion);
  assert.equal(blockedCriterion.status, 'blocked');
  assert.equal(blockedCriterion.evidence.evaluatedOutcome, 'pass');
  assert.equal(blockedCriterion.negativeControl.status, 'missing');
  assert.equal(blockedReport.verdict, 'fail');
  assert.equal(blockedReport.counts.criteriaPassed, 30);
  assert.equal(blockedReport.counts.criteriaBlocked, 1);
  assert.equal(blockedReport.counts.criteriaFailed, 0);
  assert.equal(blockedReport.counts.negativeControlsRequired, 31);
  assert.equal(blockedReport.counts.negativeControlsDetected, 30);
  assert.equal(blockedReport.counts.negativeControlsMissing, 1);
  assert.equal(blockedReport.counts.scenariosPassed, 8);
  assert.equal(blockedReport.counts.scenariosBlocked, 1);
  assert.equal(blockedReport.blockers.length, 1);
  assert.equal(blockedReport.blockers[0].code, 'faultLab/negative-control-missing');

  // (b) A negative control claiming fail while its facts satisfy the
  // invariant is "missed" and blocks; the claim does not override the facts.
  const missedByFacts = clone(complete);
  for (const record of missedByFacts.negativeControls) {
    if (record.scenarioId === targetScenario && record.criterionId === targetCriterion) {
      record.outcome = 'fail';
      record.facts = PASSING_FACTS.emergency_stop_blocks_new_work;
    }
  }
  const missedFactsReport = reportFor(plan, missedByFacts);
  const missedFactsCriterion = findCriterion(missedFactsReport, targetScenario, targetCriterion);
  assert.equal(missedFactsCriterion.status, 'blocked');
  assert.equal(missedFactsCriterion.negativeControl.status, 'missed');
  assert.equal(missedFactsReport.counts.negativeControlsMissed, 1);
  assert.equal(missedFactsReport.counts.negativeControlsMissing, 0);
  assert.equal(missedFactsReport.verdict, 'fail');
  assert.equal(missedFactsReport.counts.criteriaPassed, 30);
  assert.equal(missedFactsReport.blockers.some((blocker) => (
    blocker.code === 'faultLab/negative-control-missed' && blocker.criterionId === targetCriterion)),
  true);

  // (c) A negative control claiming pass while its facts are broken is also
  // "missed" and blocks.
  const missedByClaim = clone(complete);
  for (const record of missedByClaim.negativeControls) {
    if (record.scenarioId === targetScenario && record.criterionId === targetCriterion) {
      record.outcome = 'pass';
      record.facts = BROKEN_FACTS.emergency_stop_blocks_new_work;
    }
  }
  const missedClaimReport = reportFor(plan, missedByClaim);
  assert.equal(findCriterion(missedClaimReport, targetScenario, targetCriterion).status, 'blocked');
  assert.equal(findCriterion(missedClaimReport, targetScenario, targetCriterion).negativeControl.status,
    'missed');
  assert.equal(missedClaimReport.verdict, 'fail');

  // (d) A failed critical observation (facts violate the invariant) makes
  // that criterion and scenario fail even with every negative control
  // detected: an otherwise 30/31 aggregate cannot rescue the verdict.
  const failed = clone(complete);
  for (const record of failed.observations) {
    if (record.scenarioId === targetScenario && record.criterionId === targetCriterion) {
      record.outcome = 'pass';
      record.facts = BROKEN_FACTS.emergency_stop_blocks_new_work;
    }
  }
  const failedReport = reportFor(plan, failed);
  const failedCriterion = findCriterion(failedReport, targetScenario, targetCriterion);
  assert.equal(failedCriterion.status, 'failed');
  assert.equal(failedCriterion.evidence.evaluatedOutcome, 'fail');
  assert.equal(failedReport.verdict, 'fail');
  assert.equal(failedReport.counts.criteriaPassed, 30);
  assert.equal(failedReport.counts.criteriaFailed, 1);
  assert.equal(failedReport.counts.scenariosPassed, 8);
  assert.equal(failedReport.counts.scenariosFailed, 1);
  assert.ok(failedReport.blockers.some((blocker) => blocker.code === 'faultLab/invariant-violated'));

  // (e) Missing observation is "missing" and still blocks; the report keeps
  // all 31 criteria present and never omits the missing gate.
  const missing = clone(complete);
  missing.observations = missing.observations.filter((record) => !(
    record.scenarioId === targetScenario && record.criterionId === targetCriterion));
  const missingReport = reportFor(plan, missing);
  assert.equal(findCriterion(missingReport, targetScenario, targetCriterion).status, 'missing');
  assert.equal(missingReport.counts.criteriaMissing, 1);
  assert.equal(missingReport.counts.criteriaPassed, 30);
  assert.equal(missingReport.verdict, 'fail');
  assert.equal(missingReport.counts.scenariosPassed, 8);
  assert.equal(missingReport.counts.scenariosBlocked, 1);
  assert.equal(missingReport.scenarios.reduce((sum, scenario) => sum + scenario.criteria.length, 0), 31);
  assert.ok(missingReport.blockers.some((blocker) => blocker.code === 'faultLab/evidence-missing'));
});

/* ------------------------------------------------------------------ */
/* 4. Runtime mappings: real refs and grounded facts                   */
/* ------------------------------------------------------------------ */

test('runtime mapping refs: four existing synthetic reproductions resolve to real files and their facts pass the declared invariants', () => {
  assert.ok(REPRODUCTIONS.length >= 3, 'at least three actual reproductions must be mapped');
  assert.equal(new Set(REPRODUCTIONS.map((entry) => entry.id)).size, REPRODUCTIONS.length);
  assert.equal(new Set(REPRODUCTIONS.map((entry) => `${entry.scenarioId}\u0000${entry.criterionId}`)).size,
    REPRODUCTIONS.length);
  assert.equal(new Set(REPRODUCTIONS.map((entry) => entry.evidenceRef.split('#')[0])).size, REPRODUCTIONS.length,
    'the four reproductions come from four distinct files');
  assert.ok(new Set(REPRODUCTIONS.map((entry) => entry.evidenceRef.split('#')[0])).size >= 3);

  for (const entry of REPRODUCTIONS) {
    resolveRepoReference(entry.evidenceRef);
    for (const check of entry.sourceChecks) {
      assertSourceContains(check.path, check.includes);
    }
    const template = faultLabCriterionTemplate(entry.scenarioId, entry.criterionId);
    assert.equal(template.critical, true);
    assert.equal(template.invariant, entry.criterionId);
    assert.deepEqual(Object.keys(entry.facts).sort(), [...template.facts].sort(),
      `mapping ${entry.id} facts must cover exactly the declared fact fields`);
    const evaluated = evaluateInvariant(template.invariant, entry.facts);
    assert.equal(evaluated.ok, true,
      `mapping ${entry.id} facts must satisfy the invariant: ${evaluated.failures.join('; ')}`);
    if (entry.negativeControl) {
      assert.equal(entry.negativeControl.deliberatelyBroken, true);
      resolveRepoReference(entry.negativeControl.evidenceRef);
      assert.deepEqual(Object.keys(entry.negativeControl.facts).sort(), [...template.facts].sort());
      const brokenEvaluation = evaluateInvariant(template.invariant, entry.negativeControl.facts);
      assert.equal(brokenEvaluation.ok, false,
        `negative control for ${entry.id} must fail the same invariant`);
    }
  }

  // Restore evidence values are read from the committed JSON, not assumed.
  assert.equal(restoreEvidence.backup.verified.ok, true);
  assert.equal(restoreEvidence.restore.ok, true);
  assert.equal(restoreEvidence.restore.complete, true);
  assert.equal(restoreEvidence.restore.outcome, 'restored_and_schema_verified');
  assert.equal(restoreEvidence.restore.schema.verified, true);
  assert.equal(restoreEvidence.negativeControls.wrongPassRestore.threw, true);
  assert.equal(restoreEvidence.negativeControls.wrongPassRestore.code, 'ERR_BACKUP_AUTH_FAILED');
  assert.equal(restoreEvidence.negativeControls.tamperedRestore.threw, true);
  assert.equal(restoreEvidence.negativeControls.tamperedRestore.code, 'ERR_BACKUP_AUTH_FAILED');
  assert.equal(restoreEvidence.negativeControls.allTargetsAbsent, true);
  assert.deepEqual(restorePositiveFacts, {
    checkpointWritten: true, checkpointVerified: true, resumable: true,
  });
  assert.deepEqual(restoreNegativeFacts, {
    checkpointWritten: true, checkpointVerified: false, resumable: false,
  });

  // Honest boundary: the restoreDrill evaluator is still blocked by its
  // evidence-contract gaps. A local safe_checkpoint mapping cannot override
  // that, and this validation does not call it a restoreDrill pass.
  assert.equal(restoreEvidence.evaluation.verdict, 'blocked');
  assert.equal(restoreEvidence.evaluation.blockerCount, 27);
  assert.equal(restoreEvidence.evaluation.checks.restore, false);
});

/* ------------------------------------------------------------------ */
/* 5. Mapped faultLab report: exact partial counts and determinism     */
/* ------------------------------------------------------------------ */

test('mapped faultLab report: 4 observations, 1 detected negative control, 27 missing, 3 blocked, 1 passed, 0 scenarios pass; deterministic digest', (t) => {
  const plan = mappedPlan();
  const evidence = mappedEvidence();
  assert.equal(evidence.observations.length, 4);
  assert.equal(evidence.negativeControls.length, 1);

  const report = reportFor(plan, evidence);
  assert.equal(report.schema, 'shall.faultLab.report.v1');
  assert.deepEqual(report.counts, {
    scenarios: 9,
    scenariosPassed: 0,
    scenariosFailed: 0,
    scenariosBlocked: 9,
    criteria: 31,
    criteriaPassed: 1,
    criteriaFailed: 0,
    criteriaMissing: 27,
    criteriaBlocked: 3,
    criticalCriteria: 31,
    observations: 4,
    negativeControls: 1,
    negativeControlsRequired: 31,
    negativeControlsDetected: 1,
    negativeControlsMissing: 30,
    negativeControlsMissed: 0,
  });
  assert.equal(report.verdict, 'fail');
  assert.equal(report.blockers.length, 57);
  const blockerCodeCounts = {};
  for (const blocker of report.blockers) {
    blockerCodeCounts[blocker.code] = (blockerCodeCounts[blocker.code] ?? 0) + 1;
  }
  assert.deepEqual(blockerCodeCounts, {
    'faultLab/evidence-missing': 27,
    'faultLab/negative-control-missing': 30,
  });
  assert.equal(report.blockers.every((blocker) => blocker.severity === 'blocking'), true);
  assert.equal(report.retestPaths.length, report.blockers.length);

  const observed = new Set();
  for (const scenario of report.scenarios) {
    for (const criterion of scenario.criteria) {
      if (criterion.evidence !== null) {
        observed.add(`${scenario.scenarioId}\u0000${criterion.criterionId}`);
      }
    }
  }
  assert.deepEqual([...observed].sort(), [...MAPPED_KEYS].sort());
  assert.equal(observed.size, 4);
  assert.deepEqual(report.scenarios.map((scenario) => scenario.scenarioId), [...FAULT_LAB_SCENARIO_IDS]);
  assert.equal(report.scenarios.every((scenario) => scenario.status === 'blocked'), true);
  assert.equal(report.scenarios.every((scenario) => scenario.counts.failed === 0), true);

  for (const entry of REPRODUCTIONS) {
    const criterion = findCriterion(report, entry.scenarioId, entry.criterionId);
    assert.equal(criterion.evidence.outcome, 'pass');
    assert.equal(criterion.evidence.evaluatedOutcome, 'pass');
    assert.equal(criterion.evidence.evidenceRef, entry.evidenceRef);
    assert.equal(criterion.evidence.fixtureId, entry.fixtureId);
    const hasControl = Boolean(entry.negativeControl);
    assert.equal(criterion.negativeControl.present, hasControl);
    if (hasControl) {
      assert.equal(criterion.status, 'passed');
      assert.equal(criterion.negativeControl.status, 'detected');
      assert.equal(criterion.negativeControl.deliberatelyBroken, true);
    } else {
      assert.equal(criterion.status, 'blocked');
      assert.equal(criterion.negativeControl.status, 'missing');
    }
  }
  const restoreCriterion = findCriterion(report, 'partial_backup', 'safe_checkpoint');
  assert.equal(restoreCriterion.status, 'passed');
  assert.equal(report.scenarios.find((scenario) => scenario.scenarioId === 'partial_backup').counts.passed, 1);
  assert.equal(report.scenarios.find((scenario) => scenario.scenarioId === 'partial_backup').counts.missing, 2);

  assert.deepEqual([...UNMAPPED_SCENARIOS], [
    'process_loss_during_write',
    'network_interruption',
    'disk_pressure',
    'worker_timeout',
    'model_exhaustion',
    'duplicate_events',
    'stalled_tool',
  ]);
  for (const scenarioId of UNMAPPED_SCENARIOS) {
    const scenario = report.scenarios.find((entry) => entry.scenarioId === scenarioId);
    assert.equal(scenario.status, 'blocked');
    assert.equal(scenario.counts.missing, scenario.criteria.length,
      `${scenarioId} must have no mapped observation evidence`);
    assert.ok(scenario.criteria.every((criterion) => criterion.evidence === null));
  }
  const concurrent = report.scenarios.find((entry) => (
    entry.scenarioId === 'concurrent_pause_cancel_steer_send_now'));
  assert.equal(concurrent.counts.passed, 0);
  assert.equal(concurrent.counts.blocked, 3);
  assert.equal(concurrent.counts.missing, 2);

  // Determinism: same plan + observations + injected clocks -> identical bytes.
  const second = reportFor(plan, evidence);
  assert.equal(second.digest, report.digest);
  assert.equal(JSON.stringify(second), JSON.stringify(report));
  assert.equal(verifyFaultLabReport(report).valid, true);
  assert.match(report.digest, /^sha256:[0-9a-f]{64}$/);
  t.diagnostic(`validation plan digest: ${plan.digest}`);
  t.diagnostic(`validation report digest: ${report.digest}`);
  t.diagnostic(`validation report counts: ${JSON.stringify(report.counts)}`);
});

/* ------------------------------------------------------------------ */
/* 6. Boundary: pure/unwired; no qualification claim                   */
/* ------------------------------------------------------------------ */

test('boundary: faultLab is pure and unwired; the mapping is partial evidence, not a live qualification or R05 pass', () => {
  assert.equal(FAULT_LAB_CAPABILITIES.injectsFaults, false);
  assert.equal(FAULT_LAB_CAPABILITIES.writesFilesystem, false);
  assert.equal(FAULT_LAB_CAPABILITIES.usesNetwork, false);
  assert.equal(FAULT_LAB_CAPABILITIES.spawnsProcesses, false);
  assert.equal(FAULT_LAB_CAPABILITIES.readsWallClock, false);
  assert.equal(FAULT_LAB_CAPABILITIES.usesRandomness, false);
  assert.equal(FAULT_LAB_CAPABILITIES.executesTools, false);
  assert.equal(FAULT_LAB_CAPABILITIES.runtimeWired, false);
  assert.equal(FAULT_LAB_CAPABILITIES.persistence, false);
  assert.equal(FAULT_LAB_CAPABILITIES.evaluatesInjectedEvidenceOnly, true);

  const runtimeFiles = ['apps/local-runtime/src/app.js', 'apps/local-runtime/src/server.js',
    'apps/local-runtime/src/v3-client.js'];
  for (const pathPart of runtimeFiles) {
    const text = readFileSync(join(REPO_ROOT, pathPart), 'utf8');
    assert.equal(text.includes('faultLab.js'), false, `${pathPart} must not import faultLab`);
    assert.equal(/from\s+['"][^'"]*faultLab/.test(text), false, `${pathPart} must not import faultLab`);
  }

  // The mapping report is not a qualification: verdict is fail, no scenario
  // passed, and the report has only faultLab's evidence-only schema.
  const report = reportFor(mappedPlan(), mappedEvidence());
  assert.equal(report.verdict, 'fail');
  assert.equal(report.counts.scenariosPassed, 0);
  assert.equal(report.counts.criteriaPassed, 1);
  assert.equal(report.counts.criteria, 31);
  assert.equal(report.schema, 'shall.faultLab.report.v1');
  assert.equal('qualificationVerdict' in report, false);
  assert.equal('liveQualified' in report, false);
});

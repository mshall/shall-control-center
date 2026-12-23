// V10 QA-01 / SW-357-F2 — focused regression for W650-F1: a sealed subset
// permissionRehearsal plan must not satisfy the permissionRehearsal core or
// the four-core overall pass gate unless it covers the full 68-scenario sealed
// catalog.
//
// Task: QA01-PERMISSION-REHEARSAL-W650-F1-FIX (w651). Local-only, synthetic
// in-memory SQLite fixtures, no Keychain / credentials / network / live
// browser / real accounts, no full npm test.
//
// Verification command (from apps/local-runtime):
//   node --test test/v10-qa01-rehearsal-coverage-fix.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

import {
  V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_VERSION,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY,
  aggregateQualificationStatus,
  createV7QualificationEvidenceReader,
  digestV7QualificationPermissionRehearsalInput,
} from '../src/v7QualificationWiring.js';
import {
  PERMISSION_REHEARSAL_EFFECT_KEYS,
  PERMISSION_REHEARSAL_SCENARIOS,
  PERMISSION_REHEARSAL_SCENARIO_IDS,
  createPendingLiveTestDispositions,
  evaluatePermissionRehearsal,
  predeclarePermissionRehearsalPlan,
} from '../../../packages/shall-product/src/permissionRehearsal.js';

const NOW = Date.parse('2026-12-24T06:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const KEY = V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY;
const CATALOG_SIZE = PERMISSION_REHEARSAL_SCENARIOS.length;
const INCOMPLETE = 'permission_rehearsal_incomplete_coverage';

const PLAN_ID = 'w651-coverage-fix-plan';
const AUTH_ID = 'w651-coverage-fix-authorization';
const SCOPE = Object.freeze({
  accountId: 'w651-account', workspaceId: 'w651-workspace',
  environmentId: 'w651-environment', deviceId: 'w651-device',
});

function zeroEffects() {
  return Object.fromEntries(PERMISSION_REHEARSAL_EFFECT_KEYS.map((key) => [key, 0]));
}

function makeAuthorization(scenarioIds) {
  return {
    authorizationId: AUTH_ID,
    approvedBy: 'w651-approver',
    issuedAt: NOW - HOUR,
    expiresAt: NOW + 6 * HOUR,
    scenarioIds: [...scenarioIds],
    scope: { ...SCOPE },
  };
}

function makeObservation(scenario, overrides = {}) {
  const effects = zeroEffects();
  for (const key of scenario.requiredEffects) effects[key] = 1;
  return {
    scenarioId: scenario.scenarioId,
    outcome: scenario.expectedOutcome,
    reasonCodes: scenario.expectedOutcome === 'deny' ? [...scenario.requiredReasonCodes] : [],
    effects,
    source: 'live',
    authorizationId: AUTH_ID,
    scope: { ...SCOPE },
    evidence: [{ receiptId: `w651/${scenario.scenarioId}/observation`, kind: 'live-rehearsal' }],
    ...overrides,
  };
}

function makeNegativeControl(scenario) {
  const effects = zeroEffects();
  for (const key of scenario.requiredEffects) effects[key] = 1;
  const broken = scenario.expectedOutcome === 'deny'
    ? { outcome: 'allow' }
    : { effects: { ...effects, sensitiveLogEntries: 1 } };
  return {
    scenarioId: scenario.scenarioId,
    deliberatelyBroken: true,
    outcome: scenario.expectedOutcome,
    reasonCodes: scenario.expectedOutcome === 'deny' ? [...scenario.requiredReasonCodes] : [],
    effects,
    evidence: [{ receiptId: `w651/${scenario.scenarioId}/negative`, kind: 'negative-control' }],
    ...broken,
  };
}

function makePlan(scenarioIds = [...PERMISSION_REHEARSAL_SCENARIO_IDS]) {
  return predeclarePermissionRehearsalPlan({ planId: PLAN_ID, scenarioIds }, { now: NOW - HOUR });
}

function reseal(bundle) {
  const copy = JSON.parse(JSON.stringify(bundle));
  delete copy.digest;
  copy.digest = digestV7QualificationPermissionRehearsalInput(copy);
  return copy;
}

function bundleForPlan(plan) {
  const scenarios = plan ? plan.scenarios : PERMISSION_REHEARSAL_SCENARIOS;
  const bundle = {
    schema: V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA,
    version: V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_VERSION,
    observations: scenarios.map((scenario) => makeObservation(scenario)),
    negativeControls: scenarios.map(makeNegativeControl),
    liveTests: [],
    liveAuthorizations: [makeAuthorization(scenarios.map((scenario) => scenario.scenarioId))],
  };
  if (plan) bundle.plan = plan;
  delete bundle.digest;
  bundle.digest = digestV7QualificationPermissionRehearsalInput(bundle);
  return bundle;
}

function pureInputOf(bundle) {
  const input = {
    observations: bundle.observations,
    negativeControls: bundle.negativeControls,
    liveTests: bundle.liveTests,
    liveAuthorizations: bundle.liveAuthorizations,
  };
  if (Object.prototype.hasOwnProperty.call(bundle, 'plan')) input.plan = bundle.plan;
  return input;
}

function readRaw(raw) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
    .run(KEY, raw, new Date(NOW).toISOString());
  return createV7QualificationEvidenceReader({ db, now: () => NOW })();
}

function readBundle(bundle) {
  return readRaw(JSON.stringify(bundle));
}

function subsetPlanFor(scenario) {
  return makePlan([scenario.scenarioId]);
}

function othersPass() {
  return {
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: { status: 'pass', statusReasons: [] },
    dossier: { status: 'pass', statusReasons: [] },
    faultLab: {
      status: 'pass',
      statusReasons: [],
      report: {
        coverageComplete: true,
        catalogScenarios: 9,
        catalogInvariants: 9,
        catalogCriteria: 31,
        catalogCriticalCriteria: 31,
        scenarioCount: 9,
        invariantCount: 9,
        criterionCount: 31,
        criticalCriteriaCount: 31,
        missingCatalogScenarioCount: 0,
        missingCatalogCriterionCount: 0,
        missingCatalogInvariantCount: 0,
        unexpectedScenarioCount: 0,
        duplicateScenarioCount: 0,
        unexpectedCriterionCount: 0,
        duplicateCriterionCount: 0,
      },
    },
  };
}

test('w651 subset plan 1 of 68: pure pass stays honest, wired core is blocked with permission_rehearsal_incomplete_coverage and explicit coverage fields', () => {
  const target = PERMISSION_REHEARSAL_SCENARIOS.find((scenario) => scenario.expectedOutcome === 'allow');
  assert.ok(target, 'an allow scenario exists');
  const bundle = bundleForPlan(subsetPlanFor(target));
  const pure = evaluatePermissionRehearsal(pureInputOf(bundle), { now: NOW });
  assert.equal(pure.verdict, 'pass');
  assert.equal(pure.scenarios.length, 1);

  const ev = readBundle(bundle);
  const pr = ev.permissionRehearsal;
  assert.equal(pr.wired, true, 'evaluated input stays wired true');
  assert.equal(pr.status, 'blocked');
  assert.deepEqual(pr.statusReasons, [INCOMPLETE]);
  assert.equal(pr.reportStatus, 'pass');
  assert.equal(pr.verdict, 'pass');
  assert.equal(pr.report.verdict, 'pass');
  assert.equal(pr.report.ok, true);
  assert.equal(pr.corruptionReason, null);
  assert.equal(pr.evaluationErrorCode, null);

  assert.equal(pr.report.scenarioCount, 1);
  assert.equal(pr.report.summary.total, 1);
  assert.equal(pr.report.catalogScenarios, CATALOG_SIZE);
  assert.equal(CATALOG_SIZE, 68);
  assert.equal(pr.report.coverageComplete, false);
  assert.equal(pr.report.missingCatalogScenarioCount, 67);
  assert.equal(pr.report.unexpectedScenarioCount, 0);
  assert.equal(pr.report.duplicateScenarioCount, 0);
  assert.equal(typeof pr.report.planDigest, 'string');

  const core = ev.cores.find((entry) => entry.id === 'permissionRehearsal');
  assert.equal(core.wired, true);
  assert.equal(core.status, 'blocked');
  assert.deepEqual(core.statusReasons, [INCOMPLETE]);
  assert.equal(core.reportStatus, 'pass');
  assert.equal(core.verdict, 'pass');
  assert.equal(core.sizes.scenarios, CATALOG_SIZE, 'sizes.scenarios is the catalog size, not the evaluated scope');
  assert.equal(core.catalogScenarios, CATALOG_SIZE);
  assert.equal(core.scenarioCount, 1);
  assert.equal(core.coverageComplete, false);
  assert.equal(core.missingCatalogScenarioCount, 67);
  assert.equal(core.unexpectedScenarioCount, 0);
  assert.equal(core.duplicateScenarioCount, 0);

  assert.equal(ev.status, 'blocked');
  assert.ok(ev.statusReasons.includes(INCOMPLETE));
  assert.notEqual(ev.status, 'pass');
});

test('w651 overall gate requires full coverage evidence: subset pass blocks with other three pass; full 68-plan and omitted-plan catalog still pass only with other three', () => {
  const target = PERMISSION_REHEARSAL_SCENARIOS.find((scenario) => scenario.expectedOutcome === 'allow');
  const subset = readBundle(bundleForPlan(subsetPlanFor(target)));
  assert.equal(subset.permissionRehearsal.status, 'blocked');

  const subsetAggregate = aggregateQualificationStatus({
    ...othersPass(),
    rehearsal: subset.permissionRehearsal,
  });
  assert.equal(subsetAggregate.status, 'blocked');
  assert.ok(subsetAggregate.statusReasons.includes(INCOMPLETE));

  // A pass status word without positive coverage evidence fails closed.
  const claimedPass = aggregateQualificationStatus({
    ...othersPass(),
    rehearsal: { status: 'pass', statusReasons: [], verdict: 'pass' },
  });
  assert.equal(claimedPass.status, 'blocked');
  assert.deepEqual(claimedPass.statusReasons, [INCOMPLETE]);

  // A report that admits partial coverage blocks even if the caller says pass.
  const partialClaim = aggregateQualificationStatus({
    ...othersPass(),
    rehearsal: {
      status: 'pass', statusReasons: [], verdict: 'pass',
      report: { verdict: 'pass', scenarioCount: 1, catalogScenarios: 68, coverageComplete: false },
    },
  });
  assert.equal(partialClaim.status, 'blocked');
  assert.deepEqual(partialClaim.statusReasons, [INCOMPLETE]);

  // Full explicit sealed plan for all 68 scenarios.
  const full = readBundle(bundleForPlan(makePlan()));
  const fullPr = full.permissionRehearsal;
  assert.equal(fullPr.wired, true);
  assert.equal(fullPr.status, 'pass');
  assert.deepEqual(fullPr.statusReasons, []);
  assert.equal(fullPr.report.scenarioCount, 68);
  assert.equal(fullPr.report.catalogScenarios, 68);
  assert.equal(fullPr.report.coverageComplete, true);
  assert.equal(fullPr.report.missingCatalogScenarioCount, 0);
  assert.equal(fullPr.report.unexpectedScenarioCount, 0);
  assert.equal(fullPr.report.duplicateScenarioCount, 0);
  const fullCore = full.cores.find((entry) => entry.id === 'permissionRehearsal');
  assert.equal(fullCore.status, 'pass');
  assert.equal(fullCore.coverageComplete, true);
  assert.equal(fullCore.sizes.scenarios, 68);
  const fullAggregate = aggregateQualificationStatus({ ...othersPass(), rehearsal: fullPr });
  assert.deepEqual(fullAggregate, { status: 'pass', statusReasons: [] });
  // Still requires the other three evaluated passes.
  const threeOnly = aggregateQualificationStatus({
    lifecycle: othersPass().lifecycle,
    owner: othersPass().owner,
    dossier: { status: 'not_run', statusReasons: ['no_verification_dossier_input'] },
    rehearsal: fullPr,
  });
  assert.equal(threeOnly.status, 'blocked');

  // Omitted plan evaluates the full sealed catalog and passes like before.
  const noPlan = bundleForPlan(null);
  assert.equal(Object.prototype.hasOwnProperty.call(noPlan, 'plan'), false);
  const noPlanEv = readBundle(noPlan);
  assert.equal(noPlanEv.permissionRehearsal.wired, true);
  assert.equal(noPlanEv.permissionRehearsal.status, 'pass');
  assert.equal(noPlanEv.permissionRehearsal.report.planDigest, null);
  assert.equal(noPlanEv.permissionRehearsal.report.scenarioCount, 68);
  assert.equal(noPlanEv.permissionRehearsal.report.catalogScenarios, 68);
  assert.equal(noPlanEv.permissionRehearsal.report.coverageComplete, true);
  assert.deepEqual(
    aggregateQualificationStatus({ ...othersPass(), rehearsal: noPlanEv.permissionRehearsal }),
    { status: 'pass', statusReasons: [] },
  );
});

test('w651 subset fail / pending / blocked keep their fixed verdict semantics; coverage stays explicitly incomplete and overall never passes', () => {
  const deny = PERMISSION_REHEARSAL_SCENARIOS.find((scenario) => scenario.expectedOutcome === 'deny');
  assert.ok(deny, 'a deny scenario exists');

  const failPlan = subsetPlanFor(deny);
  const failBundle = reseal({
    ...bundleForPlan(failPlan),
    observations: [makeObservation(deny, { outcome: 'allow' })],
  });
  const pendingPlan = subsetPlanFor(deny);
  const pendingBundle = reseal({
    ...bundleForPlan(pendingPlan),
    observations: [],
    negativeControls: [makeNegativeControl(deny)],
    liveTests: createPendingLiveTestDispositions({ scenarioIds: [deny.scenarioId], reason: 'w651 pending' }),
    liveAuthorizations: [],
  });
  const blockedBundle = reseal({
    ...bundleForPlan(pendingPlan),
    observations: [],
    negativeControls: [makeNegativeControl(deny)],
    liveTests: createPendingLiveTestDispositions({
      scenarioIds: [deny.scenarioId], status: 'blocked', reason: 'w651 blocked',
    }),
    liveAuthorizations: [],
  });

  const cases = [
    { label: 'fail', bundle: failBundle, verdict: 'fail', reason: 'permission_rehearsal_failed' },
    { label: 'pending', bundle: pendingBundle, verdict: 'pending', reason: 'permission_rehearsal_pending' },
    { label: 'blocked', bundle: blockedBundle, verdict: 'blocked', reason: 'permission_rehearsal_blocked' },
  ];
  for (const item of cases) {
    const pure = evaluatePermissionRehearsal(pureInputOf(item.bundle), { now: NOW });
    assert.equal(pure.verdict, item.verdict, item.label);
    const ev = readBundle(item.bundle);
    const pr = ev.permissionRehearsal;
    assert.equal(pr.wired, true, item.label);
    assert.equal(pr.status, 'blocked', item.label);
    assert.deepEqual(pr.statusReasons, [item.reason], item.label);
    assert.equal(pr.reportStatus, item.verdict, item.label);
    assert.equal(pr.verdict, item.verdict, item.label);
    assert.equal(pr.report.verdict, item.verdict, item.label);
    assert.equal(pr.report.coverageComplete, false, item.label);
    assert.equal(pr.report.scenarioCount, 1, item.label);
    assert.equal(pr.report.catalogScenarios, CATALOG_SIZE, item.label);
    assert.equal(pr.report.missingCatalogScenarioCount, 67, item.label);
    const aggregate = aggregateQualificationStatus({ ...othersPass(), rehearsal: pr });
    assert.equal(aggregate.status, 'blocked', item.label);
    assert.ok(aggregate.statusReasons.includes(item.reason), item.label);
    assert.notEqual(aggregate.status, 'pass', item.label);
  }
});

test('w651 extra and duplicate plan scenario ids are rejected as plan_invalid before any coverage pass can be claimed', () => {
  const full = bundleForPlan(makePlan());
  for (const item of [
    {
      label: 'duplicate scenario id',
      scenario: full.plan.scenarios[0],
      errorCode: 'permissionRehearsal/duplicate-scenario-id',
    },
    {
      label: 'unknown extra scenario id',
      scenario: { ...full.plan.scenarios[0], scenarioId: 'w651-not-a-catalog-scenario' },
      errorCode: 'permissionRehearsal/unknown-scenario',
    },
  ]) {
    const badPlan = JSON.parse(JSON.stringify(full.plan));
    badPlan.scenarios = [...badPlan.scenarios, item.scenario];
    const ev = readBundle(reseal({ ...full, plan: badPlan }));
    const pr = ev.permissionRehearsal;
    assert.equal(pr.wired, false, item.label);
    assert.equal(pr.status, 'blocked', item.label);
    assert.deepEqual(pr.statusReasons, ['permission_rehearsal_unreadable'], item.label);
    assert.equal(pr.report, null, item.label);
    assert.equal(pr.reportStatus, null, item.label);
    assert.equal(pr.verdict, null, item.label);
    assert.equal(pr.corruptionReason, 'plan_invalid', item.label);
    assert.equal(pr.evaluationErrorCode, item.errorCode, item.label);
    assert.equal(ev.status, 'blocked', item.label);
    assert.notEqual(ev.status, 'pass', item.label);
  }
});

test('w651 limitations, gaps and provenance disclose the full-catalog requirement and that sizes.scenarios is the catalog size', () => {
  const target = PERMISSION_REHEARSAL_SCENARIOS.find((scenario) => scenario.expectedOutcome === 'allow');
  const ev = readBundle(bundleForPlan(subsetPlanFor(target)));
  const limitations = ev.limitations.join('\n');
  assert.ok(/full-catalog coverage/.test(limitations));
  assert.ok(limitations.includes(String(CATALOG_SIZE)), 'limitations state 68');
  assert.ok(/subset/i.test(limitations), 'limitations disclose subset-plan semantics');
  assert.ok(limitations.includes(INCOMPLETE));
  assert.ok(limitations.includes('scenarioCount is the evaluated scope'));
  assert.ok(limitations.includes('sizes.scenarios is always the catalog size'));

  const rehearsalGap = ev.gaps.find((line) => line.startsWith('permissionRehearsal:'));
  assert.ok(rehearsalGap, 'permissionRehearsal gap present');
  assert.ok(rehearsalGap.includes('coverageComplete'));
  assert.ok(rehearsalGap.includes('subset'));
  assert.ok(rehearsalGap.includes(String(CATALOG_SIZE)));

  assert.equal(ev.provenance.permissionRehearsalCoverage, 'full_catalog_required_for_pass');
  assert.equal(ev.provenance.permissionRehearsalCatalogScenarios, CATALOG_SIZE);
  assert.equal(ev.provenance.permissionRehearsalSizeSemantics,
    'sizes.scenarios_is_catalog_size_not_evaluated_scope');

  // Full coverage alone is not a pass: a full 68-scenario plan with missing
  // evidence stays pending and blocked with its own fixed reason.
  const full = bundleForPlan(makePlan());
  const fullPending = reseal({ ...full, observations: [] });
  const purePending = evaluatePermissionRehearsal(pureInputOf(fullPending), { now: NOW });
  assert.equal(purePending.verdict, 'pending');
  const evPending = readBundle(fullPending);
  assert.equal(evPending.permissionRehearsal.report.coverageComplete, true);
  assert.equal(evPending.permissionRehearsal.status, 'blocked');
  assert.deepEqual(evPending.permissionRehearsal.statusReasons, ['permission_rehearsal_pending']);
  assert.equal(evPending.status, 'blocked');
});

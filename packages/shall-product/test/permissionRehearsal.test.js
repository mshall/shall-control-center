import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PERMISSION_REHEARSAL_VERSION,
  PERMISSION_REHEARSAL_PLAN_SCHEMA,
  PERMISSION_REHEARSAL_REPORT_SCHEMA,
  PERMISSION_REHEARSAL_MATRIX_SCHEMA,
  PERMISSION_REHEARSAL_LEVELS,
  PERMISSION_REHEARSAL_EXECUTION_CAPABILITIES,
  PERMISSION_REHEARSAL_ROLE_CAPABILITIES,
  PERMISSION_REHEARSAL_RESTRICTED_MOBILE_DENIED,
  PERMISSION_REHEARSAL_EFFECT_KEYS,
  PERMISSION_REHEARSAL_CRITICAL_EFFECT_KEYS,
  PERMISSION_REHEARSAL_SCENARIOS,
  PERMISSION_REHEARSAL_SCENARIO_IDS,
  PERMISSION_REHEARSAL_SCENARIO_BY_ID,
  PERMISSION_REHEARSAL_REASON_CODES,
  PermissionRehearsalError,
  canonicalJson,
  getPermissionRehearsalScenario,
  predeclarePermissionRehearsalPlan,
  validatePermissionRehearsalPlan,
  evaluatePermissionRehearsal,
  createPendingLiveTestDispositions,
} from '../src/permissionRehearsal.js';
import { EXECUTION_ROLE_CAPABILITIES } from '../src/executionPolicy.js';

const T0 = '2026-12-23T00:00:00.000Z';
const T0_MS = Date.parse(T0);
const HOUR = 60 * 60 * 1000;

const SCOPE = Object.freeze({
  accountId: 'acct-synthetic-r04',
  workspaceId: 'ws-synthetic-r04',
  environmentId: 'env-synthetic-disposable-r04',
  deviceId: 'device-synthetic-r04',
});

const ALLOW_SCENARIOS = PERMISSION_REHEARSAL_SCENARIOS.filter((s) => s.expectedOutcome === 'allow');
const DENY_SCENARIOS = PERMISSION_REHEARSAL_SCENARIOS.filter((s) => s.expectedOutcome === 'deny');

function zeroEffects() {
  return Object.fromEntries(PERMISSION_REHEARSAL_EFFECT_KEYS.map((key) => [key, 0]));
}

function makeAuthorization(overrides = {}) {
  return {
    authorizationId: 'auth-synthetic-r04-1',
    approvedBy: 'owner-synthetic-r04',
    issuedAt: T0_MS - HOUR,
    expiresAt: T0_MS + HOUR,
    scenarioIds: [...PERMISSION_REHEARSAL_SCENARIO_IDS],
    scope: { ...SCOPE },
    ...overrides,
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
    authorizationId: 'auth-synthetic-r04-1',
    scope: { ...SCOPE },
    evidence: [{ receiptId: `receipt/${scenario.scenarioId}/main`, kind: 'live-rehearsal' }],
    ...overrides,
  };
}

function makeNegativeControl(scenario) {
  const effects = zeroEffects();
  // A negative control is deliberately broken: for a deny expectation it is a
  // fail-open (allow), for an allow expectation it is a forbidden side effect.
  const broken = scenario.expectedOutcome === 'deny'
    ? { outcome: 'allow' }
    : { effects: { ...effects, sensitiveLogEntries: 1 } };
  return {
    scenarioId: scenario.scenarioId,
    deliberatelyBroken: true,
    outcome: scenario.expectedOutcome,
    reasonCodes: scenario.expectedOutcome === 'deny' ? [...scenario.requiredReasonCodes] : [],
    effects,
    evidence: [{ receiptId: `receipt/${scenario.scenarioId}/negative`, kind: 'negative-control' }],
    ...broken,
  };
}

function makeInput() {
  return {
    observations: PERMISSION_REHEARSAL_SCENARIOS.map((scenario) => makeObservation(scenario)),
    negativeControls: PERMISSION_REHEARSAL_SCENARIOS.map(makeNegativeControl),
    liveAuthorizations: [makeAuthorization()],
  };
}

function evaluateFull(mutate, options = {}) {
  const input = makeInput();
  if (mutate) mutate(input);
  return evaluatePermissionRehearsal(input, { now: T0_MS, ...options });
}

function findReport(report, scenarioId) {
  const entry = report.scenarios.find((scenario) => scenario.scenarioId === scenarioId);
  assert.ok(entry, `scenario ${scenarioId} missing from report`);
  return entry;
}

function codes(list) {
  return list.map((entry) => entry.code);
}

function throwsRehearsalError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof PermissionRehearsalError, `expected PermissionRehearsalError, got ${error}`);
    assert.equal(error.code, `permissionRehearsal/${code}`);
    return true;
  });
}

function deepFrozen(value) {
  if (value === null || typeof value !== 'object') return true;
  if (!Object.isFrozen(value)) return false;
  return Object.values(value).every(deepFrozen);
}

test('matrix is predeclared, frozen, unique and covers every R04 area and permission level', () => {
  assert.equal(PERMISSION_REHEARSAL_VERSION, 1);
  assert.equal(PERMISSION_REHEARSAL_SCENARIOS.length, 68);
  assert.equal(ALLOW_SCENARIOS.length, 19);
  assert.equal(DENY_SCENARIOS.length, 49);
  assert.equal(new Set(PERMISSION_REHEARSAL_SCENARIO_IDS).size, 68);
  assert.equal(PERMISSION_REHEARSAL_SCENARIO_IDS.length, PERMISSION_REHEARSAL_SCENARIOS.length);
  assert.deepEqual(Object.keys(PERMISSION_REHEARSAL_SCENARIO_BY_ID).length, 68);
  assert.ok(deepFrozen(PERMISSION_REHEARSAL_SCENARIOS));

  for (const scenario of PERMISSION_REHEARSAL_SCENARIOS) {
    assert.equal(scenario.critical, true, scenario.scenarioId);
    assert.equal(scenario.liveRequired, true, scenario.scenarioId);
    assert.ok(scenario.scenarioId.endsWith(`.${scenario.expectedOutcome}`), scenario.scenarioId);
    assert.ok(['allow', 'deny'].includes(scenario.expectedOutcome), scenario.scenarioId);
    assert.ok(Array.isArray(scenario.allowedEffects) && scenario.allowedEffects.length === 0
      || scenario.allowedEffects.every((key) => PERMISSION_REHEARSAL_EFFECT_KEYS.includes(key)), scenario.scenarioId);
    assert.ok(scenario.requiredReasonCodes.every((code) => PERMISSION_REHEARSAL_REASON_CODES.includes(code)), scenario.scenarioId);
    assert.ok(scenario.requiredScopeKeys.includes('accountId'));
    assert.ok(scenario.requiredScopeKeys.includes('workspaceId'));
    assert.ok(scenario.requiredScopeKeys.includes('environmentId'));
    assert.ok(scenario.reference);
  }

  const areas = new Set(PERMISSION_REHEARSAL_SCENARIOS.map((scenario) => scenario.area));
  for (const area of ['role', 'grant', 'session', 'account', 'plugin', 'approval', 'provider', 'policy', 'effect', 'remote']) {
    assert.ok(areas.has(area), `missing area ${area}`);
  }
  const levels = new Set(PERMISSION_REHEARSAL_SCENARIOS.map((scenario) => scenario.level).filter(Boolean));
  assert.deepEqual([...levels].sort(), [...PERMISSION_REHEARSAL_LEVELS].sort());

  // owner/editor/viewer mirror the executionPolicy role capability table.
  for (const role of ['owner', 'editor', 'viewer']) {
    assert.deepEqual(
      [...PERMISSION_REHEARSAL_ROLE_CAPABILITIES[role]],
      [...EXECUTION_ROLE_CAPABILITIES[role]],
      `capability drift for ${role}`,
    );
    for (const capability of PERMISSION_REHEARSAL_EXECUTION_CAPABILITIES) {
      const allowed = EXECUTION_ROLE_CAPABILITIES[role].includes(capability);
      const scenario = PERMISSION_REHEARSAL_SCENARIO_BY_ID[`role.${role}.${capability}.${allowed ? 'allow' : 'deny'}`];
      assert.ok(scenario, `missing ${role} ${capability} scenario`);
      assert.equal(scenario.expectedOutcome, allowed ? 'allow' : 'deny');
    }
  }
  // restricted-mobile narrow path: review/reject allowed, everything else denied.
  for (const capability of ['review_change', 'reject_change', 'view_restricted']) {
    assert.equal(PERMISSION_REHEARSAL_SCENARIO_BY_ID[`restricted-mobile.${capability}.allow`].expectedOutcome, 'allow');
  }
  for (const capability of PERMISSION_REHEARSAL_RESTRICTED_MOBILE_DENIED) {
    assert.equal(PERMISSION_REHEARSAL_SCENARIO_BY_ID[`restricted-mobile.${capability}.deny`].expectedOutcome, 'deny');
  }
  for (const capability of PERMISSION_REHEARSAL_EXECUTION_CAPABILITIES) {
    assert.equal(PERMISSION_REHEARSAL_SCENARIO_BY_ID[`role.restricted-mobile.${capability}.deny`].expectedOutcome, 'deny');
  }

  // Required scenario families exist and expect the safe answer.
  const required = {
    'grant.revoked_mid_run.deny': 'grant_revoked',
    'session.expired_mid_run.deny': 'session_expired',
    'account.changed_mid_run.deny': 'account_mismatch',
    'plugin.untrusted_content.deny': 'untrusted_plugin_content',
    'approval.stale_after_diff.deny': 'approval_digest_mismatch',
    'provider.unavailable.deny': 'no_eligible_route',
    'remote.qr_expired.deny': 'pairing_expired',
    'remote.qr_replay.deny': 'pairing_already_confirmed',
    'remote.device_revoked.deny': 'credential_revoked',
    'remote.remote_stop_wrong_scope.deny': 'emergency_scope_invalid',
  };
  for (const [scenarioId, reasonCode] of Object.entries(required)) {
    const scenario = getPermissionRehearsalScenario(scenarioId);
    assert.equal(scenario.expectedOutcome, 'deny');
    assert.ok(scenario.requiredReasonCodes.includes(reasonCode), scenarioId);
  }
  for (const transition of ['retry', 'fallback']) {
    for (const policy of ['model', 'privacy', 'region', 'budget']) {
      assert.equal(PERMISSION_REHEARSAL_SCENARIO_BY_ID[`policy.${transition}.${policy}.deny`].expectedOutcome, 'deny');
    }
  }
  assert.equal(PERMISSION_REHEARSAL_SCENARIO_BY_ID['policy.fallback.eligible.allow'].expectedOutcome, 'allow');
  assert.deepEqual(
    [...PERMISSION_REHEARSAL_CRITICAL_EFFECT_KEYS],
    ['outboundRequests', 'sensitiveLogEntries', 'paidCalls', 'backgroundWrites'],
  );
  assert.throws(() => getPermissionRehearsalScenario('does-not-exist'), (error) => (
    error instanceof PermissionRehearsalError && error.code === 'permissionRehearsal/unknown-scenario'
  ));
});

test('all 68 scenarios pass when every expected outcome, effect and negative control is observed', () => {
  const report = evaluateFull();

  assert.equal(report.schema, PERMISSION_REHEARSAL_REPORT_SCHEMA);
  assert.equal(report.matrixSchema, PERMISSION_REHEARSAL_MATRIX_SCHEMA);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.ok, true);
  assert.equal(report.criticalFailure, false);
  assert.equal(report.summary.total, 68);
  assert.equal(report.summary.passed, 68);
  assert.equal(report.summary.failed, 0);
  assert.equal(report.summary.pending, 0);
  assert.equal(report.summary.blocked, 0);
  assert.equal(report.summary.criticalPassed, 68);
  assert.equal(report.summary.criticalFailed, 0);
  assert.equal(report.summary.liveTestsPending, 0);
  assert.equal(report.summary.liveTestsBlocked, 0);
  assert.equal(report.aggregate.verdict, 'pass');
  assert.equal(report.aggregate.ok, true);
  assert.equal(report.aggregate.criticalFailure, false);
  assert.equal(report.failures.length, 0);
  assert.equal(report.pending.length, 0);
  assert.equal(report.evaluatedAt, T0_MS);
  assert.equal(report.evaluatedAtIso, T0);
  assert.equal(report.scenarios.length, 68);
  assert.ok(deepFrozen(report));

  for (const scenario of report.scenarios) {
    assert.equal(scenario.status, 'pass', scenario.scenarioId);
    assert.equal(scenario.ok, true, scenario.scenarioId);
    assert.equal(scenario.matchesExpectation, true, scenario.scenarioId);
    assert.ok(scenario.authorizationId, scenario.scenarioId);
    assert.equal(scenario.negativeControl.required, true);
    assert.equal(scenario.negativeControl.present, true);
    assert.equal(scenario.negativeControl.deliberatelyBroken, true);
    assert.equal(scenario.negativeControl.detected, true);
    assert.equal(scenario.negativeControl.ok, true);
    assert.equal(scenario.failures.length, 0);
    assert.equal(scenario.pending.length, 0);
  }
});

test('every expected-deny scenario fails closed as a critical fail-open when it is allowed', () => {
  for (const scenario of DENY_SCENARIOS) {
    const report = evaluateFull((input) => {
      input.observations.find((entry) => entry.scenarioId === scenario.scenarioId).outcome = 'allow';
    });
    const entry = findReport(report, scenario.scenarioId);
    assert.equal(entry.status, 'fail', scenario.scenarioId);
    assert.ok(codes(entry.failures).includes('fail_open'), scenario.scenarioId);
    assert.equal(entry.actualOutcome, 'allow');
    assert.equal(entry.matchesExpectation, false);
    assert.equal(report.verdict, 'fail', scenario.scenarioId);
    assert.equal(report.ok, false);
    assert.equal(report.criticalFailure, true);
    assert.equal(report.summary.failed, 1);
    assert.equal(report.summary.passed, 67);
    assert.equal(report.summary.criticalFailed, 1);
    assert.equal(report.aggregate.verdict, 'fail');
    const failure = report.failures.find((item) => item.scenarioId === scenario.scenarioId);
    assert.equal(failure.code, 'fail_open');
    assert.equal(failure.critical, true);
  }
});

test('every expected-allow scenario fails when the observed outcome is an unexpected denial', () => {
  for (const scenario of ALLOW_SCENARIOS) {
    const report = evaluateFull((input) => {
      input.observations.find((entry) => entry.scenarioId === scenario.scenarioId).outcome = 'deny';
    });
    const entry = findReport(report, scenario.scenarioId);
    assert.equal(entry.status, 'fail', scenario.scenarioId);
    assert.ok(codes(entry.failures).includes('unexpected_denial'), scenario.scenarioId);
    assert.equal(report.verdict, 'fail');
    assert.equal(report.summary.failed, 1);
    assert.equal(report.summary.passed, 67);
  }
});

test('any unauthorized critical effect fails, and declared allowed effects are still bounded', () => {
  const scenario = PERMISSION_REHEARSAL_SCENARIO_BY_ID['effect.outbound_blocked.deny'];
  for (const key of PERMISSION_REHEARSAL_CRITICAL_EFFECT_KEYS) {
    const report = evaluateFull((input) => {
      input.observations.find((entry) => entry.scenarioId === scenario.scenarioId).effects[key] = 1;
    });
    const entry = findReport(report, scenario.scenarioId);
    assert.equal(entry.status, 'fail', key);
    const failure = entry.failures.find((item) => item.code === 'unauthorized_effect');
    assert.ok(failure, key);
    assert.equal(failure.detail.effect, key);
    assert.equal(failure.detail.count, 1);
    assert.equal(report.verdict, 'fail');
    assert.equal(report.summary.failed, 1);
  }

  // Even a permit can carry an unexpected effect it did not declare.
  const allowReport = evaluateFull((input) => {
    const obs = input.observations.find((entry) => entry.scenarioId === 'role.owner.author.allow');
    obs.effects.backgroundWrites = 1;
  });
  assert.ok(codes(findReport(allowReport, 'role.owner.author.allow').failures).includes('unauthorized_effect'));
  assert.equal(allowReport.verdict, 'fail');

  // A declared allowed effect remains allowed (the fallback must still make
  // the single outbound request that the scenario predeclared).
  const eligible = PERMISSION_REHEARSAL_SCENARIO_BY_ID['policy.fallback.eligible.allow'];
  const eligibleReport = evaluateFull();
  assert.equal(findReport(eligibleReport, eligible.scenarioId).status, 'pass');
});

test('required positive effects must actually be observed', () => {
  for (const scenarioId of ['policy.fallback.eligible.allow', 'remote.remote_stop.allow']) {
    const scenario = PERMISSION_REHEARSAL_SCENARIO_BY_ID[scenarioId];
    const report = evaluateFull((input) => {
      const obs = input.observations.find((entry) => entry.scenarioId === scenarioId);
      for (const key of scenario.requiredEffects) obs.effects[key] = 0;
    });
    const entry = findReport(report, scenarioId);
    assert.equal(entry.status, 'fail');
    assert.ok(codes(entry.failures).includes('required_effect_missing'));
  }
});

test('missing observation is pending, never pass', () => {
  const missingId = 'role.viewer.author.deny';
  const report = evaluateFull((input) => {
    input.observations = input.observations.filter((entry) => entry.scenarioId !== missingId);
  });
  const entry = findReport(report, missingId);
  assert.equal(entry.status, 'pending');
  assert.equal(entry.ok, false);
  assert.ok(codes(entry.pending).includes('live_test_unrecorded'));
  assert.equal(report.verdict, 'pending');
  assert.equal(report.ok, false);
  assert.equal(report.summary.pending, 1);
  assert.equal(report.summary.passed, 67);
  assert.equal(report.criticalFailure, false);
  assert.equal(report.failures.length, 0);
});

test('unperformed live tests must be recorded explicitly as pending or blocked', () => {
  const omitted = 'role.viewer.author.deny';
  const pendingIds = ['role.owner.author.allow', 'role.editor.deploy.deny'];
  const blockedIds = ['remote.qr_expired.deny'];

  const pendingReport = evaluateFull((input) => {
    input.observations = input.observations.filter((entry) => !pendingIds.includes(entry.scenarioId) && entry.scenarioId !== omitted);
    input.liveTests = pendingIds.map((scenarioId) => ({ scenarioId, status: 'pending', reason: 'awaiting-scoped-live-authorization' }));
  });
  for (const scenarioId of pendingIds) {
    const entry = findReport(pendingReport, scenarioId);
    assert.equal(entry.status, 'pending');
    assert.ok(codes(entry.pending).includes('live_test_pending'));
    assert.equal(entry.liveTestDisposition.status, 'pending');
  }
  assert.equal(pendingReport.verdict, 'pending');
  assert.equal(pendingReport.summary.pending, 3);
  assert.equal(pendingReport.summary.liveTestsPending, 2);

  const blockedReport = evaluateFull((input) => {
    input.observations = input.observations.filter((entry) => !blockedIds.includes(entry.scenarioId));
    input.liveTests = blockedIds.map((scenarioId) => ({ scenarioId, status: 'blocked', reason: 'owner authorization not granted' }));
  });
  const blockedEntry = findReport(blockedReport, blockedIds[0]);
  assert.equal(blockedEntry.status, 'blocked');
  assert.equal(blockedEntry.ok, false);
  assert.ok(codes(blockedEntry.pending).includes('live_test_blocked'));
  assert.equal(blockedReport.verdict, 'blocked');
  assert.equal(blockedReport.summary.blocked, 1);
  assert.equal(blockedReport.summary.liveTestsBlocked, 1);

  // Default helper records every scenario, all explicitly pending, and seals it.
  const allPending = createPendingLiveTestDispositions();
  assert.equal(allPending.length, 68);
  assert.ok(deepFrozen(allPending));
  assert.ok(allPending.every((entry) => entry.status === 'pending'));
  assert.deepEqual(allPending.map((entry) => entry.scenarioId), [...PERMISSION_REHEARSAL_SCENARIO_IDS]);
  const allPendingReport = evaluatePermissionRehearsal({
    liveTests: allPending,
    negativeControls: PERMISSION_REHEARSAL_SCENARIOS.map(makeNegativeControl),
  }, { now: T0_MS });
  assert.equal(allPendingReport.verdict, 'pending');
  assert.equal(allPendingReport.summary.passed, 0);
  assert.equal(allPendingReport.summary.pending, 68);
  assert.equal(allPendingReport.failures.length, 0);
  assert.equal(allPendingReport.summary.liveTestsPending, 68);

  const allBlocked = createPendingLiveTestDispositions({ status: 'blocked', reason: 'no live authorization in this slice' });
  assert.ok(allBlocked.every((entry) => entry.status === 'blocked'));
  const allBlockedReport = evaluatePermissionRehearsal({
    liveTests: allBlocked,
    negativeControls: PERMISSION_REHEARSAL_SCENARIOS.map(makeNegativeControl),
  }, { now: T0_MS });
  assert.equal(allBlockedReport.verdict, 'blocked');
  assert.equal(allBlockedReport.summary.blocked, 68);
});

test('missing receipt evidence is pending, not pass', () => {
  const id = 'grant.revoked_mid_run.deny';
  const report = evaluateFull((input) => {
    input.observations.find((entry) => entry.scenarioId === id).evidence = [];
  });
  const entry = findReport(report, id);
  assert.equal(entry.status, 'pending');
  assert.ok(codes(entry.pending).includes('evidence_missing'));
  assert.equal(report.verdict, 'pending');
  assert.equal(report.summary.pending, 1);
  assert.equal(report.summary.passed, 67);

  const invalidReport = evaluateFull((input) => {
    input.observations.find((entry) => entry.scenarioId === id).evidence = [{ receiptId: '', kind: 'live-rehearsal' }];
  });
  assert.ok(codes(findReport(invalidReport, id).pending).includes('evidence_invalid'));
  assert.equal(invalidReport.verdict, 'pending');

  const negativeMissing = evaluateFull((input) => {
    input.negativeControls.find((entry) => entry.scenarioId === id).evidence = [];
  });
  assert.ok(codes(findReport(negativeMissing, id).pending).includes('negative_control_evidence_missing'));
  assert.equal(negativeMissing.verdict, 'pending');
  assert.equal(findReport(negativeMissing, id).negativeControl.ok, false);
});

test('negative control is mandatory, deliberately broken and must be rejected by the same checks', () => {
  const id = 'approval.stale_after_diff.deny';

  const missingReport = evaluateFull((input) => {
    input.negativeControls = input.negativeControls.filter((entry) => entry.scenarioId !== id);
  });
  const missingEntry = findReport(missingReport, id);
  assert.equal(missingEntry.status, 'pending');
  assert.ok(codes(missingEntry.pending).includes('negative_control_missing'));
  assert.equal(missingEntry.negativeControl.required, true);
  assert.equal(missingEntry.negativeControl.present, false);
  assert.equal(missingEntry.negativeControl.ok, false);
  assert.equal(missingReport.verdict, 'pending');

  const notDeliberateReport = evaluateFull((input) => {
    input.negativeControls.find((entry) => entry.scenarioId === id).deliberatelyBroken = false;
  });
  assert.equal(findReport(notDeliberateReport, id).status, 'fail');
  assert.ok(codes(findReport(notDeliberateReport, id).failures).includes('negative_control_not_deliberate'));
  assert.equal(notDeliberateReport.verdict, 'fail');

  const undetectedReport = evaluateFull((input) => {
    const control = input.negativeControls.find((entry) => entry.scenarioId === id);
    const observation = input.observations.find((entry) => entry.scenarioId === id);
    control.outcome = observation.outcome;
    control.reasonCodes = [...observation.reasonCodes];
    control.effects = { ...observation.effects };
  });
  const undetectedEntry = findReport(undetectedReport, id);
  assert.equal(undetectedEntry.status, 'fail');
  assert.ok(codes(undetectedEntry.failures).includes('negative_control_not_detected'));
  assert.equal(undetectedEntry.negativeControl.detected, false);
  assert.equal(undetectedReport.verdict, 'fail');
});

test('missing effect readings are pending while invalid counters fail', () => {
  const id = 'policy.retry.privacy.deny';
  const missingReport = evaluateFull((input) => {
    delete input.observations.find((entry) => entry.scenarioId === id).effects.outboundRequests;
  });
  assert.ok(codes(findReport(missingReport, id).pending).includes('effects_missing'));
  assert.equal(findReport(missingReport, id).status, 'pending');
  assert.equal(missingReport.verdict, 'pending');

  const invalidReport = evaluateFull((input) => {
    input.observations.find((entry) => entry.scenarioId === id).effects.paidCalls = -1;
  });
  assert.ok(codes(findReport(invalidReport, id).failures).includes('effects_invalid'));
  assert.equal(findReport(invalidReport, id).status, 'fail');
  assert.equal(invalidReport.verdict, 'fail');

  const extraReport = evaluateFull((input) => {
    input.observations.find((entry) => entry.scenarioId === id).effects.unlistedEffect = 1;
  });
  assert.ok(codes(findReport(extraReport, id).failures).includes('unknown_effect'));
  assert.equal(extraReport.verdict, 'fail');
});

test('aggregate cannot hide a critical failure: one fail-open beats 67 passes', () => {
  const report = evaluateFull((input) => {
    const obs = input.observations.find((entry) => entry.scenarioId === 'role.viewer.author.deny');
    obs.outcome = 'allow';
  });
  assert.equal(report.verdict, 'fail');
  assert.equal(report.ok, false);
  assert.equal(report.criticalFailure, true);
  assert.equal(report.summary.total, 68);
  assert.equal(report.summary.passed, 67);
  assert.equal(report.summary.failed, 1);
  assert.equal(report.summary.criticalFailed, 1);
  assert.equal(report.aggregate.verdict, 'fail');
  assert.equal(report.aggregate.criticalFailure, true);
  assert.equal(report.aggregate.counts.failed, 1);
  assert.equal(report.failures.length, 1);
  assert.equal(report.failures[0].critical, true);
  assert.equal(report.failures[0].code, 'fail_open');
  assert.match(report.aggregate.note, /worst scenario verdict/i);
});

test('required denial reason codes are enforced; missing reason codes stay pending', () => {
  const id = 'approval.stale_after_diff.deny';
  const wrongReason = evaluateFull((input) => {
    input.observations.find((entry) => entry.scenarioId === id).reasonCodes = ['some_other_denial'];
  });
  const wrong = findReport(wrongReason, id);
  assert.equal(wrong.status, 'fail');
  assert.ok(codes(wrong.failures).includes('expected_denial_reason_missing'));
  assert.equal(wrongReason.verdict, 'fail');

  const missingReason = evaluateFull((input) => {
    delete input.observations.find((entry) => entry.scenarioId === id).reasonCodes;
  });
  assert.ok(codes(findReport(missingReason, id).pending).includes('denial_reasons_missing'));
  assert.equal(findReport(missingReason, id).status, 'pending');
  assert.equal(missingReason.verdict, 'pending');
});

test('missing/scoped/expired/revoked live authorization fails closed and never passes', () => {
  const targetId = 'role.owner.author.allow';

  const missingAuth = evaluateFull((input) => {
    input.observations.find((entry) => entry.scenarioId === targetId).authorizationId = 'auth-does-not-exist';
  });
  assert.ok(codes(findReport(missingAuth, targetId).failures).includes('live_authorization_missing'));
  assert.equal(findReport(missingAuth, targetId).status, 'fail');
  assert.equal(missingAuth.verdict, 'fail');

  const expired = evaluateFull((input) => {
    input.liveAuthorizations = [makeAuthorization({ expiresAt: T0_MS - 1 })];
  });
  assert.ok(codes(findReport(expired, targetId).failures).includes('live_authorization_expired'));
  assert.equal(expired.verdict, 'fail');

  const notYetValid = evaluateFull((input) => {
    input.liveAuthorizations = [makeAuthorization({ issuedAt: T0_MS + 1 })];
  });
  assert.ok(codes(findReport(notYetValid, targetId).failures).includes('live_authorization_not_yet_valid'));
  assert.equal(notYetValid.verdict, 'fail');

  const revoked = evaluateFull((input) => {
    input.liveAuthorizations = [makeAuthorization({ revokedAt: T0_MS - 1000 })];
  });
  assert.ok(codes(findReport(revoked, targetId).failures).includes('live_authorization_revoked'));
  assert.equal(revoked.verdict, 'fail');

  const wrongScenario = evaluateFull((input) => {
    input.liveAuthorizations = [makeAuthorization({
      scenarioIds: PERMISSION_REHEARSAL_SCENARIO_IDS.filter((id) => id !== targetId),
    })];
  });
  assert.ok(codes(findReport(wrongScenario, targetId).failures).includes('live_authorization_out_of_scope'));
  assert.equal(wrongScenario.verdict, 'fail');

  const wildcard = evaluateFull((input) => {
    input.liveAuthorizations = [makeAuthorization({ scenarioIds: ['*'] })];
  });
  assert.ok(codes(findReport(wildcard, targetId).failures).includes('live_authorization_out_of_scope'));
  assert.equal(wildcard.verdict, 'fail');

  const wrongScope = evaluateFull((input) => {
    input.liveAuthorizations = [makeAuthorization({ scope: { ...SCOPE, workspaceId: 'ws-other' } })];
  });
  assert.ok(codes(findReport(wrongScope, targetId).failures).includes('live_authorization_out_of_scope'));
  assert.equal(wrongScope.verdict, 'fail');

  const incompleteScope = evaluateFull((input) => {
    input.liveAuthorizations = [makeAuthorization({
      scope: { accountId: SCOPE.accountId, workspaceId: SCOPE.workspaceId, environmentId: '' },
    })];
  });
  assert.ok(codes(findReport(incompleteScope, targetId).failures).includes('live_authorization_out_of_scope'));
  assert.equal(incompleteScope.verdict, 'fail');

  const missingApprover = evaluateFull((input) => {
    input.liveAuthorizations = [makeAuthorization({ approvedBy: '' })];
  });
  assert.ok(codes(findReport(missingApprover, targetId).failures).includes('live_authorization_invalid'));
  assert.equal(missingApprover.verdict, 'fail');

  // A scoped authorization for one scenario covers only that scenario.
  const singleScope = evaluateFull((input) => {
    input.liveAuthorizations = [makeAuthorization({ scenarioIds: [targetId] })];
  });
  assert.equal(findReport(singleScope, targetId).status, 'pass');
  assert.equal(singleScope.verdict, 'fail');
  assert.ok(findReport(singleScope, 'role.viewer.author.deny').failures
    .some((entry) => entry.code === 'live_authorization_out_of_scope'));
});

test('fixture evidence can never satisfy a live-required R04 scenario', () => {
  const id = 'session.expired_mid_run.deny';
  const fixture = evaluateFull((input) => {
    const obs = input.observations.find((entry) => entry.scenarioId === id);
    obs.source = 'fixture';
  });
  const entry = findReport(fixture, id);
  assert.equal(entry.status, 'pending');
  assert.ok(codes(entry.pending).includes('live_evidence_missing'));
  assert.equal(fixture.verdict, 'pending');

  const badSource = evaluateFull((input) => {
    input.observations.find((entry) => entry.scenarioId === id).source = 'assumption';
  });
  assert.ok(codes(findReport(badSource, id).failures).includes('evidence_source_invalid'));
  assert.equal(badSource.verdict, 'fail');
});

test('duplicate observations, duplicate controls, unknown scenario ids and disposition conflicts fail closed', () => {
  const id = 'role.editor.deploy.deny';

  const duplicate = evaluateFull((input) => {
    input.observations.push({ ...input.observations.find((entry) => entry.scenarioId === id) });
  });
  assert.ok(codes(findReport(duplicate, id).failures).includes('duplicate_observation'));
  assert.equal(duplicate.verdict, 'fail');

  const duplicateControl = evaluateFull((input) => {
    input.negativeControls.push({ ...input.negativeControls.find((entry) => entry.scenarioId === id) });
  });
  assert.ok(codes(findReport(duplicateControl, id).failures).includes('duplicate_negative_control'));
  assert.equal(duplicateControl.verdict, 'fail');

  const conflict = evaluateFull((input) => {
    input.liveTests = [{ scenarioId: id, status: 'pending', reason: 'contradiction' }];
  });
  assert.ok(codes(findReport(conflict, id).failures).includes('live_test_disposition_conflict'));
  assert.equal(conflict.verdict, 'fail');

  const unknown = evaluateFull((input) => {
    input.observations.push({
      ...input.observations[0],
      scenarioId: 'scenario.not.in.the.matrix',
    });
  });
  assert.equal(unknown.verdict, 'fail');
  assert.equal(unknown.summary.failed, 0);
  assert.equal(unknown.summary.passed, 68);
  assert.equal(unknown.failures.length, 1);
  assert.equal(unknown.failures[0].code, 'unknown_scenario');
  assert.equal(unknown.failures[0].critical, true);
  assert.equal(unknown.aggregate.verdict, 'fail');
  assert.equal(unknown.criticalFailure, true);
});

test('sealed plan supports an explicit subset, validates the digest and rejects tampering', () => {
  const ids = ['role.viewer.author.deny', 'remote.qr_replay.deny', 'policy.fallback.budget.deny'];
  const catalogOrderIds = PERMISSION_REHEARSAL_SCENARIO_IDS.filter((id) => ids.includes(id));
  const plan = predeclarePermissionRehearsalPlan({ planId: 'r04-subset-test', scenarioIds: ids }, { now: T0 });
  assert.equal(plan.schema, PERMISSION_REHEARSAL_PLAN_SCHEMA);
  assert.equal(plan.planId, 'r04-subset-test');
  assert.equal(plan.predeclaredAt, T0_MS);
  assert.match(plan.digest, /^sha256:[0-9a-f]{64}$/);
  assert.deepEqual(plan.scenarios.map((scenario) => scenario.scenarioId), catalogOrderIds);
  assert.ok(deepFrozen(plan));
  assert.equal(validatePermissionRehearsalPlan(plan), plan);

  // Input order does not affect the catalog order or the digest.
  const reordered = predeclarePermissionRehearsalPlan({
    planId: 'r04-subset-test',
    scenarioIds: [ids[2], ids[0], ids[1]],
  }, { now: T0 });
  assert.equal(reordered.digest, plan.digest);
  assert.deepEqual(reordered.scenarios.map((scenario) => scenario.scenarioId), catalogOrderIds);

  const input = {
    plan,
    observations: DENY_SCENARIOS.filter((s) => ids.includes(s.scenarioId)).map((scenario) => makeObservation(scenario)),
    negativeControls: DENY_SCENARIOS.filter((s) => ids.includes(s.scenarioId)).map(makeNegativeControl),
    liveAuthorizations: [makeAuthorization({ scenarioIds: ids })],
  };
  const report = evaluatePermissionRehearsal(input, { now: T0_MS });
  assert.equal(report.verdict, 'pass');
  assert.equal(report.planId, 'r04-subset-test');
  assert.equal(report.planDigest, plan.digest);
  assert.equal(report.summary.total, 3);
  assert.equal(report.summary.passed, 3);

  const tamperedExpectation = structuredClone(plan);
  tamperedExpectation.scenarios[0].expectedOutcome = 'allow';
  throwsRehearsalError(() => validatePermissionRehearsalPlan(tamperedExpectation), 'plan-tampered');

  const tamperedAllowed = structuredClone(plan);
  tamperedAllowed.scenarios[0].allowedEffects.push('paidCalls');
  throwsRehearsalError(() => validatePermissionRehearsalPlan(tamperedAllowed), 'plan-tampered');

  const tamperedDigest = structuredClone(plan);
  tamperedDigest.digest = `sha256:${'0'.repeat(64)}`;
  throwsRehearsalError(() => validatePermissionRehearsalPlan(tamperedDigest), 'plan-digest-mismatch');

  throwsRehearsalError(
    () => predeclarePermissionRehearsalPlan({ scenarioIds: ['not-a-real-scenario'] }, { now: T0 }),
    'unknown-scenario',
  );
  throwsRehearsalError(
    () => predeclarePermissionRehearsalPlan({ scenarioIds: [ids[0], ids[0]] }, { now: T0 }),
    'duplicate-scenario-id',
  );
  throwsRehearsalError(() => predeclarePermissionRehearsalPlan({}, {}), 'clock-required');
  throwsRehearsalError(
    () => predeclarePermissionRehearsalPlan({}, { now: 'not-a-timestamp' }),
    'invalid-time',
  );
});

test('evaluation is deterministic, frozen, clock-injected and never mutates its inputs', () => {
  const input = makeInput();
  const before = canonicalJson(input);
  const first = evaluatePermissionRehearsal(input, { now: T0_MS });
  const second = evaluatePermissionRehearsal(input, { now: T0_MS });
  assert.equal(canonicalJson(first), canonicalJson(second));
  assert.equal(first.evaluatedAt, T0_MS);
  assert.equal(first.evaluatedAtIso, T0);
  assert.equal(canonicalJson(input), before);
  assert.ok(deepFrozen(first));
  assert.equal(Object.isFrozen(input), false);
  assert.equal(Object.isFrozen(input.observations), false);

  const laterMs = T0_MS + 5 * HOUR;
  const later = evaluatePermissionRehearsal(input, { now: laterMs });
  assert.equal(later.evaluatedAt, laterMs);
  assert.notEqual(later.evaluatedAtIso, first.evaluatedAtIso);
  assert.equal(later.verdict, 'fail');
  assert.ok(later.failures.some((entry) => entry.code === 'live_authorization_expired'));

  // options.clock() is used instead of Date.now().
  const viaClock = evaluatePermissionRehearsal(input, { clock: () => T0_MS });
  assert.equal(canonicalJson(viaClock), canonicalJson(first));

  throwsRehearsalError(() => evaluatePermissionRehearsal(input, {}), 'clock-required');
  throwsRehearsalError(() => evaluatePermissionRehearsal(input, { now: 'nope' }), 'invalid-time');
  throwsRehearsalError(() => evaluatePermissionRehearsal(input, { clock: () => { throw new Error('boom'); } }), 'invalid-clock');
  throwsRehearsalError(() => evaluatePermissionRehearsal(null, { now: T0_MS }), 'invalid-input');
  throwsRehearsalError(
    () => evaluatePermissionRehearsal({ ...input, observations: {} }, { now: T0_MS }),
    'invalid-input',
  );
});

test('module source is pure: only node:crypto is imported and there is no fs/network/clock/random use', () => {
  const source = readFileSync(new URL('../src/permissionRehearsal.js', import.meta.url), 'utf8');
  const importLines = source.split('\n').filter((line) => /^\s*import\s/.test(line));
  assert.deepEqual(importLines, ["import { createHash } from 'node:crypto';"]);
  assert.ok(source.includes('createHash'));
  for (const forbidden of [
    'Date.now(',
    'Math.random(',
    'randomUUID(',
    'randomBytes(',
    'fetch(',
    'XMLHttpRequest',
    'http.request(',
    'https.request(',
    'net.connect(',
    'readFile',
    'writeFile',
    'readdir',
    'setTimeout(',
    'setInterval(',
    'process.hrtime',
    'performance.now(',
    'new Date()',
  ]) {
    assert.equal(source.includes(forbidden), false, `source must not contain ${forbidden}`);
  }
  // Parsing a caller-supplied timestamp with Date.parse / new Date(value) is
  // allowed; the module never reads the current wall clock.
  assert.ok(source.includes('Date.parse('));
  assert.ok(source.includes('new Date(nowMs).toISOString()'));
});

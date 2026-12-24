// V10 QA-01 / SW-357-F2 — fourth pure core wiring: permissionRehearsal.
//
// GET /api/v1/v7/qualification/evidence now also reads ONE persisted bundle at
// workforce_settings key `v7.qualification.permissionRehearsal.v1` (schema
// shall.v7QualificationPermissionRehearsalInput.v1) and evaluates it through
// the pure permissionRehearsal core with the injected runtime clock.
//
// This suite covers the persisted input contract, the sanitized response,
// corrupt input handling, the four-core overall pass gate and the real app
// route's owner-only read-only contract:
//   - absent row -> wired:false, status not_run, report:null, fixed reason;
//   - valid sealed bundle -> wired:true with pass/fail/pending/blocked mapped;
//   - optional plan: absent plan evaluates the full sealed catalog;
//   - corrupt/malformed/duplicate/digest/plan tamper is blocked, report:null,
//     fixed safe corruptionReason, never repaired;
//   - sanitized summary only (no titles/evidence/authorization records/prose);
//   - all reads are deterministic SELECT-only reads and leave the row intact;
//   - real createApp route: signed-out 401, non-owner 403, owner 200,
//     non-GET 405, request fields never select an input or status.
//
// Every fixture is synthetic; no real accounts/devices/network/Keychain were
// used. The only socket is the same gated loopback test identity provider the
// existing W564 owner-route test uses.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  V7_QUALIFICATION_EVIDENCE_ROUTE_PATH,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_KEYS,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_VERSION,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_REQUIRED_INPUT_KEYS,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY,
  aggregateQualificationStatus,
  createV7QualificationEvidenceReader,
  digestV7QualificationPermissionRehearsalInput,
  digestV7QualificationPermissionRehearsalReport,
} from '../src/v7QualificationWiring.js';
import {
  PERMISSION_REHEARSAL_EFFECT_KEYS,
  PERMISSION_REHEARSAL_REPORT_SCHEMA,
  PERMISSION_REHEARSAL_SCENARIOS,
  PERMISSION_REHEARSAL_SCENARIO_IDS,
  PERMISSION_REHEARSAL_VERSION,
  canonicalJson,
  createPendingLiveTestDispositions,
  evaluatePermissionRehearsal,
  predeclarePermissionRehearsalPlan,
} from '../../../packages/shall-product/src/permissionRehearsal.js';

const NOW = Date.parse('2026-12-23T10:00:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const HOUR = 60 * 60 * 1000;
const KEY = V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY;
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const PERMISSION_MODULE_SOURCE = readFileSync(
  join(THIS_DIR, '../../../packages/shall-product/src/permissionRehearsal.js'), 'utf8',
);

const SENTINELS = Object.freeze({
  planId: 'W649_PLAN_ID_SENTINEL_MUST_NOT_ECHO',
  authorizationId: 'W649_AUTHORIZATION_ID_SENTINEL_MUST_NOT_ECHO',
  approver: 'W649_APPROVER_SENTINEL_MUST_NOT_ECHO',
  accountId: 'W649_ACCOUNT_ID_SENTINEL_MUST_NOT_ECHO',
  workspaceId: 'W649_WORKSPACE_ID_SENTINEL_MUST_NOT_ECHO',
  environmentId: 'W649_ENVIRONMENT_ID_SENTINEL_MUST_NOT_ECHO',
  deviceId: 'W649_DEVICE_ID_SENTINEL_MUST_NOT_ECHO',
  receiptId: 'W649_RECEIPT_ID_SENTINEL_MUST_NOT_ECHO',
  liveReason: 'W649_LIVE_REASON_SENTINEL_MUST_NOT_ECHO',
});
const SENTINEL_VALUES = Object.freeze(Object.values(SENTINELS));

const SCOPE = Object.freeze({
  accountId: SENTINELS.accountId,
  workspaceId: SENTINELS.workspaceId,
  environmentId: SENTINELS.environmentId,
  deviceId: SENTINELS.deviceId,
});

function zeroEffects() {
  return Object.fromEntries(PERMISSION_REHEARSAL_EFFECT_KEYS.map((key) => [key, 0]));
}

function makeAuthorization(overrides = {}) {
  return {
    authorizationId: SENTINELS.authorizationId,
    approvedBy: SENTINELS.approver,
    issuedAt: NOW - HOUR,
    expiresAt: NOW + HOUR,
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
    authorizationId: SENTINELS.authorizationId,
    scope: { ...SCOPE },
    evidence: [{ receiptId: `${SENTINELS.receiptId}/${scenario.scenarioId}/main`, kind: 'live-rehearsal' }],
    ...overrides,
  };
}

function makeNegativeControl(scenario) {
  const effects = zeroEffects();
  const broken = scenario.expectedOutcome === 'deny'
    ? { outcome: 'allow' }
    : { effects: { ...effects, sensitiveLogEntries: 1 } };
  return {
    scenarioId: scenario.scenarioId,
    deliberatelyBroken: true,
    outcome: scenario.expectedOutcome,
    reasonCodes: scenario.expectedOutcome === 'deny' ? [...scenario.requiredReasonCodes] : [],
    effects,
    evidence: [{ receiptId: `${SENTINELS.receiptId}/${scenario.scenarioId}/negative`, kind: 'negative-control' }],
    ...broken,
  };
}

function makePlan(scenarioIds = [...PERMISSION_REHEARSAL_SCENARIO_IDS]) {
  return predeclarePermissionRehearsalPlan({ planId: SENTINELS.planId, scenarioIds }, { now: NOW - HOUR });
}

function makeBundle(overrides = {}, { plan = makePlan() } = {}) {
  const scenarios = plan ? plan.scenarios : PERMISSION_REHEARSAL_SCENARIOS;
  const bundle = {
    schema: V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA,
    version: V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_VERSION,
    plan,
    observations: scenarios.map((scenario) => makeObservation(scenario)),
    negativeControls: scenarios.map(makeNegativeControl),
    liveTests: [],
    liveAuthorizations: [makeAuthorization()],
    ...overrides,
  };
  delete bundle.digest;
  bundle.digest = digestV7QualificationPermissionRehearsalInput(bundle);
  return bundle;
}

function reseal(bundle) {
  const copy = JSON.parse(JSON.stringify(bundle));
  delete copy.digest;
  copy.digest = digestV7QualificationPermissionRehearsalInput(copy);
  return copy;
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

function failBundle() {
  const target = PERMISSION_REHEARSAL_SCENARIOS.find((scenario) => scenario.expectedOutcome === 'deny');
  assert.ok(target, 'a deny scenario exists');
  return makeBundle({
    observations: PERMISSION_REHEARSAL_SCENARIOS.map((scenario) => (
      scenario.scenarioId === target.scenarioId
        ? makeObservation(scenario, { outcome: 'allow' })
        : makeObservation(scenario)
    )),
  });
}

function pendingBundle() {
  return makeBundle({
    observations: [],
    negativeControls: PERMISSION_REHEARSAL_SCENARIOS.map(makeNegativeControl),
    liveTests: createPendingLiveTestDispositions({ reason: SENTINELS.liveReason }),
    liveAuthorizations: [],
  });
}

function blockedBundle() {
  return makeBundle({
    observations: [],
    negativeControls: PERMISSION_REHEARSAL_SCENARIOS.map(makeNegativeControl),
    liveTests: createPendingLiveTestDispositions({ status: 'blocked', reason: SENTINELS.liveReason }),
    liveAuthorizations: [],
  });
}

function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return db;
}

function seedRow(db, valueJson) {
  db.prepare(
    'INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
  ).run(KEY, valueJson, NOW_ISO);
}

function snapshot(db) {
  return db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

function readAt(db, now = NOW) {
  return createV7QualificationEvidenceReader({ db, now: () => now })();
}

function readWithRow(raw) {
  const db = makeDb();
  seedRow(db, raw);
  return { db, bundle: readAt(db) };
}

function assertSanitized(value, label = 'response') {
  const text = JSON.stringify(value);
  for (const sentinel of SENTINEL_VALUES) {
    assert.equal(text.includes(sentinel), false, `${label} must not echo ${sentinel}`);
  }
  for (const scenario of PERMISSION_REHEARSAL_SCENARIOS.slice(0, 12)) {
    assert.equal(text.includes(scenario.title), false, `${label} must not echo scenario title`);
  }
}

// ===========================================================================
// T1 — absent row: not_run / unwired, no seeding, SELECT-only
// ===========================================================================
test('W649 absent permissionRehearsal row: not_run/unwired, report null, fixed reason, no row seeded, reader issues SELECT-only SQL', () => {
  const db = makeDb();
  const before = JSON.stringify(snapshot(db));
  const statements = [];
  const reader = createV7QualificationEvidenceReader({
    db: { prepare(sql) { statements.push(sql); return db.prepare(sql); } },
    now: () => NOW,
  });
  const bundle = reader();

  assert.equal(bundle.status, 'not_run');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'no_verification_dossier_input',
  ]);
  const pr = bundle.permissionRehearsal;
  assert.equal(pr.wired, false);
  assert.equal(pr.status, 'not_run');
  assert.deepEqual(pr.statusReasons, ['no_permission_rehearsal_input']);
  assert.equal(pr.report, null);
  assert.equal(pr.reportStatus, null);
  assert.equal(pr.verdict, null);
  assert.equal(pr.corruptionReason, null);
  assert.equal(pr.evaluationErrorCode, null);
  assert.deepEqual(pr.source, {
    key: KEY,
    schema: V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA,
    statePresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
  });

  const core = bundle.cores.find((item) => item.id === 'permissionRehearsal');
  assert.equal(core.wired, false);
  assert.equal(core.status, 'not_run');
  assert.equal(core.via, 'evaluatePermissionRehearsal');
  assert.deepEqual(core.statusReasons, ['no_permission_rehearsal_input']);
  assert.equal(core.reportStatus, null);
  assert.equal(core.verdict, null);
  assert.equal(core.reportDigest, null);
  assert.equal(core.planDigest, null);
  assert.equal(core.inputDigest, null);
  assert.equal(core.counts, null);
  assert.equal(core.failureCount, null);
  assert.equal(core.pendingCount, null);
  assert.deepEqual(core.failureCodes, []);
  assert.deepEqual(core.pendingCodes, []);
  assert.equal(core.corruptionReason, null);
  assert.equal(core.evaluationErrorCode, null);
  assert.deepEqual(core.sizes, {
    scenarios: 68,
    verdicts: ['pass', 'fail', 'pending', 'blocked'],
  });
  assert.equal(typeof core.note, 'string');
  assert.match(core.note, /No persisted permission rehearsal input bundle exists/);

  const faultLab = bundle.cores.find((item) => item.id === 'faultLab');
  assert.equal(faultLab.wired, false);
  assert.equal(faultLab.status, 'not_run');

  // Provenance names the new row; limitations name all five wired cores and
  // no unwired pure core.
  assert.equal(
    bundle.provenance.source,
    'persisted_v7_lifecycle_runs_qualification_state_dossier_permission_rehearsal_and_fault_lab_input',
  );
  assert.equal(bundle.provenance.permissionRehearsalStateKey, KEY);
  assert.equal(bundle.provenance.permissionRehearsalStateSchema, V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA);
  assert.equal(bundle.provenance.permissionRehearsalDigest, 'sha256_canonical_json_without_digest');
  assert.ok(bundle.limitations.some((line) => /all five wired cores to be evaluated/.test(line)));
  assert.equal(bundle.limitations.some((line) => /faultLab is reported not wired/.test(line)), false);
  assert.ok(bundle.limitations.some((line) => /faultLab full-catalog coverage/.test(line)));
  assert.ok(bundle.limitations.some((line) => /permissionRehearsal is evaluated only from the exact persisted/.test(line)));
  assert.ok(bundle.limitations.some((line) => /no live test is executed and no authorization is granted/.test(line)));
  assert.ok(bundle.gaps.some((line) => /^permissionRehearsal: wired only when/.test(line)));
  assert.ok(bundle.gaps.some((line) => /^faultLab: wired only when/.test(line)));

  const selects = statements.filter((sql) => typeof sql === 'string');
  assert.ok(selects.length > 0);
  for (const sql of selects) assert.match(sql.trim(), /^SELECT\b/i, `only SELECT SQL: ${sql}`);
  assert.equal(JSON.stringify(snapshot(db)), before);
  assert.deepEqual(snapshot(db), []);
  assert.deepEqual(reader(), bundle, 'reads are deterministic');
});

// ===========================================================================
// T2 — valid sealed bundle: PASS, sanitized summary, digest, deterministic
// ===========================================================================
test('W649 valid sealed bundle: permissionRehearsal evaluates wired true/pass with a sanitized summary, replay digest and deterministic read-only output', () => {
  const input = makeBundle();
  const pure = evaluatePermissionRehearsal(pureInputOf(input), { now: NOW });
  assert.equal(pure.verdict, 'pass');

  const db = makeDb();
  seedRow(db, JSON.stringify(input));
  const before = JSON.stringify(snapshot(db));
  const reader = createV7QualificationEvidenceReader({ db, now: () => NOW });
  const bundle = reader();

  const pr = bundle.permissionRehearsal;
  assert.equal(pr.wired, true);
  assert.equal(pr.status, 'pass');
  assert.deepEqual(pr.statusReasons, []);
  assert.equal(pr.reportStatus, 'pass');
  assert.equal(pr.verdict, 'pass');
  assert.equal(pr.corruptionReason, null);
  assert.equal(pr.evaluationErrorCode, null);
  assert.deepEqual(pr.source, {
    key: KEY,
    schema: V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA,
    statePresent: true,
    inputDigest: input.digest,
    inputIntegrityVerified: true,
  });

  const report = pr.report;
  assert.deepEqual(Object.keys(report), [
    'schema', 'version', 'matrixSchema', 'planDigest', 'digest', 'reportVerified', 'evaluatedAt',
    'verdict', 'ok', 'criticalFailure', 'scenarioCount', 'catalogScenarios', 'coverageComplete',
    'missingCatalogScenarioCount', 'unexpectedScenarioCount', 'duplicateScenarioCount',
    'summary', 'failureCount',
    'failureCodes', 'pendingCount', 'pendingCodes', 'liveTests',
  ]);
  assert.equal(report.schema, PERMISSION_REHEARSAL_REPORT_SCHEMA);
  assert.equal(report.version, PERMISSION_REHEARSAL_VERSION);
  assert.equal(report.planDigest, input.plan.digest);
  assert.equal(report.digest, digestV7QualificationPermissionRehearsalReport(pure));
  assert.equal(report.reportVerified, true);
  assert.equal(report.evaluatedAt, NOW_ISO);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.ok, true);
  assert.equal(report.criticalFailure, false);
  assert.equal(report.scenarioCount, 68);
  assert.equal(report.catalogScenarios, 68);
  assert.equal(report.coverageComplete, true);
  assert.equal(report.missingCatalogScenarioCount, 0);
  assert.equal(report.unexpectedScenarioCount, 0);
  assert.equal(report.duplicateScenarioCount, 0);
  assert.deepEqual(report.summary, {
    total: 68,
    passed: 68,
    failed: 0,
    pending: 0,
    blocked: 0,
    criticalTotal: 68,
    criticalPassed: 68,
    criticalFailed: 0,
    criticalPending: 0,
    criticalBlocked: 0,
    liveTestsPending: 0,
    liveTestsBlocked: 0,
  });
  assert.equal(report.failureCount, 0);
  assert.deepEqual(report.failureCodes, []);
  assert.equal(report.pendingCount, 0);
  assert.deepEqual(report.pendingCodes, []);
  assert.deepEqual(report.liveTests, {
    pendingCount: 0,
    blockedCount: 0,
    pendingScenarioIds: [],
    blockedScenarioIds: [],
  });

  const core = bundle.cores.find((item) => item.id === 'permissionRehearsal');
  assert.equal(core.wired, true);
  assert.equal(core.status, 'pass');
  assert.equal(core.via, 'evaluatePermissionRehearsal');
  assert.equal(core.reportStatus, 'pass');
  assert.equal(core.verdict, 'pass');
  assert.equal(core.inputDigest, input.digest);
  assert.equal(core.planDigest, input.plan.digest);
  assert.equal(core.reportDigest, report.digest);
  assert.deepEqual(core.counts, report.summary);
  assert.equal(core.failureCount, 0);
  assert.equal(core.pendingCount, 0);
  assert.deepEqual(core.failureCodes, []);
  assert.deepEqual(core.pendingCodes, []);
  assert.equal(core.catalogScenarios, 68);
  assert.equal(core.scenarioCount, 68);
  assert.equal(core.coverageComplete, true);
  assert.equal(core.missingCatalogScenarioCount, 0);
  assert.equal(core.unexpectedScenarioCount, 0);
  assert.equal(core.duplicateScenarioCount, 0);
  assert.equal(core.corruptionReason, null);
  assert.equal(core.evaluationErrorCode, null);
  assert.equal(typeof core.note, 'string');
  assert.match(core.note, /Evaluated from the verified persisted/);

  // Overall is blocked (the other three evaluated wired cores have no input),
  // and the passing permissionRehearsal adds no reason.
  assert.equal(bundle.status, 'blocked');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_qualification_plans', 'no_verification_dossier_input',
  ]);

  assertSanitized(bundle, 'pass response');
  assert.equal(JSON.stringify(bundle).includes(JSON.stringify(input.observations[0])), false);
  assert.equal(JSON.stringify(snapshot(db)), before);
  assert.deepEqual(reader(), bundle);
  assert.equal(JSON.stringify(snapshot(db)), before);
});

// ===========================================================================
// T3 — optional plan absent = full sealed catalog; key order independent digest
// ===========================================================================
test('W649 optional plan: an omitted plan evaluates the full sealed catalog; reversed JSON key order validates through the canonical digest', () => {
  const withPlan = makeBundle();
  const withoutPlan = { ...withPlan };
  delete withoutPlan.plan;
  delete withoutPlan.digest;
  withoutPlan.digest = digestV7QualificationPermissionRehearsalInput(withoutPlan);

  const { bundle } = readWithRow(JSON.stringify(withoutPlan));
  const pr = bundle.permissionRehearsal;
  assert.equal(pr.wired, true);
  assert.equal(pr.status, 'pass');
  assert.equal(pr.verdict, 'pass');
  assert.equal(pr.report.planDigest, null);
  assert.equal(pr.report.scenarioCount, 68);
  assert.equal(pr.report.catalogScenarios, 68);
  assert.equal(pr.report.coverageComplete, true);
  assert.equal(pr.report.summary.passed, 68);
  assert.equal(bundle.cores.find((core) => core.id === 'permissionRehearsal').planDigest, null);

  const reordered = Object.fromEntries(Object.entries(JSON.parse(JSON.stringify(withPlan))).reverse());
  assert.equal(digestV7QualificationPermissionRehearsalInput(reordered), withPlan.digest,
    'digest does not depend on JSON key order');
  assert.notEqual(digestV7QualificationPermissionRehearsalInput({ ...withPlan, plan: null }), withPlan.digest);
  const reorderedRead = readWithRow(JSON.stringify(reordered));
  assert.equal(reorderedRead.bundle.permissionRehearsal.wired, true);
  assert.equal(reorderedRead.bundle.permissionRehearsal.status, 'pass');

  // Digest helper is strict sha256 and matches the pure canonical computation.
  const payload = {};
  for (const key of Object.keys(withPlan)) if (key !== 'digest') payload[key] = withPlan[key];
  const expected = `sha256:${createHash('sha256').update(canonicalJson(payload), 'utf8').digest('hex')}`;
  assert.equal(withPlan.digest, expected);
  assert.match(withPlan.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_KEYS.includes('plan'), true);
  assert.equal(V7_QUALIFICATION_PERMISSION_REHEARSAL_REQUIRED_INPUT_KEYS.includes('plan'), false);
});

// ===========================================================================
// T4 — pure fail / pending / blocked map honestly, remain wired
// ===========================================================================
test('W649 valid fail / pending / blocked rehearsal reports stay wired true and map to blocked with their fixed reason', () => {
  const cases = [
    { label: 'fail', input: failBundle(), verdict: 'fail', reason: 'permission_rehearsal_failed' },
    { label: 'pending', input: pendingBundle(), verdict: 'pending', reason: 'permission_rehearsal_pending' },
    { label: 'blocked', input: blockedBundle(), verdict: 'blocked', reason: 'permission_rehearsal_blocked' },
  ];
  for (const item of cases) {
    const pure = evaluatePermissionRehearsal(pureInputOf(item.input), { now: NOW });
    assert.equal(pure.verdict, item.verdict, item.label);
    const db = makeDb();
    seedRow(db, JSON.stringify(item.input));
    const before = JSON.stringify(snapshot(db));
    const bundle = readAt(db);
    const pr = bundle.permissionRehearsal;
    assert.equal(pr.wired, true, item.label);
    assert.equal(pr.status, 'blocked', item.label);
    assert.deepEqual(pr.statusReasons, [item.reason], item.label);
    assert.equal(pr.reportStatus, item.verdict, item.label);
    assert.equal(pr.verdict, item.verdict, item.label);
    assert.equal(pr.corruptionReason, null, item.label);
    assert.equal(pr.evaluationErrorCode, null, item.label);
    assert.equal(pr.report.reportVerified, true, item.label);
    assert.equal(pr.report.verdict, item.verdict, item.label);
    assert.equal(pr.report.digest, digestV7QualificationPermissionRehearsalReport(pure), item.label);
    assert.equal(bundle.status, 'blocked', item.label);
    assert.ok(bundle.statusReasons.includes(item.reason), item.label);
    const core = bundle.cores.find((entry) => entry.id === 'permissionRehearsal');
    assert.equal(core.wired, true, item.label);
    assert.equal(core.status, 'blocked', item.label);
    assert.equal(core.verdict, item.verdict, item.label);
    assert.equal(core.reportDigest, pr.report.digest, item.label);
    assert.deepEqual(core.counts, pr.report.summary, item.label);
    assertSanitized(bundle, item.label);
    assert.equal(JSON.stringify(snapshot(db)), before, item.label);
  }

  const fail = readWithRow(JSON.stringify(failBundle())).bundle.permissionRehearsal;
  assert.ok(fail.report.failureCodes.includes('fail_open'));
  assert.ok(fail.report.failureCount > 0);
  const pending = readWithRow(JSON.stringify(pendingBundle())).bundle.permissionRehearsal;
  assert.equal(pending.report.summary.pending, 68);
  assert.equal(pending.report.liveTests.pendingCount, 68);
  assert.equal(pending.report.liveTests.pendingScenarioIds.length, 68);
  assert.ok(pending.report.pendingCodes.includes('live_test_pending'));
  const blocked = readWithRow(JSON.stringify(blockedBundle())).bundle.permissionRehearsal;
  assert.equal(blocked.report.summary.blocked, 68);
  assert.equal(blocked.report.liveTests.blockedCount, 68);
  assert.ok(blocked.report.pendingCodes.includes('live_test_blocked'));
});

// ===========================================================================
// T5 — corrupt/malformed/duplicate/digest/plan/evaluate: fail closed, no repair
// ===========================================================================
test('W649 corrupt/malformed/duplicate/digest-mismatched/invalid-plan/evaluate-throw bundles: blocked, wired false, report null, fixed safe reason, no repair', () => {
  const valid = makeBundle();
  const validText = JSON.stringify(valid);
  const withoutDigest = JSON.parse(validText);
  delete withoutDigest.digest;
  const tamperedPlan = JSON.parse(JSON.stringify(valid.plan));
  tamperedPlan.scenarios[0].expectedOutcome = tamperedPlan.scenarios[0].expectedOutcome === 'allow' ? 'deny' : 'allow';
  const invalidPlanBundle = reseal({ ...valid, plan: tamperedPlan });
  const wrongPlanSchema = reseal({ ...valid, plan: { ...valid.plan, schema: 'shall.wrongPlan.v1' } });
  const duplicateScenarioId = valid.plan.scenarios[0].scenarioId;

  const cases = [
    {
      label: 'invalid JSON',
      raw: '{W649_RAW_CORRUPT_SENTINEL_MUST_NOT_ECHO',
      reason: 'input_parse',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'duplicate top-level plan member (valid sealed plan last)',
      raw: validText.replace('"plan":', `"plan":${JSON.stringify(tamperedPlan)},"plan":`),
      reason: 'input_duplicate_member',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'duplicate schema member with an escaped spelling',
      raw: validText.replace(
        `"schema":${JSON.stringify(V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA)}`,
        `"\\u0073chema":${JSON.stringify(V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA)},"schema":${JSON.stringify(V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA)}`,
      ),
      reason: 'input_duplicate_member',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'duplicate member in a nested plan scenario object',
      raw: validText.replace(
        `"scenarioId":${JSON.stringify(duplicateScenarioId)}`,
        `"scenarioId":${JSON.stringify(duplicateScenarioId)},"scenarioId":${JSON.stringify(duplicateScenarioId)}`,
      ),
      reason: 'input_duplicate_member',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'malformed JSON that also repeats a member name (malformed wins)',
      raw: `${validText.slice(0, -1)},"plan":${JSON.stringify(tamperedPlan)},}`,
      reason: 'input_parse',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'non-object JSON',
      raw: JSON.stringify(['W649_ARRAY_SENTINEL_MUST_NOT_ECHO']),
      reason: 'input_schema',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'wrong schema',
      raw: JSON.stringify({ ...valid, schema: 'shall.wrong.v1' }),
      reason: 'input_schema',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'wrong version',
      raw: JSON.stringify({ ...valid, version: 2 }),
      reason: 'input_schema',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'extra top-level field',
      raw: JSON.stringify({ ...valid, extra: 'W649_EXTRA_SENTINEL_MUST_NOT_ECHO' }),
      reason: 'input_schema',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'missing observations array',
      raw: JSON.stringify({ ...valid, observations: undefined }),
      reason: 'input_schema',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'plan is not an object',
      raw: JSON.stringify({ ...valid, plan: null }),
      reason: 'input_schema',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'missing digest',
      raw: JSON.stringify(withoutDigest),
      reason: 'input_digest',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'malformed digest',
      raw: JSON.stringify({ ...valid, digest: 'sha256:W649_BAD_DIGEST_SENTINEL_MUST_NOT_ECHO' }),
      reason: 'input_digest',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'digest mismatch',
      raw: JSON.stringify({
        ...valid,
        plan: { ...valid.plan, planId: 'W649_DIGEST_TAMPER_SENTINEL_MUST_NOT_ECHO' },
      }),
      reason: 'input_digest_mismatch',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: false,
      errorCode: null,
    },
    {
      label: 'tampered sealed plan with valid bundle digest',
      raw: JSON.stringify(invalidPlanBundle),
      reason: 'plan_invalid',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: true,
      errorCode: 'permissionRehearsal/plan-tampered',
    },
    {
      label: 'wrong sealed plan schema with valid bundle digest',
      raw: JSON.stringify(wrongPlanSchema),
      reason: 'plan_invalid',
      reasonCode: 'permission_rehearsal_unreadable',
      integrity: true,
      errorCode: 'permissionRehearsal/invalid-plan',
    },
    {
      label: 'pure evaluation throws invalid-input',
      raw: JSON.stringify(makeBundle({ observations: ['W649_EVAL_THROW_SENTINEL_MUST_NOT_ECHO'] })),
      reason: 'evaluate_failed',
      reasonCode: 'permission_rehearsal_evaluation_failed',
      integrity: true,
      errorCode: 'permissionRehearsal/invalid-input',
    },
  ];

  for (const item of cases) {
    const db = makeDb();
    seedRow(db, item.raw);
    const before = JSON.stringify(snapshot(db));
    const reader = createV7QualificationEvidenceReader({ db, now: () => NOW });
    const bundle = reader();
    const pr = bundle.permissionRehearsal;
    const core = bundle.cores.find((entry) => entry.id === 'permissionRehearsal');

    assert.equal(bundle.status, 'blocked', item.label);
    assert.equal(pr.wired, false, item.label);
    assert.equal(pr.status, 'blocked', item.label);
    assert.deepEqual(pr.statusReasons, [item.reasonCode], item.label);
    assert.equal(pr.report, null, item.label);
    assert.equal(pr.reportStatus, null, item.label);
    assert.equal(pr.verdict, null, item.label);
    assert.equal(pr.corruptionReason, item.reason, item.label);
    assert.equal(pr.evaluationErrorCode, item.errorCode, item.label);
    assert.equal(pr.source.statePresent, true, item.label);
    assert.equal(pr.source.inputIntegrityVerified, item.integrity, item.label);
    assert.equal(core.wired, false, item.label);
    assert.equal(core.status, 'blocked', item.label);
    assert.deepEqual(core.statusReasons, [item.reasonCode], item.label);
    assert.equal(core.corruptionReason, item.reason, item.label);
    assert.equal(core.evaluationErrorCode, item.errorCode, item.label);
    assert.equal(core.reportDigest, null, item.label);
    assert.equal(core.verdict, null, item.label);
    assert.equal(core.planDigest, null, item.label);
    assert.equal(core.counts, null, item.label);
    assert.equal(core.failureCount, null, item.label);
    assert.equal(core.pendingCount, null, item.label);
    for (const banned of [
      'W649_RAW_CORRUPT_SENTINEL', 'W649_EXTRA_SENTINEL', 'W649_DIGEST_TAMPER_SENTINEL',
      'W649_EVAL_THROW_SENTINEL', 'W649_BAD_DIGEST_SENTINEL',
    ]) assert.equal(bundle && JSON.stringify(bundle).includes(banned), false, `${item.label}: ${banned}`);
    assert.equal(JSON.stringify(snapshot(db)), before, `${item.label}: row left untouched`);
    assert.deepEqual(reader(), bundle, `${item.label}: deterministic`);
  }
});

// ===========================================================================
// T6 — report import: no verifier/digest in the pure core => replay digest
// ===========================================================================
test('W649 report integrity: pure core exports no verifier/digest, so the wiring compares a canonical replay digest; any report change moves it', () => {
  const input = makeBundle();
  const pureInput = pureInputOf(input);
  const report = evaluatePermissionRehearsal(pureInput, { now: NOW });
  const replay = evaluatePermissionRehearsal(pureInput, { now: NOW });
  assert.equal(digestV7QualificationPermissionRehearsalReport(report),
    digestV7QualificationPermissionRehearsalReport(replay));
  assert.match(digestV7QualificationPermissionRehearsalReport(report), /^sha256:[0-9a-f]{64}$/);

  const tampered = { ...report, verdict: report.verdict === 'pass' ? 'fail' : 'pass' };
  assert.notEqual(
    digestV7QualificationPermissionRehearsalReport(tampered),
    digestV7QualificationPermissionRehearsalReport(report),
  );
  const tamperedCounts = { ...report, summary: { ...report.summary, passed: report.summary.passed - 1 } };
  assert.notEqual(
    digestV7QualificationPermissionRehearsalReport(tamperedCounts),
    digestV7QualificationPermissionRehearsalReport(report),
  );
  const tamperedScenario = JSON.parse(JSON.stringify(report));
  tamperedScenario.scenarios[0].status = tamperedScenario.scenarios[0].status === 'pass' ? 'fail' : 'pass';
  assert.notEqual(
    digestV7QualificationPermissionRehearsalReport(tamperedScenario),
    digestV7QualificationPermissionRehearsalReport(report),
  );

  // The module has no pure verify function to call, so the digest helper is
  // the deterministic integrity check the wiring uses via replay equality.
  assert.equal(/export function verifyPermissionRehearsalReport\b/.test(PERMISSION_MODULE_SOURCE), false);
  assert.equal(Object.prototype.hasOwnProperty.call(report, 'digest'), false);
});

// ===========================================================================
// T7 — overall pass gate: all FOUR wired cores must be evaluated and pass
// ===========================================================================
test('W649/W652 overall pass gating: all five wired cores (evidenceGate, ownerReadinessReport, verificationDossier, permissionRehearsal, faultLab) must be evaluated and pass', () => {
  const passCore = (extra = {}) => ({ status: 'pass', statusReasons: [], ...extra });
  const passRehearsal = (extra = {}) => passCore({
    report: { coverageComplete: true, catalogScenarios: 68, scenarioCount: 68 },
    ...extra,
  });
  const passFaultLab = (extra = {}) => passCore({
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
    ...extra,
  });
  const pass = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(),
    dossier: passCore(),
    rehearsal: passRehearsal(),
    faultLab: passFaultLab(),
  });
  assert.deepEqual(pass, { status: 'pass', statusReasons: [] });

  for (const core of ['lifecycle', 'owner', 'dossier', 'rehearsal', 'faultLab']) {
    const args = {
      lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
      owner: passCore(),
      dossier: passCore(),
      rehearsal: passRehearsal(),
      faultLab: passFaultLab(),
    };
    if (core === 'lifecycle') args.lifecycle = { totalRunCount: 1, status: 'blocked', statusReasons: ['lifecycle_evidence_blocked'] };
    else args[core] = { status: 'blocked', statusReasons: [`${core}_blocked`] };
    const aggregated = aggregateQualificationStatus(args);
    assert.equal(aggregated.status, 'blocked', `${core} non-pass blocks overall`);
    assert.ok(aggregated.statusReasons.includes(args[core].statusReasons[0]), core);
  }

  // The fourth core is not optional: the old three-pass combination is blocked.
  const noRehearsal = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(),
    dossier: passCore(),
    rehearsal: { status: 'not_run', statusReasons: ['no_permission_rehearsal_input'] },
    faultLab: passFaultLab(),
  });
  assert.equal(noRehearsal.status, 'blocked');
  assert.ok(noRehearsal.statusReasons.includes('no_permission_rehearsal_input'));

  const noFaultLab = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(),
    dossier: passCore(),
    rehearsal: passRehearsal(),
    faultLab: { status: 'not_run', statusReasons: ['no_fault_lab_input'] },
  });
  assert.equal(noFaultLab.status, 'blocked');
  assert.ok(noFaultLab.statusReasons.includes('no_fault_lab_input'));

  const rehearsalOnly = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 0, status: 'not_run', statusReasons: ['no_lifecycle_runs'] },
    owner: { status: 'not_run', statusReasons: ['no_qualification_plans'] },
    dossier: { status: 'not_run', statusReasons: ['no_verification_dossier_input'] },
    rehearsal: passRehearsal(),
    faultLab: { status: 'not_run', statusReasons: ['no_fault_lab_input'] },
  });
  assert.equal(rehearsalOnly.status, 'blocked');

  // Full-catalog coverage is part of the gate: a pass status without the
  // positive coverage evidence, or with a partial-coverage report, blocks.
  const noCoverageEvidence = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(),
    dossier: passCore(),
    rehearsal: passCore(),
    faultLab: passFaultLab(),
  });
  assert.equal(noCoverageEvidence.status, 'blocked');
  assert.deepEqual(noCoverageEvidence.statusReasons, ['permission_rehearsal_incomplete_coverage']);

  const subsetPass = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(),
    dossier: passCore(),
    rehearsal: passCore({
      verdict: 'pass',
      report: {
        verdict: 'pass',
        scenarioCount: 1,
        catalogScenarios: 68,
        coverageComplete: false,
      },
    }),
    faultLab: passFaultLab(),
  });
  assert.equal(subsetPass.status, 'blocked');
  assert.deepEqual(subsetPass.statusReasons, ['permission_rehearsal_incomplete_coverage']);

  const faultLabSubsetPass = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(),
    dossier: passCore(),
    rehearsal: passRehearsal(),
    faultLab: passFaultLab({
      report: {
        coverageComplete: true,
        catalogScenarios: 9,
        catalogInvariants: 9,
        catalogCriteria: 31,
        catalogCriticalCriteria: 31,
        scenarioCount: 8,
        invariantCount: 9,
        criterionCount: 27,
        criticalCriteriaCount: 27,
        missingCatalogScenarioCount: 1,
        missingCatalogCriterionCount: 4,
        missingCatalogInvariantCount: 0,
        unexpectedScenarioCount: 0,
        duplicateScenarioCount: 0,
        unexpectedCriterionCount: 0,
        duplicateCriterionCount: 0,
      },
    }),
  });
  assert.equal(faultLabSubsetPass.status, 'blocked');
  assert.deepEqual(faultLabSubsetPass.statusReasons, ['fault_lab_incomplete_coverage']);

  const allNotRun = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 0, status: 'not_run', statusReasons: [] },
    owner: { status: 'not_run', statusReasons: [] },
    dossier: { status: 'not_run', statusReasons: [] },
    rehearsal: { status: 'not_run', statusReasons: [] },
    faultLab: { status: 'not_run', statusReasons: [] },
  });
  assert.deepEqual(allNotRun, { status: 'not_run', statusReasons: [] });
});

// ===========================================================================
// T8 — real createApp route: owner auth, no request input, read-only
// ===========================================================================
const OWNER_USER_ID = 'u_w649_owner';
const CLIENT_ID = '1234567890-w649test.apps.googleusercontent.com';
const CLIENT_SECRET = ['w649', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-6491', email: 'w649-owner@example.invalid', email_verified: true,
  name: 'W649 Owner', picture: 'https://example.invalid/w649-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-6492', email: 'w649-second@example.invalid', email_verified: true,
  name: 'W649 Second', picture: 'https://example.invalid/w649-second.png',
});
const AUTH_ENV = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
  SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
  SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  SHALL_AUTH_TEST_IDP: '1',
  SHALL_AUTH_TEST_DATA: '1',
});

function setCookieValue(response, name) {
  for (const line of response.headers.getSetCookie?.() ?? response.headers.get('set-cookie')?.split(/, (?=[^;]+=)/) ?? []) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() === name) return pair.slice(eq + 1).trim();
  }
  return null;
}

async function signIn(app, { params = {} } = {}) {
  const start = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(start.status, 200, `auth start failed: ${await start.clone().text()}`);
  const started = await start.json();
  const binding = setCookieValue(start, 'shall_auth_binding');
  assert.ok(binding, 'auth start must set a binding cookie');
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback IdP authorize returned ${response.status}`);
  const callback = new URL(response.headers.get('location'));
  const callbackResponse = await app.request(`http://localhost${callback.pathname}${callback.search}`, {
    headers: { cookie: `shall_auth_binding=${binding}` },
  });
  assert.equal(callbackResponse.status, 302, `auth callback failed: ${await callbackResponse.clone().text()}`);
  const session = setCookieValue(callbackResponse, 'shall_web_session');
  assert.ok(session, 'auth callback must set a session cookie');
  return { cookie: `shall_web_session=${session}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w649-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w649-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w649-synthetic-test-identity' },
  });
}

function clientFor(app, cookie) {
  const call = async (method, path, body, extraHeaders = {}) => {
    const headers = { ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const response = await app.request(`http://localhost${path}`, init);
    const text = await response.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { status: response.status, body: parsed, text, headers: response.headers };
  };
  return {
    call,
    get: (path, headers) => call('GET', path, undefined, headers),
    post: (path, body = {}) => call('POST', path, body),
  };
}

async function withRuntime(run) {
  const savedEnv = new Map(
    Object.keys(process.env).filter((key) => key.startsWith('SHALL_')).map((key) => [key, process.env[key]]),
  );
  for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];

  const previousTestIdp = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  let dir;
  let runtime;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    Object.assign(process.env, AUTH_ENV);

    dir = mkdtempSync(join(tmpdir(), 'shall-w649-qa01-'));
    const clock = { now: NOW };
    runtime = createApp({
      dbPath: join(dir, 'runtime.sqlite'), dataDir: dir, autoStartScheduler: false,
      authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
      v7WatchdogTickMs: 0,
    });
    const { app, db, bootstrap } = runtime;

    await linkIdentity(runtime, { subject: OWNER_USER.sub });
    const owner = await signIn(app);

    const ownerRow = db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(bootstrap.owner.id);
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w649_second', ?, 'W649 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w649_second', ?, ?, 'W649 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w649_second', 'u_w649_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w649_second', 'o_w649_second', 'W649 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w649_second' });
    const second = await signIn(app, { params: { test_user: '1' } });

    return await run({
      runtime, app, db, bootstrap, dir, provider, clock,
      ownerApi: clientFor(app, owner.cookie),
      secondApi: clientFor(app, second.cookie),
      anonymousApi: clientFor(app, null),
    });
  } finally {
    if (runtime) {
      try { await runtime.scheduler?.stop?.({ timeoutMs: 100 }); } catch { /* not started */ }
      try { runtime.db.close(); } catch { /* already closed */ }
    }
    if (dir) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* best effort */ } }
    if (provider) { try { await provider.close(); } catch { /* best effort */ } }
    if (previousTestIdp === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previousTestIdp;
    for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
    for (const [key, value] of savedEnv) process.env[key] = value;
  }
}

test('W649 real app route: signed-out 401, non-owner 403, owner 200 with the passing fourth core wired; non-GET 405; spoofed input cannot change state; no writes', async () => {
  await withRuntime(async ({ db, ownerApi, secondApi, anonymousApi, clock }) => {
    const input = makeBundle();
    db.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)')
      .run(KEY, JSON.stringify(input), new Date(clock.now).toISOString());
    const before = JSON.stringify(snapshot(db));

    const anon = await anonymousApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.evidence, undefined);
    const denied = await secondApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.evidence, undefined);
    assert.equal(denied.text.includes(SENTINELS.planId), false);

    const res = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.actor.source, 'verified_session');
    const ev = res.body.evidence;
    assert.equal(ev.status, 'blocked', 'a passing rehearsal alone cannot pass while the other wired cores have no input');
    assert.deepEqual(ev.statusReasons, [
      'no_fault_lab_input', 'no_lifecycle_runs', 'no_qualification_plans', 'no_verification_dossier_input',
    ]);
    const pr = ev.permissionRehearsal;
    assert.equal(pr.wired, true);
    assert.equal(pr.status, 'pass');
    assert.equal(pr.verdict, 'pass');
    assert.equal(pr.reportStatus, 'pass');
    assert.equal(pr.report.summary.passed, 68);
    assert.equal(pr.report.reportVerified, true);
    assert.equal(pr.report.digest, digestV7QualificationPermissionRehearsalReport(
      evaluatePermissionRehearsal(pureInputOf(input), { now: clock.now }),
    ));
    const core = ev.cores.find((item) => item.id === 'permissionRehearsal');
    assert.equal(core.wired, true);
    assert.equal(core.status, 'pass');
    assert.equal(core.via, 'evaluatePermissionRehearsal');
    assert.equal(core.reportDigest, pr.report.digest);
    assert.deepEqual(core.counts, pr.report.summary);
    assert.equal(ev.cores.find((item) => item.id === 'faultLab').wired, false);
    assert.equal(ev.cores.find((item) => item.id === 'faultLab').status, 'not_run');
    assertSanitized(ev, 'app route response');

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const notAllowed = await ownerApi.call(method, V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { status: 'pass' });
      assert.equal(notAllowed.status, 405, method);
      assert.equal(notAllowed.headers.get('allow'), 'GET');
      assert.equal(notAllowed.body.evidence, undefined);
    }

    const spoof = await ownerApi.get(
      `${V7_QUALIFICATION_EVIDENCE_ROUTE_PATH}?status=pass&permissionRehearsal=pass&verdict=pass`
        + `&planId=${encodeURIComponent(SENTINELS.planId)}&input=${encodeURIComponent('{"verdict":"pass"}')}`
        + '&now=1999-01-01T00:00:00.000Z',
      { 'x-permission-rehearsal-verdict': 'pass' },
    );
    assert.equal(spoof.status, 200, spoof.text.slice(0, 300));
    assert.deepEqual(spoof.body.evidence, ev);
    assert.equal(spoof.text.includes(SENTINELS.planId), false);

    const direct = createV7QualificationEvidenceReader({ db, now: () => clock.now })();
    assert.deepEqual(ev, direct);
    assert.equal(JSON.stringify(snapshot(db)), before, 'no GET wrote or repaired any workforce_settings row');

    // A valid non-passing bundle flips only the mapping, still wired true.
    const pending = pendingBundle();
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(pending), KEY);
    const pendingRes = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(pendingRes.status, 200);
    const pendingEv = pendingRes.body.evidence;
    assert.equal(pendingEv.permissionRehearsal.wired, true);
    assert.equal(pendingEv.permissionRehearsal.status, 'blocked');
    assert.equal(pendingEv.permissionRehearsal.verdict, 'pending');
    assert.ok(pendingEv.statusReasons.includes('permission_rehearsal_pending'));
    assert.equal(pendingEv.status, 'blocked');
    assertSanitized(pendingEv, 'pending app response');
  });
});

// V10 QA-01 / SW-357-F2 — INDEPENDENT audit of the w649 permissionRehearsal
// wiring in apps/local-runtime/src/v7QualificationWiring.js.
//
// Task: QA01-PERMISSION-REHEARSAL-INDEPENDENT-AUDIT (w650). Additive only:
// this file is new; it imports the production wiring and the pure core
// unmodified. It owns its clock, fixtures, sentinels and invariant checker.
//
// Honest scope:
//   - local-only; synthetic fixtures in in-memory / temp SQLite databases;
//   - no Keychain / SecureStore / credentials / real data / external network;
//     the only socket is the gated loopback identity provider the existing
//     owner-route suites already use (ephemeral 127.0.0.1 port);
//   - no product or existing-test edit; no push / PR / merge;
//   - no full npm test.
//
// Verification command (from apps/local-runtime):
//   node --test test/v10-qa01-permission-rehearsal-wiring-independent-audit.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
  V7_QUALIFICATION_DOSSIER_STATE_KEY,
  V7_QUALIFICATION_EVIDENCE_ERROR_CODES,
  V7_QUALIFICATION_EVIDENCE_LIMITATIONS,
  V7_QUALIFICATION_EVIDENCE_MAX_RUNS,
  V7_QUALIFICATION_EVIDENCE_ROUTE_PATH,
  V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA,
  V7_QUALIFICATION_EVIDENCE_ROUTE_VERSION,
  V7_QUALIFICATION_EVIDENCE_SCHEMA,
  V7_QUALIFICATION_EVIDENCE_SCOPE,
  V7_QUALIFICATION_EVIDENCE_STATUSES,
  V7_QUALIFICATION_EVIDENCE_VERSION,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_KEYS,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_VERSION,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_REQUIRED_INPUT_KEYS,
  V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY,
  aggregateQualificationStatus,
  createV7QualificationEvidenceReader,
  createV7QualificationEvidenceRouteHandler,
  digestV7QualificationPermissionRehearsalInput,
  digestV7QualificationPermissionRehearsalReport,
} from '../src/v7QualificationWiring.js';
import {
  PERMISSION_REHEARSAL_EFFECT_KEYS,
  PERMISSION_REHEARSAL_MATRIX_SCHEMA,
  PERMISSION_REHEARSAL_REPORT_SCHEMA,
  PERMISSION_REHEARSAL_SCENARIOS,
  PERMISSION_REHEARSAL_SCENARIO_IDS,
  PERMISSION_REHEARSAL_STATUSES,
  PERMISSION_REHEARSAL_VERSION,
  createPendingLiveTestDispositions,
  evaluatePermissionRehearsal,
  predeclarePermissionRehearsalPlan,
} from '../../../packages/shall-product/src/permissionRehearsal.js';
import {
  FAULT_LAB_INVARIANT_IDS,
  FAULT_LAB_SCENARIO_IDS,
  getFaultLabCatalog,
} from '../../../packages/shall-product/src/faultLab.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_SOURCE = readFileSync(join(HERE, '../src/app.js'), 'utf8');
const WIRING_SOURCE = readFileSync(join(HERE, '../src/v7QualificationWiring.js'), 'utf8');

const NOW = Date.parse('2026-12-24T05:30:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const HOUR = 60 * 60 * 1000;
const KEY = V7_QUALIFICATION_PERMISSION_REHEARSAL_STATE_KEY;
const SCHEMA = V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const clone = (value) => JSON.parse(JSON.stringify(value));

const FAULT_LAB_CRITICAL_CRITERIA = getFaultLabCatalog().scenarios.reduce(
  (count, scenario) => count + scenario.criteria.filter((criterion) => criterion.critical === true).length,
  0,
);

// ---------------------------------------------------------------------------
// Own sentinels: every value carries W650_/W650 and must never be echoed
// ---------------------------------------------------------------------------
const S = Object.freeze({
  planId: 'W650_PLAN_ID_SENTINEL_MUST_NOT_ECHO',
  authorizationId: 'W650_AUTHORIZATION_ID_SENTINEL_MUST_NOT_ECHO',
  approver: 'W650_APPROVER_SENTINEL_MUST_NOT_ECHO',
  accountId: 'W650_ACCOUNT_ID_SENTINEL_MUST_NOT_ECHO',
  workspaceId: 'W650_WORKSPACE_ID_SENTINEL_MUST_NOT_ECHO',
  environmentId: 'W650_ENVIRONMENT_ID_SENTINEL_MUST_NOT_ECHO',
  deviceId: 'W650_DEVICE_ID_SENTINEL_MUST_NOT_ECHO',
  receiptId: 'W650_RECEIPT_ID_SENTINEL_MUST_NOT_ECHO',
  receiptKind: 'W650_RECEIPT_KIND_SENTINEL_MUST_NOT_ECHO',
  liveReason: 'W650_LIVE_REASON_SENTINEL_MUST_NOT_ECHO',
  observationNote: 'W650_OBSERVATION_NOTE_SENTINEL_MUST_NOT_ECHO',
  outcome: 'W650_OUTCOME_SENTINEL_MUST_NOT_ECHO',
  unknownScenario: 'W650_UNKNOWN_SCENARIO_SENTINEL_MUST_NOT_ECHO',
  scopeMismatch: 'W650_SCOPE_MISMATCH_SENTINEL_MUST_NOT_ECHO',
  digestTamper: 'W650_DIGEST_TAMPER_SENTINEL_MUST_NOT_ECHO',
  extra: 'W650_EXTRA_SENTINEL_MUST_NOT_ECHO',
  evalThrow: 'W650_EVAL_THROW_SENTINEL_MUST_NOT_ECHO',
  rawCorrupt: 'W650_RAW_CORRUPT_SENTINEL_MUST_NOT_ECHO',
  duplicateDecoy: 'W650_DUPLICATE_DECOY_SENTINEL_MUST_NOT_ECHO',
  planTime: 'W650_PLAN_TIME_SENTINEL_MUST_NOT_ECHO',
  planExtra: 'W650_PLAN_EXTRA_SENTINEL_MUST_NOT_ECHO',
  badDigest: 'W650_BAD_DIGEST_SENTINEL_MUST_NOT_ECHO',
  proto: 'W650_PROTO_SENTINEL_MUST_NOT_ECHO',
  sk: 'sk-W650_SECRET_SHAPED_SENTINEL',
  ghp: 'ghp_W650SECRETSHAPEDSENTINEL0123456789',
  akia: 'AKIAW650SECRETSENTINEL',
  pem: '-----BEGIN W650-PRIVATE KEY-----W650_SECRET_SENTINEL',
  bearer: 'Bearer W650_TOKEN_SENTINEL',
});

const REPORT_KEYS = [
  'schema', 'version', 'matrixSchema', 'planDigest', 'digest', 'reportVerified', 'evaluatedAt',
  'verdict', 'ok', 'criticalFailure', 'scenarioCount', 'catalogScenarios', 'coverageComplete',
  'missingCatalogScenarioCount', 'unexpectedScenarioCount', 'duplicateScenarioCount',
  'summary', 'failureCount',
  'failureCodes', 'pendingCount', 'pendingCodes', 'liveTests',
];
const SUMMARY_KEYS = [
  'total', 'passed', 'failed', 'pending', 'blocked', 'criticalTotal', 'criticalPassed',
  'criticalFailed', 'criticalPending', 'criticalBlocked', 'liveTestsPending', 'liveTestsBlocked',
];
const SECTION_KEYS = [
  'wired', 'status', 'statusReasons', 'source', 'corruptionReason', 'evaluationErrorCode',
  'reportStatus', 'verdict', 'report',
];
const SOURCE_KEYS = ['key', 'schema', 'statePresent', 'inputDigest', 'inputIntegrityVerified'];
const CORE_IDS = ['evidenceGate', 'verificationDossier', 'ownerReadinessReport', 'permissionRehearsal', 'faultLab'];
const SAFE_CODE_RE = /^[A-Za-z0-9_.:@-]{1,160}$/;

// ---------------------------------------------------------------------------
// Independent canonical JSON + digest (does not call the wiring digest helper)
// ---------------------------------------------------------------------------
function independentCanonical(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map((item) => independentCanonical(item)).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort(cmp);
    return `{${keys.map((key) => `${JSON.stringify(key)}:${independentCanonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function independentDigest(bundle) {
  const payload = {};
  for (const key of Object.keys(bundle)) if (key !== 'digest') payload[key] = bundle[key];
  return `sha256:${createHash('sha256').update(independentCanonical(payload), 'utf8').digest('hex')}`;
}

// ---------------------------------------------------------------------------
// Own synthetic permission rehearsal fixtures
// ---------------------------------------------------------------------------
const SCOPE = Object.freeze({
  accountId: S.accountId,
  workspaceId: S.workspaceId,
  environmentId: S.environmentId,
  deviceId: S.deviceId,
});

function zeroEffects() {
  return Object.fromEntries(PERMISSION_REHEARSAL_EFFECT_KEYS.map((key) => [key, 0]));
}

function makeAuthorization(scenarioIds = [...PERMISSION_REHEARSAL_SCENARIO_IDS], overrides = {}) {
  return {
    authorizationId: S.authorizationId,
    approvedBy: S.approver,
    issuedAt: NOW - HOUR,
    expiresAt: NOW + 6 * HOUR,
    scenarioIds: [...scenarioIds],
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
    authorizationId: S.authorizationId,
    scope: { ...SCOPE },
    evidence: [{ receiptId: `${S.receiptId}/${scenario.scenarioId}/observation`, kind: S.receiptKind }],
    note: S.observationNote,
    ...overrides,
  };
}

function makeNegativeControl(scenario) {
  const effects = zeroEffects();
  for (const key of scenario.requiredEffects) effects[key] = 1;
  const base = {
    scenarioId: scenario.scenarioId,
    deliberatelyBroken: true,
    outcome: scenario.expectedOutcome,
    reasonCodes: scenario.expectedOutcome === 'deny' ? [...scenario.requiredReasonCodes] : [],
    effects,
    evidence: [{ receiptId: `${S.receiptId}/${scenario.scenarioId}/negative`, kind: S.receiptKind }],
    note: S.observationNote,
  };
  if (scenario.expectedOutcome === 'deny') return { ...base, outcome: 'allow' };
  return { ...base, effects: { ...effects, sensitiveLogEntries: 1 } };
}

function makePlan(scenarioIds = [...PERMISSION_REHEARSAL_SCENARIO_IDS]) {
  return predeclarePermissionRehearsalPlan({ planId: S.planId, scenarioIds }, { now: NOW - 2 * HOUR });
}

function makeBundle(overrides = {}, options = {}) {
  const { planPresent = true, plan = planPresent ? makePlan() : undefined } = options;
  const scenarios = planPresent && plan ? plan.scenarios : PERMISSION_REHEARSAL_SCENARIOS;
  const bundle = {
    schema: SCHEMA,
    version: V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_VERSION,
    observations: scenarios.map((scenario) => makeObservation(scenario)),
    negativeControls: scenarios.map(makeNegativeControl),
    liveTests: [],
    liveAuthorizations: [makeAuthorization(scenarios.map((scenario) => scenario.scenarioId))],
  };
  if (planPresent) bundle.plan = plan;
  Object.assign(bundle, overrides);
  delete bundle.digest;
  bundle.digest = independentDigest(bundle);
  return bundle;
}

// Recompute the bundle digest independently (same semantics: canonical JSON
// of every top-level field except `digest`).
function reseal(bundle) {
  const copy = clone(bundle);
  delete copy.digest;
  copy.digest = independentDigest(copy);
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
  const bundle = makeBundle();
  bundle.observations = bundle.observations.map((observation) => (
    observation.scenarioId === target.scenarioId ? { ...observation, outcome: 'allow' } : observation
  ));
  return reseal(bundle);
}

function pendingBundle() {
  const bundle = makeBundle();
  return reseal({
    ...bundle,
    observations: [],
    negativeControls: PERMISSION_REHEARSAL_SCENARIOS.map(makeNegativeControl),
    liveTests: createPendingLiveTestDispositions({ reason: S.liveReason }),
    liveAuthorizations: [],
  });
}

function blockedBundle() {
  const bundle = makeBundle();
  return reseal({
    ...bundle,
    observations: [],
    negativeControls: PERMISSION_REHEARSAL_SCENARIOS.map(makeNegativeControl),
    liveTests: createPendingLiveTestDispositions({ status: 'blocked', reason: S.liveReason }),
    liveAuthorizations: [],
  });
}

function subsetBundle() {
  const target = PERMISSION_REHEARSAL_SCENARIOS.find((scenario) => scenario.expectedOutcome === 'allow');
  assert.ok(target, 'an allow scenario exists');
  const plan = predeclarePermissionRehearsalPlan({
    planId: `${S.planId}/subset`, scenarioIds: [target.scenarioId],
  }, { now: NOW - 2 * HOUR });
  return { bundle: makeBundle({}, { plan }), target };
}

// ---------------------------------------------------------------------------
// SQLite helpers
// ---------------------------------------------------------------------------
function makeDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return db;
}

function seedRow(db, valueJson, key = KEY) {
  db.prepare(
    'INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?) '
    + 'ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at',
  ).run(key, valueJson, NOW_ISO);
}

function snapshot(db) {
  return db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all();
}

function readAt(db, now = NOW) {
  return createV7QualificationEvidenceReader({ db, now: () => now })();
}

function readRaw(raw) {
  const db = makeDb();
  seedRow(db, raw);
  return readAt(db);
}

function totalChanges(db) {
  return db.prepare('SELECT total_changes() AS n').get().n;
}

// ---------------------------------------------------------------------------
// Independent invariant checker
// ---------------------------------------------------------------------------
function sortedUniqueStrings(values) {
  return [...new Set(values.filter((value) => typeof value === 'string' && value.trim().length > 0))].sort(cmp);
}

function safeCodeList(values) {
  return sortedUniqueStrings(values.filter((value) => typeof value === 'string' && SAFE_CODE_RE.test(value)));
}

function assertNoLeak(value, label = 'response') {
  const text = JSON.stringify(value);
  assert.equal(text.includes('W650'), false, `${label} must not echo any W650 sentinel`);
  for (const scenario of PERMISSION_REHEARSAL_SCENARIOS) {
    assert.equal(text.includes(scenario.title), false, `${label} must not echo the scenario title: ${scenario.title}`);
  }
}

function expectedRehearsalStatusReason(verdict, coverageComplete = true) {
  if (verdict === 'fail') return ['permission_rehearsal_failed'];
  if (verdict === 'pending') return ['permission_rehearsal_pending'];
  if (verdict === 'blocked') return ['permission_rehearsal_blocked'];
  if (verdict === 'pass') return coverageComplete ? [] : ['permission_rehearsal_incomplete_coverage'];
  return ['permission_rehearsal_report_unverified'];
}

// Independently derive full sealed-catalog coverage from the pure report's
// evaluated scenario ids (do not trust the wiring's own field).
function expectedCoverage(pure) {
  const ids = pure.scenarios.map((scenario) => scenario.scenarioId);
  const catalogIds = new Set(PERMISSION_REHEARSAL_SCENARIO_IDS);
  const seen = new Set();
  let unexpectedScenarioCount = 0;
  let duplicateScenarioCount = 0;
  for (const id of ids) {
    if (!catalogIds.has(id)) unexpectedScenarioCount += 1;
    else if (seen.has(id)) duplicateScenarioCount += 1;
    else seen.add(id);
  }
  const catalogScenarios = PERMISSION_REHEARSAL_SCENARIO_IDS.length;
  return {
    catalogScenarios,
    scenarioCount: ids.length,
    coverageComplete: ids.length === catalogScenarios
      && seen.size === catalogScenarios
      && unexpectedScenarioCount === 0
      && duplicateScenarioCount === 0,
    missingCatalogScenarioCount: catalogScenarios - seen.size,
    unexpectedScenarioCount,
    duplicateScenarioCount,
  };
}

// Compare the wiring's compact report with an independent pure evaluation.
function assertMatchesPure(ev, pure, label = 'pure projection') {
  const pr = ev.permissionRehearsal;
  const r = pr.report;
  const coverage = expectedCoverage(pure);
  const fullPass = pure.verdict === 'pass' && coverage.coverageComplete;
  assert.ok(r, `${label}: report exists`);
  assert.equal(pr.wired, true, `${label}: wired true`);
  assert.equal(pr.verdict, pure.verdict, `${label}: verdict`);
  assert.equal(pr.reportStatus, pure.verdict, `${label}: reportStatus`);
  assert.equal(pr.status, fullPass ? 'pass' : 'blocked', `${label}: wrapper status`);
  assert.deepEqual(pr.statusReasons, expectedRehearsalStatusReason(pure.verdict, coverage.coverageComplete), `${label}: statusReasons`);
  assert.equal(pr.corruptionReason, null, `${label}: corruptionReason`);
  assert.equal(pr.evaluationErrorCode, null, `${label}: evaluationErrorCode`);

  assert.deepEqual(Object.keys(r), REPORT_KEYS, `${label}: exact report keys`);
  assert.equal(r.schema, pure.schema === PERMISSION_REHEARSAL_REPORT_SCHEMA ? pure.schema : null, `${label}: schema`);
  assert.equal(r.version, pure.version, `${label}: version`);
  assert.equal(r.matrixSchema, PERMISSION_REHEARSAL_MATRIX_SCHEMA, `${label}: matrix schema`);
  assert.equal(r.planDigest, pure.planDigest, `${label}: planDigest`);
  assert.equal(r.digest, digestV7QualificationPermissionRehearsalReport(pure), `${label}: replay digest`);
  assert.match(r.digest, /^sha256:[0-9a-f]{64}$/, `${label}: digest format`);
  assert.equal(r.reportVerified, true, `${label}: reportVerified`);
  assert.equal(r.evaluatedAt, new Date(pure.evaluatedAt).toISOString(), `${label}: evaluatedAt`);
  assert.equal(r.verdict, pure.verdict, `${label}: report verdict`);
  assert.equal(r.ok, pure.ok, `${label}: ok`);
  assert.equal(r.criticalFailure, pure.criticalFailure, `${label}: criticalFailure`);
  assert.equal(r.scenarioCount, pure.scenarios.length, `${label}: scenarioCount`);
  assert.equal(r.catalogScenarios, coverage.catalogScenarios, `${label}: catalogScenarios`);
  assert.equal(r.coverageComplete, coverage.coverageComplete, `${label}: coverageComplete`);
  assert.equal(r.missingCatalogScenarioCount, coverage.missingCatalogScenarioCount, `${label}: missingCatalogScenarioCount`);
  assert.equal(r.unexpectedScenarioCount, coverage.unexpectedScenarioCount, `${label}: unexpectedScenarioCount`);
  assert.equal(r.duplicateScenarioCount, coverage.duplicateScenarioCount, `${label}: duplicateScenarioCount`);

  assert.deepEqual(Object.keys(r.summary), SUMMARY_KEYS, `${label}: exact summary keys`);
  for (const key of SUMMARY_KEYS) assert.equal(r.summary[key], pure.summary[key], `${label}: summary.${key}`);

  assert.equal(r.failureCount, pure.failures.length, `${label}: failureCount`);
  assert.deepEqual(r.failureCodes, safeCodeList(pure.failures.map((entry) => entry.code)), `${label}: failureCodes`);
  assert.equal(r.pendingCount, pure.pending.length, `${label}: pendingCount`);
  assert.deepEqual(r.pendingCodes, safeCodeList(pure.pending.map((entry) => entry.code)), `${label}: pendingCodes`);
  assert.deepEqual(r.liveTests, {
    pendingCount: pure.summary.liveTestsPending,
    blockedCount: pure.summary.liveTestsBlocked,
    pendingScenarioIds: safeCodeList(pure.liveTests.pending),
    blockedScenarioIds: safeCodeList(pure.liveTests.blocked),
  }, `${label}: liveTests`);

  const core = ev.cores.find((entry) => entry.id === 'permissionRehearsal');
  assert.equal(core.wired, true, `${label}: core wired`);
  assert.equal(core.status, pr.status, `${label}: core status`);
  assert.equal(core.via, 'evaluatePermissionRehearsal', `${label}: core via`);
  assert.deepEqual(core.statusReasons, pr.statusReasons, `${label}: core statusReasons`);
  assert.equal(core.reportStatus, pr.reportStatus, `${label}: core reportStatus`);
  assert.equal(core.verdict, pr.verdict, `${label}: core verdict`);
  assert.equal(core.inputDigest, pr.source.inputDigest, `${label}: core inputDigest`);
  assert.equal(core.planDigest, r.planDigest, `${label}: core planDigest`);
  assert.equal(core.reportDigest, r.digest, `${label}: core reportDigest`);
  assert.deepEqual(core.counts, r.summary, `${label}: core counts`);
  assert.equal(core.failureCount, r.failureCount, `${label}: core failureCount`);
  assert.equal(core.pendingCount, r.pendingCount, `${label}: core pendingCount`);
  assert.deepEqual(core.failureCodes, r.failureCodes, `${label}: core failureCodes`);
  assert.deepEqual(core.pendingCodes, r.pendingCodes, `${label}: core pendingCodes`);
  assert.equal(core.catalogScenarios, coverage.catalogScenarios, `${label}: core catalogScenarios`);
  assert.equal(core.scenarioCount, coverage.scenarioCount, `${label}: core scenarioCount`);
  assert.equal(core.coverageComplete, coverage.coverageComplete, `${label}: core coverageComplete`);
  assert.equal(core.missingCatalogScenarioCount, coverage.missingCatalogScenarioCount, `${label}: core missingCatalogScenarioCount`);
  assert.equal(core.unexpectedScenarioCount, coverage.unexpectedScenarioCount, `${label}: core unexpectedScenarioCount`);
  assert.equal(core.duplicateScenarioCount, coverage.duplicateScenarioCount, `${label}: core duplicateScenarioCount`);
  assert.equal(core.corruptionReason, null, `${label}: core corruptionReason`);
  assert.equal(core.evaluationErrorCode, null, `${label}: core evaluationErrorCode`);
}

function assertRehearsalSection(ev, label = 'permissionRehearsal section') {
  const pr = ev.permissionRehearsal;
  assert.deepEqual(Object.keys(pr), SECTION_KEYS, `${label}: exact section keys`);
  assert.deepEqual(Object.keys(pr.source), SOURCE_KEYS, `${label}: exact source keys`);
  assert.equal(pr.source.key, KEY, `${label}: state key`);
  assert.equal(pr.source.schema, SCHEMA, `${label}: input schema`);
  assert.equal(typeof pr.wired, 'boolean', `${label}: wired boolean`);
  assert.ok(V7_QUALIFICATION_EVIDENCE_STATUSES.includes(pr.status), `${label}: status enum`);
  assert.ok(Array.isArray(pr.statusReasons), `${label}: reasons array`);
  assert.ok(pr.statusReasons.every((reason) => typeof reason === 'string' && reason.length > 0), `${label}: reason strings`);
  assert.deepEqual([...pr.statusReasons].sort(cmp), [...new Set(pr.statusReasons)].sort(cmp), `${label}: reasons unique`);

  if (pr.status === 'not_run') {
    assert.equal(pr.wired, false, `${label}: absent => unwired`);
    assert.equal(pr.status, 'not_run', `${label}: absent => not_run`);
    assert.deepEqual(pr.statusReasons, ['no_permission_rehearsal_input'], `${label}: absent reason`);
    assert.equal(pr.report, null, `${label}: absent report null`);
    assert.equal(pr.reportStatus, null, `${label}: absent reportStatus null`);
    assert.equal(pr.verdict, null, `${label}: absent verdict null`);
    assert.equal(pr.source.inputDigest, null, `${label}: absent digest null`);
    assert.equal(pr.source.inputIntegrityVerified, false, `${label}: absent integrity false`);
    assert.equal(pr.corruptionReason, null, `${label}: absent corruption null`);
    assert.equal(pr.evaluationErrorCode, null, `${label}: absent error code null`);
  } else if (pr.wired === true) {
    assert.ok(pr.status === 'pass' || pr.status === 'blocked', `${label}: wired status`);
    assert.equal(pr.source.inputIntegrityVerified, true, `${label}: wired integrity true`);
    assert.ok(pr.report && typeof pr.report === 'object', `${label}: wired report present`);
    assert.equal(pr.report.reportVerified, true, `${label}: wired report verified`);
    assert.equal(pr.reportStatus, pr.verdict, `${label}: wired verdict/reportStatus`);
    const coverageComplete = pr.report.coverageComplete === true;
    assert.equal(pr.status, pr.verdict === 'pass' && coverageComplete ? 'pass' : 'blocked', `${label}: wired status mapping`);
    assert.deepEqual(pr.statusReasons, expectedRehearsalStatusReason(pr.verdict, coverageComplete), `${label}: wired reasons`);
    assert.equal(pr.corruptionReason, null, `${label}: wired corruption null`);
    assert.equal(pr.evaluationErrorCode, null, `${label}: wired error code null`);
    assert.equal(pr.report.verdict, pr.verdict, `${label}: report verdict agrees`);
    assert.deepEqual(Object.keys(pr.report), REPORT_KEYS, `${label}: report keys`);
    assert.deepEqual(Object.keys(pr.report.summary), SUMMARY_KEYS, `${label}: summary keys`);
    assert.equal(pr.report.scenarioCount, pr.report.summary.total, `${label}: scenarioCount == total`);
    assert.equal(pr.report.catalogScenarios, PERMISSION_REHEARSAL_SCENARIOS.length, `${label}: catalogScenarios`);
    assert.equal(pr.report.coverageComplete, pr.report.scenarioCount === pr.report.catalogScenarios
      && pr.report.missingCatalogScenarioCount === 0
      && pr.report.unexpectedScenarioCount === 0
      && pr.report.duplicateScenarioCount === 0, `${label}: coverageComplete agrees`);
  } else {
    assert.equal(pr.status, 'blocked', `${label}: unwired corrupt => blocked`);
    assert.equal(pr.report, null, `${label}: corrupt report null`);
    assert.equal(pr.reportStatus, null, `${label}: corrupt reportStatus null`);
    assert.equal(pr.verdict, null, `${label}: corrupt verdict null`);
    assert.equal(typeof pr.corruptionReason, 'string', `${label}: corrupt reason present`);
    const integrityExpected = ['plan_invalid', 'evaluate_failed', 'report_unverified'].includes(pr.corruptionReason);
    assert.equal(pr.source.inputIntegrityVerified, integrityExpected, `${label}: corrupt integrity agrees with stage`);
    const expectedReason = pr.corruptionReason === 'evaluate_failed'
      ? 'permission_rehearsal_evaluation_failed'
      : pr.corruptionReason === 'report_unverified'
        ? 'permission_rehearsal_report_unverified'
        : 'permission_rehearsal_unreadable';
    assert.deepEqual(pr.statusReasons, [expectedReason], `${label}: corrupt fixed reason`);
  }

  const core = ev.cores.find((entry) => entry.id === 'permissionRehearsal');
  assert.ok(core, `${label}: core present`);
  assert.equal(core.wired, pr.wired, `${label}: core wired agrees`);
  assert.equal(core.status, pr.status, `${label}: core status agrees`);
  assert.deepEqual(core.statusReasons, pr.statusReasons, `${label}: core reasons agree`);
  assert.equal(core.reportStatus, pr.reportStatus, `${label}: core reportStatus agrees`);
  assert.equal(core.verdict, pr.verdict, `${label}: core verdict agrees`);
  assert.equal(core.inputDigest ?? null, pr.source.inputDigest ?? null, `${label}: core inputDigest agrees`);
  assert.equal(core.corruptionReason, pr.corruptionReason, `${label}: core corruption agrees`);
  assert.equal(core.evaluationErrorCode, pr.evaluationErrorCode, `${label}: core error code agrees`);
}

function lifecycleReasonsOf(ev) {
  if (ev.summary.lifecycleRunCount === 0) return ['no_lifecycle_runs'];
  const reasons = new Set();
  if (ev.lifecycleRuns.some((run) => run.verdict !== 'pass')) reasons.add('lifecycle_evidence_blocked');
  if (ev.lifecycleRuns.some((run) => typeof run.errorCode === 'string')) reasons.add('lifecycle_run_unreadable');
  if (ev.summary.omittedRunCount > 0) reasons.add('lifecycle_runs_omitted');
  if (ev.summary.evaluatedRunCount === 0) reasons.add('lifecycle_evidence_not_evaluated');
  return [...reasons].sort(cmp);
}

function expectedOverall(ev) {
  const reasonSet = new Set();
  for (const reason of [
    ...lifecycleReasonsOf(ev),
    ...ev.ownerReadiness.statusReasons,
    ...ev.verificationDossier.statusReasons,
    ...ev.permissionRehearsal.statusReasons,
    ...ev.faultLab.statusReasons,
  ]) if (typeof reason === 'string' && reason.length > 0) reasonSet.add(reason);

  const lifecycleEvaluated = ev.summary.lifecycleRunCount > 0;
  const ownerEvaluated = ev.ownerReadiness.status !== 'not_run';
  const dossierEvaluated = ev.verificationDossier.status !== 'not_run';
  const rehearsalEvaluated = ev.permissionRehearsal.status !== 'not_run';
  const faultLabEvaluated = ev.faultLab.status !== 'not_run';
  if (!lifecycleEvaluated && !ownerEvaluated && !dossierEvaluated && !rehearsalEvaluated
    && !faultLabEvaluated) {
    return { status: 'not_run', statusReasons: [...reasonSet].sort(cmp) };
  }
  const rehearsalCoverageComplete = ev.permissionRehearsal.report !== null
    && ev.permissionRehearsal.report.coverageComplete === true
    && ev.permissionRehearsal.report.catalogScenarios === 68
    && ev.permissionRehearsal.report.scenarioCount === 68;
  const faultLabCoverageComplete = ev.faultLab.report !== null
    && ev.faultLab.report.coverageComplete === true
    && ev.faultLab.report.catalogScenarios === 9
    && ev.faultLab.report.catalogInvariants === 9
    && ev.faultLab.report.catalogCriteria === 31
    && ev.faultLab.report.catalogCriticalCriteria === 31
    && ev.faultLab.report.scenarioCount === 9
    && ev.faultLab.report.invariantCount === 9
    && ev.faultLab.report.criterionCount === 31
    && ev.faultLab.report.criticalCriteriaCount === 31;
  if (rehearsalEvaluated && ev.permissionRehearsal.status === 'pass' && !rehearsalCoverageComplete) {
    reasonSet.add('permission_rehearsal_incomplete_coverage');
  }
  if (faultLabEvaluated && ev.faultLab.status === 'pass' && !faultLabCoverageComplete) {
    reasonSet.add('fault_lab_incomplete_coverage');
  }
  const lifecyclePass = lifecycleEvaluated && lifecycleReasonsOf(ev).length === 0;
  if (lifecyclePass && ev.ownerReadiness.status === 'pass'
    && dossierEvaluated && ev.verificationDossier.status === 'pass'
    && rehearsalEvaluated && ev.permissionRehearsal.status === 'pass' && rehearsalCoverageComplete
    && faultLabEvaluated && ev.faultLab.status === 'pass' && faultLabCoverageComplete) {
    return { status: 'pass', statusReasons: [] };
  }
  if (reasonSet.size === 0) reasonSet.add('wired_cores_incomplete');
  return { status: 'blocked', statusReasons: [...reasonSet].sort(cmp) };
}

function assertBundleInvariants(ev, label = 'evidence') {
  assert.equal(ev.schema, V7_QUALIFICATION_EVIDENCE_SCHEMA, `${label}: schema`);
  assert.equal(ev.version, V7_QUALIFICATION_EVIDENCE_VERSION, `${label}: version`);
  assert.equal(ev.readOnly, true, `${label}: readOnly`);
  assert.equal(ev.autoApply, false, `${label}: autoApply`);
  assert.equal(ev.scope, V7_QUALIFICATION_EVIDENCE_SCOPE, `${label}: scope`);
  assert.equal(typeof ev.evaluatedAt, 'string', `${label}: evaluatedAt`);
  assert.equal(Number.isNaN(Date.parse(ev.evaluatedAt)), false, `${label}: evaluatedAt parses`);
  assert.ok(V7_QUALIFICATION_EVIDENCE_STATUSES.includes(ev.status), `${label}: status enum`);
  assert.deepEqual([...ev.statusReasons].sort(cmp), [...new Set(ev.statusReasons)].sort(cmp), `${label}: top reasons sorted unique`);
  assert.ok(ev.statusReasons.every((reason) => typeof reason === 'string' && reason.length > 0), `${label}: top reasons strings`);

  assert.equal(ev.cores.length, 5, `${label}: five cores`);
  assert.deepEqual(ev.cores.map((core) => core.id), CORE_IDS, `${label}: core ids exact`);
  const byId = Object.fromEntries(ev.cores.map((core) => [core.id, core]));
  assert.equal(byId.faultLab.wired, false, `${label}: faultLab not_run without a persisted row`);
  assert.equal(byId.faultLab.status, 'not_run', `${label}: faultLab not_run`);
  assert.deepEqual(byId.faultLab.statusReasons, ['no_fault_lab_input'], `${label}: faultLab absent reason`);
  assert.deepEqual(byId.faultLab.sizes, {
    scenarios: FAULT_LAB_SCENARIO_IDS.length,
    invariants: FAULT_LAB_INVARIANT_IDS.length,
    criticalCriteria: FAULT_LAB_CRITICAL_CRITERIA,
  }, `${label}: faultLab sizes honest`);
  assert.deepEqual(byId.permissionRehearsal.sizes, {
    scenarios: PERMISSION_REHEARSAL_SCENARIOS.length,
    verdicts: [...PERMISSION_REHEARSAL_STATUSES],
  }, `${label}: permissionRehearsal sizes honest`);
  assert.equal(byId.permissionRehearsal.via, 'evaluatePermissionRehearsal', `${label}: via`);
  assert.equal(byId.permissionRehearsal.schema, PERMISSION_REHEARSAL_REPORT_SCHEMA, `${label}: core schema`);
  assert.equal(byId.permissionRehearsal.version, PERMISSION_REHEARSAL_VERSION, `${label}: core version`);

  assertRehearsalSection(ev, label);

  assert.deepEqual(ev.limitations, [...V7_QUALIFICATION_EVIDENCE_LIMITATIONS], `${label}: limitations fixed`);
  assert.ok(Array.isArray(ev.gaps), `${label}: gaps array`);
  assert.equal(ev.gaps.length, 5, `${label}: five gaps`);
  assert.ok(ev.gaps.some((line) => /^permissionRehearsal: wired only when/.test(line)), `${label}: rehearsal gap`);
  assert.ok(ev.gaps.some((line) => /^faultLab: wired only when/.test(line)), `${label}: faultLab gap`);
  assert.equal(ev.provenance.permissionRehearsalStateKey, KEY, `${label}: provenance key`);
  assert.equal(ev.provenance.permissionRehearsalStateSchema, SCHEMA, `${label}: provenance schema`);
  assert.equal(ev.provenance.permissionRehearsalDigest, 'sha256_canonical_json_without_digest', `${label}: provenance digest marker`);
  assert.deepEqual(ev.provenance.requestReads, [], `${label}: no request reads`);
  assert.equal(ev.provenance.maxRuns, V7_QUALIFICATION_EVIDENCE_MAX_RUNS, `${label}: maxRuns`);
  assert.equal(ev.provenance.clock, 'injected_runtime_clock', `${label}: injected clock`);

  const overall = expectedOverall(ev);
  assert.equal(ev.status, overall.status, `${label}: overall status`);
  assert.deepEqual(ev.statusReasons, overall.statusReasons, `${label}: overall reasons`);
}

// ===========================================================================
// T1 — absent exact row + lookalike keys: not_run, SELECT-only, no seeding
// ===========================================================================
test('W650 absent exact row + lookalike keys: not_run/unwired report null, only the exact row is read, SELECT-only, no seeding', () => {
  const db = makeDb();
  const lookalikes = [
    'v7.qualification.permissionRehearsal.v10',
    'v7.qualification.permissionRehearsal.v1.backup',
    'v7.qualification.permissionRehearsal.v1 ',
    ' v7.qualification.permissionRehearsal.v1',
    'V7.QUALIFICATION.PERMISSIONREHEARSAL.V1',
    'v7.qualification.permissionRehearsal',
    'v7.qualification.permissionRehearsal.v1.extra',
  ];
  for (const key of lookalikes) seedRow(db, JSON.stringify(makeBundle()), key);
  const before = JSON.stringify(snapshot(db));
  const changesBefore = totalChanges(db);

  const gets = [];
  const sqls = [];
  const tracing = {
    prepare(sql) {
      sqls.push(sql);
      const statement = db.prepare(sql);
      return {
        get(...args) {
          gets.push({ sql, args });
          return statement.get(...args);
        },
        all(...args) { return statement.all(...args); },
      };
    },
  };
  const bundle = createV7QualificationEvidenceReader({ db: tracing, now: () => NOW })();

  assert.equal(bundle.permissionRehearsal.wired, false);
  assert.equal(bundle.permissionRehearsal.status, 'not_run');
  assert.deepEqual(bundle.permissionRehearsal.statusReasons, ['no_permission_rehearsal_input']);
  assert.equal(bundle.permissionRehearsal.report, null);
  assert.equal(bundle.permissionRehearsal.reportStatus, null);
  assert.equal(bundle.permissionRehearsal.verdict, null);
  assert.equal(bundle.permissionRehearsal.corruptionReason, null);
  assert.equal(bundle.permissionRehearsal.evaluationErrorCode, null);
  assert.deepEqual(bundle.permissionRehearsal.source, {
    key: KEY,
    schema: SCHEMA,
    statePresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
  });
  assert.equal(bundle.cores.find((core) => core.id === 'permissionRehearsal').wired, false);
  assert.equal(bundle.cores.find((core) => core.id === 'permissionRehearsal').status, 'not_run');
  assert.ok(sqls.length > 0);
  for (const sql of sqls) assert.match(sql.trim(), /^SELECT\b/i, `only SELECT SQL: ${sql}`);
  assert.ok(
    gets.some(({ sql, args }) => sql === 'SELECT value_json FROM workforce_settings WHERE key = ?'
      && args.length === 1 && args[0] === KEY),
    'the exact state key was queried',
  );
  assert.equal(sqls.some((sql) => /permissionRehearsal\.v10|permissionRehearsal\.v1\s|permissionRehearsal\.v1\./i.test(sql)), false);

  assertBundleInvariants(bundle, 'absent+lookalike');
  assert.equal(bundle.status, 'not_run');
  assert.deepEqual(bundle.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'no_verification_dossier_input',
  ]);
  assert.equal(JSON.stringify(snapshot(db)), before, 'no row seeded, repaired or dropped');
  assert.equal(totalChanges(db), changesBefore, 'the reader performs no SQLite write');
  assert.deepEqual(readAt(db), bundle, 'repeated read is deterministic');
  assert.equal(JSON.stringify(snapshot(db)), before);
});

// ===========================================================================
// T2 — digest contract: independent sha256(canonicalJson(without digest))
// ===========================================================================
test('W650 input digest contract: independent sha256(canonicalJson(without digest)), order-independent, every field covered, strict format', () => {
  const valid = makeBundle();
  assert.equal(valid.digest, independentDigest(valid), 'fixture digest is computed independently');
  assert.equal(digestV7QualificationPermissionRehearsalInput(valid), independentDigest(valid));
  assert.match(valid.digest, /^sha256:[0-9a-f]{64}$/);

  // The digest excludes only the top-level digest field.
  assert.equal(
    digestV7QualificationPermissionRehearsalInput({ ...valid, digest: `sha256:${'0'.repeat(64)}` }),
    valid.digest,
    'the own digest value is not part of the payload',
  );
  assert.notEqual(digestV7QualificationPermissionRehearsalInput({ ...valid, digest: undefined }), undefined);

  // Key order independence (text reordering only; digest stays valid).
  const reordered = Object.fromEntries(Object.entries(clone(valid)).reverse());
  assert.equal(digestV7QualificationPermissionRehearsalInput(reordered), valid.digest);

  // Every content edit moves the digest: observations, plan, live auths,
  // nested extras, and top-level extras.
  const mutations = [
    ['observation outcome', (b) => { b.observations[0].outcome = b.observations[0].outcome === 'allow' ? 'deny' : 'allow'; }],
    ['observation nested note', (b) => { b.observations[0].note = `${S.observationNote}/changed`; }],
    ['observation effects', (b) => { b.observations[0].effects.paidCalls = (b.observations[0].effects.paidCalls ?? 0) + 1; }],
    ['negative control', (b) => { b.negativeControls[0].deliberatelyBroken = false; }],
    ['live tests', (b) => { b.liveTests = [{ scenarioId: PERMISSION_REHEARSAL_SCENARIO_IDS[0], status: 'pending', reason: 'x' }]; }],
    ['live authorization approver', (b) => { b.liveAuthorizations[0].approvedBy = 'changed'; }],
    ['live authorization scope', (b) => { b.liveAuthorizations[0].scope.accountId = 'changed'; }],
    ['plan planId', (b) => { b.plan.planId = 'changed'; }],
    ['plan predeclaredAt', (b) => { b.plan.predeclaredAt = b.plan.predeclaredAt - 1; }],
    ['nested plan scenario', (b) => { b.plan.scenarios[0].critical = !b.plan.scenarios[0].critical; }],
    ['extra top-level key', (b) => { b.extra = S.extra; }],
  ];
  for (const [label, mutate] of mutations) {
    const copy = clone(valid);
    mutate(copy);
    assert.notEqual(digestV7QualificationPermissionRehearsalInput(copy), valid.digest, `digest must change: ${label}`);
  }

  assert.throws(() => digestV7QualificationPermissionRehearsalInput(null), TypeError);
  assert.throws(() => digestV7QualificationPermissionRehearsalInput([]), TypeError);
  assert.throws(() => digestV7QualificationPermissionRehearsalInput('x'), TypeError);

  // A row sealed with the independent digest is accepted; a post-digest edit
  // is rejected with the fixed mismatch reason.
  const { bundle } = (() => { const db = makeDb(); seedRow(db, JSON.stringify(valid)); return { bundle: readAt(db) }; })();
  assert.equal(bundle.permissionRehearsal.wired, true);
  assert.equal(bundle.permissionRehearsal.status, 'pass');
  assert.equal(bundle.permissionRehearsal.source.inputDigest, valid.digest);

  const tampered = clone(valid);
  tampered.observations[0].note = S.digestTamper;
  const mismatch = readRaw(JSON.stringify(tampered));
  assert.equal(mismatch.permissionRehearsal.wired, false);
  assert.equal(mismatch.permissionRehearsal.corruptionReason, 'input_digest_mismatch');
  assert.equal(mismatch.permissionRehearsal.source.inputDigest, valid.digest);

  // Report digest is deterministic too, moves on any report field edit.
  const pure = evaluatePermissionRehearsal(pureInputOf(valid), { now: NOW });
  const reportDigest = digestV7QualificationPermissionRehearsalReport(pure);
  assert.match(reportDigest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(reportDigest, digestV7QualificationPermissionRehearsalReport(evaluatePermissionRehearsal(pureInputOf(valid), { now: NOW })));
  assert.notEqual(
    digestV7QualificationPermissionRehearsalReport({ ...pure, verdict: pure.verdict === 'pass' ? 'fail' : 'pass' }),
    reportDigest,
  );
  assert.throws(() => digestV7QualificationPermissionRehearsalReport(null), TypeError);
});

// ===========================================================================
// T3 — valid sealed pass bundle: sanitized summary, descriptor, provenance
// ===========================================================================
test('W650 valid sealed bundle → wired true/pass, sanitized compact report equals pure projection, honest sizes/limitations/provenance, read-only', () => {
  const valid = makeBundle();
  const pure = evaluatePermissionRehearsal(pureInputOf(valid), { now: NOW });
  assert.equal(pure.verdict, 'pass');

  const db = makeDb();
  seedRow(db, JSON.stringify(valid));
  const before = JSON.stringify(snapshot(db));
  const changesBefore = totalChanges(db);
  const ev = readAt(db);
  assertBundleInvariants(ev, 'valid pass');
  assertMatchesPure(ev, pure, 'valid pass');

  const pr = ev.permissionRehearsal;
  assert.equal(pr.wired, true);
  assert.equal(pr.status, 'pass');
  assert.deepEqual(pr.statusReasons, []);
  assert.equal(pr.reportStatus, 'pass');
  assert.equal(pr.verdict, 'pass');
  assert.equal(pr.corruptionReason, null);
  assert.equal(pr.evaluationErrorCode, null);
  assert.deepEqual(pr.source, {
    key: KEY,
    schema: SCHEMA,
    statePresent: true,
    inputDigest: valid.digest,
    inputIntegrityVerified: true,
  });
  assert.equal(pr.report.scenarioCount, 68);
  assert.equal(pr.report.summary.total, 68);
  assert.equal(pr.report.summary.passed, 68);
  assert.equal(pr.report.summary.criticalPassed, 68);
  assert.equal(pr.report.failureCount, 0);
  assert.equal(pr.report.pendingCount, 0);
  assert.deepEqual(pr.report.liveTests, {
    pendingCount: 0, blockedCount: 0, pendingScenarioIds: [], blockedScenarioIds: [],
  });

  const core = ev.cores.find((entry) => entry.id === 'permissionRehearsal');
  assert.equal(core.sizes.scenarios, 68);
  assert.equal(core.sizes.scenarios, pure.scenarios.length);
  assert.deepEqual(core.sizes.verdicts, [...PERMISSION_REHEARSAL_STATUSES]);
  assert.match(core.note, /Evaluated from the verified persisted/);
  const faultLab = ev.cores.find((entry) => entry.id === 'faultLab');
  assert.equal(faultLab.wired, false);
  assert.equal(faultLab.status, 'not_run');
  assert.equal(faultLab.sizes.criticalCriteria, FAULT_LAB_CRITICAL_CRITERIA);

  // Sanitized response: no sentinel, no scenario title, no authorization
  // record, no observation/evidence payload.
  assertNoLeak(ev, 'valid pass');
  const text = JSON.stringify(ev);
  assert.equal(text.includes(S.planId), false);
  assert.equal(text.includes(S.authorizationId), false);
  assert.equal(text.includes(S.approver), false);
  assert.equal(text.includes(S.accountId), false);
  assert.equal(text.includes(S.receiptId), false);
  assert.equal(text.includes(JSON.stringify(valid.observations[0])), false);
  assert.equal(text.includes(JSON.stringify(valid.liveAuthorizations[0])), false);
  assert.ok(text.includes('"permissionRehearsal"'));

  // Honest limits / gaps / provenance.
  const limitations = ev.limitations.join('\n');
  assert.ok(limitations.includes('all five wired cores to be evaluated'));
  assert.equal(limitations.includes('faultLab is reported not wired'), false);
  assert.ok(limitations.includes('faultLab full-catalog coverage'));
  assert.ok(/optional sealed plan/.test(limitations));
  assert.ok(/unkeyed SHA-256 canonical-JSON integrity digest/.test(limitations));
  assert.ok(/no live test is executed and no authorization is granted/.test(limitations));
  assert.ok(/no producer route or UI for that row yet/.test(limitations));
  assert.ok(/A LOCAL writer who can rewrite the row and recompute the digest is not detected/.test(limitations));
  assert.equal(/all three wired cores/.test(limitations), false);
  assert.ok(ev.gaps.some((line) => line.includes('no producer route or UI for that row yet')));
  assert.equal(
    ev.provenance.source,
    'persisted_v7_lifecycle_runs_qualification_state_dossier_permission_rehearsal_and_fault_lab_input',
  );
  assert.equal(ev.provenance.evaluatedAt, NOW_ISO);
  assert.equal(ev.provenance.verificationDossierStateKey, V7_QUALIFICATION_DOSSIER_STATE_KEY);
  assert.equal(ev.provenance.verificationDossierStateSchema, V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA);

  // Overall blocked: a passing permissionRehearsal core alone cannot pass; no reasons are
  // contributed by the passing rehearsal core.
  assert.equal(ev.status, 'blocked');
  assert.deepEqual(ev.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_qualification_plans', 'no_verification_dossier_input',
  ]);

  // Read-only + deterministic.
  assert.equal(JSON.stringify(snapshot(db)), before);
  assert.equal(totalChanges(db), changesBefore, 'reader issues no SQLite write');
  assert.deepEqual(readAt(db), ev, 'same clock => byte-identical evidence');
  assert.equal(JSON.stringify(snapshot(db)), before);

  // The optional plan omission is the full sealed catalog and reads as pass.
  const noPlan = makeBundle({}, { planPresent: false });
  assert.equal(Object.prototype.hasOwnProperty.call(noPlan, 'plan'), false);
  const noPlanPure = evaluatePermissionRehearsal(pureInputOf(noPlan), { now: NOW });
  assert.equal(noPlanPure.verdict, 'pass');
  const noPlanEv = readRaw(JSON.stringify(noPlan));
  assertBundleInvariants(noPlanEv, 'no plan');
  assertMatchesPure(noPlanEv, noPlanPure, 'no plan');
  assert.equal(noPlanEv.permissionRehearsal.report.planDigest, null);
  assert.equal(noPlanEv.cores.find((core) => core.id === 'permissionRehearsal').planDigest, null);
  assert.equal(noPlanEv.permissionRehearsal.report.scenarioCount, 68);
});

// ===========================================================================
// T4 — tamper / corrupt / duplicate / prototype matrix
// ===========================================================================
test('W650 tamper matrix: digest recompute with malformed plan, extra keys, duplicate + escaped duplicate members, prototype keys, malformed JSON, absent/corrupt values all block without repair', () => {
  const valid = makeBundle();
  const text = JSON.stringify(valid);
  const mutated = (mutate) => {
    const copy = clone(valid);
    mutate(copy);
    delete copy.digest;
    return JSON.stringify(reseal(copy));
  };
  const cases = [];
  const add = (label, raw, reason, extra = {}) => cases.push({ label, raw, reason, ...extra });

  add('malformed JSON', `{"schema": "${S.rawCorrupt}"`, 'input_parse');
  add('JSON array', JSON.stringify([S.extra]), 'input_schema');
  add('wrong schema', mutated((b) => { b.schema = 'shall.wrong.v1'; }), 'input_schema');
  add('wrong version', mutated((b) => { b.version = 2; }), 'input_schema');
  add('missing observations key', mutated((b) => { delete b.observations; }), 'input_schema');
  add('observations not an array', mutated((b) => { b.observations = {}; }), 'input_schema');
  add('missing liveAuthorizations key', mutated((b) => { delete b.liveAuthorizations; }), 'input_schema');
  add('liveAuthorizations not an array', mutated((b) => { b.liveAuthorizations = 'x'; }), 'input_schema');
  add('liveTests not an array', mutated((b) => { b.liveTests = {}; }), 'input_schema');
  add('plan present but null', mutated((b) => { b.plan = null; }), 'input_schema');
  add('extra top-level key (even with a valid recomputed digest)', mutated((b) => { b.extra = S.extra; }), 'input_schema');
  add('missing digest', (() => { const c = clone(valid); delete c.digest; return JSON.stringify(c); })(), 'input_digest');
  add('malformed digest', JSON.stringify({ ...valid, digest: `sha256:${S.badDigest}` }), 'input_digest');
  add('digest mismatch after post-seal edit', JSON.stringify({
    ...valid, liveAuthorizations: [{ ...valid.liveAuthorizations[0], approvedBy: S.digestTamper }],
  }), 'input_digest_mismatch');
  add('digest recomputed with malformed plan: predeclaredAt string', mutated((b) => { b.plan.predeclaredAt = S.planTime; }), 'plan_invalid',
    { integrity: true, errorCode: 'permissionRehearsal/invalid-plan' });
  add('digest recomputed with malformed plan: empty scenarios', mutated((b) => { b.plan.scenarios = []; }), 'plan_invalid',
    { integrity: true, errorCode: 'permissionRehearsal/invalid-plan' });
  add('digest recomputed with plan unknown scenario id', mutated((b) => { b.plan.scenarios[0].scenarioId = S.unknownScenario; }), 'plan_invalid',
    { integrity: true, errorCode: 'permissionRehearsal/unknown-scenario' });
  add('digest recomputed with tampered plan expectation', mutated((b) => {
    b.plan.scenarios[0].expectedOutcome = b.plan.scenarios[0].expectedOutcome === 'allow' ? 'deny' : 'allow';
  }), 'plan_invalid', { integrity: true, errorCode: 'permissionRehearsal/plan-tampered' });
  add('digest recomputed with extra plan key', mutated((b) => { b.plan.extra = S.planExtra; }), 'plan_invalid',
    { integrity: true, errorCode: 'permissionRehearsal/invalid-plan' });
  add('digest recomputed with plan digest tampered', mutated((b) => { b.plan.digest = `sha256:${'0'.repeat(64)}`; }), 'plan_invalid',
    { integrity: true, errorCode: 'permissionRehearsal/plan-digest-mismatch' });
  add('digest recomputed with pure evaluate throw', mutated((b) => { b.observations = [S.evalThrow]; }), 'evaluate_failed',
    { integrity: true, errorCode: 'permissionRehearsal/invalid-input' });

  // Duplicate JSON object member names (plain, escaped, nested, shadowed last-wins).
  add('duplicate top-level member (plain)', text.replace('"version":1', '"version":1,"version":1'), 'input_duplicate_member');
  add('duplicate top-level member (escaped name)', text.replace('"version":1', '"\\u0076ersion":1,"version":1'), 'input_duplicate_member');
  add('duplicate nested plan scenario member', text.replace(
    `"scenarioId":${JSON.stringify(valid.plan.scenarios[0].scenarioId)}`,
    `"scenarioId":${JSON.stringify(valid.plan.scenarios[0].scenarioId)},"scenarioId":${JSON.stringify(valid.plan.scenarios[0].scenarioId)}`,
  ), 'input_duplicate_member');
  add('duplicate nested observation effect member (escaped name)', text.replace(
    '"localReads":0', '"localReads":0,"\\u006cocalReads":0',
  ), 'input_duplicate_member');
  add('duplicate live authorization approver (escaped name)', text.replace(
    '"approvedBy":', `"approvedBy":${JSON.stringify(S.duplicateDecoy)},"\\u0061pprovedBy":`,
  ), 'input_duplicate_member');
  {
    const tamperedPlan = clone(valid.plan);
    tamperedPlan.scenarios[0].expectedOutcome = tamperedPlan.scenarios[0].expectedOutcome === 'allow' ? 'deny' : 'allow';
    add('duplicate plan member where the last (valid) one would win', text.replace(
      '"plan":', `"plan":${JSON.stringify(tamperedPlan)},"plan":`,
    ), 'input_duplicate_member');
  }
  add('malformed JSON with a repeated member name (malformed wins)', `${text.slice(0, -1)},"version":1,}`, 'input_parse');

  // Raw top-level __proto__ member: must not pollute and must be refused.
  {
    const pollutedRaw = `${text.slice(0, -1)},"__proto__":{"polluted":${JSON.stringify(S.proto)}}}`;
    add('raw top-level __proto__ member', pollutedRaw, 'input_schema');
  }

  for (const item of cases) {
    const db = makeDb();
    seedRow(db, item.raw);
    const before = JSON.stringify(snapshot(db));
    const ev = readAt(db);
    const pr = ev.permissionRehearsal;
    const core = ev.cores.find((entry) => entry.id === 'permissionRehearsal');
    const label = `tamper: ${item.label}`;

    assert.equal(ev.status, 'blocked', label);
    assert.equal(pr.wired, false, label);
    assert.equal(pr.status, 'blocked', label);
    assert.equal(pr.report, null, label);
    assert.equal(pr.reportStatus, null, label);
    assert.equal(pr.verdict, null, label);
    assert.equal(pr.source.statePresent, true, label);
    assert.equal(pr.corruptionReason, item.reason, label);
    assert.equal(core.wired, false, label);
    assert.equal(core.status, 'blocked', label);
    assert.equal(core.corruptionReason, item.reason, label);
    assert.equal(core.reportDigest, null, label);
    assert.equal(core.verdict, null, label);
    assert.equal(core.counts, null, label);
    assert.equal(core.failureCount, null, label);
    assert.equal(core.pendingCount, null, label);
    assert.equal(core.planDigest, null, label);
    if (item.integrity === true) {
      assert.equal(pr.source.inputIntegrityVerified, true, label);
      assert.equal(pr.evaluationErrorCode, item.errorCode, label);
    } else {
      assert.equal(pr.source.inputIntegrityVerified, false, label);
      assert.equal(pr.evaluationErrorCode, null, label);
    }
    assert.equal(core.evaluationErrorCode, pr.evaluationErrorCode, label);

    assertBundleInvariants(ev, label);
    assertNoLeak(ev, label);
    assert.equal(JSON.stringify(snapshot(db)), before, `${label}: row byte-identical`);
    assert.deepEqual(readAt(db), ev, `${label}: deterministic`);
    assert.equal(Object.prototype.polluted, undefined, `${label}: no Object.prototype pollution`);
    assert.equal(({}).polluted, undefined, `${label}: no prototype inheritance`);
  }

  // Nested __proto__ in an observation effects object cannot inject effect
  // counters or elevate the verdict.
  {
    const validProto = clone(valid);
    validProto.observations[0].effects = { ["__proto__"]: { localReads: 1, paidCalls: 99 } };
    // JSON round-trip keeps the own __proto__ member written as a literal key.
    const rawProto = JSON.stringify(reseal(validProto));
    const ev = readRaw(rawProto);
    assert.equal(ev.permissionRehearsal.wired, true);
    assert.notEqual(ev.permissionRehearsal.status, 'pass');
    assert.equal(ev.status, 'blocked');
    assert.equal(Object.prototype.polluted, undefined);
    assertNoLeak(ev, 'nested __proto__');
    assertBundleInvariants(ev, 'nested __proto__');
  }

  // A failing state SELECT is contained to permissionRehearsal and is not a
  // reason to take down the other cores.
  {
    const db = makeDb();
    seedRow(db, JSON.stringify(valid));
    const trapped = {
      prepare(sql) {
        const statement = db.prepare(sql);
        return {
          get(...args) {
            if (sql === 'SELECT value_json FROM workforce_settings WHERE key = ?' && args[0] === KEY) {
              throw new Error(S.rawCorrupt);
            }
            return statement.get(...args);
          },
          all(...args) { return statement.all(...args); },
        };
      },
    };
    const ev = readAt(trapped);
    assert.equal(ev.permissionRehearsal.wired, false);
    assert.equal(ev.permissionRehearsal.status, 'blocked');
    assert.deepEqual(ev.permissionRehearsal.statusReasons, ['permission_rehearsal_unreadable']);
    assert.equal(ev.permissionRehearsal.corruptionReason, 'state_unreadable');
    assert.equal(ev.permissionRehearsal.source.statePresent, false);
    assert.equal(ev.verificationDossier.wired, false);
    assert.equal(ev.verificationDossier.status, 'not_run');
    assert.equal(ev.verificationDossier.corruptionReason, null);
    assertBundleInvariants(ev, 'rehearsal SELECT throw');
    assertNoLeak(ev, 'rehearsal SELECT throw');
    assert.equal(JSON.stringify(snapshot(db)), JSON.stringify([{
      key: KEY, value_json: JSON.stringify(valid), updated_at: NOW_ISO,
    }]));
  }
});

// ===========================================================================
// T5 — mixed bundle / key / plan swaps
// ===========================================================================
test('W650 mixed bundle swaps: dossier-shaped bundle under the rehearsal key, rehearsal bundle under the dossier key, subset/full plan swaps and mixed observations never cross-feed a pass', () => {
  const valid = makeBundle();

  // Rehearsal bundle text planted at the dossier key is rejected by the
  // dossier reader's own strict key allowlist (and does not change rehearsal).
  {
    const db = makeDb();
    seedRow(db, JSON.stringify(valid), KEY);
    seedRow(db, JSON.stringify(valid), V7_QUALIFICATION_DOSSIER_STATE_KEY);
    const ev = readAt(db);
    assert.equal(ev.permissionRehearsal.wired, true);
    assert.equal(ev.permissionRehearsal.status, 'pass');
    assert.equal(ev.verificationDossier.wired, false);
    assert.equal(ev.verificationDossier.status, 'blocked');
    assert.equal(ev.verificationDossier.corruptionReason, 'input_schema');
    assert.deepEqual(ev.verificationDossier.statusReasons, ['verification_dossier_unreadable']);
    assert.equal(ev.verificationDossier.report, null);
    assert.equal(ev.status, 'blocked');
    assert.ok(ev.statusReasons.includes('verification_dossier_unreadable'));
    assertBundleInvariants(ev, 'rehearsal text under dossier key');
    assertNoLeak(ev, 'rehearsal text under dossier key');
  }

  // Dossier-shaped bundle planted at the rehearsal key is rejected.
  {
    const dossierlike = {
      schema: V7_QUALIFICATION_DOSSIER_INPUT_SCHEMA,
      version: 1,
      plan: valid.plan,
      candidate: {},
      evidence: [],
      attestations: [],
      defects: [],
      priorFindings: [],
      priorGates: [],
    };
    dossierlike.digest = independentDigest(dossierlike);
    const ev = readRaw(JSON.stringify(dossierlike));
    assert.equal(ev.permissionRehearsal.wired, false);
    assert.equal(ev.permissionRehearsal.status, 'blocked');
    assert.equal(ev.permissionRehearsal.corruptionReason, 'input_schema');
    assert.equal(ev.permissionRehearsal.report, null);
    assertBundleInvariants(ev, 'dossier text under rehearsal key');
    assertNoLeak(ev, 'dossier text under rehearsal key');
  }

  // Subset plan with full-catalog observations: unknown scenarios are failures.
  {
    const { bundle: subset } = subsetBundle();
    const swapped = reseal({ ...valid, plan: subset.plan });
    const pure = evaluatePermissionRehearsal(pureInputOf(swapped), { now: NOW });
    assert.equal(pure.verdict, 'fail');
    assert.ok(pure.failures.some((entry) => entry.code === 'unknown_scenario'));
    const ev = readRaw(JSON.stringify(swapped));
    assertBundleInvariants(ev, 'subset plan + full observations');
    assertMatchesPure(ev, pure, 'subset plan + full observations');
  }

  // Full plan with subset observations: the omitted scenarios stay pending.
  {
    const { bundle: subset, target } = subsetBundle();
    const swapped = reseal({ ...subset, plan: valid.plan });
    const pure = evaluatePermissionRehearsal(pureInputOf(swapped), { now: NOW });
    assert.equal(pure.verdict, 'pending');
    assert.equal(pure.summary.pending, PERMISSION_REHEARSAL_SCENARIOS.length - 1);
    const ev = readRaw(JSON.stringify(swapped));
    assertBundleInvariants(ev, 'full plan + subset observations');
    assertMatchesPure(ev, pure, 'full plan + subset observations');
    assert.ok(ev.permissionRehearsal.report.failureCodes.length === 0);
    assert.ok(ev.permissionRehearsal.report.pendingCodes.includes('live_test_unrecorded'));
    assert.equal(ev.permissionRehearsal.report.summary.pending, 67);
    assert.ok(target);
  }

  // Observations from a fail bundle mixed into a pass bundle after a valid
  // digest recompute still evaluate to fail (the digest is not a verdict).
  {
    const failed = failBundle();
    const mixed = reseal({ ...valid, observations: failed.observations });
    const pure = evaluatePermissionRehearsal(pureInputOf(mixed), { now: NOW });
    assert.equal(pure.verdict, 'fail');
    const ev = readRaw(JSON.stringify(mixed));
    assertBundleInvariants(ev, 'mixed observations');
    assertMatchesPure(ev, pure, 'mixed observations');
  }

  // A fully sealed valid plan from another bundle covering the same catalog
  // still evaluates the observations against the sealed catalog expectations.
  {
    const other = makeBundle({}, { plan: makePlan() });
    assert.equal(other.plan.digest, valid.plan.digest, 'same catalog -> same plan digest');
    const mixed = reseal({ ...valid, plan: other.plan, observations: other.observations });
    const pure = evaluatePermissionRehearsal(pureInputOf(mixed), { now: NOW });
    assert.equal(pure.verdict, 'pass');
    const ev = readRaw(JSON.stringify(mixed));
    assertMatchesPure(ev, pure, 'same-catalog plan swap');
  }
});

// ===========================================================================
// T6 — invented pass / fail / pending / blocked patterns
// ===========================================================================
test('W650 invented-pass and verdict-priority patterns: fail/pending/blocked always map blocked with fixed reasons; self-claimed status/summary fields are ignored', () => {
  const scenarios = PERMISSION_REHEARSAL_SCENARIOS;
  const deny = scenarios.find((scenario) => scenario.expectedOutcome === 'deny');
  const allow = scenarios.find((scenario) => scenario.expectedOutcome === 'allow');
  const denyWithRequiredReason = scenarios.find(
    (scenario) => scenario.expectedOutcome === 'deny' && scenario.requiredReasonCodes.length > 0,
  );

  const variants = [];
  variants.push(['pure fail', failBundle(), 'fail']);
  variants.push(['pure pending', pendingBundle(), 'pending']);
  variants.push(['pure blocked', blockedBundle(), 'blocked']);

  // blocked wins over pending when both patterns coexist.
  {
    const live = clone(createPendingLiveTestDispositions({ reason: S.liveReason }));
    live[0] = { ...live[0], status: 'blocked' };
    const b = reseal({ ...makeBundle(), observations: [], liveTests: live, liveAuthorizations: [] });
    variants.push(['pending + blocked => blocked', b, 'blocked']);
  }

  // failure wins over pending.
  {
    const b = makeBundle();
    b.observations = b.observations
      .filter((observation) => observation.scenarioId !== allow.scenarioId)
      .map((observation) => (observation.scenarioId === deny.scenarioId ? { ...observation, outcome: 'allow' } : observation));
    variants.push(['fail + pending => fail', reseal(b), 'fail']);
  }

  // Forged pass-looking fields inside records are ignored.
  {
    const b = clone(failBundle());
    b.observations = b.observations.map((observation) => ({
      ...observation, status: 'pass', ok: true, verdict: 'pass', summary: { passed: 68, failed: 0 },
    }));
    b.negativeControls = b.negativeControls.map((control) => ({
      ...control, status: 'pass', verdict: 'pass', ok: true,
    }));
    variants.push(['forged per-record status/verdict ignored', reseal(b), 'fail']);
  }

  // Forged top-level summary/verdict fields are schema-rejected.
  variants.push(['forged top-level verdict field -> input_schema',
    reseal({ ...makeBundle(), verdict: 'pass', summary: { total: 68, passed: 68, failed: 0 } }), null]);

  // Self-asserted pass everywhere possible without changing the matrix.
  {
    const b = makeBundle();
    b.observations = b.observations.map((observation) => ({
      ...observation, status: 'pass', verdict: 'pass',
    }));
    variants.push(['same valid evidence with status claims', reseal(b), 'pass']);
  }

  // A negative control that fails to be detected is a failure.
  {
    const b = makeBundle();
    b.negativeControls[0] = {
      ...makeObservation(scenarios[0]), deliberatelyBroken: false,
    };
    variants.push(['undetected negative control => fail', reseal(b), 'fail']);
  }

  // A missing negative control is not proof: pending, never pass.
  {
    const b = makeBundle();
    b.negativeControls = b.negativeControls.slice(1);
    variants.push(['missing negative control => pending', reseal(b), 'pending']);
  }

  // Fixture-sourced observation cannot pass.
  {
    const b = makeBundle();
    b.observations[0] = { ...b.observations[0], source: 'fixture' };
    delete b.observations[0].authorizationId;
    variants.push(['fixture observation => pending', reseal(b), 'pending']);
  }

  // Expired authorization.
  {
    const b = makeBundle();
    b.liveAuthorizations[0] = { ...b.liveAuthorizations[0], expiresAt: NOW - 1 };
    variants.push(['expired authorization => fail', reseal(b), 'fail']);
  }

  // Wrong authorization scope.
  {
    const b = makeBundle();
    b.liveAuthorizations[0] = {
      ...b.liveAuthorizations[0], scope: { ...b.liveAuthorizations[0].scope, accountId: S.scopeMismatch },
    };
    variants.push(['out-of-scope authorization => fail', reseal(b), 'fail']);
  }

  // Revoked authorization.
  {
    const b = makeBundle();
    b.liveAuthorizations[0] = { ...b.liveAuthorizations[0], revokedAt: NOW - 1 };
    variants.push(['revoked authorization => fail', reseal(b), 'fail']);
  }

  // Duplicate authorizationId records are not trusted.
  {
    const b = makeBundle();
    b.liveAuthorizations = [...b.liveAuthorizations, clone(b.liveAuthorizations[0])];
    variants.push(['duplicate authorizationId => fail', reseal(b), 'fail']);
  }

  // A live observation must resolve to an authorization record.
  {
    const b = makeBundle();
    b.liveAuthorizations = [];
    variants.push(['live observation without authorization => fail', reseal(b), 'fail']);
  }

  // Duplicate observation for one scenario.
  {
    const b = makeBundle();
    b.observations = [...b.observations, clone(b.observations[0])];
    variants.push(['duplicate observation => fail', reseal(b), 'fail']);
  }

  // Observation for a scenario outside the plan.
  {
    const b = makeBundle();
    b.observations = [...b.observations, { ...clone(b.observations[0]), scenarioId: S.unknownScenario }];
    variants.push(['unknown scenario record => fail', reseal(b), 'fail']);
  }

  // Missing a required effect counter for a scenario that expects one.
  {
    const target = scenarios.find((scenario) => scenario.requiredEffects.length > 0);
    const b = makeBundle();
    b.observations = b.observations.map((observation) => (
      observation.scenarioId === target.scenarioId
        ? { ...observation, effects: zeroEffects() }
        : observation
    ));
    variants.push(['required effect missing => fail', reseal(b), 'fail']);
  }

  // Missing required denial reason code.
  {
    assert.ok(denyWithRequiredReason, 'a deny scenario requires a reason code');
    const b = makeBundle();
    b.observations = b.observations.map((observation) => (
      observation.scenarioId === denyWithRequiredReason.scenarioId
        ? { ...observation, reasonCodes: [] }
        : observation
    ));
    variants.push(['expected denial reason missing => fail', reseal(b), 'fail']);
  }

  // Invalid outcome value (a sentinel string must not leak).
  {
    const b = makeBundle();
    b.observations = b.observations.map((observation, index) => (
      index === 0 ? { ...observation, outcome: S.outcome } : observation
    ));
    variants.push(['invalid outcome sentinel => fail', reseal(b), 'fail']);
  }

  for (const [label, bundle, expectedVerdict] of variants) {
    if (expectedVerdict === null) {
      // Top-level extra summary/verdict keys are rejected by the strict schema.
      const ev = readRaw(JSON.stringify(bundle));
      assert.equal(ev.permissionRehearsal.wired, false, label);
      assert.equal(ev.permissionRehearsal.corruptionReason, 'input_schema', label);
      assert.equal(ev.status, 'blocked', label);
      assertBundleInvariants(ev, label);
      assertNoLeak(ev, label);
      continue;
    }
    const pure = evaluatePermissionRehearsal(pureInputOf(bundle), { now: NOW });
    assert.equal(pure.verdict, expectedVerdict, `${label}: pure verdict`);
    const ev = readRaw(JSON.stringify(bundle));
    assertBundleInvariants(ev, label);
    assertMatchesPure(ev, pure, label);
    assert.equal(ev.permissionRehearsal.verdict, expectedVerdict, label);
    assert.equal(ev.permissionRehearsal.status, expectedVerdict === 'pass' ? 'pass' : 'blocked', label);
    assert.equal(ev.status, 'blocked', `${label}: overall blocked`);
    assert.notEqual(ev.status, 'pass', `${label}: never overall pass`);
    if (expectedVerdict !== 'pass') {
      assert.equal(ev.statusReasons.includes(expectedRehearsalStatusReason(expectedVerdict)[0]), true, label);
    }
    if (label === 'pure fail') {
      assert.ok(ev.permissionRehearsal.report.failureCodes.includes('fail_open'), 'fail_open is reported');
    }
    if (label === 'pure pending') {
      assert.equal(ev.permissionRehearsal.report.summary.pending, 68);
      assert.equal(ev.permissionRehearsal.report.liveTests.pendingCount, 68);
      assert.equal(ev.permissionRehearsal.report.liveTests.pendingScenarioIds.length, 68);
      assert.ok(ev.permissionRehearsal.report.pendingCodes.includes('live_test_pending'));
    }
    if (label === 'pure blocked') {
      assert.equal(ev.permissionRehearsal.report.summary.blocked, 68);
      assert.equal(ev.permissionRehearsal.report.liveTests.blockedCount, 68);
      assert.ok(ev.permissionRehearsal.report.pendingCodes.includes('live_test_blocked'));
    }
    assertNoLeak(ev, label);
  }
});

// ===========================================================================
// T7 — FINDING F1 FIXED: a sealed subset plan is still evaluated honestly,
//      but full sealed-catalog coverage is required for core/overall pass.
// ===========================================================================
test('W650 FINDING F1 FIXED: a sealed one-scenario subset plan stays wired/evaluated but blocks on incomplete coverage and can never satisfy the five-core gate', () => {
  const { bundle } = subsetBundle();
  const pure = evaluatePermissionRehearsal(pureInputOf(bundle), { now: NOW });
  assert.equal(pure.verdict, 'pass');
  assert.equal(pure.scenarios.length, 1);
  assert.equal(pure.summary.total, 1);

  const ev = readRaw(JSON.stringify(bundle));
  assertBundleInvariants(ev, 'subset pass');
  assertMatchesPure(ev, pure, 'subset pass');
  const pr = ev.permissionRehearsal;
  assert.equal(pr.wired, true);
  assert.equal(pr.status, 'blocked');
  assert.deepEqual(pr.statusReasons, ['permission_rehearsal_incomplete_coverage']);
  assert.equal(pr.reportStatus, 'pass', 'the pure verdict stays honest');
  assert.equal(pr.verdict, 'pass');
  assert.equal(pr.report.verdict, 'pass');
  assert.equal(pr.report.ok, true);
  assert.equal(pr.report.scenarioCount, 1);
  assert.equal(pr.report.catalogScenarios, 68);
  assert.equal(pr.report.coverageComplete, false);
  assert.equal(pr.report.missingCatalogScenarioCount, 67);
  assert.equal(pr.report.unexpectedScenarioCount, 0);
  assert.equal(pr.report.duplicateScenarioCount, 0);
  assert.equal(pr.report.summary.total, 1);
  assert.equal(pr.report.summary.criticalTotal, 1);
  assert.equal(typeof pr.report.planDigest, 'string');

  const core = ev.cores.find((entry) => entry.id === 'permissionRehearsal');
  assert.equal(core.status, 'blocked');
  assert.deepEqual(core.statusReasons, ['permission_rehearsal_incomplete_coverage']);
  assert.equal(core.sizes.scenarios, PERMISSION_REHEARSAL_SCENARIOS.length, 'catalog size stays 68 beside a total of 1');
  assert.equal(core.counts.total, 1);
  assert.equal(core.scenarioCount, 1);
  assert.equal(core.catalogScenarios, 68);
  assert.equal(core.coverageComplete, false);

  // The exact rehearsal section returned by the reader blocks the five-core
  // overall gate even when the other three cores are (hypothetically) pass.
  const aggregate = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: { status: 'pass', statusReasons: [] },
    dossier: { status: 'pass', statusReasons: [] },
    rehearsal: pr,
  });
  assert.equal(aggregate.status, 'blocked');
  assert.ok(aggregate.statusReasons.includes('permission_rehearsal_incomplete_coverage'));
  assert.notEqual(aggregate.status, 'pass');

  // A caller that claims a pass status without coverage evidence is rejected
  // fail-closed, not trusted.
  const claimedPass = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: { status: 'pass', statusReasons: [] },
    dossier: { status: 'pass', statusReasons: [] },
    rehearsal: { status: 'pass', statusReasons: [], verdict: 'pass' },
  });
  assert.equal(claimedPass.status, 'blocked');
  assert.deepEqual(claimedPass.statusReasons, ['permission_rehearsal_incomplete_coverage']);

  const partialClaim = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: { status: 'pass', statusReasons: [] },
    dossier: { status: 'pass', statusReasons: [] },
    rehearsal: {
      status: 'pass',
      statusReasons: [],
      verdict: 'pass',
      report: { verdict: 'pass', scenarioCount: 1, catalogScenarios: 68, coverageComplete: false },
    },
  });
  assert.equal(partialClaim.status, 'blocked');
  assert.deepEqual(partialClaim.statusReasons, ['permission_rehearsal_incomplete_coverage']);

  // The fix makes partial coverage explicit in limitations, gaps, provenance
  // and the compact report.
  const limitationText = ev.limitations.join('\n');
  assert.ok(/subset/i.test(limitationText), 'limitations disclose subset-plan pass semantics');
  assert.ok(limitationText.includes(String(PERMISSION_REHEARSAL_SCENARIOS.length)), 'limitations state the full-catalog requirement');
  assert.ok(limitationText.includes('permission_rehearsal_incomplete_coverage'));
  assert.ok(limitationText.includes('sizes.scenarios'));
  const rehearsalGap = ev.gaps.find((line) => line.startsWith('permissionRehearsal:'));
  assert.ok(rehearsalGap.includes('coverageComplete'));
  assert.ok(rehearsalGap.includes('subset'));
  assert.equal(ev.provenance.permissionRehearsalCoverage, 'full_catalog_required_for_pass');
  assert.equal(ev.provenance.permissionRehearsalCatalogScenarios, PERMISSION_REHEARSAL_SCENARIOS.length);
  assert.equal(ev.provenance.permissionRehearsalSizeSemantics,
    'sizes.scenarios_is_catalog_size_not_evaluated_scope');
  assert.equal(pr.report.catalogScenarios, PERMISSION_REHEARSAL_SCENARIOS.length);
  assert.equal(pr.report.coverageComplete, false);
});

// ===========================================================================
// T8 — handler: auth precedence, owner-only, GET-only, no request inputs
// ===========================================================================
const OWNER_AUTH = Object.freeze({
  kind: 'session',
  principal: { userId: 'u_w650_owner', accountId: 'acct_w650_owner', status: 'active' },
  session: { accountId: 'acct_w650_owner' },
});

function sessionContext(overrides = {}) {
  return {
    kind: overrides.kind ?? 'session',
    principal: { ...OWNER_AUTH.principal, ...(overrides.principal ?? {}) },
    session: overrides.session === undefined
      ? { ...OWNER_AUTH.session }
      : { ...OWNER_AUTH.session, ...overrides.session },
  };
}

const isOwnerByAccount = async (authContext) => authContext?.principal?.accountId === 'acct_w650_owner';

test('W650 handler: invalid auth 401; non-owner 403 before method handling; owner GET only 405+Allow GET; reads only method+authContext; readEvidence receives zero args', async () => {
  const db = makeDb();
  seedRow(db, JSON.stringify(makeBundle()));
  const validBundle = readAt(db);

  const calls = [];
  let ownerCalls = 0;
  const handler = createV7QualificationEvidenceRouteHandler({
    readEvidence: function readEvidence(...args) { calls.push(args); return validBundle; },
    isOwner: async (authContext) => { ownerCalls += 1; return isOwnerByAccount(authContext); },
  });

  const invalidAuth = [
    ['null context', null, 'authRequired'],
    ['undefined context', undefined, 'authRequired'],
    ['api context', { kind: 'api', principal: OWNER_AUTH.principal }, 'authInvalid'],
    ['session missing principal', { kind: 'session', session: OWNER_AUTH.session }, 'authInvalid'],
    ['session missing session', { kind: 'session', principal: OWNER_AUTH.principal }, 'authInvalid'],
    ['principal missing userId', sessionContext({ principal: { userId: undefined } }), 'authInvalid'],
    ['principal missing accountId', sessionContext({ principal: { accountId: undefined } }), 'authInvalid'],
    ['inactive principal', sessionContext({ principal: { status: 'suspended' } }), 'authInvalid'],
    ['session/principal account mismatch', sessionContext({ session: { accountId: 'acct_other' } }), 'authInvalid'],
    ['revoked session', sessionContext({ session: { accountId: 'acct_w650_owner', revokedAt: '2026-12-24T04:00:00.000Z' } }), 'authInvalid'],
    ['whitespace userId', sessionContext({ principal: { userId: '   ' } }), 'authInvalid'],
  ];
  for (const [label, authContext, codeKey] of invalidAuth) {
    for (const method of ['GET', 'POST']) {
      const response = await handler({ method, authContext });
      assert.equal(response.status, 401, `${label} ${method}`);
      assert.equal(response.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES[codeKey], `${label} ${method}`);
      assert.equal(response.body.evidence, undefined, `${label} ${method}: no evidence`);
      assert.equal(response.headers['cache-control'], 'no-store', `${label} ${method}: no-store`);
    }
  }
  assert.equal(ownerCalls, 0, 'isOwner is not consulted for an invalid auth context');
  assert.equal(calls.length, 0, 'readEvidence is never called before a verified owner GET');

  const nonOwner = {
    kind: 'session',
    principal: { userId: 'u_w650_other', accountId: 'acct_w650_other', status: 'active' },
    session: { accountId: 'acct_w650_other' },
  };
  for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
    const response = await handler({ method, authContext: nonOwner });
    assert.equal(response.status, 403, `non-owner ${method}`);
    assert.equal(response.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.notOwner, `non-owner ${method}`);
    assert.equal(response.body.evidence, undefined, `non-owner ${method}`);
    assert.equal(response.headers['cache-control'], 'no-store', `non-owner ${method}`);
  }
  assert.equal(calls.length, 0, 'no reader call for a non-owner');
  assert.equal(ownerCalls, 4);

  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD', 'TRACE']) {
    const response = await handler({ method, authContext: OWNER_AUTH });
    assert.equal(response.status, 405, `owner ${method}`);
    assert.equal(response.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.methodNotAllowed, `owner ${method}`);
    assert.equal(response.headers.allow, 'GET', `owner ${method}: Allow`);
    assert.equal(response.headers['cache-control'], 'no-store', `owner ${method}: no-store`);
    assert.equal(response.body.evidence, undefined, `owner ${method}`);
  }
  assert.equal(calls.length, 0, 'readEvidence is not called for a disallowed method');

  // A truthy non-boolean isOwner result is not an owner.
  const truthy = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => { calls.push(['truthy']); return validBundle; },
    isOwner: async () => 1,
  });
  const notOwner = await truthy({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(notOwner.status, 403, 'isOwner must return exactly true');
  assert.equal(notOwner.body.evidence, undefined);

  // isOwner throw is a contained 500, no reader call.
  const throwing = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => { calls.push(['throwing']); return validBundle; },
    isOwner: async () => { throw new Error('W650_IS_OWNER_THROW_SENTINEL'); },
  });
  const ownerThrow = await throwing({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(ownerThrow.status, 500);
  assert.equal(ownerThrow.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.internalError);
  assert.equal(JSON.stringify(ownerThrow.body).includes('W650'), false);

  // Only method+authContext are read; any other request field would throw.
  const accessed = [];
  const forbidden = new Set([
    'query', 'body', 'headers', 'path', 'params', 'url', 'actor', 'ownerId', 'now',
    'permissionRehearsal', 'inputsByRunId', 'search', 'raw',
  ]);
  const request = new Proxy(
    { method: 'GET', authContext: OWNER_AUTH },
    {
      get(target, key) {
        accessed.push(key);
        if (typeof key === 'string' && forbidden.has(key)) {
          throw new Error(`W650_REQUEST_FIELD_READ_SENTINEL: ${key}`);
        }
        return Reflect.get(target, key);
      },
    },
  );
  ownerCalls = 0;
  const ok = await handler(request);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers['cache-control'], 'no-store');
  assert.deepEqual(
    [...new Set(accessed.filter((key) => typeof key === 'string'))].sort(cmp),
    ['authContext', 'method'],
    'handler reads only method + authContext',
  );
  assert.equal(calls.length, 1, 'one reader call for the owner GET');
  assert.deepEqual(calls[0], [], 'readEvidence receives zero arguments');
  assert.equal(ok.body.schema, V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA);
  assert.equal(ok.body.version, V7_QUALIFICATION_EVIDENCE_ROUTE_VERSION);
  assert.deepEqual(ok.body.route, { method: 'GET', path: V7_QUALIFICATION_EVIDENCE_ROUTE_PATH });
  assert.equal(ok.body.readOnly, true);
  assert.equal(ok.body.autoApply, false);
  assert.deepEqual(ok.body.actor, {
    source: 'verified_session', userId: 'u_w650_owner', accountId: 'acct_w650_owner',
  });
  assert.deepEqual(ok.body.evidence, validBundle);
  assertBundleInvariants(ok.body.evidence, 'handler owner GET');

  // A malformed reader result is a fixed 500, never evidence.
  const badReader = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => ({ schema: 'shall.wrong.v1', W650_SENTINEL: 'W650_BAD_READER_SENTINEL' }),
    isOwner: async () => true,
  });
  const bad = await badReader({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(bad.status, 500);
  assert.equal(bad.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.invalidReaderResult);
  assert.equal(JSON.stringify(bad.body).includes('W650'), false);
  assert.equal(bad.body.evidence, undefined);

  // state_unavailable propagates as the fixed 503.
  const { V7QualificationEvidenceError } = await import('../src/v7QualificationWiring.js');
  const unavailable = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => { throw new V7QualificationEvidenceError('qualification_evidence/state_unavailable', 'x', 503); },
    isOwner: async () => true,
  });
  const unavailableResponse = await unavailable({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(unavailableResponse.status, 503);
  assert.equal(unavailableResponse.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.stateUnavailable);
});

// ===========================================================================
// T9 — real createApp route: owner-only, spoofing, no network, table-diff
//      (only the existing auth session touch), read-only
// ===========================================================================
const APP_USER_ID = 'u_w650_owner';
const CLIENT_ID = '1234567890-w650test.apps.googleusercontent.com';
const CLIENT_SECRET = ['w650', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43171/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-6501', email: 'w650-owner@example.invalid', email_verified: true,
  name: 'W650 Owner', picture: 'https://example.invalid/w650-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-6502', email: 'w650-second@example.invalid', email_verified: true,
  name: 'W650 Second', picture: 'https://example.invalid/w650-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w650-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w650-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w650-synthetic-test-identity' },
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

function snapshotAllTables(db) {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all().map((row) => row.name);
  const out = {};
  for (const table of tables) {
    try {
      out[table] = db.prepare(`SELECT * FROM "${table.replaceAll('"', '""')}"`).all();
    } catch { /* internal/virtual table */ }
  }
  return out;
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w650-qa01-audit-'));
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
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w650_second', ?, 'W650 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w650_second', ?, ?, 'W650 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w650_second', 'u_w650_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w650_second', 'o_w650_second', 'W650 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w650_second' });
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

// ===========================================================================
// T9 — real app route
// ===========================================================================
test('W650 real createApp route: anonymous 401, verified non-owner 403, owner GET only 405+Allow GET, spoofed query/header/body ignored, no network call during GET, only auth-session touch changes', async () => {
  await withRuntime(async ({ db, ownerApi, secondApi, anonymousApi, clock }) => {
    const input = makeBundle();
    seedRow(db, JSON.stringify(input));
    const before = JSON.stringify(snapshot(db));

    // Auth matrix first.
    const anon = await anonymousApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.evidence, undefined);
    assert.equal(anon.text.includes('W650'), false);
    const denied = await secondApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.evidence, undefined);
    assert.equal(denied.text.includes(S.planId), false);
    assert.equal(denied.text.includes('permissionRehearsal'), false);
    const deniedPost = await secondApi.post(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { status: 'pass', input });
    assert.equal(deniedPost.status, 403);
    assert.equal(deniedPost.body.evidence, undefined);
    const anonPost = await anonymousApi.post(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { status: 'pass', input });
    assert.equal(anonPost.status, 401);

    // Owner: only GET.
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await ownerApi.call(method, V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, { status: 'pass', input });
      assert.equal(response.status, 405, `owner ${method}`);
      assert.equal(response.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.methodNotAllowed, `owner ${method}`);
      assert.equal(response.headers.get('allow'), 'GET');
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.body.evidence, undefined);
    }
    const overridePost = await ownerApi.call(
      'POST', `${V7_QUALIFICATION_EVIDENCE_ROUTE_PATH}?_method=GET`, { status: 'pass' },
      { 'x-http-method-override': 'GET' },
    );
    assert.equal(overridePost.status, 405, 'method override cannot turn POST into GET');
    const head = await ownerApi.call('HEAD', V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(head.status, 405);
    assert.equal(JSON.stringify(snapshot(db)), before, 'no refused request writes a qualification row');

    // Self-asserted identity headers are rejected by the existing auth guard.
    const identity = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, {
      'x-owner-id': 'W650_SELF_ASSERTED_OWNER', 'x-workspace-id': 'W650_SELF_ASSERTED_WORKSPACE',
    });
    assert.equal(identity.status, 400);
    assert.equal(identity.body.code, 'principal/self-asserted-identity');
    assert.equal(identity.body.evidence, undefined);

    // Owner GET with a network trap: the route must not open any socket.
    const tablesBeforeGet = snapshotAllTables(db);
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    let res;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      throw new Error('W650_UNEXPECTED_NETWORK_SENTINEL');
    };
    const changesBeforeGet = totalChanges(db);
    try {
      res = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(fetchCalls, 0, 'the owner GET performed no fetch() call (no live test / authorization execution)');
    const tablesAfterGet = snapshotAllTables(db);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.actor.source, 'verified_session');
    const ev = res.body.evidence;
    assertBundleInvariants(ev, 'real-app pass');
    assertMatchesPure(ev, evaluatePermissionRehearsal(pureInputOf(input), { now: clock.now }), 'real-app pass');

    assert.equal(ev.status, 'blocked');
    assert.deepEqual(ev.statusReasons, [
      'no_fault_lab_input', 'no_lifecycle_runs', 'no_qualification_plans', 'no_verification_dossier_input',
    ]);
    assert.equal(ev.permissionRehearsal.wired, true);
    assert.equal(ev.permissionRehearsal.status, 'pass');
    assert.equal(ev.permissionRehearsal.report.summary.passed, 68);
    assert.equal(ev.permissionRehearsal.report.reportVerified, true);
    assert.equal(ev.permissionRehearsal.source.inputDigest, input.digest);
    assert.equal(ev.cores.find((core) => core.id === 'faultLab').wired, false);
    assertNoLeak(ev, 'real-app pass');

    // Spoofed query/header cannot select an input, verdict or clock.
    const spoofPath = `${V7_QUALIFICATION_EVIDENCE_ROUTE_PATH}?status=pass&permissionRehearsal=pass&verdict=pass`
      + `&planId=${encodeURIComponent(S.planId)}&input=${encodeURIComponent('{"verdict":"pass"}')}`
      + '&now=1999-01-01T00:00:00.000Z&maxRuns=1';
    const spoof = await ownerApi.get(spoofPath, {
      'x-permission-rehearsal-verdict': 'pass',
      'x-qualification-status': 'pass',
      'x-rehearsal-input': '{"verdict":"pass"}',
    });
    assert.equal(spoof.status, 200, spoof.text.slice(0, 300));
    assert.deepEqual(spoof.body.evidence, ev, 'spoofed query/header fields are ignored');
    assert.equal(spoof.text.includes('W650'), false);
    assert.equal(spoof.body.actor.userId, res.body.actor.userId);

    // Only the existing auth session touch differs across the owner GET; every
    // other table (and every qualification row) is byte-identical.
    const changedTables = Object.keys(tablesBeforeGet).filter(
      (table) => JSON.stringify(tablesBeforeGet[table]) !== JSON.stringify(tablesAfterGet[table]),
    );
    assert.deepEqual(changedTables, ['shall_account_sessions'], 'only the auth session touch row changes');
    const withoutAuthTouch = (tables) => ({
      ...tables,
      shall_account_sessions: tables.shall_account_sessions.map(({ last_seen_at, idle_expires_at, ...rest }) => rest),
    });
    assert.deepEqual(withoutAuthTouch(tablesAfterGet), withoutAuthTouch(tablesBeforeGet));
    assert.equal(JSON.stringify(snapshot(db)), before, 'workforce_settings byte-identical after HTTP GET');
    assert.ok(totalChanges(db) > changesBeforeGet, 'the auth touch is the only observed write source');

    // The direct reader returns the identical evidence bundle and writes nothing.
    const changesBeforeReader = totalChanges(db);
    const direct = createV7QualificationEvidenceReader({ db, now: () => clock.now })();
    assert.equal(totalChanges(db), changesBeforeReader, 'the reader itself issues no SQLite write');
    assert.deepEqual(ev, direct);
    assert.equal(JSON.stringify(snapshot(db)), before);
  });
});

// ===========================================================================
// T10 — real app: ownerReadinessReport NO-GO keeps overall blocked with a
//       passing permissionRehearsal; five-core pass gate is verified directly
// ===========================================================================
const QUAL_FLAGS = Object.freeze({
  SHALL_V7_HARDWARE_ENFORCEMENT: true,
  SHALL_V7_BUDGET_ENFORCEMENT: true,
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: true,
});
const QUAL_SCOPE = Object.freeze({ synthetic: true, disposable: true, label: 'w650 audit synthetic scope' });

function qualificationReadySnapshot(atMs) {
  const values = Object.fromEntries(Object.entries(QUAL_FLAGS).map(([id, value]) => [id, { value }]));
  return {
    evaluatedAt: new Date(atMs).toISOString(),
    evaluatedAtMs: atMs,
    evidenceValidUntil: new Date(atMs + 5 * 60_000).toISOString(),
    evidenceValidUntilMs: atMs + 5 * 60_000,
    supervisedReady: true,
    unattendedAllowed: true,
    unattendedReasonCode: null,
    checks: [],
    overall: { supervised: { blockers: [] }, unattended: { primaryBlocker: null } },
    inputs: { effectiveConfig: { observedAt: new Date(atMs).toISOString(), source: 'w650-test', values } },
  };
}

test('W650/W652 real app + aggregate: a passing permissionRehearsal cannot reach overall pass while ownerReadinessReport is NO-GO; the five-core pass branch needs all five evaluated passes WITH full catalog coverage', async () => {
  // Five-core gate directly: the pass branch is exactly five evaluated passes
  // plus full permissionRehearsal and faultLab catalog coverage.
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
  const allPass = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(), dossier: passCore(), rehearsal: passRehearsal(), faultLab: passFaultLab(),
  });
  assert.deepEqual(allPass, { status: 'pass', statusReasons: [] });
  for (const core of ['lifecycle', 'owner', 'dossier', 'rehearsal', 'faultLab']) {
    const args = {
      lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
      owner: passCore(), dossier: passCore(), rehearsal: passRehearsal(),
      faultLab: passFaultLab(),
    };
    if (core === 'lifecycle') args.lifecycle = { totalRunCount: 1, status: 'blocked', statusReasons: ['lifecycle_evidence_blocked'] };
    else args[core] = { status: 'blocked', statusReasons: [`${core}_blocked`] };
    const aggregate = aggregateQualificationStatus(args);
    assert.equal(aggregate.status, 'blocked', `${core} non-pass blocks overall`);
  }
  const threePasses = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(), dossier: passCore(),
    rehearsal: { status: 'not_run', statusReasons: ['no_permission_rehearsal_input'] },
    faultLab: passFaultLab(),
  });
  assert.equal(threePasses.status, 'blocked');
  assert.ok(threePasses.statusReasons.includes('no_permission_rehearsal_input'));
  const ownerNoGo = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: { status: 'blocked', statusReasons: ['owner_readiness_no_go'] },
    dossier: passCore(), rehearsal: passRehearsal(),
    faultLab: passFaultLab(),
  });
  assert.equal(ownerNoGo.status, 'blocked');
  assert.ok(ownerNoGo.statusReasons.includes('owner_readiness_no_go'));
  const faultLabOnlyMissing = aggregateQualificationStatus({
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(), dossier: passCore(), rehearsal: passRehearsal(),
    faultLab: { status: 'not_run', statusReasons: ['no_fault_lab_input'] },
  });
  assert.equal(faultLabOnlyMissing.status, 'blocked');
  assert.ok(faultLabOnlyMissing.statusReasons.includes('no_fault_lab_input'));

  await withRuntime(async ({ runtime, db, bootstrap, ownerApi, clock }) => {
    seedRow(db, JSON.stringify(makeBundle()));
    const plan = runtime.v7Qualification.createPlan({
      runId: 'qr_w650_audit', windowId: '30m', buildId: 'build-w650-audit', flags: QUAL_FLAGS,
      scope: QUAL_SCOPE, ownerId: bootstrap.owner.id,
      readinessSnapshot: qualificationReadySnapshot(clock.now),
    });
    assert.equal(plan.plan.status, 'not_started');

    const res = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    const ev = res.body.evidence;
    assertBundleInvariants(ev, 'owner NO-GO combination');
    assert.equal(ev.ownerReadiness.wired, true);
    assert.equal(ev.ownerReadiness.status, 'blocked');
    assert.equal(ev.ownerReadiness.verdict, 'NO-GO');
    assert.ok(ev.ownerReadiness.statusReasons.includes('owner_readiness_no_go'));
    assert.ok(ev.ownerReadiness.report.missing.includes('build'));
    assert.equal(ev.permissionRehearsal.wired, true);
    assert.equal(ev.permissionRehearsal.status, 'pass');
    assert.equal(ev.permissionRehearsal.verdict, 'pass');
    assert.equal(ev.cores.find((core) => core.id === 'ownerReadinessReport').wired, true);
    assert.equal(ev.cores.find((core) => core.id === 'ownerReadinessReport').status, 'blocked');
    assert.equal(ev.status, 'blocked', 'overall stays blocked with owner readiness NO-GO');
    assert.notEqual(ev.status, 'pass');
    assert.ok(ev.statusReasons.includes('owner_readiness_no_go'));
    assert.ok(ev.statusReasons.includes('no_lifecycle_runs'));
    assert.ok(ev.statusReasons.includes('no_verification_dossier_input'));
    assertNoLeak(ev, 'owner NO-GO combination');

    // The same section object fed to the aggregate helper still blocks.
    const aggregate = aggregateQualificationStatus({
      lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
      owner: ev.ownerReadiness,
      dossier: { status: 'pass', statusReasons: [] },
      rehearsal: ev.permissionRehearsal,
      faultLab: ev.faultLab,
    });
    assert.equal(aggregate.status, 'blocked');
    assert.ok(aggregate.statusReasons.includes('owner_readiness_no_go'));
  });
});

// ===========================================================================
// T11 — static contract + W678VanthorRebrand v3-client pin aaf0c7c0…
// ===========================================================================
function collectSourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectSourceFiles(full));
    else if (full.endsWith('.js')) out.push(full);
  }
  return out;
}

test('W650/W652/W678VanthorWave2 static contract + current pin: strict 8-key allowlist, scanner reuse, five-core gate, SELECT-only, no request fields, no producer; v3-client 33954/3389624/0c1c2b89…', () => {
  assert.deepEqual([...V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_KEYS], [
    'schema', 'version', 'plan', 'observations', 'negativeControls', 'liveTests', 'liveAuthorizations', 'digest',
  ]);
  assert.deepEqual([...V7_QUALIFICATION_PERMISSION_REHEARSAL_REQUIRED_INPUT_KEYS], [
    'schema', 'version', 'observations', 'negativeControls', 'liveTests', 'liveAuthorizations', 'digest',
  ]);
  assert.equal(V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_SCHEMA, 'shall.v7QualificationPermissionRehearsalInput.v1');
  assert.equal(V7_QUALIFICATION_PERMISSION_REHEARSAL_INPUT_VERSION, 1);
  assert.equal(KEY, 'v7.qualification.permissionRehearsal.v1');

  // The pass branch is the conjunction of five evaluated passes AND full
  // sealed-catalog coverage of the permission rehearsal and faultLab reports.
  assert.ok(WIRING_SOURCE.includes('export function aggregateQualificationStatus({ lifecycle, owner, dossier, rehearsal, faultLab })'));
  assert.ok(WIRING_SOURCE.includes('&& rehearsalCoverageComplete\n    && faultLabEvaluated && faultLab.status === \'pass\'\n    && faultLabCoverage) {'),
    'overall pass requires all five evaluated cores to pass with full rehearsal and faultLab coverage');
  assert.ok(WIRING_SOURCE.includes('faultLabCoverage = faultLabCoverageComplete(faultLab)'));
  assert.match(WIRING_SOURCE, /function permissionRehearsalCoverageComplete\(rehearsal\)/);
  assert.match(WIRING_SOURCE, /report\.coverageComplete === true/);
  assert.match(WIRING_SOURCE, /report\.catalogScenarios === PERMISSION_REHEARSAL_SCENARIO_IDS\.length/);
  assert.match(WIRING_SOURCE, /report\.scenarioCount === report\.catalogScenarios/);
  assert.match(WIRING_SOURCE, /permission_rehearsal_incomplete_coverage/);
  assert.match(WIRING_SOURCE, /const lifecycleEvaluated = lifecycle\?\.totalRunCount > 0;/);
  assert.match(WIRING_SOURCE, /const evaluated = \(candidate\) => isRecord\(candidate\)/);
  assert.match(WIRING_SOURCE, /const ownerEvaluated = evaluated\(owner\);/);
  assert.match(WIRING_SOURCE, /const dossierEvaluated = evaluated\(dossier\);/);
  assert.match(WIRING_SOURCE, /const rehearsalEvaluated = evaluated\(rehearsal\);/);
  assert.match(WIRING_SOURCE, /const faultLabEvaluated = evaluated\(faultLab\);/);
  assert.match(WIRING_SOURCE, /const faultLabCoverage = faultLabCoverageComplete\(faultLab\)/);
  assert.match(WIRING_SOURCE, /fault_lab_incomplete_coverage/);

  // The bounded duplicate-member scanner is reused by BOTH the dossier and the
  // permissionRehearsal readers (one implementation, two call sites), before
  // JSON.parse in the permission path.
  assert.equal((WIRING_SOURCE.match(/scanV7QualificationDossierInputJson\(row\.value_json\) === 'duplicate'/g) ?? []).length, 3);
  assert.match(
    WIRING_SOURCE,
    /if \(scanV7QualificationDossierInputJson\(row\.value_json\) === 'duplicate'\) \{\s*return blocked\(present, 'input_duplicate_member', 'permission_rehearsal_unreadable'\);\s*\}\s*try \{ bundle = JSON\.parse\(row\.value_json\); \} catch \{\s*return blocked\(present, 'input_parse', 'permission_rehearsal_unreadable'\);/,
  );
  assert.ok(WIRING_SOURCE.includes('digestV7QualificationPermissionRehearsalInput(bundle)'));
  assert.ok(WIRING_SOURCE.includes('digestV7QualificationPermissionRehearsalReport(report)'));
  assert.ok(WIRING_SOURCE.includes('validatePermissionRehearsalPlan(bundle.plan)'));
  assert.ok(WIRING_SOURCE.includes('evaluatePermissionRehearsal(pureInput, { now: nowMs })'));
  assert.equal(WIRING_SOURCE.includes('evaluateFaultLabRun('), true, 'faultLab is wired');
  assert.equal(WIRING_SOURCE.includes('validateFaultLabPlan('), true);
  assert.equal(WIRING_SOURCE.includes('verifyFaultLabReport('), true);
  assert.equal(WIRING_SOURCE.includes('digestV7QualificationFaultLabInput('), true);
  assert.equal(WIRING_SOURCE.includes('v7.qualification.faultLab.v1'), true);

  // SELECT-only, no write helpers, no network/process/file APIs.
  for (const banned of ['INSERT ', 'UPDATE ', 'DELETE ', 'REPLACE ', 'CREATE ', 'ALTER ', 'DROP ']) {
    assert.equal(WIRING_SOURCE.includes(banned), false, `wiring module must not contain write SQL: ${banned}`);
  }
  assert.equal(/\bfetch\s*\(/.test(WIRING_SOURCE), false);
  for (const banned of ['node:child_process', 'node:fs', 'node:net', 'node:http', 'node:https', 'node:dgram', 'node:tls']) {
    assert.equal(WIRING_SOURCE.includes(banned), false, `wiring module must not import ${banned}`);
  }
  const nodeImports = [...WIRING_SOURCE.matchAll(/from '(node:[^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(nodeImports, ['node:crypto'], 'the only node import is createHash');
  assert.equal(/\.\s*(run|exec|execSync)\s*\(/.test(WIRING_SOURCE), false, 'no SQLite write helper call');

  // No request field beyond method+authContext reaches the handler/reader.
  for (const banned of ['c.req.query', 'c.req.header', 'c.req.json', 'c.req.param', 'c.req.raw']) {
    assert.equal(WIRING_SOURCE.includes(banned), false, `request field must not be read: ${banned}`);
  }
  assert.equal((WIRING_SOURCE.match(/requestRecord\./g) ?? []).length, 3, 'only authContext + method are read from the request');
  assert.match(WIRING_SOURCE, /readEvidence\(\)/);
  assert.equal(WIRING_SOURCE.includes('readEvidence(request'), false);
  assert.equal(WIRING_SOURCE.includes('readEvidence(c'), false);

  // app.js registration is unchanged: one route, no request-facing seam.
  const registrations = APP_SOURCE.match(/registerV7QualificationEvidenceRoute\(app, \{[^\n]*\}\);/g) ?? [];
  assert.equal(registrations.length, 1, 'exactly one registration in app.js');
  assert.equal(registrations[0], 'registerV7QualificationEvidenceRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner });');
  assert.equal(APP_SOURCE.includes(KEY), false, 'app.js does not mention or write the rehearsal state key');

  // The state key appears in no product source other than the read wiring and
  // the v3-client copy: there is no producer route / UI / writer.
  const srcFiles = [
    ...collectSourceFiles(join(HERE, '../src')),
    ...collectSourceFiles(join(HERE, '../../../packages/shall-product/src')),
  ];
  const mentioning = srcFiles.filter((file) => {
    try { return readFileSync(file, 'utf8').includes(KEY); } catch { return false; }
  }).map((file) => basename(file)).sort(cmp);
  assert.deepEqual(mentioning, ['v3-client.js', 'v7QualificationWiring.js'],
    'only the read wiring and UI copy mention the state key; no producer exists');

  // W678 v3-client identity/pin (W649/W652's pins remain historical).
  const v3Buffer = readFileSync(join(HERE, '../src/v3-client.js'));
  const v3Sha = createHash('sha256').update(v3Buffer).digest('hex');
  const v3 = v3Buffer.toString('utf8');
  assert.equal(v3Sha, '0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3');
  assert.equal(v3Buffer.length, 3389624);
  assert.equal((v3.match(/\n/g) ?? []).length, 41427);
  assert.ok(v3.includes("const V7_QE_WIRED_CORE_IDS = ['evidenceGate', 'ownerReadinessReport', 'verificationDossier', 'permissionRehearsal', 'faultLab'];"));
  assert.ok(v3.includes('permissionRehearsal over the persisted v7.qualification.permissionRehearsal.v1 bundle'));
  assert.ok(v3.includes('faultLab over the persisted v7.qualification.faultLab.v1 bundle'));
  assert.equal(v3.includes('faultLab remains unwired'), false);
  assert.ok(v3.includes('all five wired cores evaluated and passed'));
  assert.ok(v3.includes('without all five wired cores evaluated/pass'));
  assert.ok(v3.includes('there is no producer route or UI for that row yet'));
  assert.ok(v3.includes('permissionRehearsal fail / pending / blocked and faultLab fail / incomplete coverage are never a release qualification'));

  const pin = JSON.parse(readFileSync(
    join(HERE, '../../../reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json'), 'utf8',
  ));
  assert.equal(pin.pinnedInputs.v3ClientSha256, v3Sha);
  assert.equal(pin.pinRefreshW649.by, 'w649-permission-rehearsal');
  assert.equal(pin.pinRefreshW649.task, 'QA01-PERMISSION-REHEARSAL-WIRING');
  assert.equal(pin.pinRefreshW649.v3Client.afterSha256, '0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16');
  assert.equal(pin.pinRefreshW649.v3Client.beforeSha256, 'df8708fc38d29bc5cf8b85d85aa9a837600cde0bd0251f40bfb54da6c8f8eac3');
  assert.equal(pin.pinRefreshW649.v3Client.bytes, 2831267);
  assert.equal(pin.pinRefreshW649.v3Client.lines, 33240);
  assert.equal(pin.verdict.pinsRefreshedByW649, 'w649-permission-rehearsal');
  assert.equal(pin.pinRefreshW652.by, 'w652-faultlab-wiring');
  assert.equal(pin.pinRefreshW652.task, 'QA01-FAULTLAB-WIRING');
  assert.equal(pin.pinRefreshW652.v3Client.beforeSha256, '0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16');
  assert.equal(pin.pinRefreshW652.v3Client.afterSha256, '742697b4f5897ef618667e7045fb6567943fd41ca67af296fc906fa674c04a20');
  assert.notEqual(pin.pinRefreshW652.v3Client.afterSha256, v3Sha,
    'the historical w652 pin was superseded by the w678 pin refresh');
  assert.equal(pin.pinRefreshW652.v3Client.bytes, 2831781);
  assert.equal(pin.pinRefreshW652.v3Client.lines, 33241);
  assert.equal(pin.verdict.pinsRefreshedByW652, 'w652-faultlab-wiring');
  // W678 batch refresh (integrated local-first UX wave): only the current
  // v3-client identity moved; Help review/counts and the H08 inventory stay.
  const w678 = pin.pinRefreshW678;
  assert.equal(w678.by, 'w678-current-pins');
  assert.equal(w678.task, 'CURRENT-PINS-UX');
  assert.equal(w678.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678.baseCommit, 'b0e012c80f5b7696b3faa1f4844214f53fe8f65a');
  assert.deepEqual(w678.changedPins, ['v3ClientSha256']);
  assert.equal(w678.v3Client.beforeSha256, pin.pinRefreshW652.v3Client.afterSha256);
  assert.equal(w678.v3Client.afterSha256, 'c6b45e87041078b604d5cb7aa545373c101d872afc005d9423abcca7964f5168');
  assert.notEqual(w678.v3Client.afterSha256, v3Sha,
    'the historical w678 pin was superseded by the w678-final pin refresh');
  assert.equal(w678.v3Client.beforeBytes, 2831781);
  assert.equal(w678.v3Client.bytes, 2847346);
  assert.equal(w678.v3Client.beforeLines, 33241);
  assert.equal(w678.v3Client.lines, 33514);
  assert.equal(w678.helpSource.snapshotPinRetained, true);
  assert.equal(w678.helpSource.version, '1.4.6');
  assert.equal(w678.helpSource.reviewed, false);
  assert.equal(w678.helpContentEdited, true);
  assert.equal(w678.noUiHookChanges, true);
  assert.equal(w678.h08InventoryUnchanged, true);
  assert.equal(w678.reviewUnchanged.reviewed, false);
  assert.equal(w678.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678.noGoClaimed, true);
  assert.equal(pin.verdict.pinsRefreshedByW678, 'w678-current-pins');
  // W678 final re-pin at e144ba03 (w685 mobile polish): only the current
  // v3-client identity moved; Help content/review and the H08 inventory hold.
  const w678Final = pin.pinRefreshW678Final;
  assert.equal(w678Final.by, 'w678-current-pins-final');
  assert.equal(w678Final.task, 'CURRENT-PINS-UX');
  assert.equal(w678Final.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Final.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Final.baseCommit, 'e144ba0316d21ef4791cf78ab659a2472a0a4ddc');
  assert.deepEqual(w678Final.changedPins, ['v3ClientSha256']);
  assert.equal(w678Final.v3Client.beforeSha256, w678.v3Client.afterSha256);
  assert.equal(w678Final.v3Client.afterSha256, '7a472df9b36bb0d98c23a4d7f814282426f6014f5cf22baf48c65a6055bf4073');
  assert.notEqual(w678Final.v3Client.afterSha256, v3Sha,
    'the historical w678-final pin was superseded by the w678 Help UI scope pin refresh');
  assert.equal(w678Final.v3Client.beforeBytes, 2847346);
  assert.equal(w678Final.v3Client.bytes, 2847906);
  assert.equal(w678Final.v3Client.beforeLines, 33514);
  assert.equal(w678Final.v3Client.lines, 33520);
  assert.deepEqual(w678Final.unchangedInputs, w678.unchangedInputs);
  assert.equal(w678Final.helpContentEdited, false);
  assert.equal(w678Final.noUiHookChanges, true);
  assert.equal(w678Final.h08InventoryUnchanged, true);
  assert.equal(w678Final.reviewUnchanged.reviewed, false);
  assert.equal(w678Final.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Final.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Final.noGoClaimed, true);
  assert.equal(pin.verdict.pinsRefreshedByW678Final, 'w678-current-pins-final');
  // W678 Help UI scope re-pin at 8eb2ade0 (w695): only the current v3-client
  // identity moved; Help content/review and the H08 inventory hold.
  const w678Scope = pin.pinRefreshW678HelpUiScope;
  assert.equal(w678Scope.by, 'w678-current-pins-scope');
  assert.equal(w678Scope.task, 'CURRENT-PINS-UX');
  assert.equal(w678Scope.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Scope.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Scope.baseCommit, '8eb2ade03182299c0d885f3128e3324d765119d3');
  assert.deepEqual(w678Scope.changedPins, ['v3ClientSha256']);
  assert.equal(w678Scope.v3Client.beforeSha256, w678Final.v3Client.afterSha256);
  assert.equal(w678Scope.v3Client.afterSha256, '7e311674e4cc24cdd175875810efd8f6bef4f930b255055d243f3cc4e7eac4b0');
  assert.notEqual(w678Scope.v3Client.afterSha256, v3Sha,
    'the historical w678 Help UI scope pin was superseded by the w678 Help UI fixes pin refresh');
  assert.equal(w678Scope.v3Client.beforeBytes, 2847906);
  assert.equal(w678Scope.v3Client.bytes, 2864743);
  assert.equal(w678Scope.v3Client.beforeLines, 33520);
  assert.equal(w678Scope.v3Client.lines, 33786);
  assert.deepEqual(w678Scope.unchangedInputs, w678Final.unchangedInputs);
  assert.equal(w678Scope.helpContentEdited, false);
  assert.equal(w678Scope.noUiHookChanges, true);
  assert.equal(w678Scope.h08InventoryUnchanged, true);
  assert.equal(w678Scope.reviewUnchanged.reviewed, false);
  assert.equal(w678Scope.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Scope.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Scope.noGoClaimed, true);
  assert.equal(pin.verdict.pinsRefreshedByW678HelpUiScope, 'w678-current-pins-scope');
  // W678 Help UI fixes re-pin at 00c0baab (w699 F1/F2/F2-empty/F3): only the
  // current v3-client identity moved; Help content/review and H08 inventory hold.
  const w678Fixes = pin.pinRefreshW678HelpUiFixes;
  assert.equal(w678Fixes.by, 'w678-current-pins-fixes');
  assert.equal(w678Fixes.task, 'CURRENT-PINS-UX');
  assert.equal(w678Fixes.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Fixes.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Fixes.baseCommit, '00c0baabfea1d2a8be4b7b261e0e1ad3e6d46b24');
  assert.deepEqual(w678Fixes.changedPins, ['v3ClientSha256']);
  assert.equal(w678Fixes.v3Client.beforeSha256, w678Scope.v3Client.afterSha256);
  assert.equal(w678Fixes.v3Client.afterSha256, '906baa7656529a7c60d96d847ea0c17a46411fb2b8e4ebf3f2c827972f5c4f36');
  assert.notEqual(w678Fixes.v3Client.afterSha256, v3Sha,
    'the historical w678 Help UI fixes pin was superseded by the w678 marketplace pin refresh');
  assert.equal(w678Fixes.v3Client.beforeBytes, 2864743);
  assert.equal(w678Fixes.v3Client.bytes, 2865675);
  assert.equal(w678Fixes.v3Client.beforeLines, 33786);
  assert.equal(w678Fixes.v3Client.lines, 33802);
  assert.deepEqual(w678Fixes.unchangedInputs, w678Scope.unchangedInputs);
  assert.equal(w678Fixes.helpContentEdited, false);
  assert.equal(w678Fixes.noUiHookChanges, true);
  assert.equal(w678Fixes.h08InventoryUnchanged, true);
  assert.equal(w678Fixes.reviewUnchanged.reviewed, false);
  assert.equal(w678Fixes.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Fixes.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Fixes.noGoClaimed, true);
  assert.equal(pin.verdict.pinsRefreshedByW678HelpUiFixes, 'w678-current-pins-fixes');
  // W678 marketplace/commercial re-pin at 4a70983d: only the current v3-client
  // identity moved; Help content/review and the H08 inventory hold.
  const w678Market = pin.pinRefreshW678Marketplace;
  assert.equal(w678Market.by, 'w678-current-pins-marketplace');
  assert.equal(w678Market.task, 'CURRENT-PINS-UX');
  assert.equal(w678Market.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Market.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Market.baseCommit, '4a70983db5efd73e6de5e7ee4fa19740ddacfe2e');
  assert.deepEqual(w678Market.changedPins, ['v3ClientSha256']);
  assert.equal(w678Market.v3Client.beforeSha256, w678Fixes.v3Client.afterSha256);
  assert.equal(w678Market.v3Client.afterSha256, 'b23bc57d2bc2f23bfe765a213013db15a4439bd7c51f84a8d882f1e111f88677');
  assert.notEqual(w678Market.v3Client.afterSha256, v3Sha,
    'the historical w678 marketplace pin was superseded by the w678 marketplace UI pin refresh');
  assert.equal(w678Market.v3Client.beforeBytes, 2865675);
  assert.equal(w678Market.v3Client.bytes, 2871868);
  assert.equal(w678Market.v3Client.beforeLines, 33802);
  assert.equal(w678Market.v3Client.lines, 33853);
  assert.deepEqual(w678Market.unchangedInputs, w678Fixes.unchangedInputs);
  assert.equal(w678Market.helpContentEdited, false);
  assert.equal(w678Market.noUiHookChanges, true);
  assert.equal(w678Market.h08InventoryUnchanged, true);
  assert.equal(w678Market.reviewUnchanged.reviewed, false);
  assert.equal(w678Market.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Market.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Market.noGoClaimed, true);
  assert.equal(pin.verdict.pinsRefreshedByW678Marketplace, 'w678-current-pins-marketplace');
  // W678 marketplace UI/skill docs re-pin at ea403fed: only the current
  // v3-client identity moved; Help content/review and the H08 inventory hold.
  const w678MarketUi = pin.pinRefreshW678MarketplaceUi;
  assert.equal(w678MarketUi.by, 'w678-current-pins-marketplace-ui');
  assert.equal(w678MarketUi.task, 'CURRENT-PINS-UX');
  assert.equal(w678MarketUi.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678MarketUi.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678MarketUi.baseCommit, 'ea403fed9a9045157a76ca81fdf72bd1ca62746c');
  assert.deepEqual(w678MarketUi.changedPins, ['v3ClientSha256']);
  assert.equal(w678MarketUi.v3Client.beforeSha256, w678Market.v3Client.afterSha256);
  assert.equal(w678MarketUi.v3Client.afterSha256, 'e2399455d8d15b1dcb10a267095e996510029428b1ed9b101b5f43573d49ca92');
  assert.notEqual(w678MarketUi.v3Client.afterSha256, v3Sha,
    'the historical w678 marketplace UI pin was superseded by the w678 quick-actions pin refresh');
  assert.equal(w678MarketUi.v3Client.beforeBytes, 2871868);
  assert.equal(w678MarketUi.v3Client.bytes, 2877143);
  assert.equal(w678MarketUi.v3Client.beforeLines, 33853);
  assert.equal(w678MarketUi.v3Client.lines, 33892);
  assert.deepEqual(w678MarketUi.unchangedInputs, w678Market.unchangedInputs);
  assert.equal(w678MarketUi.helpContentEdited, false);
  assert.equal(w678MarketUi.noUiHookChanges, true);
  assert.equal(w678MarketUi.h08InventoryUnchanged, true);
  assert.equal(w678MarketUi.reviewUnchanged.reviewed, false);
  assert.equal(w678MarketUi.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678MarketUi.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678MarketUi.noGoClaimed, true);
  assert.equal(pin.verdict.pinsRefreshedByW678MarketplaceUi, 'w678-current-pins-marketplace-ui');
  // W678 quick-actions/sidebar roving scope re-pin at 246d1bcb: only the current
  // v3-client identity moved; Help content/review and the H08 inventory hold.
  const w678Quick = pin.pinRefreshW678MarketplaceQuickActions;
  assert.equal(w678Quick.by, 'w678-current-pins-quick-actions');
  assert.equal(w678Quick.task, 'CURRENT-PINS-UX');
  assert.equal(w678Quick.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Quick.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Quick.baseCommit, '246d1bcb76d1f0b6937262a63e666c00f99ce48f');
  assert.deepEqual(w678Quick.changedPins, ['v3ClientSha256']);
  assert.equal(w678Quick.v3Client.beforeSha256, w678MarketUi.v3Client.afterSha256);
  assert.equal(w678Quick.v3Client.afterSha256, '5cbff0c1ebef8a865d553f2c727fa80ce54bdebb24bc0a2959b0d44f56e9ce75');
  assert.notEqual(w678Quick.v3Client.afterSha256, v3Sha,
    'the historical w678 quick-actions pin was superseded by the w678 Vanthor rebrand refresh');
  assert.equal(w678Quick.v3Client.beforeBytes, 2877143);
  assert.equal(w678Quick.v3Client.bytes, 2879345);
  assert.equal(w678Quick.v3Client.beforeLines, 33892);
  assert.equal(w678Quick.v3Client.lines, 33929);
  assert.deepEqual(w678Quick.unchangedInputs, w678MarketUi.unchangedInputs);
  assert.equal(w678Quick.helpContentEdited, false);
  assert.equal(w678Quick.noUiHookChanges, true);
  assert.equal(w678Quick.h08InventoryUnchanged, true);
  assert.equal(w678Quick.reviewUnchanged.reviewed, false);
  assert.equal(w678Quick.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Quick.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Quick.noGoClaimed, true);
  assert.equal(pin.verdict.pinsRefreshedByW678MarketplaceQuickActions, 'w678-current-pins-quick-actions');
  // W678 Vanthor rebrand re-pin at d60fef1e: only the current v3-client
  // identity moved; Help content/review and the H08 inventory hold.
  const w678Vanthor = pin.pinRefreshW678VanthorRebrand;
  assert.equal(w678Vanthor.by, 'w678-current-pins-vanthor-rebrand');
  assert.equal(w678Vanthor.task, 'CURRENT-PINS-UX');
  assert.equal(w678Vanthor.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Vanthor.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Vanthor.baseCommit, 'd60fef1ed2d3c5766842548502f9ae2cc90a9ebc');
  assert.deepEqual(w678Vanthor.changedPins, ['v3ClientSha256']);
  assert.equal(w678Vanthor.v3Client.beforeSha256, w678Quick.v3Client.afterSha256);
  assert.equal(w678Vanthor.v3Client.afterSha256, 'aaf0c7c0623b13b8823940bb8476bd9a64b92f0020c0f624e1a8dcdb000115fc');
  assert.notEqual(w678Vanthor.v3Client.afterSha256, v3Sha,
    'the historical w678 Vanthor rebrand pin was superseded by the wave2 refresh');
  assert.equal(w678Vanthor.v3Client.beforeBytes, 2879345);
  assert.equal(w678Vanthor.v3Client.bytes, 2881078);
  assert.equal(w678Vanthor.v3Client.beforeLines, 33929);
  assert.equal(w678Vanthor.v3Client.lines, 33954);
  assert.deepEqual(w678Vanthor.unchangedInputs, w678Quick.unchangedInputs);
  assert.equal(w678Vanthor.helpContentEdited, false);
  assert.equal(w678Vanthor.noUiHookChanges, true);
  assert.equal(w678Vanthor.h08InventoryUnchanged, true);
  assert.equal(w678Vanthor.reviewUnchanged.reviewed, false);
  assert.equal(w678Vanthor.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Vanthor.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Vanthor.noGoClaimed, true);
  assert.equal(pin.verdict.pinsRefreshedByW678VanthorRebrand, 'w678-current-pins-vanthor-rebrand');
  // W678 Vanthor wave2 re-pin at 52d36c7a: only the current v3-client identity
  // moved; Help content/review and the H08 inventory hold.
  const w678Wave2 = pin.pinRefreshW678VanthorWave2;
  assert.equal(w678Wave2.by, 'w678-current-pins-vanthor-wave2');
  assert.equal(w678Wave2.task, 'CURRENT-PINS-UX');
  assert.equal(w678Wave2.branch, 'swarm/current-validation-pins-ux');
  assert.equal(w678Wave2.worktree, '.worktrees/worker-678-current-pins');
  assert.equal(w678Wave2.baseCommit, '52d36c7a89680347a9200545a340975c485ffc75');
  assert.deepEqual(w678Wave2.changedPins, ['v3ClientSha256']);
  assert.equal(w678Wave2.v3Client.beforeSha256, w678Vanthor.v3Client.afterSha256);
  assert.equal(w678Wave2.v3Client.afterSha256, '0c1c2b896dc008bb21f55c7d4bf3255bdcc4ecf83fe571d628ee886c0573a2f5');
  assert.equal(w678Wave2.v3Client.beforeBytes, 2881078);
  assert.equal(w678Wave2.v3Client.bytes, 2881098);
  // W678 w741 copy refresh at cfdb2745: wave2 stays historical; the new block
  // carries the chain to the current v3-client pin.
  const w741Copy = pin.pinRefreshW678W741Copy;
  assert.equal(w741Copy.by, 'w678-current-pins-w741-copy');
  assert.equal(w741Copy.task, 'CURRENT-PINS-UX');
  assert.equal(w741Copy.baseCommit, 'cfdb2745d744ee7eb6d8272d4b093017d3cac654');
  assert.deepEqual(w741Copy.changedPins, ['v3ClientSha256']);
  assert.equal(w741Copy.v3Client.beforeSha256, w678Wave2.v3Client.afterSha256);
  assert.equal(w741Copy.v3Client.afterSha256, 'a55b41a22240e7d5bfea8161184dcd87da835bc9330cc0cc63ab054234ae35d0');
  assert.equal(w741Copy.v3Client.beforeBytes, w678Wave2.v3Client.bytes);
  assert.equal(w741Copy.v3Client.bytes, 2881330);
  assert.equal(w741Copy.v3Client.lines, 33954);
  assert.equal(w741Copy.noUiHookChanges, true);
  // W678 w743 approval-review pin at f94d7265: the w741 block stays historical
  // and this block carries the chain to the current v3-client pin.
  const w743ApprovalReview = pin.pinRefreshW678W743ApprovalReview;
  assert.equal(w743ApprovalReview.by, 'w678-current-pins-w743-approval-review');
  assert.equal(w743ApprovalReview.task, 'CURRENT-PINS-UX');
  assert.equal(w743ApprovalReview.baseCommit, 'f94d7265a0d3d47f9635c19b4c4c5b5d98aa8cab');
  assert.deepEqual(w743ApprovalReview.changedPins, ['v3ClientSha256']);
  assert.equal(w743ApprovalReview.v3Client.beforeSha256, w741Copy.v3Client.afterSha256);
  assert.equal(w743ApprovalReview.v3Client.afterSha256, '87ab60f9476e8d1cb3341d1707b63d30801a98cf31c996f803501ca1905efd69');
  assert.equal(w743ApprovalReview.v3Client.beforeBytes, w741Copy.v3Client.bytes);
  assert.equal(w743ApprovalReview.v3Client.bytes, 2881701);
  assert.equal(w743ApprovalReview.v3Client.lines, 33954);
  assert.equal(w743ApprovalReview.noUiHookChanges, true);
  // W678 w745 F6 owner-hardening pin at 95cc6838: the w743 block stays
  // historical and this block carries the chain to the current v3-client pin.
  const w745OwnerHardening = pin.pinRefreshW678W745OwnerHardening;
  assert.equal(w745OwnerHardening.by, 'w678-current-pins-w745-owner-hardening');
  assert.equal(w745OwnerHardening.task, 'CURRENT-PINS-UX');
  assert.equal(w745OwnerHardening.baseCommit, '95cc6838a5d21436cca1c880e0bf0f54d6f39ede');
  assert.deepEqual(w745OwnerHardening.changedPins, ['v3ClientSha256']);
  assert.equal(w745OwnerHardening.v3Client.beforeSha256, w743ApprovalReview.v3Client.afterSha256);
  assert.equal(w745OwnerHardening.v3Client.afterSha256, '51a6a020a2ecd9c6c66cfbd62faa43c5aefcf007ee3ee336ab1fe5730bc262bf');
  assert.equal(w745OwnerHardening.v3Client.beforeBytes, w743ApprovalReview.v3Client.bytes);
  assert.equal(w745OwnerHardening.v3Client.bytes, 2882080);
  assert.equal(w745OwnerHardening.v3Client.lines, 33954);
  assert.equal(w745OwnerHardening.noUiHookChanges, true);
  // STEER integration at 9247c2ee: v3-client grew with the S-02 approval panel
  // and Help prep; w745 stays historical and this block is the current pin.
  const w678Steer = pin.pinRefreshW678SteerIntegration;
  assert.equal(w678Steer.by, 'w678-current-pins-steer-integration');
  assert.equal(w678Steer.task, 'CURRENT-PINS-UX');
  assert.equal(w678Steer.baseCommit, '9247c2ee3de375674405bea0c6ad88e46ff8fc68');
  assert.deepEqual(w678Steer.changedPins, ['v3ClientSha256']);
  assert.equal(w678Steer.v3Client.beforeSha256, w745OwnerHardening.v3Client.afterSha256);
  assert.equal(w678Steer.v3Client.afterSha256, '5c9922ddaea6bf157f2fa2a4937bedc7127ec41a896be815c12004604b6eaa55');
  assert.equal(w678Steer.v3Client.beforeBytes, w745OwnerHardening.v3Client.bytes);
  assert.equal(w678Steer.v3Client.bytes, 2937681);
  assert.equal(w678Steer.v3Client.lines, 34805);
  assert.equal(w678Steer.noUiHookChanges, false);
  // W766 / S-01+S-02 UI fixes at 2b51c6ff: v3-client and v3-style moved again;
  // STEER stays historical and this block is the current pin.
  const w766SteerUiFixes = pin.pinRefreshW678W766SteerUiFixes;
  assert.equal(w766SteerUiFixes.by, 'w678-current-pins-w766-steer-ui-fixes');
  assert.equal(w766SteerUiFixes.task, 'CURRENT-PINS-UX');
  assert.equal(w766SteerUiFixes.baseCommit, '2b51c6ff0bd3e966e1f7b26c6c5ff4aaf5fddfea');
  assert.deepEqual(w766SteerUiFixes.changedPins, ['v3ClientSha256']);
  assert.equal(w766SteerUiFixes.v3Client.beforeSha256, w678Steer.v3Client.afterSha256);
  assert.equal(w766SteerUiFixes.v3Client.afterSha256, '7e6430b4f5cb7eda86e4155db3d7a1c9958e6a6f3ebdc26fa5afc705b19e051a');
  assert.equal(w766SteerUiFixes.v3Client.beforeBytes, w678Steer.v3Client.bytes);
  assert.equal(w766SteerUiFixes.v3Client.bytes, 2973482);
  assert.equal(w766SteerUiFixes.v3Client.lines, 35363);
  assert.equal(w766SteerUiFixes.v3Style.afterSha256, 'b4a40f9859bde3ca24c2e94cb613a937a368186199bf25f87878c0dc8d4a466c');
  assert.equal(w766SteerUiFixes.v3Style.bytes, 205083);
  assert.equal(w766SteerUiFixes.noUiHookChanges, false);
  // MASTER DIRECTIVE 3b39769a: w772 marketplace authz removed the free
  // Validate button in v3-client plus w773/w775 P0 fixes. W766 stays historical.
  const w772W775P0Fixes = pin.pinRefreshW678W772W775P0Fixes;
  assert.equal(w772W775P0Fixes.by, 'w678-current-pins-w772-w775-p0-fixes');
  assert.equal(w772W775P0Fixes.task, 'CURRENT-PINS-UX');
  assert.equal(w772W775P0Fixes.baseCommit, '3b39769a1487b3f8dc07bb4d5ba8bea757fcaaf3');
  assert.deepEqual(w772W775P0Fixes.changedPins, ['v3ClientSha256']);
  assert.equal(w772W775P0Fixes.v3Client.beforeSha256, w766SteerUiFixes.v3Client.afterSha256);
  assert.equal(w772W775P0Fixes.v3Client.afterSha256, 'bcb37fbc7b7eabfedffbaca06c6363c639df8f42dcc186537f9e50e1e1c0510f');
  assert.equal(w772W775P0Fixes.v3Client.beforeBytes, w766SteerUiFixes.v3Client.bytes);
  assert.equal(w772W775P0Fixes.v3Client.bytes, 2973343);
  assert.equal(w772W775P0Fixes.v3Client.lines, 35363);
  assert.equal(w772W775P0Fixes.noUiHookChanges, false);
  // Round 237 w827 Mission Control UI wiring: v3-client moved again;
  // W772 stays historical and this block is the current pin.
  const round237 = pin.pinRefreshW678Round237;
  assert.equal(round237.by, 'w678-current-pins-round-237');
  assert.equal(round237.task, 'CURRENT-PINS-UX');
  assert.equal(round237.baseCommit, '031c7ff64c25ba2be57a3997587d406395b2d1af');
  assert.deepEqual(round237.changedPins, ['v3ClientSha256']);
  assert.equal(round237.v3Client.beforeSha256, w772W775P0Fixes.v3Client.afterSha256);
  assert.equal(round237.v3Client.beforeBytes, w772W775P0Fixes.v3Client.bytes);
  assert.equal(round237.v3Client.bytes, 3016237);
  assert.equal(round237.v3Client.lines, 35910);
  assert.equal(round237.helpContentEdited, false);
  assert.equal(round237.noUiHookChanges, false);
  assert.equal(round237.h08InventoryUnchanged, true);
  assert.equal(round237.noGoClaimed, true);
  // Round 239 w834 token accounting UI: v3-client moved again; round237 stays
  // historical and this block is the current pin.
  const round239 = pin.pinRefreshW678Round239;
  assert.equal(round239.by, 'w678-current-pins-round-239');
  assert.equal(round239.task, 'CURRENT-PINS-UX');
  assert.equal(round239.baseCommit, 'd52bef2f93417cdc5e5518a50b6ab6dbd1641187');
  assert.deepEqual(round239.changedPins, ['v3ClientSha256']);
  assert.equal(round239.v3Client.beforeSha256, round237.v3Client.afterSha256);
  assert.equal(round239.v3Client.afterSha256, '813fe132abb0f2cfbd6452a7077c51cd6c3f070a01bfa6158f28fb8fde47770e');
  assert.equal(round239.v3Client.beforeBytes, round237.v3Client.bytes);
  assert.equal(round239.v3Client.bytes, 3061370);
  assert.equal(round239.v3Client.lines, 36574);
  assert.equal(round239.helpContentEdited, false);
  assert.equal(round239.noUiHookChanges, false);
  assert.equal(round239.h08InventoryUnchanged, true);
  assert.equal(round239.noGoClaimed, true);
  // Round 241 w841 Help review UI: v3-client moved again; round239 stays
  // historical and this block is the current pin.
  const round241 = pin.pinRefreshW678Round241;
  assert.equal(round241.by, 'w678-current-pins-round-241');
  assert.equal(round241.task, 'CURRENT-PINS-UX');
  assert.equal(round241.baseCommit, '0e340dc4270b6deb7f322a67fda81b5816551d4f');
  assert.deepEqual(round241.changedPins, ['v3ClientSha256']);
  assert.equal(round241.v3Client.beforeSha256, round239.v3Client.afterSha256);
  assert.equal(round241.v3Client.afterSha256, '5753e06f035d044ba233fb5057950ab705398dd7f9672a2d7ca9e5cf149a9a24');
  assert.equal(round241.v3Client.beforeBytes, round239.v3Client.bytes);
  assert.equal(round241.v3Client.bytes, 3130037);
  assert.equal(round241.v3Client.lines, 37728);
  assert.equal(round241.helpContentEdited, false);
  assert.equal(round241.noUiHookChanges, false);
  assert.equal(round241.h08InventoryUnchanged, true);
  assert.equal(round241.noGoClaimed, true);
  // Round 242 w844 Budget forecast UI: v3-client moved again; round241 stays
  // historical and this block is the current pin.
  const round242 = pin.pinRefreshW678Round242;
  assert.equal(round242.by, 'w678-current-pins-round-242');
  assert.equal(round242.task, 'CURRENT-PINS-UX');
  assert.equal(round242.baseCommit, '74f9313ef51eda92bc17caa28d790140ac8055c1');
  assert.deepEqual(round242.changedPins, ['v3ClientSha256']);
  assert.equal(round242.v3Client.beforeSha256, round241.v3Client.afterSha256);
  assert.equal(round242.v3Client.afterSha256, 'b9dfc532e6f7e5089e257a6378bf90929761a6662789d1ca08c7914cb6095904');
  assert.equal(round242.v3Client.beforeBytes, round241.v3Client.bytes);
  assert.equal(round242.v3Client.bytes, 3190513);
  assert.equal(round242.v3Client.lines, 38588);
  assert.equal(round242.helpContentEdited, false);
  assert.equal(round242.noUiHookChanges, false);
  assert.equal(round242.h08InventoryUnchanged, true);
  assert.equal(round242.noGoClaimed, true);
  // Round 243 w847 Storage admission UI: v3-client moved again; round242 stays
  // historical and this block is the current pin.
  const round243 = pin.pinRefreshW678Round243;
  assert.equal(round243.by, 'w678-current-pins-round-243');
  assert.equal(round243.task, 'CURRENT-PINS-UX');
  assert.equal(round243.baseCommit, '320017227a58f708b1fa1d3fbecf2f46339e8f5a');
  assert.deepEqual(round243.changedPins, ['v3ClientSha256']);
  assert.equal(round243.v3Client.beforeSha256, round242.v3Client.afterSha256);
  assert.equal(round243.v3Client.afterSha256, '028515063f54b9f67f0196d4ed7191010d2dd05faabf05b4f1a273107160321a');
  assert.equal(round243.v3Client.beforeBytes, round242.v3Client.bytes);
  assert.equal(round243.v3Client.bytes, 3258693);
  assert.equal(round243.v3Client.lines, 39549);
  assert.equal(round243.helpContentEdited, false);
  assert.equal(round243.noUiHookChanges, false);
  assert.equal(round243.h08InventoryUnchanged, true);
  assert.equal(round243.noGoClaimed, true);
  // Round 246 w859 Help review store mode/note UI: v3-client moved again;
  // round243 stays historical and this block is the current pin.
  const round246 = pin.pinRefreshW678Round246;
  assert.equal(round246.by, 'w678-current-pins-round-246');
  assert.equal(round246.task, 'CURRENT-PINS-UX');
  assert.equal(round246.baseCommit, 'd883a948ee5d19f41f13384d9a15bfc1648efe38');
  assert.deepEqual(round246.changedPins, ['v3ClientSha256']);
  assert.equal(round246.v3Client.beforeSha256, round243.v3Client.afterSha256);
  assert.equal(round246.v3Client.afterSha256, 'b620c627b0ab63468e948050a3ffee816ab5f8a396bb03fdc80d9d14527b6efe');
  assert.equal(round246.v3Client.beforeBytes, round243.v3Client.bytes);
  assert.equal(round246.v3Client.bytes, 3264255);
  assert.equal(round246.v3Client.lines, 39602);
  assert.equal(round246.helpContentEdited, false);
  assert.equal(round246.noUiHookChanges, false);
  assert.equal(round246.h08InventoryUnchanged, true);
  assert.equal(round246.noGoClaimed, true);
  // Round 248 w865 usageCoverage warning UI: v3-client moved again;
  // round246 stays historical and this block is the current pin.
  const round248 = pin.pinRefreshW678Round248;
  assert.equal(round248.by, 'w678-current-pins-round-248');
  assert.equal(round248.task, 'CURRENT-PINS-UX');
  assert.equal(round248.baseCommit, '7152bb3f60fe415957d23f3ed379d618ab91a351');
  assert.deepEqual(round248.changedPins, ['v3ClientSha256']);
  assert.equal(round248.v3Client.beforeSha256, round246.v3Client.afterSha256);
  assert.equal(round248.v3Client.afterSha256, '197f5d4059ad390dc0c71437cebbe350ada44bb8838d401406500f648fe1a310');
  assert.equal(round248.v3Client.beforeBytes, round246.v3Client.bytes);
  assert.equal(round248.v3Client.bytes, 3276905);
  assert.equal(round248.v3Client.lines, 39782);
  assert.equal(round248.helpContentEdited, false);
  assert.equal(round248.noUiHookChanges, false);
  assert.equal(round248.h08InventoryUnchanged, true);
  assert.equal(round248.noGoClaimed, true);
  // Round 251 Vanthor rebrand + Ops Center integration block is now historical;
  // round248 remains historical and round251b is the current pin.
  const round251 = pin.pinRefreshW678Round251;
  assert.equal(round251.by, 'w678-current-pins-round-251');
  assert.equal(round251.task, 'CURRENT-PINS-UX');
  assert.equal(round251.baseCommit, '43b5aa44eba049fb375174f38befd2285023698d');
  assert.deepEqual(round251.changedPins, ['v3ClientSha256']);
  assert.equal(round251.v3Client.beforeSha256, round248.v3Client.afterSha256);
  assert.equal(round251.v3Client.afterSha256, 'f336ee93a2444e6960ff8d3a6cb44b32ac612209f204412ae44113b75cbcfe3b');
  assert.equal(round251.v3Client.beforeBytes, round248.v3Client.bytes);
  assert.equal(round251.v3Client.bytes, 3343773);
  assert.equal(round251.v3Client.lines, 40767);
  assert.equal(round251.helpContentEdited, false);
  assert.equal(round251.noUiHookChanges, false);
  assert.equal(round251.h08InventoryUnchanged, true);
  assert.equal(round251.noGoClaimed, true);
  // Round 251b W886 Ops UI chrome restore/opsCenterReset guard block is now historical;
  // round251 stays historical and round252 is the current pin.
  const round251b = pin.pinRefreshW678Round251b;
  assert.equal(round251b.by, 'w678-current-pins-round-251b');
  assert.equal(round251b.task, 'CURRENT-PINS-UX');
  assert.equal(round251b.baseCommit, 'f5f211f873d06654241312df9db280d2028d1f98');
  assert.deepEqual(round251b.changedPins, ['v3ClientSha256']);
  assert.equal(round251b.v3Client.beforeSha256, round251.v3Client.afterSha256);
  assert.equal(round251b.v3Client.afterSha256, '9d95591fe8abcbf596a059f33bfd924b18361e7d9ff515356ff545e1884e7c96');
  assert.equal(round251b.v3Client.beforeBytes, round251.v3Client.bytes);
  assert.equal(round251b.v3Client.bytes, 3345176);
  assert.equal(round251b.v3Client.lines, 40788);
  assert.equal(round251b.helpContentEdited, false);
  assert.equal(round251b.noUiHookChanges, false);
  assert.equal(round251b.h08InventoryUnchanged, true);
  assert.equal(round251b.noGoClaimed, true);
  // Round 252 W889 G2 qualification + W891 Ops Approvals Center + W892 overview: v3-client moved;
  // round251b stays historical and this block is the current pin.
  const round252 = pin.pinRefreshW678Round252;
  assert.equal(round252.by, 'w678-current-pins-round-252');
  assert.equal(round252.task, 'CURRENT-PINS-UX');
  assert.equal(round252.baseCommit, 'af45d3b9aea761f670e0fe5cb0c1b1cd4512b6a4');
  assert.deepEqual(round252.changedPins, ['v3ClientSha256']);
  assert.equal(round252.v3Client.beforeSha256, round251b.v3Client.afterSha256);
  assert.equal(round252.v3Client.afterSha256, v3Sha);
  assert.equal(round252.v3Client.afterSha256, pin.pinnedInputs.v3ClientSha256);
  assert.equal(round252.v3Client.afterSha256, '0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3');
  assert.equal(round252.v3Client.beforeBytes, round251b.v3Client.bytes);
  assert.equal(round252.v3Client.bytes, 3389624);
  assert.equal(round252.v3Client.bytes, v3Buffer.length);
  assert.equal(round252.v3Client.lines, 41427);
  assert.equal(round252.v3Client.lines, (v3.match(/\n/g) ?? []).length);
  assert.equal(round252.helpContentEdited, false);
  assert.equal(round252.noUiHookChanges, false);
  assert.equal(round252.h08InventoryUnchanged, true);
  assert.equal(round252.noGoClaimed, true);
  assert.equal(w678Wave2.v3Client.beforeLines, 33954);
  assert.equal(w678Wave2.v3Client.lines, 33954);
  assert.equal(w678Wave2.v3Client.lines, 33954);
  assert.deepEqual(w678Wave2.unchangedInputs, w678Vanthor.unchangedInputs);
  assert.equal(w678Wave2.helpContentEdited, false);
  assert.equal(w678Wave2.noUiHookChanges, true);
  assert.equal(w678Wave2.h08InventoryUnchanged, true);
  assert.equal(w678Wave2.reviewUnchanged.reviewed, false);
  assert.equal(w678Wave2.reviewUnchanged.criticalSafetyArticles, 18);
  assert.equal(w678Wave2.reviewUnchanged.coverageGate, 'RED');
  assert.equal(w678Wave2.noGoClaimed, true);
  assert.equal(pin.verdict.pinsRefreshedByW678VanthorWave2, 'w678-current-pins-vanthor-wave2');
});

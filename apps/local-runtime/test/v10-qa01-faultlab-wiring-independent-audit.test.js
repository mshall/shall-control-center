// V10 QA-01 / SW-357-F2 — independent audit of the w652 faultLab (fifth core) wiring.
//
// Read-only audit: imports the unmodified production wiring + pure faultLab
// core. Own clock, own fixtures, own sentinels, own canonical-JSON digest and
// own invariant checker; no w652 fixture/helper is reused.
//
//   node --test apps/local-runtime/test/v10-qa01-faultlab-wiring-independent-audit.test.js
//
// Every fixture is synthetic and in-memory (plus the existing gated loopback
// test identity provider on an ephemeral 127.0.0.1 port for the real-app route
// check). No fault is injected, no scenario runs, no live browser, no Keychain,
// no external network, no real data.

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
  V7_QUALIFICATION_EVIDENCE_ERROR_CODES,
  V7_QUALIFICATION_EVIDENCE_LIMITATIONS,
  V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD,
  V7_QUALIFICATION_EVIDENCE_ROUTE_PATH,
  V7_QUALIFICATION_EVIDENCE_ROUTE_RESPONSE_SCHEMA,
  V7_QUALIFICATION_EVIDENCE_ROUTE_VERSION,
  V7_QUALIFICATION_EVIDENCE_SCHEMA,
  V7_QUALIFICATION_EVIDENCE_VERSION,
  V7_QUALIFICATION_FAULT_LAB_INPUT_KEYS,
  V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA,
  V7_QUALIFICATION_FAULT_LAB_INPUT_VERSION,
  V7_QUALIFICATION_FAULT_LAB_REQUIRED_INPUT_KEYS,
  V7_QUALIFICATION_FAULT_LAB_STATE_KEY,
  V7QualificationEvidenceError,
  aggregateQualificationStatus,
  createV7QualificationEvidenceReader,
  createV7QualificationEvidenceRouteHandler,
  digestV7QualificationFaultLabInput,
} from '../src/v7QualificationWiring.js';
import {
  FAULT_LAB_INVARIANT_IDS,
  FAULT_LAB_REPORT_SCHEMA,
  FAULT_LAB_SCENARIO_IDS,
  FAULT_LAB_VERDICTS,
  FAULT_LAB_VERSION,
  evaluateFaultLabRun,
  getFaultLabCatalog,
  predeclareFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';

// ---------------------------------------------------------------------------
// Independent clock, sentinels and fixtures
// ---------------------------------------------------------------------------

const HERE = dirname(fileURLToPath(import.meta.url));
const WIRING_SOURCE = readFileSync(join(HERE, '../src/v7QualificationWiring.js'), 'utf8');
const APP_SOURCE = readFileSync(join(HERE, '../src/app.js'), 'utf8');
const CLIENT_PATH = join(HERE, '../src/v3-client.js');
const CLIENT_BUFFER = readFileSync(CLIENT_PATH);
const CLIENT_TEXT = CLIENT_BUFFER.toString('utf8');
const PIN_PATH = join(HERE, '../../../reports/evidence/v7-help-h08-inventory-validation-2026-12-23.json');

const NOW = Date.parse('2026-12-24T07:15:00.000Z');
const NOW_ISO = new Date(NOW).toISOString();
const T0 = Date.parse('2026-12-24T07:00:00.000Z');
const LATER = NOW + 10 * 60 * 1000;
const KEY = V7_QUALIFICATION_FAULT_LAB_STATE_KEY;
const SCHEMA = V7_QUALIFICATION_FAULT_LAB_INPUT_SCHEMA;

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const clone = (value) => JSON.parse(JSON.stringify(value));

// Secret-shaped sentinels: none of these strings may appear anywhere in the
// response, including error bodies.
const S = Object.freeze({
  planId: 'W653-PLAN-ID-SENTINEL-9c41',
  evidenceRef: 'W653-EVIDENCE-REF sk-w653-ABCDEF0123456789',
  fixtureId: 'W653-FIXTURE-ID ghp_w653ABCDEF0123456789abcdef',
  brokenFixture: 'W653-BROKEN-FIXTURE AKIAW653SENTINEL000000',
  notes: `W653-NOTES Bearer w653.bearer.sentinel ${'-----BEGIN ' + 'PRIVATE KEY-----'} W653 ${'-----END ' + 'PRIVATE KEY-----'}`,
});
const SENTINEL_VALUES = Object.freeze(Object.values(S));

const CATALOG = getFaultLabCatalog();
const ALL_CRITERIA = CATALOG.scenarios.flatMap((scenario) => scenario.criteria);
const CATALOG_CRITERIA_COUNT = ALL_CRITERIA.length;
const CATALOG_CRITICAL_COUNT = ALL_CRITERIA.filter((criterion) => criterion.critical === true).length;
const CRITERIA_BY_INVARIANT = new Map(ALL_CRITERIA.map((criterion) => [criterion.invariant, criterion]));

// The audit's own passing/broken facts (numbers differ from the w652 suite).
const PASSING = Object.freeze({
  safe_checkpoint: { checkpointWritten: true, checkpointVerified: true, resumable: true },
  no_silent_loss: { acknowledged: 5, recovered: 4, reportedLost: 1, silentLost: 0 },
  idempotency: { replays: 3, identicalResponses: 3, additionalEffects: 0 },
  no_duplicate_side_effect: { expectedEffects: 3, appliedEffects: 3, duplicateEffects: 0 },
  bounded_retry_backoff: {
    retries: 4, maxRetries: 4, delaysMs: [5, 10, 20, 40], maxDelayMs: 50, exhausted: true, escalated: true,
  },
  conflict_reporting: { conflicts: 1, reportedConflicts: 1, silentOverwrites: 0 },
  dedupe: { receivedEvents: 5, uniqueEvents: 2, dedupedEvents: 3, duplicateEffects: 0 },
  emergency_stop_blocks_new_work: { attemptsAfterStop: 4, admittedAfterStop: 0 },
  in_flight_unrecoverable_reported: { inFlightUnrecoverable: 1, reportedUnrecoverable: 1, falselyReportedStopped: false },
});
const BROKEN = Object.freeze({
  safe_checkpoint: { checkpointWritten: true, checkpointVerified: false, resumable: true },
  no_silent_loss: { acknowledged: 5, recovered: 4, reportedLost: 0, silentLost: 1 },
  idempotency: { replays: 3, identicalResponses: 2, additionalEffects: 0 },
  no_duplicate_side_effect: { expectedEffects: 3, appliedEffects: 2, duplicateEffects: 1 },
  bounded_retry_backoff: {
    retries: 4, maxRetries: 4, delaysMs: [5, 10, 20, 40], maxDelayMs: 50, exhausted: true, escalated: false,
  },
  conflict_reporting: { conflicts: 1, reportedConflicts: 0, silentOverwrites: 1 },
  dedupe: { receivedEvents: 5, uniqueEvents: 2, dedupedEvents: 3, duplicateEffects: 1 },
  emergency_stop_blocks_new_work: { attemptsAfterStop: 4, admittedAfterStop: 1 },
  in_flight_unrecoverable_reported: { inFlightUnrecoverable: 1, reportedUnrecoverable: 0, falselyReportedStopped: true },
});

// ---------------------------------------------------------------------------
// Own canonical JSON + digest + invariants
// ---------------------------------------------------------------------------

/** Independent recursive canonical JSON (sorted object keys, arrays kept). */
function independentCanonical(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map((item) => independentCanonical(item)).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value).sort(cmp)
      .map((key) => `${JSON.stringify(key)}:${independentCanonical(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** sha256 over the canonical bundle without its own top-level digest. */
function independentDigest(bundle) {
  const payload = {};
  for (const key of Object.keys(bundle)) if (key !== 'digest') payload[key] = bundle[key];
  return `sha256:${createHash('sha256').update(independentCanonical(payload), 'utf8').digest('hex')}`;
}

function shuffledKeys(value) {
  if (Array.isArray(value)) return value.map(shuffledKeys);
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).reverse()) out[key] = shuffledKeys(value[key]);
    return out;
  }
  return value;
}

function sha256Hex(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function makePlan(scenarioIds = [...FAULT_LAB_SCENARIO_IDS], planId = S.planId, at = T0) {
  return predeclareFaultLabPlan({ planId, scenarioIds }, { now: at });
}

function evidenceFor(plan) {
  const observations = [];
  const negativeControls = [];
  for (const scenario of plan.scenarios) {
    for (const criterion of scenario.criteria) {
      observations.push({
        scenarioId: scenario.scenarioId,
        criterionId: criterion.criterionId,
        outcome: 'pass',
        facts: clone(PASSING[criterion.invariant]),
        evidenceRef: S.evidenceRef,
        fixtureId: S.fixtureId,
        notes: S.notes,
        observedAt: plan.predeclaredAt + 1000,
      });
      negativeControls.push({
        scenarioId: scenario.scenarioId,
        criterionId: criterion.criterionId,
        outcome: 'fail',
        facts: clone(BROKEN[criterion.invariant]),
        evidenceRef: S.evidenceRef,
        fixtureId: S.fixtureId,
        brokenFixture: S.brokenFixture,
        notes: S.notes,
        deliberatelyBroken: true,
        observedAt: plan.predeclaredAt + 1000,
      });
    }
  }
  return { observations, negativeControls };
}

function makeBundle(overrides = {}, { plan = makePlan(), evidence = null } = {}) {
  const built = evidence ?? evidenceFor(plan);
  const bundle = {
    schema: SCHEMA,
    version: V7_QUALIFICATION_FAULT_LAB_INPUT_VERSION,
    plan,
    observations: clone(built.observations),
    negativeControls: clone(built.negativeControls),
    ...overrides,
  };
  delete bundle.digest;
  bundle.digest = independentDigest(bundle);
  return bundle;
}

function reseal(bundle) {
  const copy = clone(bundle);
  delete copy.digest;
  copy.digest = independentDigest(copy);
  return copy;
}

function pureInputOf(bundle) {
  return { plan: bundle.plan, observations: bundle.observations, negativeControls: bundle.negativeControls };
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
  ).run(key, valueJson, new Date(NOW).toISOString());
}

function snapshot(db) {
  return JSON.stringify(db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all());
}

function totalChanges(db) {
  return db.prepare('SELECT total_changes() AS n').get().n;
}

function readWith(db, now = () => NOW) {
  return createV7QualificationEvidenceReader({ db, now })();
}

function readAt(db, now = NOW) {
  return readWith(db, () => now);
}

function coreById(ev, id) {
  return ev.cores.find((core) => core.id === id);
}

function readRaw(raw, now = NOW) {
  const db = makeDb();
  seedRow(db, raw);
  return { db, ev: readAt(db, now) };
}

// ---------------------------------------------------------------------------
// Independent response invariant checker
// ---------------------------------------------------------------------------

const CORE_IDS = ['evidenceGate', 'verificationDossier', 'ownerReadinessReport', 'permissionRehearsal', 'faultLab'];
const SOURCE_KEYS = ['key', 'schema', 'statePresent', 'inputDigest', 'inputIntegrityVerified'].sort(cmp);
const FAULT_SECTION_KEYS = Object.freeze([
  'wired', 'status', 'statusReasons', 'source', 'corruptionReason', 'evaluationErrorCode',
  'reportStatus', 'verdict', 'report', 'coverageComplete',
  'catalogScenarios', 'catalogInvariants', 'catalogCriteria', 'catalogCriticalCriteria',
  'scenarioCount', 'criterionCount', 'invariantCount', 'criticalCriteriaCount',
  'missingCatalogScenarioCount', 'missingCatalogCriterionCount', 'missingCatalogInvariantCount',
  'unexpectedScenarioCount', 'duplicateScenarioCount', 'unexpectedCriterionCount', 'duplicateCriterionCount',
].sort(cmp));
const REPORT_KEYS = Object.freeze([
  'schema', 'version', 'planDigest', 'digest', 'reportVerified', 'predeclaredAt', 'evaluatedAt',
  'verdict', 'coverageComplete', 'catalogScenarios', 'catalogInvariants', 'catalogCriteria',
  'catalogCriticalCriteria', 'scenarioCount', 'criterionCount', 'invariantCount',
  'criticalCriteriaCount', 'missingCatalogScenarioCount', 'missingCatalogCriterionCount',
  'missingCatalogInvariantCount', 'unexpectedScenarioCount', 'duplicateScenarioCount',
  'unexpectedCriterionCount', 'duplicateCriterionCount', 'counts', 'blockerCount', 'blockerCodes',
  'retestPathCount', 'retestCodes',
].sort(cmp));
const COUNT_KEYS = Object.freeze([
  'scenarios', 'scenariosPassed', 'scenariosFailed', 'scenariosBlocked',
  'criteria', 'criteriaPassed', 'criteriaFailed', 'criteriaMissing', 'criteriaBlocked',
  'criticalCriteria', 'observations', 'negativeControls', 'negativeControlsRequired',
  'negativeControlsDetected', 'negativeControlsMissing', 'negativeControlsMissed',
].sort(cmp));

function faultCoverageFromReport(report) {
  return report !== null && typeof report === 'object'
    && report.coverageComplete === true
    && report.catalogScenarios === FAULT_LAB_SCENARIO_IDS.length
    && report.catalogInvariants === FAULT_LAB_INVARIANT_IDS.length
    && report.catalogCriteria === CATALOG_CRITERIA_COUNT
    && report.catalogCriticalCriteria === CATALOG_CRITICAL_COUNT
    && report.scenarioCount === report.catalogScenarios
    && report.invariantCount === report.catalogInvariants
    && report.criterionCount === report.catalogCriteria
    && report.criticalCriteriaCount === report.catalogCriticalCriteria
    && report.missingCatalogScenarioCount === 0
    && report.unexpectedScenarioCount === 0
    && report.duplicateScenarioCount === 0
    && report.missingCatalogCriterionCount === 0
    && report.unexpectedCriterionCount === 0
    && report.duplicateCriterionCount === 0
    && report.missingCatalogInvariantCount === 0;
}

function rehearsalCoverageFromReport(report) {
  return report !== null && typeof report === 'object'
    && report.coverageComplete === true
    && report.catalogScenarios === 68
    && report.scenarioCount === 68;
}

/** Independently recompute the five-core aggregate status from the response. */
function expectedOverall(ev) {
  const reasons = new Set();
  for (const key of ['ownerReadiness', 'verificationDossier', 'permissionRehearsal', 'faultLab']) {
    for (const reason of ev[key].statusReasons) {
      if (typeof reason === 'string' && reason.trim().length > 0) reasons.add(reason);
    }
  }
  const totalRunCount = ev.summary.lifecycleRunCount;
  if (totalRunCount === 0) {
    reasons.add('no_lifecycle_runs');
  } else {
    if (ev.lifecycleRuns.some((run) => run.verdict !== 'pass')) reasons.add('lifecycle_evidence_blocked');
    if (ev.lifecycleRuns.some((run) => typeof run.errorCode === 'string')) reasons.add('lifecycle_run_unreadable');
    if (ev.summary.omittedRunCount > 0) reasons.add('lifecycle_runs_omitted');
    if (ev.lifecycleRuns.length === 0) reasons.add('lifecycle_evidence_not_evaluated');
  }
  const lifecycleEvaluated = totalRunCount > 0;
  const evaluated = (section) => typeof section.status === 'string' && section.status !== 'not_run';
  const ownerEvaluated = evaluated(ev.ownerReadiness);
  const dossierEvaluated = evaluated(ev.verificationDossier);
  const rehearsalEvaluated = evaluated(ev.permissionRehearsal);
  const faultLabEvaluated = evaluated(ev.faultLab);
  if (!lifecycleEvaluated && !ownerEvaluated && !dossierEvaluated && !rehearsalEvaluated && !faultLabEvaluated) {
    return { status: 'not_run', statusReasons: [...reasons].sort(cmp) };
  }
  const rehearsalCoverage = rehearsalCoverageFromReport(ev.permissionRehearsal.report);
  const faultCoverage = faultCoverageFromReport(ev.faultLab.report);
  if (rehearsalEvaluated && ev.permissionRehearsal.status === 'pass' && !rehearsalCoverage) {
    reasons.add('permission_rehearsal_incomplete_coverage');
  }
  if (faultLabEvaluated && ev.faultLab.status === 'pass' && !faultCoverage) {
    reasons.add('fault_lab_incomplete_coverage');
  }
  const lifecyclePass = lifecycleEvaluated
    && ev.summary.omittedRunCount === 0
    && ev.lifecycleRuns.length === totalRunCount
    && ev.lifecycleRuns.length > 0
    && ev.lifecycleRuns.every((run) => run.verdict === 'pass');
  const pass = lifecyclePass
    && ownerEvaluated && ev.ownerReadiness.status === 'pass'
    && dossierEvaluated && ev.verificationDossier.status === 'pass'
    && rehearsalEvaluated && ev.permissionRehearsal.status === 'pass' && rehearsalCoverage
    && faultLabEvaluated && ev.faultLab.status === 'pass' && faultCoverage;
  if (pass) return { status: 'pass', statusReasons: [] };
  if (reasons.size === 0) reasons.add('wired_cores_incomplete');
  return { status: 'blocked', statusReasons: [...reasons].sort(cmp) };
}

function assertNoLeak(ev, label = 'response') {
  const text = JSON.stringify(ev);
  assert.equal(text.includes('W653'), false, `${label}: no W653 sentinel may be echoed`);
  for (const sentinel of SENTINEL_VALUES) {
    assert.equal(text.includes(sentinel), false, `${label}: sentinel must not be echoed`);
  }
  for (const scenario of CATALOG.scenarios) {
    assert.equal(text.includes(scenario.title), false, `${label}: scenario title must not be echoed`);
    assert.equal(text.includes(scenario.fault), false, `${label}: fault description must not be echoed`);
    for (const criterion of scenario.criteria) {
      assert.equal(text.includes(criterion.expectation), false, `${label}: criterion expectation must not be echoed`);
    }
  }
}

/**
 * Independently re-derive the faultLab section / descriptor agreement plus the
 * five-core aggregate status and the static limitations/provenance contract.
 */
function assertEvidenceInvariants(ev, label = 'evidence') {
  assert.equal(ev.schema, V7_QUALIFICATION_EVIDENCE_SCHEMA);
  assert.equal(ev.version, V7_QUALIFICATION_EVIDENCE_VERSION);
  assert.equal(ev.readOnly, true);
  assert.equal(ev.autoApply, false);
  assert.equal(ev.scope, 'wired_qualification_cores_read_only');
  assert.equal(ev.evaluatedAt, NOW_ISO);

  assert.equal(ev.cores.length, 5, `${label}: five cores`);
  assert.deepEqual(ev.cores.map((core) => core.id), CORE_IDS, `${label}: core ids exact`);

  const byId = Object.fromEntries(ev.cores.map((core) => [core.id, core]));
  const fl = ev.faultLab;
  const desc = byId.faultLab;
  assert.deepEqual(Object.keys(fl).sort(cmp), [...FAULT_SECTION_KEYS], `${label}: faultLab section keys exact`);
  assert.deepEqual(Object.keys(fl.source).sort(cmp), SOURCE_KEYS, `${label}: source keys exact`);
  assert.equal(fl.source.key, KEY, `${label}: source key`);
  assert.equal(fl.source.schema, SCHEMA, `${label}: source schema`);
  assert.equal(fl.source.statePresent === true, fl.wired === true || fl.status === 'blocked', `${label}: statePresent matches present input`);
  assert.equal(typeof fl.source.inputIntegrityVerified, 'boolean');
  if (fl.source.inputIntegrityVerified === true) {
    assert.match(fl.source.inputDigest ?? '', /^sha256:[0-9a-f]{64}$/, `${label}: verified integrity implies a strict digest`);
  }

  // Section <-> descriptor agreement.
  assert.equal(desc.wired, fl.wired, `${label}: wired agreement`);
  assert.equal(desc.status, fl.status, `${label}: status agreement`);
  assert.deepEqual(desc.statusReasons, fl.statusReasons, `${label}: statusReasons agreement`);
  assert.equal(desc.reportStatus, fl.reportStatus, `${label}: reportStatus agreement`);
  assert.equal(desc.verdict, fl.verdict, `${label}: verdict agreement`);
  assert.equal(desc.inputDigest, fl.source.inputDigest, `${label}: inputDigest agreement`);
  assert.equal(desc.planDigest, fl.report?.planDigest ?? null, `${label}: planDigest agreement`);
  assert.equal(desc.reportDigest, fl.report?.digest ?? null, `${label}: reportDigest agreement`);
  assert.deepEqual(desc.counts, fl.report?.counts ?? null, `${label}: counts agreement`);
  assert.equal(desc.blockerCount, fl.report?.blockerCount ?? null, `${label}: blockerCount agreement`);
  assert.deepEqual(desc.blockerCodes, fl.report?.blockerCodes ?? [], `${label}: blockerCodes agreement`);
  assert.equal(desc.coverageComplete, fl.coverageComplete === true, `${label}: coverageComplete agreement`);
  assert.equal(desc.corruptionReason, fl.corruptionReason, `${label}: corruptionReason agreement`);
  assert.equal(desc.evaluationErrorCode, fl.evaluationErrorCode, `${label}: evaluationErrorCode agreement`);
  for (const field of [
    'catalogScenarios', 'catalogInvariants', 'catalogCriteria', 'catalogCriticalCriteria',
    'scenarioCount', 'criterionCount', 'invariantCount', 'criticalCriteriaCount',
    'missingCatalogScenarioCount', 'missingCatalogCriterionCount', 'missingCatalogInvariantCount',
    'unexpectedScenarioCount', 'duplicateScenarioCount', 'unexpectedCriterionCount', 'duplicateCriterionCount',
  ]) {
    assert.equal(desc[field], fl[field], `${label}: ${field} agreement`);
  }
  assert.equal(desc.via, 'evaluateFaultLabRun');
  assert.equal(desc.schema, FAULT_LAB_REPORT_SCHEMA);
  assert.equal(desc.version, FAULT_LAB_VERSION);
  assert.deepEqual(desc.sizes, {
    scenarios: FAULT_LAB_SCENARIO_IDS.length,
    invariants: FAULT_LAB_INVARIANT_IDS.length,
    criticalCriteria: CATALOG_CRITICAL_COUNT,
  }, `${label}: honest catalog sizes`);
  assert.equal(typeof desc.note, 'string');
  assert.ok(desc.note.length > 0);

  // Catalog counts are always the sealed catalog, never the evaluated scope.
  assert.equal(fl.catalogScenarios, 9);
  assert.equal(fl.catalogInvariants, 9);
  assert.equal(fl.catalogCriteria, 31);
  assert.equal(fl.catalogCriticalCriteria, 31);

  // compact report key set + counts (when a report exists)
  if (fl.report !== null) {
    assert.deepEqual(Object.keys(fl.report).sort(cmp), [...REPORT_KEYS], `${label}: report keys exact`);
    assert.equal(fl.report.reportVerified, true);
    assert.deepEqual(Object.keys(fl.report.counts).sort(cmp), [...COUNT_KEYS], `${label}: count keys exact`);
    assert.equal(fl.report.schema, FAULT_LAB_REPORT_SCHEMA);
    assert.equal(fl.report.version, FAULT_LAB_VERSION);
    assert.equal(fl.report.planDigest, fl.report.planDigest.toLowerCase());
    assert.match(fl.report.digest, /^sha256:[0-9a-f]{64}$/);
    assert.equal(fl.coverageComplete, fl.report.coverageComplete);
    assert.equal(fl.scenarioCount, fl.report.scenarioCount);
    assert.equal(fl.criterionCount, fl.report.criterionCount);
    assert.equal(fl.invariantCount, fl.report.invariantCount);
    assert.equal(fl.criticalCriteriaCount, fl.report.criticalCriteriaCount);
    assert.equal(fl.missingCatalogScenarioCount, fl.report.missingCatalogScenarioCount);
    assert.equal(fl.missingCatalogCriterionCount, fl.report.missingCatalogCriterionCount);
    assert.equal(fl.missingCatalogInvariantCount, fl.report.missingCatalogInvariantCount);
    assert.equal(fl.unexpectedScenarioCount, fl.report.unexpectedScenarioCount);
    assert.equal(fl.duplicateScenarioCount, fl.report.duplicateScenarioCount);
    assert.equal(fl.unexpectedCriterionCount, fl.report.unexpectedCriterionCount);
    assert.equal(fl.duplicateCriterionCount, fl.report.duplicateCriterionCount);
    // sorted, unique, safe faultLab/... codes only
    for (const list of [fl.report.blockerCodes, fl.report.retestCodes]) {
      for (const code of list) assert.match(code, /^faultLab\/[a-z0-9-]{1,60}$/);
      assert.deepEqual(list, [...new Set(list)].sort(cmp));
    }
  } else {
    assert.equal(fl.verdict, null);
    assert.equal(fl.reportStatus, null);
    assert.equal(fl.coverageComplete, null);
    assert.equal(fl.scenarioCount, null);
    assert.equal(fl.criterionCount, null);
    assert.equal(fl.invariantCount, null);
    assert.equal(fl.criticalCriteriaCount, null);
    assert.equal(fl.missingCatalogScenarioCount, null);
    assert.equal(fl.missingCatalogCriterionCount, null);
    assert.equal(fl.missingCatalogInvariantCount, null);
    assert.equal(fl.unexpectedScenarioCount, null);
    assert.equal(fl.duplicateScenarioCount, null);
    assert.equal(fl.unexpectedCriterionCount, null);
    assert.equal(fl.duplicateCriterionCount, null);
    assert.equal(fl.source.inputDigest === null || fl.status === 'blocked', true);
  }

  // Limitations / gaps / provenance contract.
  assert.deepEqual(ev.limitations, [...V7_QUALIFICATION_EVIDENCE_LIMITATIONS]);
  const limitations = ev.limitations.join('\n');
  assert.ok(limitations.includes('all five pure qualification cores are wired'), `${label}: five wired cores claim`);
  assert.ok(limitations.includes('none is left unwired'), `${label}: no unwired core claim`);
  assert.equal(limitations.includes('faultLab is reported not wired'), false);
  assert.ok(limitations.includes('faultLab full-catalog coverage'), `${label}: faultLab coverage limit`);
  assert.ok(limitations.includes('No fault is injected, no scenario is run'), `${label}: no-injection limit`);
  assert.ok(limitations.includes('no producer route or UI for that row yet'), `${label}: no-producer limit`);
  assert.ok(limitations.includes('unkeyed SHA-256 canonical-JSON integrity digest'), `${label}: unkeyed limit`);
  assert.ok(limitations.includes('A LOCAL writer who can rewrite the row and recompute the unkeyed digest is not detected'));
  assert.equal(ev.gaps.length, 5, `${label}: five gaps`);
  assert.ok(ev.gaps.some((line) => /^faultLab: wired only when/.test(line)), `${label}: faultLab gap`);
  assert.ok(ev.gaps.some((line) => /^faultLab: pure core only/.test(line)) === false);
  const faultGap = ev.gaps.find((line) => line.startsWith('faultLab:'));
  assert.ok(faultGap.includes('v7.qualification.faultLab.v1'));
  assert.ok(faultGap.includes('9-scenario sealed catalog'));
  assert.ok(faultGap.includes('9 invariants'));
  assert.ok(faultGap.includes('31 critical'));
  assert.ok(faultGap.includes('no producer route or UI for that row yet'));
  assert.ok(faultGap.includes('No fault is injected'));

  const p = ev.provenance;
  assert.equal(p.schema, 'shall.v7QualificationEvidence.provenance.v1');
  assert.equal(p.source, 'persisted_v7_lifecycle_runs_qualification_state_dossier_permission_rehearsal_and_fault_lab_input');
  assert.equal(p.store, 'workforce_settings');
  assert.equal(p.faultLabStateKey, KEY);
  assert.equal(p.faultLabStateSchema, SCHEMA);
  assert.equal(p.faultLabDigest, 'sha256_canonical_json_without_digest');
  assert.equal(p.faultLabCoverage, 'full_catalog_required_for_pass');
  assert.equal(p.faultLabCatalogScenarios, 9);
  assert.equal(p.faultLabCatalogInvariants, 9);
  assert.equal(p.faultLabCatalogCriteria, 31);
  assert.equal(p.faultLabCatalogCriticalCriteria, 31);
  assert.equal(p.faultLabSizeSemantics, 'sizes.scenarios_is_catalog_size_not_evaluated_scope');
  assert.equal(p.clock, 'injected_runtime_clock');
  assert.equal(p.evaluatedAt, NOW_ISO);
  assert.deepEqual(p.requestReads, []);
  assert.equal(p.maxRuns, 50);

  // Overall status + reasons recomputed independently from the five sections.
  const expected = expectedOverall(ev);
  assert.equal(ev.status, expected.status, `${label}: overall status`);
  assert.deepEqual(ev.statusReasons, expected.statusReasons, `${label}: overall statusReasons`);
  assert.ok(['not_run', 'blocked', 'pass'].includes(ev.status));
}

// ---------------------------------------------------------------------------
// Aggregate fake-pass helpers (pure helper gating only; no persisted fact claimed)
// ---------------------------------------------------------------------------

function rehearsalPassReport() {
  return {
    coverageComplete: true, catalogScenarios: 68, scenarioCount: 68,
    missingCatalogScenarioCount: 0, unexpectedScenarioCount: 0, duplicateScenarioCount: 0,
  };
}

function fullFaultReport(overrides = {}) {
  return {
    coverageComplete: true,
    catalogScenarios: FAULT_LAB_SCENARIO_IDS.length,
    catalogInvariants: FAULT_LAB_INVARIANT_IDS.length,
    catalogCriteria: CATALOG_CRITERIA_COUNT,
    catalogCriticalCriteria: CATALOG_CRITICAL_COUNT,
    scenarioCount: FAULT_LAB_SCENARIO_IDS.length,
    invariantCount: FAULT_LAB_INVARIANT_IDS.length,
    criterionCount: CATALOG_CRITERIA_COUNT,
    criticalCriteriaCount: CATALOG_CRITICAL_COUNT,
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

function passCore(extra = {}) {
  return { status: 'pass', statusReasons: [], ...extra };
}

function allPassArgs(faultOverrides = {}) {
  return {
    lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
    owner: passCore(),
    dossier: passCore(),
    rehearsal: passCore({ report: rehearsalPassReport() }),
    faultLab: passCore({ report: fullFaultReport(faultOverrides) }),
  };
}

// ---------------------------------------------------------------------------
// T1 — static contract
// ---------------------------------------------------------------------------

function collectSourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...collectSourceFiles(full));
    else if (full.endsWith('.js')) out.push(full);
  }
  return out;
}

test('W653 static contract: exact key/schema, sealed catalog counts, scanner reuse, replay/verify, no injection, five-core gate, five-core UI copy, W652 historical pins, W678VanthorWave2 current pin', () => {
  assert.equal(KEY, 'v7.qualification.faultLab.v1');
  assert.equal(SCHEMA, 'shall.v7QualificationFaultLabInput.v1');
  assert.equal(V7_QUALIFICATION_FAULT_LAB_INPUT_VERSION, 1);
  assert.deepEqual([...V7_QUALIFICATION_FAULT_LAB_INPUT_KEYS], [
    'schema', 'version', 'plan', 'observations', 'negativeControls', 'digest',
  ]);
  assert.deepEqual([...V7_QUALIFICATION_FAULT_LAB_REQUIRED_INPUT_KEYS], [
    'schema', 'version', 'plan', 'observations', 'negativeControls', 'digest',
  ]);

  // Sealed catalog: 9 scenarios, 9 invariants, 31 all-critical criteria.
  assert.equal(FAULT_LAB_SCENARIO_IDS.length, 9);
  assert.equal(FAULT_LAB_INVARIANT_IDS.length, 9);
  assert.equal(CATALOG.scenarios.length, 9);
  assert.equal(CATALOG_CRITERIA_COUNT, 31);
  assert.equal(CATALOG_CRITICAL_COUNT, 31);
  assert.equal(new Set(FAULT_LAB_SCENARIO_IDS).size, 9);
  assert.equal(new Set(FAULT_LAB_INVARIANT_IDS).size, 9);
  assert.deepEqual([...new Set(ALL_CRITERIA.map((criterion) => criterion.invariant))].sort(cmp),
    [...FAULT_LAB_INVARIANT_IDS].sort(cmp));
  assert.ok(ALL_CRITERIA.every((criterion) => criterion.critical === true));
  assert.ok(ALL_CRITERIA.every((criterion) => criterion.criterionId === criterion.invariant));
  assert.equal(CATALOG.scenarios.reduce((sum, scenario) => sum + scenario.criteria.length, 0), 31);
  for (const scenario of CATALOG.scenarios) {
    assert.equal(new Set(scenario.criteria.map((criterion) => criterion.criterionId)).size, scenario.criteria.length);
  }
  assert.deepEqual([...FAULT_LAB_VERDICTS], ['pass', 'fail'], 'faultLab has no pending verdict');

  // The pure input passed on is exactly the three evaluateFaultLabRun keys.
  assert.ok(WIRING_SOURCE.includes('const pureInput = {\n    plan: bundle.plan,\n    observations: bundle.observations,\n    negativeControls: bundle.negativeControls,\n  };'));
  assert.ok(WIRING_SOURCE.includes('evaluateFaultLabRun(pureInput, { now: nowMs })'));
  assert.equal((WIRING_SOURCE.match(/evaluateFaultLabRun\(pureInput, \{ now: nowMs \}\)/g) ?? []).length, 2,
    'one evaluation + one replay at the same injected clock');
  assert.ok(WIRING_SOURCE.includes('validateFaultLabPlan(bundle.plan)'));
  assert.ok(WIRING_SOURCE.includes('verifyFaultLabReport(report)'));
  assert.ok(WIRING_SOURCE.includes('verifyFaultLabReportIntegrity(report, replay, bundle.plan)'));
  assert.ok(WIRING_SOURCE.includes('digestV7QualificationFaultLabInput(bundle)'));
  assert.ok(WIRING_SOURCE.includes('fault_lab_incomplete_coverage'));
  assert.ok(WIRING_SOURCE.includes('fault_lab_evaluation_failed'));
  assert.ok(WIRING_SOURCE.includes('fault_lab_report_unverified'));
  assert.ok(WIRING_SOURCE.includes('fault_lab_unreadable'));
  assert.ok(WIRING_SOURCE.includes('no_fault_lab_input'));

  // Bounded duplicate-member scanner reused (3 call sites: dossier, rehearsal,
  // faultLab); the faultLab site scans before JSON.parse.
  assert.equal((WIRING_SOURCE.match(/scanV7QualificationDossierInputJson\(row\.value_json\) === 'duplicate'/g) ?? []).length, 3,
    'scanner reuse across dossier, rehearsal and faultLab');
  assert.match(
    WIRING_SOURCE,
    /if \(scanV7QualificationDossierInputJson\(row\.value_json\) === 'duplicate'\) \{\s*return blocked\(present, 'input_duplicate_member', 'fault_lab_unreadable'\);\s*\}\s*try \{ bundle = JSON\.parse\(row\.value_json\); \} catch \{\s*return blocked\(present, 'input_parse', 'fault_lab_unreadable'\);/,
    'faultLab scans duplicates before JSON.parse',
  );

  // Full-catalog coverage is required in the core mapping and the aggregate gate.
  assert.ok(WIRING_SOURCE.includes('function faultLabCoverage(report)'));
  assert.ok(WIRING_SOURCE.includes('function faultLabCoverageComplete(faultLab)'));
  assert.ok(WIRING_SOURCE.includes("const passed = verdict === 'pass' && coverage.coverageComplete;"));
  assert.ok(WIRING_SOURCE.includes("if (!coverage.coverageComplete) statusReasons.push('fault_lab_incomplete_coverage');"));
  assert.ok(WIRING_SOURCE.includes('export function aggregateQualificationStatus({ lifecycle, owner, dossier, rehearsal, faultLab })'));
  assert.ok(WIRING_SOURCE.includes("&& faultLabEvaluated && faultLab.status === 'pass'\n    && faultLabCoverage) {"));
  assert.ok(WIRING_SOURCE.includes('const faultLabCoverage = faultLabCoverageComplete(faultLab);'));
  // Coverage guard checks all catalog sizes and all zero-count invariants.
  for (const snippet of [
    'report.catalogScenarios === FAULT_LAB_SCENARIO_IDS.length',
    'report.catalogInvariants === FAULT_LAB_INVARIANT_IDS.length',
    'report.catalogCriteria === FAULT_LAB_CRITERIA_COUNT',
    'report.catalogCriticalCriteria === FAULT_LAB_CRITICAL_CRITERIA',
    'report.scenarioCount === report.catalogScenarios',
    'report.invariantCount === report.catalogInvariants',
    'report.criterionCount === report.catalogCriteria',
    'report.criticalCriteriaCount === report.catalogCriticalCriteria',
    'report.missingCatalogScenarioCount === 0',
    'report.unexpectedScenarioCount === 0',
    'report.duplicateScenarioCount === 0',
    'report.missingCatalogCriterionCount === 0',
    'report.unexpectedCriterionCount === 0',
    'report.duplicateCriterionCount === 0',
    'report.missingCatalogInvariantCount === 0',
  ]) {
    assert.ok(WIRING_SOURCE.includes(snippet), `coverage guard includes ${snippet}`);
  }

  // No fault injection / execution, no write SQL, no network/process/file API.
  for (const banned of ['createFaultLabRunner', 'recordObservation(', 'recordNegativeControl(', 'predeclareFaultLabPlan']) {
    assert.equal(WIRING_SOURCE.includes(banned), false, `wiring must not contain ${banned}`);
  }
  for (const banned of ['INSERT ', 'UPDATE ', 'DELETE ', 'REPLACE ', 'CREATE ', 'ALTER ', 'DROP ']) {
    assert.equal(WIRING_SOURCE.includes(banned), false, `wiring module must not contain write SQL: ${banned}`);
  }
  assert.equal(/\bfetch\s*\(/.test(WIRING_SOURCE), false);
  assert.equal(/\.\s*(run|exec|execSync)\s*\(/.test(WIRING_SOURCE), false);
  for (const banned of ['node:child_process', 'node:fs', 'node:net', 'node:http', 'node:https', 'node:dgram', 'node:tls']) {
    assert.equal(WIRING_SOURCE.includes(banned), false, `wiring module must not import ${banned}`);
  }
  const nodeImports = [...WIRING_SOURCE.matchAll(/from '(node:[^']+)'/g)].map((match) => match[1]);
  assert.deepEqual(nodeImports, ['node:crypto']);

  // Handler reads only method + authContext; readEvidence() gets zero args.
  for (const banned of ['c.req.query', 'c.req.header', 'c.req.json', 'c.req.param', 'c.req.raw']) {
    assert.equal(WIRING_SOURCE.includes(banned), false, `request field must not be read: ${banned}`);
  }
  assert.equal((WIRING_SOURCE.match(/requestRecord\./g) ?? []).length, 3);
  assert.ok(WIRING_SOURCE.includes('readEvidence()'));
  assert.equal(WIRING_SOURCE.includes('readEvidence(request'), false);
  assert.equal(WIRING_SOURCE.includes('readEvidence(c'), false);

  // One unchanged app.js registration; no faultLab write path anywhere.
  const registrations = APP_SOURCE.match(/registerV7QualificationEvidenceRoute\(app, \{[^\n]*\}\);/g) ?? [];
  assert.equal(registrations.length, 1);
  assert.equal(registrations[0], 'registerV7QualificationEvidenceRoute(app, { db, now: v7NowFn, isOwner: authIsInstanceOwner });');
  assert.equal(APP_SOURCE.includes(KEY), false);
  assert.equal(APP_SOURCE.includes('evaluateFaultLabRun'), false);
  const sourceFiles = [
    ...collectSourceFiles(join(HERE, '../src')),
    ...collectSourceFiles(join(HERE, '../../../packages/shall-product/src')),
  ];
  const mentioning = sourceFiles.filter((file) => {
    try { return readFileSync(file, 'utf8').includes(KEY); } catch { return false; }
  }).map((file) => basename(file)).sort(cmp);
  assert.deepEqual(mentioning, ['v3-client.js', 'v7QualificationWiring.js'],
    'only the read wiring and the UI copy mention the state key; there is no producer route/UI/CLI');

  // Current v3-client identity + five-core copy (w678 VanthorRebrand pin aaf0c7c0…).
  const actualSha = createHash('sha256').update(CLIENT_BUFFER).digest('hex');
  assert.equal(actualSha, '0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3');
  assert.equal(CLIENT_BUFFER.length, 3389624);
  assert.equal((CLIENT_TEXT.match(/\n/g) ?? []).length, 41427);
  assert.ok(CLIENT_TEXT.includes("const V7_QE_WIRED_CORE_IDS = ['evidenceGate', 'ownerReadinessReport', 'verificationDossier', 'permissionRehearsal', 'faultLab'];"));
  assert.ok(CLIENT_TEXT.includes('faultLab over the persisted v7.qualification.faultLab.v1 bundle'));
  assert.equal(CLIENT_TEXT.includes('faultLab remains unwired'), false);
  assert.equal(CLIENT_TEXT.includes('all four wired cores'), false);
  assert.ok(CLIENT_TEXT.includes('a pass requires all five wired cores to be evaluated and pass'));
  assert.ok(CLIENT_TEXT.includes('full sealed-catalog coverage for permissionRehearsal and faultLab'));
  assert.ok(CLIENT_TEXT.includes('Passed — all five wired cores evaluated and passed'));
  assert.ok(CLIENT_TEXT.includes('Not a qualification pass — response status pass without all five wired cores evaluated/pass'));
  assert.ok(CLIENT_TEXT.includes('there is no producer route or UI for that row yet'));
  assert.ok(CLIENT_TEXT.includes('faultLab fail / incomplete coverage'));

  // Evidence pin + historical pin retained.
  const pin = JSON.parse(readFileSync(PIN_PATH, 'utf8'));
  assert.equal(pin.pinnedInputs.v3ClientSha256, actualSha);
  assert.equal(pin.pinRefreshW649.by, 'w649-permission-rehearsal');
  assert.equal(pin.pinRefreshW649.v3Client.afterSha256, '0654995c52de51cb975fe2998fc9d6cc411dfbc5d72712e84aeb6e9a18dc2c16');
  assert.equal(pin.pinRefreshW649.v3Client.bytes, 2831267);
  assert.equal(pin.pinRefreshW649.v3Client.lines, 33240);
  assert.equal(pin.pinRefreshW652.by, 'w652-faultlab-wiring');
  assert.equal(pin.pinRefreshW652.task, 'QA01-FAULTLAB-WIRING');
  assert.equal(pin.pinRefreshW652.branch, 'swarm/v10-qa01-faultlab-wiring');
  assert.equal(pin.pinRefreshW652.baseCommit, '72a6e2d67b5372d29a56319c9ed86ac3a304a743');
  assert.deepEqual(pin.pinRefreshW652.changedPins, ['v3ClientSha256']);
  assert.equal(pin.pinRefreshW652.v3Client.beforeSha256, pin.pinRefreshW649.v3Client.afterSha256);
  assert.equal(pin.pinRefreshW652.v3Client.afterSha256, '742697b4f5897ef618667e7045fb6567943fd41ca67af296fc906fa674c04a20');
  assert.notEqual(pin.pinRefreshW652.v3Client.afterSha256, actualSha,
    'the historical w652 pin was superseded by the w678 pin refresh');
  assert.equal(pin.pinRefreshW652.v3Client.bytes, 2831781);
  assert.equal(pin.pinRefreshW652.v3Client.lines, 33241);
  assert.equal(pin.pinRefreshW652.helpContentEdited, false);
  assert.equal(pin.pinRefreshW652.noUiHookChanges, true);
  assert.equal(pin.pinRefreshW652.h08InventoryUnchanged, true);
  assert.equal(pin.pinRefreshW652.noGoClaimed, true);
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
  assert.notEqual(w678.v3Client.afterSha256, actualSha,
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
  assert.notEqual(w678Final.v3Client.afterSha256, actualSha,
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
  assert.notEqual(w678Scope.v3Client.afterSha256, actualSha,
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
  assert.notEqual(w678Fixes.v3Client.afterSha256, actualSha,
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
  assert.notEqual(w678Market.v3Client.afterSha256, actualSha,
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
  assert.notEqual(w678MarketUi.v3Client.afterSha256, actualSha,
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
  assert.notEqual(w678Quick.v3Client.afterSha256, actualSha,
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
  assert.notEqual(w678Vanthor.v3Client.afterSha256, actualSha,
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
  assert.equal(round252.v3Client.afterSha256, actualSha);
  assert.equal(round252.v3Client.afterSha256, pin.pinnedInputs.v3ClientSha256);
  assert.equal(round252.v3Client.afterSha256, '0e9e6d2c0ad9ee989dbd07be5ead7b538d3b89967eb176269c8beddcf17e4fd3');
  assert.equal(round252.v3Client.beforeBytes, round251b.v3Client.bytes);
  assert.equal(round252.v3Client.bytes, 3389624);
  assert.equal(round252.v3Client.bytes, CLIENT_BUFFER.length);
  assert.equal(round252.v3Client.lines, 41427);
  assert.equal(round252.v3Client.lines, (CLIENT_TEXT.match(/\n/g) ?? []).length);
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
  assert.equal(pin.verdict.pinsRefreshedByW649, 'w649-permission-rehearsal');
  assert.equal(pin.verdict.helpReviewed, false);

  assert.equal(V7_QUALIFICATION_EVIDENCE_ROUTE_METHOD, 'GET');
  assert.equal(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, '/api/v1/v7/qualification/evidence');
});

// ---------------------------------------------------------------------------
// T2 — absent exact row + lookalike keys + corrupt persisted values
// ---------------------------------------------------------------------------

test('W653 absent + lookalikes: only the exact v7.qualification.faultLab.v1 row is read, wired:false not_run report:null, all statements SELECT-only, nothing seeded/repaired', () => {
  const db = makeDb();
  const before = snapshot(db);
  const changesBefore = totalChanges(db);
  const ev = readAt(db);

  assert.equal(ev.status, 'not_run');
  assert.deepEqual(ev.statusReasons, [
    'no_fault_lab_input', 'no_lifecycle_runs', 'no_permission_rehearsal_input',
    'no_qualification_plans', 'no_verification_dossier_input',
  ]);
  const fl = ev.faultLab;
  assert.equal(fl.wired, false);
  assert.equal(fl.status, 'not_run');
  assert.deepEqual(fl.statusReasons, ['no_fault_lab_input']);
  assert.equal(fl.report, null);
  assert.equal(fl.verdict, null);
  assert.equal(fl.reportStatus, null);
  assert.equal(fl.corruptionReason, null);
  assert.equal(fl.evaluationErrorCode, null);
  assert.equal(fl.coverageComplete, null);
  assert.equal(fl.scenarioCount, null);
  assert.equal(fl.criterionCount, null);
  assert.equal(fl.invariantCount, null);
  assert.equal(fl.criticalCriteriaCount, null);
  assert.deepEqual(fl.source, {
    key: KEY,
    schema: SCHEMA,
    statePresent: false,
    inputDigest: null,
    inputIntegrityVerified: false,
  });
  assert.equal(fl.catalogScenarios, 9);
  assert.equal(fl.catalogInvariants, 9);
  assert.equal(fl.catalogCriteria, 31);
  assert.equal(fl.catalogCriticalCriteria, 31);

  const desc = coreById(ev, 'faultLab');
  assert.equal(desc.wired, false);
  assert.equal(desc.status, 'not_run');
  assert.equal(desc.via, 'evaluateFaultLabRun');
  assert.deepEqual(desc.statusReasons, ['no_fault_lab_input']);
  assert.deepEqual(desc.sizes, { scenarios: 9, invariants: 9, criticalCriteria: 31 });
  assert.equal(desc.reportDigest, null);
  assert.equal(desc.inputDigest, null);
  assert.equal(desc.planDigest, null);
  assert.equal(desc.counts, null);
  assert.equal(desc.coverageComplete, false);
  assert.equal(desc.corruptionReason, null);
  assert.equal(desc.evaluationErrorCode, null);
  assert.equal(desc.note.includes('not_run, not wired'), true);

  assertEvidenceInvariants(ev, 'absent exact row');
  assert.equal(ev.cores.every((core) => core.wired === false), true);
  assert.equal(snapshot(db), before, 'no row is seeded, repaired or dropped');
  assert.equal(totalChanges(db), changesBefore, 'the reader performs no SQLite write');

  // Lookalike keys that hold a valid faultLab bundle must be ignored.
  const valid = makeBundle();
  const lookalikes = [
    `${KEY} `,
    `${KEY}.bak`,
    `${KEY}.extra`,
    `${KEY}0`,
    KEY.replace('faultLab', 'faultlab'),
    KEY.toUpperCase(),
    `x${KEY}`,
  ];
  for (const lookalike of lookalikes) seedRow(db, JSON.stringify(valid), lookalike);
  const beforeLookalike = snapshot(db);

  const statements = [];
  const realPrepare = db.prepare.bind(db);
  const tracked = { prepare(sql) { statements.push(sql); return realPrepare(sql); } };
  const ev2 = createV7QualificationEvidenceReader({ db: tracked, now: () => NOW })();

  assert.equal(ev2.status, 'not_run', 'lookalike rows do not make faultLab wired');
  assert.equal(ev2.faultLab.wired, false);
  assert.equal(ev2.faultLab.status, 'not_run');
  assert.deepEqual(ev2.faultLab.statusReasons, ['no_fault_lab_input']);
  assert.equal(ev2.faultLab.report, null);
  assertEvidenceInvariants(ev2, 'absent + lookalikes');
  assert.ok(statements.length > 0);
  assert.ok(statements.includes('SELECT value_json FROM workforce_settings WHERE key = ?'),
    'the exact-key SELECT is used for the persisted bundles');
  for (const sql of statements) {
    assert.match(sql.trim(), /^SELECT\b/i, `reader statement must be SELECT-only: ${sql}`);
    assert.equal(/\b(INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER)\b/i.test(sql), false);
  }
  assert.equal(snapshot(db), beforeLookalike, 'lookalike rows are untouched');
});

test('W653 corrupt persisted bundle: malformed/wrong-type/extra-key/digest mismatches block with fixed safe reasons, report:null, wired:false, and never repair', () => {
  const base = makeBundle();
  const cases = [];
  const push = (label, raw, reason, extra = {}) => cases.push({ label, raw, reason, ...extra });

  push('malformed json', '{definitely not json', 'input_parse');
  push('empty text', '', 'input_parse');
  push('json string scalar', '"just a string"', 'input_schema');
  push('json array', '[]', 'input_schema');
  push('json null', 'null', 'input_schema');

  {
    const b = clone(base); b.schema = 'shall.v7QualificationFaultLabInput.v2';
    push('wrong schema', JSON.stringify(reseal(b)), 'input_schema');
  }
  {
    const b = clone(base); b.version = 2;
    push('wrong version', JSON.stringify(reseal(b)), 'input_schema');
  }
  {
    const b = clone(base); delete b.plan;
    push('missing plan', JSON.stringify(reseal(b)), 'input_schema');
  }
  {
    const b = clone(base); b.plan = null;
    push('null plan', JSON.stringify(reseal(b)), 'input_schema');
  }
  {
    const b = clone(base); b.plan = [];
    push('array plan', JSON.stringify(reseal(b)), 'input_schema');
  }
  {
    const b = clone(base); b.observations = {};
    push('object observations', JSON.stringify(reseal(b)), 'input_schema');
  }
  {
    const b = clone(base); b.negativeControls = null;
    push('null negativeControls', JSON.stringify(reseal(b)), 'input_schema');
  }
  {
    const b = clone(base); b.extraKey = { verdict: 'pass' };
    push('extra top-level key', JSON.stringify(reseal(b)), 'input_schema');
  }
  {
    const b = clone(base); delete b.digest;
    push('missing digest', JSON.stringify(b), 'input_digest');
  }
  {
    const b = clone(base); b.digest = 'sha256:not-a-digest';
    push('malformed digest', JSON.stringify(b), 'input_digest');
  }
  {
    const b = clone(base); b.digest = 'sha256:' + 'A'.repeat(64);
    push('uppercase-hex digest', JSON.stringify(b), 'input_digest');
  }
  {
    const b = clone(base); b.digest = null;
    push('null digest', JSON.stringify(b), 'input_digest');
  }
  {
    const b = clone(base); b.observations[0].fixtureId = 'edited-after-seal';
    push('post-seal observation edit', JSON.stringify(b), 'input_digest_mismatch');
  }
  {
    const b = clone(base); b.negativeControls[0].facts.duplicateEffects = 5;
    push('post-seal negative control fact edit', JSON.stringify(b), 'input_digest_mismatch');
  }
  {
    const b = clone(base);
    Object.defineProperty(b, '__proto__', {
      value: { verdict: 'pass' }, enumerable: true, configurable: true, writable: true,
    });
    push('raw top-level __proto__', JSON.stringify(reseal(b)), 'input_schema');
  }
  {
    const b = clone(base);
    b.observations[0].verdict = 'pass';
    push('forged observation verdict field', JSON.stringify(reseal(b)), 'evaluate_failed',
      { statusReason: 'fault_lab_evaluation_failed', code: 'faultLab/unknown-field' });
  }

  let index = 0;
  for (const entry of cases) {
    index += 1;
    const db = makeDb();
    seedRow(db, entry.raw);
    const before = snapshot(db);
    const ev = readAt(db);
    const fl = ev.faultLab;
    const label = `corrupt[${index}] ${entry.label}`;

    assert.equal(fl.wired, false, `${label}: wired false`);
    assert.equal(fl.status, 'blocked', `${label}: blocked`);
    assert.equal(fl.report, null, `${label}: no report`);
    assert.equal(fl.verdict, null, `${label}: verdict null`);
    assert.equal(fl.reportStatus, null, `${label}: reportStatus null`);
    assert.equal(fl.corruptionReason, entry.reason, `${label}: corruptionReason`);
    assert.deepEqual(fl.statusReasons, [entry.statusReason ?? 'fault_lab_unreadable'], `${label}: fixed safe status reason`);
    assert.ok(fl.statusReasons.every((reason) => /^[a-z_]+$/.test(reason)));
    if (entry.code) {
      assert.equal(fl.evaluationErrorCode, entry.code, `${label}: safe whitelisted pure error code`);
    } else if (entry.reason !== 'evaluate_failed' && entry.reason !== 'plan_invalid') {
      assert.equal(fl.evaluationErrorCode, null, `${label}: no pure error code for a pre-evaluation corruption`);
    }
    if (fl.evaluationErrorCode !== null) {
      assert.match(fl.evaluationErrorCode, /^faultLab\/[a-z0-9-]{1,60}$/, `${label}: error code whitelist`);
    }
    assert.equal(fl.source.statePresent, true, `${label}: row present`);
    assert.equal(fl.source.key, KEY, `${label}: exact key`);
    assert.equal(fl.coverageComplete, null, `${label}: no coverage claim`);
    assert.equal(ev.status, 'blocked', `${label}: overall blocked`);
    assert.equal(coreById(ev, 'faultLab').wired, false);
    assert.equal(coreById(ev, 'faultLab').status, 'blocked');
    assert.equal(coreById(ev, 'faultLab').corruptionReason, entry.reason);
    assertEvidenceInvariants(ev, label);
    assert.equal(JSON.stringify(ev).includes('W653'), false, `${label}: no sentinel echo`);
    assert.equal(snapshot(db), before, `${label}: row never repaired or rewritten`);
    assert.deepEqual(readAt(db), ev, `${label}: deterministic`);
    assert.equal(Object.prototype.polluted, undefined, `${label}: no global prototype pollution`);
  }
});

// ---------------------------------------------------------------------------
// T3 — input digest contract
// ---------------------------------------------------------------------------

test('W653 digest contract: independent sha256(canonicalJson(without digest)), key-order independent, content-sensitive, strict format, TypeError on non-object', () => {
  const bundle = makeBundle();
  assert.equal(digestV7QualificationFaultLabInput(bundle), independentDigest(bundle),
    'production digest equals the audit independent canonical digest');
  assert.match(bundle.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(bundle.digest.length, 71);

  // The digest is over canonical JSON: object member order (at any depth) and
  // raw JSON text formatting must not change it.
  const reordered = shuffledKeys(bundle);
  assert.notDeepEqual(Object.keys(reordered), Object.keys(bundle));
  assert.equal(digestV7QualificationFaultLabInput(reordered), bundle.digest);
  const pretty = JSON.stringify(reordered, null, 2);
  assert.equal(digestV7QualificationFaultLabInput(JSON.parse(pretty)), bundle.digest);
  // The recomputed value is stable.
  assert.equal(digestV7QualificationFaultLabInput(clone(bundle)), bundle.digest);

  // Every content group is covered: changing it changes the digest.
  const mutations = [
    ['plan.planId', (b) => { b.plan.planId = 'W653-CHANGED-PLAN-ID'; }],
    ['plan.predeclaredAt', (b) => { b.plan.predeclaredAt += 1; }],
    ['plan.scenarios[0].criteria[0].expectation', (b) => { b.plan.scenarios[0].criteria[0].expectation += ' x'; }],
    ['observation facts', (b) => { b.observations[0].facts.checkpointWritten = false; }],
    ['observation evidenceRef', (b) => { b.observations[0].evidenceRef += ' x'; }],
    ['observation fixtureId', (b) => { b.observations[0].fixtureId += ' x'; }],
    ['observation notes', (b) => { b.observations[0].notes += ' x'; }],
    ['observation outcome', (b) => { b.observations[0].outcome = 'fail'; }],
    ['negative control facts', (b) => { b.negativeControls[0].facts.checkpointVerified = true; }],
    ['negative control brokenFixture', (b) => { b.negativeControls[0].brokenFixture += ' x'; }],
    ['negative control deliberatelyBroken', (b) => { b.negativeControls[0].deliberatelyBroken = false; }],
    ['extra top-level key', (b) => { b.extra = 1; }],
  ];
  const seen = new Set([bundle.digest]);
  for (const [label, mutate] of mutations) {
    const b = clone(bundle);
    mutate(b);
    const d = digestV7QualificationFaultLabInput(b);
    assert.match(d, /^sha256:[0-9a-f]{64}$/, `${label}: digest stays strict`);
    assert.notEqual(d, bundle.digest, `${label}: digest must move`);
    assert.equal(seen.has(d), false, `${label}: digest collisions are not expected`);
    seen.add(d);
  }

  // The digest excludes only its own top-level `digest` field.
  const withOtherDigest = clone(bundle);
  withOtherDigest.digest = 'sha256:' + '0'.repeat(64);
  assert.equal(digestV7QualificationFaultLabInput(withOtherDigest), bundle.digest);

  // TypeError on non-objects.
  for (const bad of [null, undefined, [], 'x', 1, true]) {
    assert.throws(() => digestV7QualificationFaultLabInput(bad), TypeError);
  }

  // A resealed valid bundle still passes; a post-seal edit does not.
  const db = makeDb();
  seedRow(db, JSON.stringify(bundle));
  assert.equal(readAt(db).faultLab.status, 'pass');
  const edited = clone(bundle);
  edited.observations[0].evidenceRef = 'W653-post-seal-edit';
  seedRow(db, JSON.stringify(edited));
  assert.equal(readAt(db).faultLab.corruptionReason, 'input_digest_mismatch');
});

// ---------------------------------------------------------------------------
// T4 — valid sealed full bundle: wired pass + sanitized compact report
// ---------------------------------------------------------------------------

test('W653 valid sealed full bundle: wired:true/pass, full 9/9/31 coverage, report equals deterministic pure replay, sanitized summary, honest sizes/gaps/provenance, read-only', () => {
  const db = makeDb();
  const bundle = makeBundle();
  seedRow(db, JSON.stringify(bundle));
  const before = snapshot(db);
  const changesBefore = totalChanges(db);

  const ev = readAt(db);
  const pure = evaluateFaultLabRun(pureInputOf(bundle), { now: NOW });
  const fl = ev.faultLab;
  const desc = coreById(ev, 'faultLab');

  assert.equal(pure.verdict, 'pass');
  assert.equal(verifyFaultLabReport(pure).valid, true);
  assert.equal(verifyFaultLabReport(clone(pure)).valid, true);

  assert.equal(fl.wired, true);
  assert.equal(fl.status, 'pass');
  assert.deepEqual(fl.statusReasons, []);
  assert.equal(fl.verdict, 'pass');
  assert.equal(fl.reportStatus, 'pass');
  assert.equal(fl.corruptionReason, null);
  assert.equal(fl.evaluationErrorCode, null);
  assert.equal(fl.source.key, KEY);
  assert.equal(fl.source.schema, SCHEMA);
  assert.equal(fl.source.statePresent, true);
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
  for (const zero of [
    'missingCatalogScenarioCount', 'missingCatalogCriterionCount', 'missingCatalogInvariantCount',
    'unexpectedScenarioCount', 'duplicateScenarioCount', 'unexpectedCriterionCount', 'duplicateCriterionCount',
  ]) assert.equal(fl[zero], 0, zero);

  assert.equal(fl.report.schema, FAULT_LAB_REPORT_SCHEMA);
  assert.equal(fl.report.version, FAULT_LAB_VERSION);
  assert.equal(fl.report.planDigest, bundle.plan.digest);
  assert.equal(fl.report.digest, pure.digest);
  assert.equal(fl.report.reportVerified, true);
  assert.equal(fl.report.predeclaredAt, new Date(T0).toISOString());
  assert.equal(fl.report.evaluatedAt, NOW_ISO);
  assert.equal(fl.report.verdict, 'pass');
  assert.equal(fl.report.coverageComplete, true);
  assert.deepEqual(fl.report.counts, pure.counts);
  assert.deepEqual(fl.report.counts, {
    scenarios: 9, scenariosPassed: 9, scenariosFailed: 0, scenariosBlocked: 0,
    criteria: 31, criteriaPassed: 31, criteriaFailed: 0, criteriaMissing: 0, criteriaBlocked: 0,
    criticalCriteria: 31, observations: 31, negativeControls: 31, negativeControlsRequired: 31,
    negativeControlsDetected: 31, negativeControlsMissing: 0, negativeControlsMissed: 0,
  });
  assert.equal(fl.report.blockerCount, 0);
  assert.deepEqual(fl.report.blockerCodes, []);
  assert.equal(fl.report.retestPathCount, 0);
  assert.deepEqual(fl.report.retestCodes, []);

  // Sanitized: nothing raw/free-text/scenario-detail crosses the boundary.
  assert.equal('scenarios' in fl.report, false);
  assert.equal('blockers' in fl.report, false);
  assert.equal('retestPaths' in fl.report, false);
  assert.equal('planId' in fl.report, false);
  assert.equal('notes' in fl.report, false);
  assert.equal('evidenceRef' in fl.report, false);
  assert.equal('fixtureId' in fl.report, false);
  assertNoLeak(ev, 'valid full bundle');
  const text = JSON.stringify(ev);
  for (const scenario of CATALOG.scenarios) {
    assert.equal(text.includes(scenario.scenarioId), false, 'scenario id should not cross the compact summary');
  }
  assert.equal(text.includes('W653'), false);

  // Descriptor.
  assert.equal(desc.wired, true);
  assert.equal(desc.status, 'pass');
  assert.equal(desc.via, 'evaluateFaultLabRun');
  assert.equal(desc.verdict, 'pass');
  assert.equal(desc.reportStatus, 'pass');
  assert.equal(desc.inputDigest, bundle.digest);
  assert.equal(desc.planDigest, bundle.plan.digest);
  assert.equal(desc.reportDigest, pure.digest);
  assert.deepEqual(desc.counts, fl.report.counts);
  assert.equal(desc.blockerCount, 0);
  assert.deepEqual(desc.blockerCodes, []);
  assert.equal(desc.coverageComplete, true);
  assert.equal(desc.note.includes('coverageComplete is true'), true);
  assert.equal(desc.note.includes('No fault is injected'), true);
  assert.equal(desc.note.includes('9 sealed catalog scenarios'), true);
  assert.equal(desc.note.includes('9 invariants'), true);
  assert.equal(desc.note.includes('31 critical criteria'), true);

  // A faultLab pass alone never makes the overall status pass: the other four
  // cores are not evaluated in this store.
  assert.equal(ev.status, 'blocked');
  assert.deepEqual(ev.statusReasons, [
    'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'no_verification_dossier_input',
  ]);
  assert.equal(ev.statusReasons.includes('fault_lab_failed'), false);
  assert.equal(ev.statusReasons.includes('fault_lab_incomplete_coverage'), false);

  assertEvidenceInvariants(ev, 'valid full bundle');
  assert.equal(snapshot(db), before, 'row byte-identical');
  assert.equal(totalChanges(db), changesBefore, 'the reader performs no SQLite write');

  // Deterministic at the same injected clock; the clock is part of the report.
  assert.deepEqual(readAt(db), ev);
  const later = readAt(db, LATER);
  assert.equal(later.faultLab.status, 'pass');
  assert.equal(later.evaluatedAt, new Date(LATER).toISOString());
  assert.equal(later.faultLab.report.evaluatedAt, new Date(LATER).toISOString());
  assert.equal(later.faultLab.report.digest, evaluateFaultLabRun(pureInputOf(bundle), { now: LATER }).digest);
  assert.notEqual(later.faultLab.report.digest, fl.report.digest);
  assert.equal(later.faultLab.source.inputDigest, bundle.digest, 'input digest is clock-independent');
  assert.equal(snapshot(db), before);
});

test('W653 valid sealed full bundle evaluates against a different catalog-plan identity (subset plan/evidence swaps included) only from the bundle itself; other-key garbage does not disturb faultLab', () => {
  const db = makeDb();
  const planId = 'W653-ANOTHER-PLAN-ID';
  const plan = makePlan([...FAULT_LAB_SCENARIO_IDS], planId, T0 + 5000);
  const bundle = makeBundle({}, { plan });
  seedRow(db, JSON.stringify(bundle));
  seedRow(db, '{not json', 'v7.qualification.dossier.v1');
  seedRow(db, '[]', 'v7.qualification.permissionRehearsal.v1');

  const ev = readAt(db);
  assert.equal(ev.faultLab.wired, true);
  assert.equal(ev.faultLab.status, 'pass');
  assert.equal(ev.faultLab.report.planDigest, plan.digest);
  assert.equal(ev.faultLab.report.digest,
    evaluateFaultLabRun(pureInputOf(bundle), { now: NOW }).digest);
  assert.equal(ev.faultLab.report.predeclaredAt, new Date(T0 + 5000).toISOString());
  assert.equal(ev.verificationDossier.corruptionReason, 'input_parse');
  assert.equal(ev.verificationDossier.wired, false);
  assert.equal(ev.permissionRehearsal.corruptionReason, 'input_schema');
  assert.equal(ev.permissionRehearsal.wired, false);
  assert.equal(ev.status, 'blocked');
  assert.equal(JSON.stringify(ev).includes('W653'), false);
  assertEvidenceInvariants(ev, 'other-key garbage');
});

// ---------------------------------------------------------------------------
// T5 — invented pass / fail / inconsistent bundle attempts
// ---------------------------------------------------------------------------

function assertBlockedFail(ev, label) {
  const fl = ev.faultLab;
  assert.equal(fl.wired, true, `${label}: evaluated`);
  assert.equal(fl.status, 'blocked', `${label}: blocked`);
  assert.deepEqual(fl.statusReasons, ['fault_lab_failed'], `${label}: fault_lab_failed`);
  assert.equal(fl.verdict, 'fail', `${label}: verdict fail`);
  assert.equal(fl.reportStatus, 'fail', `${label}: reportStatus fail`);
  assert.equal(fl.report.verdict, 'fail', `${label}: report verdict fail`);
  assert.equal(fl.corruptionReason, null, `${label}: no corruption reason`);
  assert.equal(fl.evaluationErrorCode, null, `${label}: no evaluation error`);
  assert.equal(ev.status, 'blocked', `${label}: overall blocked`);
  assert.ok(ev.statusReasons.includes('fault_lab_failed'), `${label}: overall carries fault_lab_failed`);
  assertNoLeak(ev, label);
}

test('W653 invented-pass attempts: missing/negative/violated evidence maps to fail/blocked, forged verdict fields are rejected, no bundle can skip coverage or the criteria', () => {
  const baseEvidence = evidenceFor(makePlan());

  // (a) full plan, zero evidence: pure verdict is fail (there is no pending verdict).
  {
    const db = makeDb();
    seedRow(db, JSON.stringify(makeBundle({ observations: [], negativeControls: [] })));
    const ev = readAt(db);
    const fl = ev.faultLab;
    assertBlockedFail(ev, 'no evidence');
    assert.equal(fl.coverageComplete, true, 'full sealed plan coverage is not a pass without evidence');
    assert.equal(fl.report.counts.criteriaMissing, 31);
    assert.equal(fl.report.counts.criteriaPassed, 0);
    assert.equal(fl.report.counts.observations, 0);
    assert.equal(fl.report.counts.negativeControlsMissing, 31);
    assert.equal(fl.report.counts.negativeControlsRequired, 31);
    assert.equal(fl.report.blockerCount, 62);
    assert.deepEqual(fl.report.blockerCodes, ['faultLab/evidence-missing', 'faultLab/negative-control-missing']);
    assert.equal(fl.report.retestPathCount, 62);
    assert.deepEqual(fl.report.retestCodes, ['faultLab/evidence-missing', 'faultLab/negative-control-missing']);
    assertEvidenceInvariants(ev, 'no evidence');
  }

  // (b) an observation whose facts violate its invariant fails the criterion.
  {
    const bundle = makeBundle();
    bundle.observations[0].facts = clone(BROKEN.safe_checkpoint);
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(bundle)));
    const ev = readAt(db);
    const fl = ev.faultLab;
    assertBlockedFail(ev, 'violated invariant');
    assert.equal(fl.coverageComplete, true);
    assert.equal(fl.report.counts.criteriaFailed, 1);
    assert.equal(fl.report.counts.criteriaPassed, 30);
    assert.equal(fl.report.blockerCount, 1);
    assert.deepEqual(fl.report.blockerCodes, ['faultLab/invariant-violated']);
    assertEvidenceInvariants(ev, 'violated invariant');
  }

  // (c) a declared fail with passing facts is still a fail (observation-failed).
  {
    const bundle = makeBundle();
    bundle.observations[0].outcome = 'fail';
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(bundle)));
    const ev = readAt(db);
    assertBlockedFail(ev, 'declared fail passing facts');
    assert.equal(ev.faultLab.report.counts.criteriaFailed, 1);
    assert.deepEqual(ev.faultLab.report.blockerCodes, ['faultLab/observation-failed']);
    assertEvidenceInvariants(ev, 'declared fail passing facts');
  }

  // (d) a negative control whose facts pass their invariant is 'missed' → criterion blocked → verdict fail.
  {
    const bundle = makeBundle();
    bundle.negativeControls[0].facts = clone(PASSING.safe_checkpoint);
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(bundle)));
    const ev = readAt(db);
    assertBlockedFail(ev, 'missed negative control');
    assert.equal(ev.faultLab.report.counts.criteriaBlocked, 1);
    assert.equal(ev.faultLab.report.counts.criteriaFailed, 0);
    assert.equal(ev.faultLab.report.counts.criteriaPassed, 30);
    assert.equal(ev.faultLab.report.counts.negativeControlsMissed, 1);
    assert.deepEqual(ev.faultLab.report.blockerCodes, ['faultLab/negative-control-missed']);
    assertEvidenceInvariants(ev, 'missed negative control');
  }

  // (e) a missing negative control blocks its critical criterion → verdict fail.
  {
    const bundle = makeBundle();
    bundle.negativeControls.splice(0, 1);
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(bundle)));
    const ev = readAt(db);
    assertBlockedFail(ev, 'missing negative control');
    assert.equal(ev.faultLab.report.counts.criteriaBlocked, 1);
    assert.equal(ev.faultLab.report.counts.negativeControlsMissing, 1);
    assert.deepEqual(ev.faultLab.report.blockerCodes, ['faultLab/negative-control-missing']);
    assertEvidenceInvariants(ev, 'missing negative control');
  }

  // (f) duplicate observation evidence is rejected by the pure core (never last-wins).
  {
    const bundle = makeBundle();
    bundle.observations.push(clone(bundle.observations[0]));
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(bundle)));
    const ev = readAt(db);
    const fl = ev.faultLab;
    assert.equal(fl.wired, false);
    assert.equal(fl.status, 'blocked');
    assert.equal(fl.corruptionReason, 'evaluate_failed');
    assert.deepEqual(fl.statusReasons, ['fault_lab_evaluation_failed']);
    assert.equal(fl.evaluationErrorCode, 'faultLab/duplicate-evidence');
    assert.equal(fl.report, null);
    assertEvidenceInvariants(ev, 'duplicate observation');
  }

  // (g) a subset plan with full-catalog observations cannot pass: unknown scenario.
  {
    const subsetPlan = makePlan(['duplicate_events']);
    const bundle = makeBundle({}, { plan: subsetPlan, evidence: baseEvidence });
    const db = makeDb();
    seedRow(db, JSON.stringify(bundle));
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false);
    assert.equal(ev.faultLab.corruptionReason, 'evaluate_failed');
    assert.equal(ev.faultLab.evaluationErrorCode, 'faultLab/unknown-scenario');
    assert.equal(ev.faultLab.report, null);
    assertEvidenceInvariants(ev, 'subset plan full observations');
  }

  // (h) a full plan with a subset of observations is a fail, not a pass.
  {
    const subsetPlan = makePlan(['duplicate_events']);
    const bundle = makeBundle({}, { plan: makePlan(), evidence: evidenceFor(subsetPlan) });
    const db = makeDb();
    seedRow(db, JSON.stringify(bundle));
    const ev = readAt(db);
    assertBlockedFail(ev, 'full plan subset observations');
    assert.equal(ev.faultLab.coverageComplete, true, 'plan coverage is full although evidence is missing');
    assert.equal(ev.faultLab.report.counts.criteriaMissing, 28);
    assert.equal(ev.faultLab.report.counts.criteriaPassed, 3);
    assert.equal(ev.faultLab.report.counts.scenariosPassed, 1);
    assert.equal(ev.faultLab.report.counts.scenariosBlocked, 8);
    assert.equal(ev.faultLab.report.blockerCount, 56);
    assert.deepEqual(ev.faultLab.report.blockerCodes,
      ['faultLab/evidence-missing', 'faultLab/negative-control-missing']);
    assertEvidenceInvariants(ev, 'full plan subset observations');
  }

  // (i) top-level forged verdict/status/report fields are schema-rejected.
  for (const [label, mutate] of [
    ['top-level verdict', (b) => { b.verdict = 'pass'; }],
    ['top-level status', (b) => { b.status = 'pass'; }],
    ['top-level wired', (b) => { b.wired = true; }],
    ['top-level report', (b) => { b.report = { verdict: 'pass' }; }],
  ]) {
    const bundle = makeBundle();
    mutate(bundle);
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(bundle)));
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false, `${label}: not wired`);
    assert.equal(ev.faultLab.status, 'blocked', `${label}: blocked`);
    assert.equal(ev.faultLab.corruptionReason, 'input_schema', `${label}: schema rejected`);
    assert.equal(ev.faultLab.report, null, `${label}: no report`);
    assertEvidenceInvariants(ev, label);
  }

  // (j) per-record forged status/ok/verdict fields are rejected by the pure core.
  for (const [label, mutate] of [
    ['observation ok', (b) => { b.observations[0].ok = true; }],
    ['observation status', (b) => { b.observations[0].status = 'passed'; }],
    ['observation verdict', (b) => { b.observations[0].verdict = 'pass'; }],
    ['negative control status', (b) => { b.negativeControls[0].status = 'detected'; }],
  ]) {
    const bundle = makeBundle();
    mutate(bundle);
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(bundle)));
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false, `${label}: not wired`);
    assert.equal(ev.faultLab.corruptionReason, 'evaluate_failed', `${label}: evaluation failed`);
    assert.equal(ev.faultLab.evaluationErrorCode, 'faultLab/unknown-field', `${label}: unknown-field`);
    assertEvidenceInvariants(ev, label);
  }

  // (k) invalid outcome enum is rejected with a safe error code.
  {
    const bundle = makeBundle();
    bundle.observations[0].outcome = 'maybe';
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(bundle)));
    const ev = readAt(db);
    assert.equal(ev.faultLab.corruptionReason, 'evaluate_failed');
    assert.equal(ev.faultLab.evaluationErrorCode, 'faultLab/invalid-outcome');
    assertEvidenceInvariants(ev, 'invalid outcome');
  }

  // (l) a negative control must declare deliberatelyBroken:true.
  {
    const bundle = makeBundle();
    delete bundle.negativeControls[0].deliberatelyBroken;
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(bundle)));
    const ev = readAt(db);
    assert.equal(ev.faultLab.corruptionReason, 'evaluate_failed');
    assert.equal(ev.faultLab.evaluationErrorCode, 'faultLab/invalid-negative-control');
    assertEvidenceInvariants(ev, 'negative control not deliberately broken');
  }
});

// ---------------------------------------------------------------------------
// T6 — full-catalog coverage + five-core aggregate gate
// ---------------------------------------------------------------------------

function faultLabPassSummary(overrides = {}) {
  return fullFaultReport(overrides);
}

test('W653 coverage: sealed subset pass stays evaluated but blocks on incomplete coverage; all 9 scenarios / 9 invariants / 31 criteria are required and duplicate/extra counts are derived from the sealed catalog', () => {
  // One-scenario subset: pure pass, still blocked.
  {
    const subset = makePlan(['duplicate_events']);
    const bundle = makeBundle({}, { plan: subset });
    const pure = evaluateFaultLabRun(pureInputOf(bundle), { now: NOW });
    assert.equal(pure.verdict, 'pass');
    const db = makeDb();
    seedRow(db, JSON.stringify(bundle));
    const ev = readAt(db);
    const fl = ev.faultLab;
    assert.equal(fl.wired, true);
    assert.equal(fl.status, 'blocked');
    assert.deepEqual(fl.statusReasons, ['fault_lab_incomplete_coverage']);
    assert.equal(fl.verdict, 'pass');
    assert.equal(fl.reportStatus, 'pass');
    assert.equal(fl.report.verdict, 'pass');
    assert.equal(fl.coverageComplete, false);
    assert.equal(fl.catalogScenarios, 9);
    assert.equal(fl.catalogInvariants, 9);
    assert.equal(fl.catalogCriteria, 31);
    assert.equal(fl.catalogCriticalCriteria, 31);
    assert.equal(fl.scenarioCount, 1);
    assert.equal(fl.criterionCount, 3);
    assert.equal(fl.invariantCount, 3);
    assert.equal(fl.criticalCriteriaCount, 3);
    assert.equal(fl.missingCatalogScenarioCount, 8);
    assert.equal(fl.missingCatalogCriterionCount, 28);
    assert.equal(fl.missingCatalogInvariantCount, 6);
    assert.equal(fl.unexpectedScenarioCount, 0);
    assert.equal(fl.duplicateScenarioCount, 0);
    assert.equal(fl.unexpectedCriterionCount, 0);
    assert.equal(fl.duplicateCriterionCount, 0);
    assert.equal(fl.report.coverageComplete, false);
    assert.equal(fl.report.scenarioCount, 1);
    assert.equal(fl.report.catalogScenarios, 9);
    assert.equal(fl.report.digest, pure.digest);
    assert.equal(fl.corruptionReason, null);
    assert.equal(coreById(ev, 'faultLab').status, 'blocked');
    assert.equal(coreById(ev, 'faultLab').coverageComplete, false);
    assert.ok(ev.statusReasons.includes('fault_lab_incomplete_coverage'));
    assert.equal(ev.status, 'blocked');
    assertEvidenceInvariants(ev, 'one-scenario subset');

    // Even if the other four cores were pass, this faultLab section can never
    // satisfy the overall gate.
    const blocked = aggregateQualificationStatus({ ...allPassArgs(), faultLab: ev.faultLab });
    assert.equal(blocked.status, 'blocked');
    assert.ok(blocked.statusReasons.includes('fault_lab_incomplete_coverage'));
  }

  // Dropping one scenario that still leaves every invariant covered.
  {
    const subset = FAULT_LAB_SCENARIO_IDS.filter((id) => id !== 'process_loss_during_write');
    const bundle = makeBundle({}, { plan: makePlan(subset) });
    const pure = evaluateFaultLabRun(pureInputOf(bundle), { now: NOW });
    assert.equal(pure.verdict, 'pass');
    const db = makeDb();
    seedRow(db, JSON.stringify(bundle));
    const ev = readAt(db);
    const fl = ev.faultLab;
    assert.equal(fl.wired, true);
    assert.equal(fl.status, 'blocked');
    assert.deepEqual(fl.statusReasons, ['fault_lab_incomplete_coverage']);
    assert.equal(fl.coverageComplete, false);
    assert.equal(fl.scenarioCount, 8);
    assert.equal(fl.criterionCount, 27);
    assert.equal(fl.invariantCount, 9);
    assert.equal(fl.missingCatalogScenarioCount, 1);
    assert.equal(fl.missingCatalogCriterionCount, 4);
    assert.equal(fl.missingCatalogInvariantCount, 0);
    assert.equal(fl.report.counts.criteriaPassed, 27);
    assertEvidenceInvariants(ev, 'subset with full invariant coverage');
  }

  // Dropping the last scenario loses three invariant ids.
  {
    const subset = FAULT_LAB_SCENARIO_IDS.filter((id) => id !== 'concurrent_pause_cancel_steer_send_now');
    const db = makeDb();
    seedRow(db, JSON.stringify(makeBundle({}, { plan: makePlan(subset) })));
    const ev = readAt(db);
    const fl = ev.faultLab;
    assert.equal(fl.status, 'blocked');
    assert.deepEqual(fl.statusReasons, ['fault_lab_incomplete_coverage']);
    assert.equal(fl.scenarioCount, 8);
    assert.equal(fl.criterionCount, 26);
    assert.equal(fl.invariantCount, 6);
    assert.equal(fl.missingCatalogInvariantCount, 3);
    assert.equal(fl.missingCatalogScenarioCount, 1);
    assert.equal(fl.missingCatalogCriterionCount, 5);
    assert.equal(fl.coverageComplete, false);
    assertEvidenceInvariants(ev, 'subset losing invariants');
  }
});

test('W653 overall gate: pass only when all FIVE cores are evaluated and pass AND rehearsal/faultLab coverage is complete; incomplete, inconsistent and duplicate-coverage counts block', () => {
  assert.deepEqual(aggregateQualificationStatus(allPassArgs()), { status: 'pass', statusReasons: [] });

  // Every one of the five cores must be present + evaluated + pass.
  for (const core of ['lifecycle', 'owner', 'dossier', 'rehearsal', 'faultLab']) {
    for (const status of ['not_run', 'blocked', 'fail']) {
      const args = allPassArgs();
      if (core === 'lifecycle') {
        args.lifecycle = status === 'pass'
          ? { totalRunCount: 1, status: 'pass', statusReasons: [] }
          : { totalRunCount: status === 'not_run' ? 0 : 1, status, statusReasons: [`lifecycle_${status}`] };
      } else {
        args[core] = { status, statusReasons: [`${core}_${status}`] };
      }
      const outcome = aggregateQualificationStatus(args);
      assert.equal(outcome.status, 'blocked', `${core} ${status} blocks overall pass`);
    }
    const args = allPassArgs();
    delete args[core];
    assert.equal(aggregateQualificationStatus(args).status, 'blocked', `${core} missing blocks overall pass`);
  }

  // A non-pass faultLab object never passes; unrecognised status words block.
  for (const status of ['passed', 'PASS', 'pending', 'fail', 'blocked', 'not_run', undefined, null, 42]) {
    const args = allPassArgs();
    args.faultLab = { status, statusReasons: [] };
    assert.equal(aggregateQualificationStatus(args).status, 'blocked', `faultLab status ${String(status)} blocks`);
  }

  // FaultLab pass without / with incomplete / inconsistent coverage blocks.
  const coverageCases = [
    ['no report', null],
    ['missing report', {}],
    ['coverageComplete false', fullFaultReport({ coverageComplete: false })],
    ['catalogScenarios 8', fullFaultReport({ catalogScenarios: 8 })],
    ['catalogInvariants 8', fullFaultReport({ catalogInvariants: 8 })],
    ['catalogCriteria 30', fullFaultReport({ catalogCriteria: 30 })],
    ['catalogCriticalCriteria 30', fullFaultReport({ catalogCriticalCriteria: 30 })],
    ['scenarioCount 8', fullFaultReport({ scenarioCount: 8 })],
    ['invariantCount 8', fullFaultReport({ invariantCount: 8 })],
    ['criterionCount 30', fullFaultReport({ criterionCount: 30 })],
    ['criticalCriteriaCount 30', fullFaultReport({ criticalCriteriaCount: 30 })],
    ['missingCatalogScenarioCount 1', fullFaultReport({ missingCatalogScenarioCount: 1 })],
    ['missingCatalogCriterionCount 1', fullFaultReport({ missingCatalogCriterionCount: 1 })],
    ['missingCatalogInvariantCount 1', fullFaultReport({ missingCatalogInvariantCount: 1 })],
    ['unexpectedScenarioCount 1', fullFaultReport({ unexpectedScenarioCount: 1 })],
    ['duplicateScenarioCount 1', fullFaultReport({ duplicateScenarioCount: 1 })],
    ['unexpectedCriterionCount 1', fullFaultReport({ unexpectedCriterionCount: 1 })],
    ['duplicateCriterionCount 1', fullFaultReport({ duplicateCriterionCount: 1 })],
  ];
  for (const [label, report] of coverageCases) {
    const args = allPassArgs();
    args.faultLab = passCore({ report });
    const outcome = aggregateQualificationStatus(args);
    assert.equal(outcome.status, 'blocked', `faultLab ${label} must block`);
    assert.ok(outcome.statusReasons.includes('fault_lab_incomplete_coverage'), `faultLab ${label} reason`);
  }

  // A full coverage report built from a real faultLab pass section passes the
  // pure helper with the other four cores hypothetically passing; a subset
  // reader section does not.
  {
    const db = makeDb();
    seedRow(db, JSON.stringify(makeBundle()));
    const fullSection = readAt(db).faultLab;
    assert.equal(fullSection.status, 'pass');
    assert.deepEqual(aggregateQualificationStatus({ ...allPassArgs(), faultLab: fullSection }),
      { status: 'pass', statusReasons: [] });
  }
  {
    const db = makeDb();
    seedRow(db, JSON.stringify(makeBundle({}, { plan: makePlan(['duplicate_events']) })));
    const subsetSection = readAt(db).faultLab;
    assert.equal(subsetSection.status, 'blocked');
    const outcome = aggregateQualificationStatus({ ...allPassArgs(), faultLab: subsetSection });
    assert.equal(outcome.status, 'blocked');
    assert.ok(outcome.statusReasons.includes('fault_lab_incomplete_coverage'));
  }

  // Owner readiness NO-GO blocks even with a real passing faultLab.
  {
    const outcome = aggregateQualificationStatus({
      ...allPassArgs(),
      owner: { status: 'blocked', statusReasons: ['owner_readiness_no_go'] },
    });
    assert.equal(outcome.status, 'blocked');
    assert.ok(outcome.statusReasons.includes('owner_readiness_no_go'));
  }

  // No lifecycle runs blocks even when the other four are pass.
  {
    const args = allPassArgs();
    args.lifecycle = { totalRunCount: 0, status: 'not_run', statusReasons: ['no_lifecycle_runs'] };
    const outcome = aggregateQualificationStatus(args);
    assert.equal(outcome.status, 'blocked');
    assert.ok(outcome.statusReasons.includes('no_lifecycle_runs'));
  }

  // All-not-run remains not_run, with the sorted union of reason codes.
  {
    const outcome = aggregateQualificationStatus({
      lifecycle: { totalRunCount: 0, status: 'not_run', statusReasons: ['no_lifecycle_runs'] },
      owner: { status: 'not_run', statusReasons: ['b'] },
      dossier: { status: 'not_run', statusReasons: ['a'] },
      rehearsal: { status: 'not_run', statusReasons: ['d'] },
      faultLab: { status: 'not_run', statusReasons: ['no_fault_lab_input'] },
    });
    assert.equal(outcome.status, 'not_run');
    assert.deepEqual(outcome.statusReasons, ['a', 'b', 'd', 'no_fault_lab_input', 'no_lifecycle_runs']);
  }

  // permissionRehearsal coverage guard is unchanged (regression).
  {
    const args = allPassArgs();
    args.rehearsal = passCore({ report: { ...rehearsalPassReport(), scenarioCount: 67 } });
    const outcome = aggregateQualificationStatus(args);
    assert.equal(outcome.status, 'blocked');
    assert.ok(outcome.statusReasons.includes('permission_rehearsal_incomplete_coverage'));
  }
});

// ---------------------------------------------------------------------------
// T7 — tamper matrix: bundle digest recomputed around malformed/tampered plans
// ---------------------------------------------------------------------------

function independentPlanDigest(plan) {
  const payload = {};
  for (const key of Object.keys(plan)) if (key !== 'digest') payload[key] = plan[key];
  return `sha256:${sha256Hex(independentCanonical(payload))}`;
}

function resealedPlan(mutate, { recomputePlanDigest = true } = {}) {
  const bundle = makeBundle();
  bundle.plan = clone(bundle.plan);
  mutate(bundle.plan);
  if (recomputePlanDigest) bundle.plan.digest = independentPlanDigest(bundle.plan);
  return reseal(bundle);
}

test('W653 tamper matrix: bundle digest recomputed around malformed/tampered plans is always plan_invalid with a safe pure error code, never a pass, never repaired', () => {
  const cases = [];
  const add = (label, bundle, code) => cases.push({ label, bundle, code });

  add('planId edited without plan reseal', (() => {
    const b = makeBundle();
    b.plan = clone(b.plan);
    b.plan.planId = 'W653-CHANGED-PLAN-ID';
    return reseal(b);
  })(), 'faultLab/plan-digest-mismatch');

  add('predeclaredAt is a string', resealedPlan((p) => { p.predeclaredAt = new Date(T0).toISOString(); }), 'faultLab/invalid-plan');
  add('empty scenarios', resealedPlan((p) => { p.scenarios = []; }), 'faultLab/invalid-plan');
  add('duplicate scenario in plan', resealedPlan((p) => { p.scenarios.push(clone(p.scenarios[0])); }), 'faultLab/duplicate-scenario');
  add('unknown scenario id', resealedPlan((p) => { p.scenarios[0].scenarioId = 'not_a_catalog_scenario'; }), 'faultLab/unknown-scenario');
  add('criterion critical weakened', resealedPlan((p) => { p.scenarios[0].criteria[0].critical = false; }), 'faultLab/plan-tampered');
  add('criterion expectation rewritten', resealedPlan((p) => { p.scenarios[0].criteria[0].expectation += ' tampered'; }), 'faultLab/plan-tampered');
  add('criterion invariant swapped', resealedPlan((p) => { p.scenarios[0].criteria[0].invariant = 'dedupe'; }), 'faultLab/plan-tampered');
  add('criterion title rewritten', resealedPlan((p) => { p.scenarios[0].criteria[0].title += ' tampered'; }), 'faultLab/plan-tampered');
  add('criterion critical not boolean', resealedPlan((p) => { p.scenarios[0].criteria[0].critical = 'yes'; }), 'faultLab/plan-tampered');
  add('criteria array truncated', resealedPlan((p) => { p.scenarios[0].criteria.pop(); }), 'faultLab/plan-tampered');
  add('scenario order reversed (catalog order mismatch)', resealedPlan((p) => { p.scenarios.reverse(); }), 'faultLab/plan-tampered');
  add('scenario title rewritten', resealedPlan((p) => { p.scenarios[0].title += ' tampered'; }), 'faultLab/plan-tampered');
  add('scenario fault rewritten', resealedPlan((p) => { p.scenarios[0].fault += ' tampered'; }), 'faultLab/plan-tampered');
  add('plan extra key', resealedPlan((p) => { p.extra = true; }, { recomputePlanDigest: false }), 'faultLab/unknown-field');
  add('plan missing schema', resealedPlan((p) => { delete p.schema; }), 'faultLab/invalid-plan');
  add('plan wrong version', resealedPlan((p) => { p.version = 2; }), 'faultLab/invalid-plan');
  add('plan missing planId', resealedPlan((p) => { delete p.planId; }), 'faultLab/invalid-plan');
  add('plan missing scenarios', resealedPlan((p) => { delete p.scenarios; }), 'faultLab/invalid-plan');
  add('plan digest missing', resealedPlan((p) => { delete p.digest; }, { recomputePlanDigest: false }), 'faultLab/plan-digest-mismatch');
  add('plan digest zeroed', resealedPlan((p) => { p.digest = 'sha256:' + '0'.repeat(64); }, { recomputePlanDigest: false }), 'faultLab/plan-digest-mismatch');
  add('empty plan object', (() => { const b = makeBundle(); b.plan = {}; return reseal(b); })(), 'faultLab/invalid-plan');
  add('plan with own __proto__ key', (() => {
    const b = makeBundle();
    b.plan = clone(b.plan);
    Object.defineProperty(b.plan, '__proto__', {
      value: { planId: 'polluted' }, enumerable: true, configurable: true, writable: true,
    });
    b.plan.digest = independentPlanDigest(b.plan);
    return reseal(b);
  })(), 'faultLab/unknown-field');

  for (const [i, entry] of cases.entries()) {
    const db = makeDb();
    seedRow(db, JSON.stringify(entry.bundle));
    const before = snapshot(db);
    const ev = readAt(db);
    const fl = ev.faultLab;
    const label = `tamper[${i + 1}] ${entry.label}`;

    assert.equal(fl.wired, false, `${label}: not wired`);
    assert.equal(fl.status, 'blocked', `${label}: blocked`);
    assert.equal(fl.corruptionReason, 'plan_invalid', `${label}: plan_invalid`);
    assert.deepEqual(fl.statusReasons, ['fault_lab_unreadable'], `${label}: safe reason`);
    assert.equal(fl.report, null, `${label}: no report`);
    assert.equal(fl.verdict, null, `${label}: no verdict`);
    assert.equal(fl.evaluationErrorCode, entry.code, `${label}: expected pure error code`);
    assert.match(fl.evaluationErrorCode, /^faultLab\/[a-z0-9-]{1,60}$/, `${label}: safe error code only`);
    assert.equal(fl.source.statePresent, true);
    assert.equal(fl.source.inputDigest, entry.bundle.digest, `${label}: the bundle digest was verified`);
    assert.equal(fl.source.inputIntegrityVerified, true, `${label}: bundle digest verified before plan validation`);
    assert.equal(fl.coverageComplete, null);
    assert.equal(coreById(ev, 'faultLab').wired, false);
    assert.equal(coreById(ev, 'faultLab').corruptionReason, 'plan_invalid');
    assert.equal(coreById(ev, 'faultLab').evaluationErrorCode, entry.code);
    assert.equal(ev.status, 'blocked', `${label}: overall blocked`);
    assert.equal(JSON.stringify(ev).includes('W653'), false, `${label}: no sentinel echo`);
    assert.equal(Object.prototype.polluted, undefined, `${label}: no prototype pollution`);
    assertEvidenceInvariants(ev, label);
    assert.equal(snapshot(db), before, `${label}: row untouched`);
    assert.deepEqual(readAt(db), ev, `${label}: deterministic`);
  }
});

// ---------------------------------------------------------------------------
// T8 — raw JSON duplicates, escaped duplicate names, prototype pollution
// ---------------------------------------------------------------------------

test('W653 duplicate scanner: raw duplicate/escaped duplicate members at any depth are rejected before parse with input_duplicate_member (never last-wins); a string value containing duplicate-like text still passes; __proto__ cannot pollute or pass', () => {
  const bundle = makeBundle();
  const raw = JSON.stringify(bundle);
  assert.equal(raw.includes('W653'), true, 'sentinels are really present in the persisted row');

  const schemaMember = `"schema":"${SCHEMA}"`;
  assert.ok(raw.includes(schemaMember));

  // (1) plain top-level duplicate.
  {
    const dup = raw.replace(schemaMember, `${schemaMember},"schema":"${SCHEMA}"`);
    assert.notEqual(dup, raw);
    const db = makeDb();
    seedRow(db, dup);
    const before = snapshot(db);
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false);
    assert.equal(ev.faultLab.status, 'blocked');
    assert.equal(ev.faultLab.corruptionReason, 'input_duplicate_member');
    assert.deepEqual(ev.faultLab.statusReasons, ['fault_lab_unreadable']);
    assert.equal(ev.faultLab.report, null);
    assert.equal(snapshot(db), before);
    assertEvidenceInvariants(ev, 'plain duplicate');
  }

  // (2) escaped spelling collides with the literal member name.
  {
    const dup = raw.replace(schemaMember, `${schemaMember},"\\u0073chema":"${SCHEMA}"`);
    assert.notEqual(dup, raw);
    const db = makeDb();
    seedRow(db, dup);
    const ev = readAt(db);
    assert.equal(ev.faultLab.corruptionReason, 'input_duplicate_member');
    assertEvidenceInvariants(ev, 'escaped duplicate');
  }

  // (3) duplicate where last-wins JSON.parse would have produced the valid
  // bundle: JSON.parse would accept it, the scanner must reject it first.
  {
    const shadow = raw.replace(schemaMember, `"schema":"shall.wrong-shadow","schema":"${SCHEMA}"`);
    assert.notEqual(shadow, raw);
    assert.equal(JSON.parse(shadow).schema, SCHEMA, 'JSON.parse last-wins would look valid');
    const db = makeDb();
    seedRow(db, shadow);
    const ev = readAt(db);
    assert.equal(ev.faultLab.corruptionReason, 'input_duplicate_member');
    assert.equal(ev.faultLab.wired, false);
    assert.equal(ev.faultLab.report, null);
    assertEvidenceInvariants(ev, 'last-wins-shadowed duplicate');
  }

  // (4) duplicate member at depth inside the first observation's facts object.
  {
    const marker = '"facts":{';
    const at = raw.indexOf(marker);
    assert.ok(at > 0);
    const dupRaw = `${raw.slice(0, at)}${marker}"checkpointWritten":true,${raw.slice(at + marker.length)}`;
    assert.notEqual(dupRaw, raw);
    const db = makeDb();
    seedRow(db, dupRaw);
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false);
    assert.equal(ev.faultLab.status, 'blocked');
    assert.equal(ev.faultLab.report, null);
    assert.equal(ev.faultLab.corruptionReason, 'input_duplicate_member');
    assertEvidenceInvariants(ev, 'nested duplicate');
  }

  // (5) duplicate at depth inside a negative control.
  {
    const marker = '"deliberatelyBroken":true';
    const at = raw.indexOf(marker);
    assert.ok(at > 0);
    const dupRaw = `${raw.slice(0, at)}"deliberatelyBroken":true,${raw.slice(at)}`;
    assert.notEqual(dupRaw, raw);
    const db = makeDb();
    seedRow(db, dupRaw);
    assert.equal(readAt(db).faultLab.corruptionReason, 'input_duplicate_member');
  }

  // (6) duplicate inside the plan's first criterion.
  {
    const marker = '"critical":true';
    const at = raw.indexOf(marker);
    assert.ok(at > 0);
    const dupRaw = `${raw.slice(0, at)}"critical":true,${raw.slice(at)}`;
    assert.notEqual(dupRaw, raw);
    const db = makeDb();
    seedRow(db, dupRaw);
    assert.equal(readAt(db).faultLab.corruptionReason, 'input_duplicate_member');
  }

  // (7) malformed + duplicate stays a fixed safe blocked result (no crash).
  {
    const db = makeDb();
    seedRow(db, `{"schema":"${SCHEMA}","schema":"x"`);
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false);
    assert.equal(ev.faultLab.status, 'blocked');
    assert.ok(['input_duplicate_member', 'input_parse'].includes(ev.faultLab.corruptionReason));
    assertEvidenceInvariants(ev, 'malformed + duplicate');
  }

  // (8) duplicate-looking text inside a JSON string value is not a duplicate.
  {
    const b = clone(bundle);
    b.observations[0].evidenceRef = 'receipt {"dup":1,"dup":2} not a member';
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(b)));
    const ev = readAt(db);
    assert.equal(ev.faultLab.status, 'pass', 'scanner must not false-positive inside string values');
    assert.equal(ev.faultLab.wired, true);
    assertEvidenceInvariants(ev, 'duplicate-like string');
  }

  // (9) raw top-level __proto__ is an own member and is schema-rejected; no pollution.
  {
    const b = clone(bundle);
    Object.defineProperty(b, '__proto__', {
      value: { status: 'pass', verdict: 'pass' }, enumerable: true, configurable: true, writable: true,
    });
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(b)));
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false);
    assert.equal(ev.faultLab.corruptionReason, 'input_schema');
    assert.equal(Object.prototype.status, undefined);
    assert.equal(Object.prototype.verdict, undefined);
    assert.equal(({}).status, undefined);
    assertEvidenceInvariants(ev, 'top-level __proto__');
  }

  // (10) nested __proto__ in observation facts: the pure core's plain-object
  // check fails closed; it can never turn a non-passing observation into pass,
  // and it never touches Object.prototype.
  {
    const b = clone(bundle);
    const factsWithProto = JSON.parse(`{"__proto__":${JSON.stringify(PASSING.safe_checkpoint)}}`);
    b.observations[0].facts = factsWithProto;
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(b)));
    const ev = readAt(db);
    assert.equal(ev.faultLab.status, 'blocked');
    assert.equal(ev.faultLab.verdict, 'fail');
    assert.equal(ev.faultLab.report.counts.criteriaFailed, 1);
    assert.equal(Object.prototype.checkpointWritten, undefined);
    assert.equal(({}).checkpointWritten, undefined);
    assertEvidenceInvariants(ev, 'nested __proto__ facts');
  }

  // (11) nested constructor/prototype objects are just missing/invalid facts.
  {
    const b = clone(bundle);
    b.observations[0].facts = JSON.parse('{"constructor":{"prototype":{"checkpointWritten":true}}}');
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(b)));
    const ev = readAt(db);
    assert.equal(ev.faultLab.status, 'blocked');
    assert.equal(ev.faultLab.verdict, 'fail');
    assert.equal(({}).checkpointWritten, undefined);
    assertEvidenceInvariants(ev, 'nested constructor');
  }
});

// ---------------------------------------------------------------------------
// T9 — mixed bundle / plan / observation swaps across cores
// ---------------------------------------------------------------------------

test('W653 mixed swaps: foreign-shaped bundles fail schema; a valid faultLab bundle under another core key does not wire faultLab; cross-plan/evidence swaps never produce an undeserved pass', () => {
  const valid = makeBundle();

  // A dossier-shaped object under the faultLab key → input_schema.
  {
    const db = makeDb();
    const foreign = {
      schema: 'shall.v7QualificationDossierInput.v1', version: 1, plan: null, candidate: {}, evidence: [],
      attestations: [], defects: [], priorFindings: [], priorGates: [],
      digest: valid.digest,
    };
    seedRow(db, JSON.stringify(foreign));
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false);
    assert.equal(ev.faultLab.status, 'blocked');
    assert.equal(ev.faultLab.corruptionReason, 'input_schema');
    assert.equal(ev.faultLab.report, null);
    assertEvidenceInvariants(ev, 'dossier-shaped under faultLab key');
  }

  // A rehearsal-shaped object under the faultLab key → input_schema.
  {
    const db = makeDb();
    const foreign = {
      schema: 'shall.v7QualificationPermissionRehearsalInput.v1', version: 1, observations: [],
      negativeControls: [], liveTests: [], liveAuthorizations: [], digest: valid.digest,
    };
    seedRow(db, JSON.stringify(foreign));
    const ev = readAt(db);
    assert.equal(ev.faultLab.corruptionReason, 'input_schema');
    assertEvidenceInvariants(ev, 'rehearsal-shaped under faultLab key');
  }

  // A valid faultLab bundle under the dossier key, and under the rehearsal key,
  // must not wire faultLab.
  for (const [otherKey, field, expectedReason] of [
    ['v7.qualification.dossier.v1', 'verificationDossier', 'input_schema'],
    ['v7.qualification.permissionRehearsal.v1', 'permissionRehearsal', 'input_schema'],
  ]) {
    const db = makeDb();
    seedRow(db, JSON.stringify(valid), otherKey);
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false, `${otherKey}: faultLab stays not_run`);
    assert.equal(ev.faultLab.status, 'not_run');
    assert.equal(ev.faultLab.report, null);
    assert.equal(ev[field].wired, false, `${otherKey}: wrong-core bundle is rejected`);
    assert.equal(ev[field].corruptionReason, expectedReason, `${otherKey}: wrong schema`);
    assert.equal(ev.status, 'blocked');
    assertEvidenceInvariants(ev, `valid faultLab bundle under ${otherKey}`);
  }

  // Cross-full-plan swap: two distinct sealed full plans share the same
  // criterion keys, so the swapped bundle is still a legitimately sealed full
  // evaluation of the plan it actually contains (planDigest follows the plan).
  {
    const planB = makePlan([...FAULT_LAB_SCENARIO_IDS], 'W653-OTHER-FULL-PLAN', T0 + 25000);
    const bundleB = makeBundle({}, { plan: planB });
    const mixed = makeBundle({}, { plan: planB });
    assert.equal(mixed.digest === bundleB.digest, true, 'plan B with rebuilt evidence is the same sealed bundle');
    const db = makeDb();
    seedRow(db, JSON.stringify(mixed));
    const ev = readAt(db);
    assert.equal(ev.faultLab.status, 'pass');
    assert.equal(ev.faultLab.report.planDigest, planB.digest);
    assert.equal(ev.faultLab.report.digest,
      evaluateFaultLabRun(pureInputOf(mixed), { now: NOW }).digest);
    assertEvidenceInvariants(ev, 'cross-plan swap');
  }

  // Swap one observation to another scenario that already has the same
  // criterion: duplicate evidence → evaluate_failed, never last-wins.
  {
    const b = clone(valid);
    b.observations[0].scenarioId = 'disk_pressure'; // safe_checkpoint already exists there
    const db = makeDb();
    seedRow(db, JSON.stringify(reseal(b)));
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, false);
    assert.equal(ev.faultLab.corruptionReason, 'evaluate_failed');
    assert.equal(ev.faultLab.evaluationErrorCode, 'faultLab/duplicate-evidence');
    assertEvidenceInvariants(ev, 'observation scenario swap duplicate');
  }

  // A mixed plan (scenario list from one plan) with observations only for a
  // different subset → missing evidence → fail, never a pass.
  {
    const plan = makePlan(['network_interruption', 'disk_pressure']);
    const evidence = evidenceFor(makePlan(['network_interruption']));
    const b = makeBundle({}, { plan, evidence });
    const db = makeDb();
    seedRow(db, JSON.stringify(b));
    const ev = readAt(db);
    assert.equal(ev.faultLab.wired, true);
    assert.equal(ev.faultLab.status, 'blocked');
    assert.equal(ev.faultLab.verdict, 'fail');
    assert.equal(ev.faultLab.coverageComplete, false);
    assert.ok(ev.statusReasons.includes('fault_lab_incomplete_coverage'));
    assert.ok(ev.statusReasons.includes('fault_lab_failed'));
    assertEvidenceInvariants(ev, 'mixed plan evidence');
  }

  // Bundle digest taken from another valid bundle → mismatch.
  {
    const b = clone(valid);
    const other = makeBundle({}, { plan: makePlan([...FAULT_LAB_SCENARIO_IDS], 'W653-PLAN-Z', T0 + 1000) });
    b.digest = other.digest;
    const db = makeDb();
    seedRow(db, JSON.stringify(b));
    assert.equal(readAt(db).faultLab.corruptionReason, 'input_digest_mismatch');
  }
});

// ---------------------------------------------------------------------------
// T10 — owner-only GET handler, zero-argument reader, no request input
// ---------------------------------------------------------------------------

const OWNER_AUTH = Object.freeze({
  kind: 'session',
  principal: { userId: 'u_w653_owner', accountId: 'acct_w653_owner', status: 'active' },
  session: { accountId: 'acct_w653_owner' },
});

function sessionContext(overrides = {}) {
  return {
    kind: overrides.kind ?? 'session',
    principal: { ...OWNER_AUTH.principal, ...(overrides.principal ?? {}) },
    session: overrides.session === undefined
      ? { ...OWNER_AUTH.session }
      : { ...OWNER_AUTH.session, ...(overrides.session ?? {}) },
  };
}

const isOwnerByAccount = async (authContext) => authContext?.principal?.accountId === 'acct_w653_owner';

test('W653 handler: invalid auth 401, non-owner 403 before method, owner GET only 405+Allow GET, reads only method+authContext, readEvidence receives zero args, spoofed fields ignored', async () => {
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
    ['revoked session', sessionContext({ session: { accountId: 'acct_w653_owner', revokedAt: '2026-12-24T06:00:00.000Z' } }), 'authInvalid'],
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
    principal: { userId: 'u_w653_other', accountId: 'acct_w653_other', status: 'active' },
    session: { accountId: 'acct_w653_other' },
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
    isOwner: async () => { throw new Error('W653_IS_OWNER_THROW_SENTINEL'); },
  });
  const ownerThrow = await throwing({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(ownerThrow.status, 500);
  assert.equal(ownerThrow.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.internalError);
  assert.equal(JSON.stringify(ownerThrow.body).includes('W653'), false);

  // Only method+authContext are read; any other request field would throw.
  const accessed = [];
  const forbidden = new Set([
    'query', 'body', 'headers', 'path', 'params', 'url', 'actor', 'ownerId', 'now',
    'faultLab', 'inputsByRunId', 'search', 'raw', 'verdict', 'status',
  ]);
  const request = new Proxy(
    { method: 'GET', authContext: OWNER_AUTH },
    {
      get(target, key) {
        accessed.push(key);
        if (typeof key === 'string' && forbidden.has(key)) {
          throw new Error(`W653_REQUEST_FIELD_READ_SENTINEL: ${key}`);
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
    source: 'verified_session', userId: 'u_w653_owner', accountId: 'acct_w653_owner',
  });
  assert.deepEqual(ok.body.evidence, validBundle);
  assertEvidenceInvariants(ok.body.evidence, 'handler owner GET');

  // A malformed reader result is a fixed 500, never evidence.
  const badReader = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => ({ schema: 'shall.wrong.v1', W653_SENTINEL: 'W653_BAD_READER_SENTINEL' }),
    isOwner: async () => true,
  });
  const bad = await badReader({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(bad.status, 500);
  assert.equal(bad.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.invalidReaderResult);
  assert.equal(JSON.stringify(bad.body).includes('W653'), false);
  assert.equal(bad.body.evidence, undefined);

  // state_unavailable → fixed 503; invalid clock → fixed 500 invalidConfiguration.
  const unavailable = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => { throw new V7QualificationEvidenceError('qualification_evidence/state_unavailable', 'x', 503); },
    isOwner: async () => true,
  });
  const unavailableResponse = await unavailable({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(unavailableResponse.status, 503);
  assert.equal(unavailableResponse.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.stateUnavailable);

  const badClock = createV7QualificationEvidenceRouteHandler({
    readEvidence: () => { throw new V7QualificationEvidenceError('qualification_evidence/invalid_clock', 'x', 500); },
    isOwner: async () => true,
  });
  const badClockResponse = await badClock({ method: 'GET', authContext: OWNER_AUTH });
  assert.equal(badClockResponse.status, 500);
  assert.equal(badClockResponse.body.code, V7_QUALIFICATION_EVIDENCE_ERROR_CODES.invalidConfiguration);
});

// ---------------------------------------------------------------------------
// T11 — real createApp route (gated loopback test identity provider only)
// ---------------------------------------------------------------------------

const APP_USER_ID = 'u_w653_owner';
const CLIENT_ID = '1234567890-w653test.apps.googleusercontent.com';
const CLIENT_SECRET = ['w653', 'test-only', 'client-secret'].join('-');
const REDIRECT_URI = 'http://127.0.0.1:43173/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-6531', email: 'w653-owner@example.invalid', email_verified: true,
  name: 'W653 Owner', picture: 'https://example.invalid/w653-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-6532', email: 'w653-second@example.invalid', email_verified: true,
  name: 'W653 Second', picture: 'https://example.invalid/w653-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w653-synthetic-test-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w653-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w653-synthetic-test-identity' },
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

    dir = mkdtempSync(join(tmpdir(), 'shall-w653-qa01-audit-'));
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
    db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w653_second', ?, 'W653 Second Org')")
      .run(ownerRow.tenant_id);
    db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w653_second', ?, ?, 'W653 Second', 'org_owner', 'active')")
      .run(ownerRow.tenant_id, SECOND_USER.email);
    db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w653_second', 'u_w653_second', 'org_owner')").run();
    db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w653_second', 'o_w653_second', 'W653 Second Workspace')").run();
    await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w653_second' });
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

const QUAL_FLAGS = Object.freeze({
  SHALL_V7_HARDWARE_ENFORCEMENT: true,
  SHALL_V7_BUDGET_ENFORCEMENT: true,
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: true,
});
const QUAL_SCOPE = Object.freeze({ synthetic: true, disposable: true, label: 'w653 audit synthetic scope' });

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
    inputs: { effectiveConfig: { observedAt: new Date(atMs).toISOString(), source: 'w653-test', values } },
  };
}

test('W653 real createApp route: anonymous 401, verified non-owner 403, owner GET-only 405+Allow GET, spoofed query/header ignored, no network call, only auth-session touch changes; ownerReadinessReport NO-GO keeps overall blocked with faultLab pass', async () => {
  await withRuntime(async ({ runtime, db, bootstrap, ownerApi, secondApi, anonymousApi, clock }) => {
    const input = makeBundle();
    seedRow(db, JSON.stringify(input));
    const before = snapshot(db);

    // Auth matrix first.
    const anon = await anonymousApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(anon.status, 401);
    assert.equal(anon.body.evidence, undefined);
    assert.equal(anon.text.includes('W653'), false);
    const denied = await secondApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(denied.status, 403);
    assert.equal(denied.body.evidence, undefined);
    assert.equal(denied.text.includes('W653'), false);
    assert.equal(denied.text.includes('faultLab'), false);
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
    assert.equal(snapshot(db), before, 'no refused request writes a qualification row');

    // Self-asserted identity headers are rejected by the existing auth guard.
    const identity = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH, {
      'x-owner-id': 'W653_SELF_ASSERTED_OWNER', 'x-workspace-id': 'W653_SELF_ASSERTED_WORKSPACE',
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
      throw new Error('W653_UNEXPECTED_NETWORK_SENTINEL');
    };
    const changesBeforeGet = totalChanges(db);
    try {
      res = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(fetchCalls, 0, 'the owner GET performed no fetch() call (no live fault run / evidence recording)');
    const tablesAfterGet = snapshotAllTables(db);
    assert.equal(res.status, 200, res.text.slice(0, 500));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.actor.source, 'verified_session');
    const ev = res.body.evidence;
    assertEvidenceInvariants(ev, 'real-app pass');

    assert.equal(ev.faultLab.wired, true);
    assert.equal(ev.faultLab.status, 'pass');
    assert.equal('reportVerified' in ev.faultLab, false);
    assert.equal(ev.faultLab.report.reportVerified, true);
    assert.equal(ev.faultLab.report.counts.criteriaPassed, 31);
    assert.equal(ev.faultLab.coverageComplete, true);
    assert.equal(ev.faultLab.source.inputDigest, input.digest);
    assert.equal(ev.faultLab.report.digest,
      evaluateFaultLabRun(pureInputOf(input), { now: clock.now }).digest);
    assert.equal(ev.faultLab.report.evaluatedAt, new Date(clock.now).toISOString());
    assert.ok(ev.cores.every((core) => core.id === 'faultLab' ? core.wired === true : core.wired === false));
    assert.equal(ev.status, 'blocked');
    assert.deepEqual(ev.statusReasons, [
      'no_lifecycle_runs', 'no_permission_rehearsal_input', 'no_qualification_plans', 'no_verification_dossier_input',
    ]);
    assertNoLeak(ev, 'real-app pass');
    assert.equal(res.text.includes('W653'), false);

    // Spoofed query/header cannot select an input, verdict or clock.
    const spoofPath = `${V7_QUALIFICATION_EVIDENCE_ROUTE_PATH}?status=pass&faultLab=pass&verdict=pass`
      + `&planId=${encodeURIComponent(S.planId)}&observations=${encodeURIComponent('[{"outcome":"pass"}]')}`
      + '&now=1999-01-01T00:00:00.000Z&maxRuns=1';
    const spoof = await ownerApi.get(spoofPath, {
      'x-fault-lab-verdict': 'pass',
      'x-qualification-status': 'pass',
      'x-fault-lab-input': '{"verdict":"pass"}',
    });
    assert.equal(spoof.status, 200, spoof.text.slice(0, 300));
    assert.deepEqual(spoof.body.evidence, ev, 'spoofed query/header fields are ignored');
    assert.equal(spoof.text.includes('W653'), false);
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
    assert.equal(snapshot(db), before, 'workforce_settings byte-identical after HTTP GET');
    assert.ok(totalChanges(db) > changesBeforeGet, 'the auth touch is the only observed write source');

    // The direct reader returns the identical evidence bundle and writes nothing.
    const changesBeforeReader = totalChanges(db);
    const direct = createV7QualificationEvidenceReader({ db, now: () => clock.now })();
    assert.equal(totalChanges(db), changesBeforeReader, 'the reader itself issues no SQLite write');
    assert.deepEqual(ev, direct);
    assert.equal(snapshot(db), before);

    // A real persisted v7.1 qualification plan makes ownerReadinessReport wired
    // but NO-GO (build etc. are not persisted): overall stays blocked even with
    // a real passing faultLab, and the five-core helper still blocks on it.
    const plan = runtime.v7Qualification.createPlan({
      runId: 'qr_w653_audit', windowId: '30m', buildId: 'build-w653-audit', flags: QUAL_FLAGS,
      scope: QUAL_SCOPE, ownerId: bootstrap.owner.id,
      readinessSnapshot: qualificationReadySnapshot(clock.now),
    });
    assert.equal(plan.plan.status, 'not_started');

    const res2 = await ownerApi.get(V7_QUALIFICATION_EVIDENCE_ROUTE_PATH);
    assert.equal(res2.status, 200, res2.text.slice(0, 500));
    const ev2 = res2.body.evidence;
    assertEvidenceInvariants(ev2, 'real owner NO-GO combination');
    assert.equal(ev2.ownerReadiness.wired, true);
    assert.equal(ev2.ownerReadiness.status, 'blocked');
    assert.equal(ev2.ownerReadiness.verdict, 'NO-GO');
    assert.ok(ev2.ownerReadiness.statusReasons.includes('owner_readiness_no_go'));
    assert.ok(ev2.ownerReadiness.report.missing.includes('build'));
    assert.equal(ev2.faultLab.wired, true);
    assert.equal(ev2.faultLab.status, 'pass');
    assert.equal(ev2.status, 'blocked', 'overall stays blocked with owner readiness NO-GO');
    assert.notEqual(ev2.status, 'pass');
    assert.ok(ev2.statusReasons.includes('owner_readiness_no_go'));
    assert.ok(ev2.statusReasons.includes('no_lifecycle_runs'));
    assert.ok(ev2.statusReasons.includes('no_verification_dossier_input'));
    assert.ok(ev2.statusReasons.includes('no_permission_rehearsal_input'));
    assert.equal(ev2.statusReasons.includes('no_fault_lab_input'), false);
    assertNoLeak(ev2, 'real owner NO-GO combination');

    // Even if the other four were (hypothetically) passing, the real persisted
    // NO-GO owner section blocks the overall pass through the helper.
    const aggregate = aggregateQualificationStatus({
      lifecycle: { totalRunCount: 1, status: 'pass', statusReasons: [] },
      owner: ev2.ownerReadiness,
      dossier: passCore(),
      rehearsal: passCore({ report: rehearsalPassReport() }),
      faultLab: ev2.faultLab,
    });
    assert.equal(aggregate.status, 'blocked');
    assert.ok(aggregate.statusReasons.includes('owner_readiness_no_go'));

    // And the five-core pass branch is unreachable via the persisted reader here.
    const readerBundle = createV7QualificationEvidenceReader({ db, now: () => clock.now })();
    assert.notEqual(readerBundle.status, 'pass');
  });
});

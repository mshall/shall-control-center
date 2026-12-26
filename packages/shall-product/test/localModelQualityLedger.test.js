// Deterministic tests for the pure local-model quality qualification ledger.
// Task: DEVICE-B-LOCAL-MODEL-QUALITY-LEDGER · tree tree-5b69afa374319480 · w855
//
// Run on Device B with:
//   /usr/local/bin/node --test packages/shall-product/test/localModelQualityLedger.test.js
//
// No network, no timers, no randomness, no file writes; every clock value is
// injected. The only file read is this module's own source for the purity
// guard.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  DEVICE_B_W818_STRICT_QUALITY_EVIDENCE,
  DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS,
  LOCAL_MODEL_QUALITY_LEDGER_COMPOSITION,
  LOCAL_MODEL_QUALITY_LEDGER_POLICY,
  LOCAL_MODEL_QUALITY_LEDGER_REASON_CODES as RC,
  LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT,
  LOCAL_MODEL_QUALITY_LEDGER_STATUSES,
  LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES,
  LOCAL_MODEL_QUALITY_LEDGER_TIERS,
  LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS,
  LocalModelQualityLedgerError,
  evaluateLocalModelQuality,
  resolveLocalModelQualityPolicy,
} from '../src/localModelQualityLedger.js';
import {
  LOCAL_MODEL_CONCURRENCY_REASON_CODES as CONCURRENCY_RC,
  planLocalModelConcurrency,
} from '../src/localModelConcurrencyPolicy.js';

const HOUR = 60 * 60 * 1000;
const GIB = 1024 ** 3;
const NOW = 1_800_000_000_000;
const DIGEST = 'sha256:w855-quality-ledger-fixture-v1';
const MODEL = Object.freeze({ id: 'quality-test-model', digest: DIGEST });

const POLICY = Object.freeze({
  minSamples: 4,
  minPassRate: 0.75,
  maxAgeMs: 24 * HOUR,
  qualificationTtlMs: 12 * HOUR,
  requireStrict: true,
});

function obs(overrides = {}) {
  return {
    id: 'obs-1',
    modelId: MODEL.id,
    modelDigest: DIGEST,
    taskClass: 'docs_prep',
    passed: 4,
    total: 4,
    strict: true,
    harnessVersion: 'w855-harness-v1',
    baseline: 'w855-baseline-v1',
    recordedAt: NOW - HOUR,
    ...overrides,
  };
}

function ev(observations, overrides = {}) {
  return evaluateLocalModelQuality({
    now: NOW,
    model: MODEL,
    observations,
    policy: POLICY,
    ...overrides,
  });
}

function bucket(report, taskClass) {
  return report.classes.find((entry) => entry.taskClass === taskClass);
}

function assertLedgerError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof LocalModelQualityLedgerError);
    assert.equal(error.code, code);
    return true;
  });
}

// ---------------------------------------------------------------------------
// Shape, constants and policy
// ---------------------------------------------------------------------------

test('report exposes a stable format, version, boundaries and explicit-only composition', () => {
  const report = ev([obs()]);
  assert.equal(report.format, LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT);
  assert.equal(LOCAL_MODEL_QUALITY_LEDGER_REPORT_FORMAT, 'shall-local-model-quality-ledger');
  assert.equal(report.version, 1);
  assert.equal(report.now, NOW);
  assert.deepEqual(report.model, { id: MODEL.id, digest: DIGEST });
  assert.equal(report.advisoryOnly, true);
  assert.equal(report.sideEffects, false);
  assert.equal(report.performsModelCalls, false);
  assert.equal(report.readsClock, false);
  assert.equal(report.mutatesInputs, false);
  assert.equal(report.composition.appliesAutomatically, false);
  assert.equal(report.composition.callerMustPassExplicitly, true);
  assert.equal(report.composition.consumerField, 'model.qualifiedTaskClasses');
  assert.equal(LOCAL_MODEL_QUALITY_LEDGER_COMPOSITION.consumerModule, 'localModelConcurrencyPolicy.planLocalModelConcurrency');
  assert.deepEqual(report.policy, { ...POLICY, policyVersion: 1 });
});

test('closed vocabularies, risk tiers and status constants are frozen and complete', () => {
  assert.deepEqual([...LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES], [
    'repo_summary', 'docs_prep', 'review_prep', 'structured_extraction', 'codegen', 'tool_driving',
  ]);
  assert.deepEqual([...LOCAL_MODEL_QUALITY_LEDGER_TIERS], ['low', 'standard', 'high']);
  assert.deepEqual({ ...LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS }, {
    repo_summary: 'low',
    docs_prep: 'low',
    review_prep: 'standard',
    structured_extraction: 'standard',
    codegen: 'high',
    tool_driving: 'high',
  });
  assert.deepEqual([...LOCAL_MODEL_QUALITY_LEDGER_STATUSES], [
    'qualified', 'unqualified', 'insufficient_data', 'stale', 'disputed',
  ]);
  assert.ok(Object.isFrozen(LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES));
  assert.ok(Object.isFrozen(LOCAL_MODEL_QUALITY_LEDGER_TIERS));
  assert.ok(Object.isFrozen(LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS));
  assert.ok(Object.isFrozen(LOCAL_MODEL_QUALITY_LEDGER_STATUSES));
  for (const taskClass of LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES) {
    assert.ok(LOCAL_MODEL_QUALITY_LEDGER_TIERS.includes(LOCAL_MODEL_QUALITY_TASK_CLASS_RISK_TIERS[taskClass]));
  }
});

test('default policy is conservative, explicit and frozen', () => {
  assert.deepEqual({ ...LOCAL_MODEL_QUALITY_LEDGER_POLICY }, {
    policyVersion: 1,
    minSamples: 16,
    minPassRate: 0.9,
    maxAgeMs: 7 * 24 * HOUR,
    qualificationTtlMs: 24 * HOUR,
    requireStrict: true,
  });
  assert.ok(Object.isFrozen(LOCAL_MODEL_QUALITY_LEDGER_POLICY));
  assert.equal(resolveLocalModelQualityPolicy(), LOCAL_MODEL_QUALITY_LEDGER_POLICY);
});

test('policy overrides merge without mutating the default', () => {
  const resolved = resolveLocalModelQualityPolicy({ minSamples: 8, minPassRate: 0.5, requireStrict: false });
  assert.equal(resolved.minSamples, 8);
  assert.equal(resolved.minPassRate, 0.5);
  assert.equal(resolved.requireStrict, false);
  assert.equal(resolved.maxAgeMs, LOCAL_MODEL_QUALITY_LEDGER_POLICY.maxAgeMs);
  assert.equal(LOCAL_MODEL_QUALITY_LEDGER_POLICY.minSamples, 16);
  assert.ok(Object.isFrozen(resolved));
});

test('policy rejects unknown keys and invalid values with invalid_policy', () => {
  const invalid = [
    { minSamples: 0 },
    { minSamples: -1 },
    { minSamples: 1.5 },
    { minPassRate: 0 },
    { minPassRate: -0.01 },
    { minPassRate: 1.01 },
    { maxAgeMs: -1 },
    { qualificationTtlMs: -1 },
    { qualificationTtlMs: Number.POSITIVE_INFINITY },
    { requireStrict: 'yes' },
    { policyVersion: 2 },
    { unknownKey: 1 },
    'not-an-object',
    [],
  ];
  for (const policy of invalid) {
    assertLedgerError(() => resolveLocalModelQualityPolicy(policy), 'invalid_policy');
  }
});

test('top-level invalid input fails closed with typed errors', () => {
  assertLedgerError(() => evaluateLocalModelQuality(null), 'invalid_input');
  assertLedgerError(() => evaluateLocalModelQuality({ model: MODEL, observations: [] }), 'invalid_clock');
  assertLedgerError(() => evaluateLocalModelQuality({ now: Number.NaN, model: MODEL }), 'invalid_clock');
  assertLedgerError(() => evaluateLocalModelQuality({ now: '1800000000000', model: MODEL }), 'invalid_clock');
  assertLedgerError(() => ev([], { model: undefined }), 'invalid_input');
  assertLedgerError(() => ev([], { model: { id: '   ' } }), 'invalid_input');
  assertLedgerError(() => ev([], { model: { id: MODEL.id, digest: 7 } }), 'invalid_input');
  assertLedgerError(() => ev([], { model: { id: MODEL.id, digest: DIGEST, version: 'sha256:other' } }), 'invalid_input');
  assertLedgerError(() => ev({}), 'invalid_input');
  assertLedgerError(() => ev(null), 'invalid_input');
});

test('model.version is accepted as the digest alias and is echoed canonically', () => {
  const report = evaluateLocalModelQuality({
    now: NOW,
    model: { id: MODEL.id, version: DIGEST },
    observations: [obs()],
    policy: POLICY,
  });
  assert.deepEqual(report.model, { id: MODEL.id, digest: DIGEST });
  assert.deepEqual(report.qualifiedTaskClasses, ['docs_prep']);
});

// ---------------------------------------------------------------------------
// w818 Device B measured evidence
// ---------------------------------------------------------------------------

test('w818 fixture encodes the strict 0/16 measurement without claiming qualification', () => {
  assert.equal(DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.modelId, 'qwen2.5:0.5b');
  assert.equal(DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.strictPasses, 0);
  assert.equal(DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.strictTotal, 16);
  assert.equal(DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.verdict, 'PARTIAL_NOT_QUALIFIED_FOR_STRICT_ORACLE');
  assert.equal(DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS.length, 4);
  let total = 0;
  for (const observation of DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS) {
    assert.equal(observation.strict, true);
    assert.equal(observation.passed, 0);
    assert.equal(observation.total, 4);
    assert.equal(observation.modelId, 'qwen2.5:0.5b');
    assert.equal(observation.modelDigest, DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.modelDigest);
    assert.equal(observation.harnessVersion, DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.harnessVersion);
    assert.ok(Object.isFrozen(observation));
    total += observation.total;
  }
  assert.equal(total, 16);
  assert.deepEqual(
    DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS.map((o) => o.taskClass).sort(),
    ['codegen', 'repo_summary', 'review_prep', 'structured_extraction'],
  );
  assert.ok(Object.isFrozen(DEVICE_B_W818_STRICT_QUALITY_EVIDENCE));
});

test('w818 0/16 strict evidence leaves all four measured task classes unqualified', () => {
  const recordedAt = DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.recordedAt;
  const report = evaluateLocalModelQuality({
    now: recordedAt + 60_000,
    model: {
      id: DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.modelId,
      digest: DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.modelDigest,
    },
    observations: DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS,
    policy: { minSamples: 4, minPassRate: 0.9, maxAgeMs: 24 * HOUR, qualificationTtlMs: 12 * HOUR },
  });
  assert.deepEqual(report.qualifiedTaskClasses, []);
  assert.deepEqual(report.byStatus.qualified, []);
  assert.deepEqual([...report.byStatus.unqualified].sort(), [
    'codegen', 'repo_summary', 'review_prep', 'structured_extraction',
  ]);
  for (const taskClass of ['repo_summary', 'structured_extraction', 'review_prep', 'codegen']) {
    const entry = bucket(report, taskClass);
    assert.equal(entry.status, 'unqualified');
    assert.equal(entry.passed, 0);
    assert.equal(entry.total, 4);
    assert.equal(entry.passRate, 0);
    assert.equal(entry.passRatePpm, 0);
    assert.deepEqual(entry.reasonCodes, ['pass_rate_below_threshold']);
  }
  assert.equal(report.summary.passed, 0);
  assert.equal(report.summary.total, 16);
  assert.equal(report.summary.passRatePpm, 0);
  assert.equal(report.summary.qualified, 0);
});

test('w818 evidence under the default 16-sample policy is insufficient, never qualified', () => {
  const recordedAt = DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.recordedAt;
  const report = evaluateLocalModelQuality({
    now: recordedAt + 60_000,
    model: {
      id: DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.modelId,
      digest: DEVICE_B_W818_STRICT_QUALITY_EVIDENCE.modelDigest,
    },
    observations: DEVICE_B_W818_STRICT_QUALITY_OBSERVATIONS,
  });
  assert.deepEqual(report.qualifiedTaskClasses, []);
  for (const taskClass of ['repo_summary', 'structured_extraction', 'review_prep', 'codegen']) {
    const entry = bucket(report, taskClass);
    assert.equal(entry.status, 'insufficient_data');
    assert.deepEqual(entry.reasonCodes, ['insufficient_samples']);
    assert.equal(entry.total, 4);
  }
});

test('a single strict 0/16 observation is unqualified with an exact zero pass rate', () => {
  const report = ev([
    obs({ id: 'zero-of-16', taskClass: 'codegen', passed: 0, total: 16 }),
  ], { policy: { minSamples: 16, minPassRate: 0.9, maxAgeMs: 24 * HOUR, qualificationTtlMs: 12 * HOUR } });
  const entry = bucket(report, 'codegen');
  assert.equal(entry.status, 'unqualified');
  assert.equal(entry.qualified, false);
  assert.equal(entry.passed, 0);
  assert.equal(entry.total, 16);
  assert.equal(entry.passRate, 0);
  assert.equal(entry.passRatePpm, 0);
  assert.deepEqual(report.qualifiedTaskClasses, []);
});

// ---------------------------------------------------------------------------
// Thresholds and aggregation
// ---------------------------------------------------------------------------

test('exact pass-rate boundary qualifies: 3 of 4 at minPassRate 0.75', () => {
  const report = ev([obs({ passed: 3, total: 4 })]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'qualified');
  assert.equal(entry.qualified, true);
  assert.equal(entry.passRatePpm, 750_000);
  assert.equal(entry.passRate, 0.75);
  assert.equal(entry.minPassRatePpm, 750_000);
  assert.equal(entry.meetsMinPassRate, true);
  assert.deepEqual(entry.reasonCodes, ['qualified']);
  assert.deepEqual(report.qualifiedTaskClasses, ['docs_prep']);
});

test('one sample below the pass-rate threshold is unqualified: 2 of 4 at 0.75', () => {
  const entry = bucket(ev([obs({ passed: 2, total: 4 })]), 'docs_prep');
  assert.equal(entry.status, 'unqualified');
  assert.equal(entry.qualified, false);
  assert.equal(entry.passRatePpm, 500_000);
  assert.equal(entry.meetsMinPassRate, false);
  assert.deepEqual(entry.reasonCodes, ['pass_rate_below_threshold']);
});

test('integer-safe ppm boundary: 8/10 at 0.8 qualifies, 7/9 at 0.8 fails', () => {
  const policy = { ...POLICY, minSamples: 4, minPassRate: 0.8 };
  const pass = bucket(ev([obs({ passed: 8, total: 10 })], { policy }), 'docs_prep');
  assert.equal(pass.status, 'qualified');
  assert.equal(pass.passRatePpm, 800_000);
  const fail = bucket(ev([obs({ passed: 7, total: 9 })], { policy }), 'docs_prep');
  assert.equal(fail.status, 'unqualified');
  assert.equal(fail.passRatePpm, 777_777);
  const tight = bucket(ev([obs({ passed: 29, total: 100 })], { policy: { ...POLICY, minPassRate: 0.29 } }), 'docs_prep');
  assert.equal(tight.status, 'qualified');
  assert.equal(tight.passRatePpm, 290_000);
});

test('passRatePpm floors fractions instead of rounding over the threshold', () => {
  const entry = bucket(ev([obs({ passed: 2, total: 3 })], { policy: { ...POLICY, minSamples: 3, minPassRate: 0.666667 } }), 'docs_prep');
  assert.equal(entry.passRatePpm, 666_666);
  assert.equal(entry.status, 'unqualified');
  const lower = bucket(ev([obs({ passed: 2, total: 3 })], { policy: { ...POLICY, minSamples: 3, minPassRate: 0.666666 } }), 'docs_prep');
  assert.equal(lower.status, 'qualified');
});

test('minSamples boundary: 3 samples is insufficient and 4 samples can qualify', () => {
  const short = bucket(ev([obs({ passed: 3, total: 3 })]), 'docs_prep');
  assert.equal(short.status, 'insufficient_data');
  assert.equal(short.qualified, false);
  assert.equal(short.total, 3);
  assert.deepEqual(short.reasonCodes, ['insufficient_samples']);
  const exact = bucket(ev([obs({ passed: 4, total: 4 })]), 'docs_prep');
  assert.equal(exact.status, 'qualified');
  assert.equal(exact.total, 4);
});

test('below minSamples stays insufficient_data even at a 100% pass rate', () => {
  const policy = { ...POLICY, minSamples: 5 };
  const entry = bucket(ev([obs({ passed: 4, total: 4 })], { policy }), 'docs_prep');
  assert.equal(entry.status, 'insufficient_data');
  assert.equal(entry.qualified, false);
  assert.equal(entry.passRatePpm, 1_000_000);
  assert.equal(entry.requiredSamplesMet, false);
  assert.deepEqual(entry.reasonCodes, ['insufficient_samples']);
  assert.deepEqual(ev([obs()], { policy }).qualifiedTaskClasses, []);
});

test('multiple observations aggregate passed/total and sample counts', () => {
  const report = ev([
    obs({ id: 'a', passed: 3, total: 4, recordedAt: NOW - 3 * HOUR }),
    obs({ id: 'b', passed: 5, total: 6, recordedAt: NOW - HOUR }),
  ], { policy: { ...POLICY, minSamples: 8, minPassRate: 0.8 } });
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'qualified');
  assert.equal(entry.passed, 8);
  assert.equal(entry.total, 10);
  assert.equal(entry.observationCount, 2);
  assert.equal(entry.passRatePpm, 800_000);
  assert.equal(entry.oldestRecordedAt, NOW - 3 * HOUR);
  assert.equal(entry.newestRecordedAt, NOW - HOUR);
  assert.equal(entry.oldestCountedRecordedAt, NOW - 3 * HOUR);
  assert.equal(entry.newestCountedRecordedAt, NOW - HOUR);
  assert.deepEqual(entry.countedObservationIds, ['a', 'b']);
  assert.equal(report.summary.observationCount, 2);
  assert.equal(report.summary.total, 10);
});

test('one low observation drags the aggregate below the threshold', () => {
  const report = ev([
    obs({ id: 'good', passed: 5, total: 5 }),
    obs({ id: 'weak', passed: 3, total: 5 }),
  ], { policy: { ...POLICY, minSamples: 8, minPassRate: 0.9 } });
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'unqualified');
  assert.equal(entry.passed, 8);
  assert.equal(entry.total, 10);
  assert.equal(entry.passRatePpm, 800_000);
  assert.deepEqual(report.qualifiedTaskClasses, []);
});

test('minPassRate 1.0 admits only a perfect aggregate', () => {
  const policy = { ...POLICY, minPassRate: 1 };
  assert.equal(bucket(ev([obs({ passed: 3, total: 4 })], { policy }), 'docs_prep').status, 'unqualified');
  assert.equal(bucket(ev([obs({ passed: 4, total: 4 })], { policy }), 'docs_prep').status, 'qualified');
});

// ---------------------------------------------------------------------------
// Strictness
// ---------------------------------------------------------------------------

test('non-strict evidence is excluded by default and cannot qualify', () => {
  const report = ev([obs({ strict: false, passed: 4, total: 4 })]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'insufficient_data');
  assert.equal(entry.qualified, false);
  assert.equal(entry.total, 0);
  assert.equal(entry.observationCount, 0);
  assert.equal(entry.nonStrictExcludedCount, 1);
  assert.deepEqual(entry.reasonCodes, ['strict_evidence_required']);
  assert.deepEqual(report.qualifiedTaskClasses, []);
});

test('non-strict evidence never adds samples while requireStrict is true', () => {
  const report = ev([
    obs({ id: 'strict-part', strict: true, passed: 2, total: 2 }),
    obs({ id: 'loose-big', strict: false, passed: 100, total: 100 }),
  ]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'insufficient_data');
  assert.equal(entry.total, 2);
  assert.equal(entry.passed, 2);
  assert.equal(entry.observationCount, 1);
  assert.equal(entry.nonStrictExcludedCount, 1);
  assert.deepEqual(entry.reasonCodes, ['insufficient_samples']);
});

test('requireStrict:false is an explicit caller opt-in for non-strict evidence', () => {
  const observations = [obs({ strict: false, passed: 4, total: 4 })];
  assert.deepEqual(ev(observations).qualifiedTaskClasses, []);
  const optedIn = ev(observations, { policy: { ...POLICY, requireStrict: false } });
  assert.equal(optedIn.policy.requireStrict, false);
  assert.equal(bucket(optedIn, 'docs_prep').status, 'qualified');
  assert.deepEqual(optedIn.qualifiedTaskClasses, ['docs_prep']);
});

// ---------------------------------------------------------------------------
// Freshness and TTL
// ---------------------------------------------------------------------------

test('observations older than maxAgeMs are stale and excluded', () => {
  const report = ev([obs({ recordedAt: NOW - POLICY.maxAgeMs - 1 })]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'stale');
  assert.equal(entry.qualified, false);
  assert.equal(entry.total, 0);
  assert.equal(entry.staleObservationCount, 1);
  assert.deepEqual(entry.reasonCodes, ['all_observations_stale']);
  assert.deepEqual(report.qualifiedTaskClasses, []);
});

test('freshness boundary: age exactly maxAgeMs is fresh, one millisecond more is stale', () => {
  const policy = { ...POLICY, maxAgeMs: 24 * HOUR, qualificationTtlMs: 24 * HOUR };
  assert.equal(bucket(ev([obs({ recordedAt: NOW - policy.maxAgeMs })], { policy }), 'docs_prep').status, 'qualified');
  assert.equal(bucket(ev([obs({ recordedAt: NOW - policy.maxAgeMs - 1 })], { policy }), 'docs_prep').status, 'stale');
});

test('qualification TTL boundary: fresh evidence older than TTL is stale', () => {
  const policy = { ...POLICY, maxAgeMs: 48 * HOUR, qualificationTtlMs: 12 * HOUR };
  assert.equal(bucket(ev([obs({ recordedAt: NOW - 12 * HOUR })], { policy }), 'docs_prep').status, 'qualified');
  const expired = bucket(ev([obs({ recordedAt: NOW - 12 * HOUR - 1 })], { policy }), 'docs_prep');
  assert.equal(expired.status, 'stale');
  assert.equal(expired.qualified, false);
  assert.deepEqual(expired.reasonCodes, ['qualification_ttl_exceeded']);
  assert.ok(expired.staleObservationCount === 0, 'the observation is still within maxAgeMs');
});

test('TTL uses the newest counted observation and stale samples do not add to totals', () => {
  const policy = { ...POLICY, maxAgeMs: 48 * HOUR, qualificationTtlMs: 12 * HOUR };
  const report = ev([
    obs({ id: 'fresh-1', passed: 2, total: 2, recordedAt: NOW - HOUR }),
    obs({ id: 'fresh-2', passed: 2, total: 2, recordedAt: NOW - 2 * HOUR }),
    obs({ id: 'stale', passed: 100, total: 100, recordedAt: NOW - 49 * HOUR }),
  ], { policy });
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'qualified');
  assert.equal(entry.passed, 4);
  assert.equal(entry.total, 4);
  assert.equal(entry.observationCount, 2);
  assert.equal(entry.staleObservationCount, 1);
  assert.equal(entry.newestCountedRecordedAt, NOW - HOUR);
  assert.deepEqual(entry.countedObservationIds, ['fresh-1', 'fresh-2']);
});

test('future-dated observations are stale and cannot qualify', () => {
  const entry = bucket(ev([obs({ recordedAt: NOW + 1 })]), 'docs_prep');
  assert.equal(entry.status, 'stale');
  assert.equal(entry.qualified, false);
  assert.ok(entry.reasonCodes.includes('all_observations_stale'));
  assert.ok(entry.reasonCodes.includes('recordedAt_in_future'));
  assert.deepEqual(ev([obs({ recordedAt: NOW + 1 })]).qualifiedTaskClasses, []);
});

test('a future-dated observation is excluded while fresh evidence still qualifies', () => {
  const report = ev([
    obs({ id: 'fresh', passed: 4, total: 4 }),
    obs({ id: 'future', passed: 4, total: 4, recordedAt: NOW + 10 }),
  ]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'qualified');
  assert.equal(entry.total, 4);
  assert.equal(entry.staleObservationCount, 1);
});

// ---------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------

test('duplicate identical observation ids are deduped and not double counted', () => {
  const report = ev([
    obs({ id: 'dup', passed: 2, total: 2 }),
    obs({ id: 'dup', passed: 2, total: 2 }),
    obs({ id: 'dup', passed: 2, total: 2 }),
  ]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'insufficient_data');
  assert.equal(entry.total, 2);
  assert.equal(entry.observationCount, 1);
  assert.equal(report.counts.duplicatesDeduped, 2);
  assert.equal(report.counts.observationsProvided, 3);
  assert.equal(report.counts.observationsAccepted, 1);
});

test('an identical duplicate does not inflate an otherwise qualifying sample count', () => {
  const report = ev([
    obs({ id: 'dup', passed: 4, total: 4 }),
    obs({ id: 'dup', passed: 4, total: 4 }),
  ]);
  assert.equal(bucket(report, 'docs_prep').total, 4);
  assert.equal(report.summary.total, 4);
  assert.equal(report.counts.duplicatesDeduped, 1);
});

test('conflicting duplicate ids are rejected and the bucket is disputed', () => {
  const report = ev([
    obs({ id: 'dup', passed: 4, total: 4 }),
    obs({ id: 'dup', passed: 0, total: 4 }),
  ]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'disputed');
  assert.equal(entry.qualified, false);
  assert.deepEqual(entry.reasonCodes, ['conflicting_duplicate_observation_id']);
  assert.deepEqual(entry.conflictingDuplicateIds, ['dup']);
  assert.equal(entry.total, 0);
  assert.equal(report.counts.duplicateIdConflicts, 1);
  assert.equal(report.counts.observationsAccepted, 0);
  assert.equal(report.excludedObservations.filter((row) => row.reason === 'conflicting_duplicate_observation_id').length, 2);
  assert.deepEqual(report.qualifiedTaskClasses, []);
});

test('a conflicting duplicate disputes the bucket even beside otherwise-valid evidence', () => {
  const report = ev([
    obs({ id: 'good', passed: 4, total: 4 }),
    obs({ id: 'dup', passed: 4, total: 4 }),
    obs({ id: 'dup', passed: 2, total: 4 }),
  ]);
  assert.equal(bucket(report, 'docs_prep').status, 'disputed');
  assert.deepEqual(report.qualifiedTaskClasses, []);
});

test('conflicting duplicate ids mark every affected task-class bucket disputed', () => {
  const report = ev([
    obs({ id: 'dup', taskClass: 'docs_prep', passed: 4, total: 4 }),
    obs({ id: 'dup', taskClass: 'codegen', passed: 4, total: 4 }),
  ]);
  assert.equal(bucket(report, 'docs_prep').status, 'disputed');
  assert.equal(bucket(report, 'codegen').status, 'disputed');
  assert.deepEqual(bucket(report, 'docs_prep').conflictingDuplicateIds, ['dup']);
  assert.deepEqual(bucket(report, 'codegen').conflictingDuplicateIds, ['dup']);
});

test('observations without ids are anonymous, counted individually and not deduped', () => {
  const anonymous = (overrides) => {
    const { id: _id, ...rest } = obs(overrides);
    return rest;
  };
  const report = ev([
    anonymous({ passed: 2, total: 2 }),
    anonymous({ passed: 2, total: 2 }),
  ]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'qualified');
  assert.equal(entry.total, 4);
  assert.equal(entry.observationCount, 2);
  assert.deepEqual(entry.countedObservationIds, []);
  assert.equal(report.counts.duplicatesDeduped, 0);
});

// ---------------------------------------------------------------------------
// Identity isolation (model id / digest)
// ---------------------------------------------------------------------------

test('cross-model evidence does not leak into the selected model ledger', () => {
  const report = ev([
    obs({ id: 'other', modelId: 'other-model', passed: 100, total: 100 }),
  ]);
  assert.deepEqual(report.qualifiedTaskClasses, []);
  assert.deepEqual(report.byStatus.qualified, []);
  assert.equal(report.summary.total, 0);
  assert.equal(bucket(report, 'docs_prep').status, 'insufficient_data');
  const other = report.ledger.find((row) => row.modelId === 'other-model');
  assert.equal(other.selected, false);
  assert.deepEqual(other.qualifiedTaskClasses, ['docs_prep']);
  assert.equal(report.ledger.find((row) => row.selected).modelId, MODEL.id);
});

test('a changed model id resets qualification', () => {
  const observations = [obs({ passed: 4, total: 4 })];
  assert.deepEqual(ev(observations).qualifiedTaskClasses, ['docs_prep']);
  const changed = ev(observations, { model: { id: 'other-model', digest: DIGEST } });
  assert.deepEqual(changed.qualifiedTaskClasses, []);
  assert.equal(bucket(changed, 'docs_prep').status, 'insufficient_data');
  assert.deepEqual(bucket(changed, 'docs_prep').reasonCodes, ['no_observations']);
});

test('a digest mismatch isolates evidence even for the same model id', () => {
  const report = ev([obs({ passed: 4, total: 4 })], {
    model: { id: MODEL.id, digest: 'sha256:different-digest' },
  });
  assert.deepEqual(report.qualifiedTaskClasses, []);
  assert.equal(bucket(report, 'docs_prep').status, 'insufficient_data');
  const original = report.ledger.find((row) => row.modelDigest === DIGEST);
  assert.equal(original.selected, false);
  assert.deepEqual(original.qualifiedTaskClasses, ['docs_prep']);
});

test('a digest-less target accepts only digest-less evidence', () => {
  const digestless = { id: 'digestless-model' };
  const withoutDigest = obs({ modelId: 'digestless-model', modelDigest: undefined, passed: 4, total: 4 });
  const qualifies = ev([withoutDigest], { model: digestless });
  assert.deepEqual(qualifies.qualifiedTaskClasses, ['docs_prep']);
  assert.equal(qualifies.model.digest, null);

  const withDigest = obs({ modelId: 'digestless-model', modelDigest: DIGEST, passed: 4, total: 4 });
  const blocked = ev([withDigest], { model: digestless });
  assert.deepEqual(blocked.qualifiedTaskClasses, []);
  assert.equal(bucket(blocked, 'docs_prep').status, 'insufficient_data');
  assert.equal(blocked.ledger.find((row) => row.modelDigest === DIGEST).selected, false);
});

test('the ledger reports every identity separately and selected exactly once', () => {
  const report = ev([
    obs({ id: 'a', passed: 4, total: 4 }),
    obs({ id: 'b', modelId: 'other-model', passed: 4, total: 4 }),
    obs({ id: 'c', modelDigest: 'sha256:other-digest', passed: 4, total: 4 }),
  ]);
  assert.equal(report.ledger.length, 3);
  assert.equal(report.ledger.filter((row) => row.selected).length, 1);
  assert.deepEqual(report.ledger.map((row) => row.modelId).sort(), ['other-model', MODEL.id, MODEL.id]);
  for (const row of report.ledger) {
    assert.equal(row.classes.length, LOCAL_MODEL_QUALITY_LEDGER_TASK_CLASSES.length);
  }
});

// ---------------------------------------------------------------------------
// Task-class isolation and risk tiers
// ---------------------------------------------------------------------------

test('taskClass isolation: docs_prep success cannot qualify codegen or sibling classes', () => {
  const report = ev([obs({ taskClass: 'docs_prep', passed: 4, total: 4 })]);
  assert.deepEqual(report.qualifiedTaskClasses, ['docs_prep']);
  for (const taskClass of ['repo_summary', 'review_prep', 'structured_extraction', 'codegen', 'tool_driving']) {
    const entry = bucket(report, taskClass);
    assert.equal(entry.status, 'insufficient_data');
    assert.deepEqual(entry.reasonCodes, ['no_observations']);
    assert.equal(entry.total, 0);
  }
  assert.equal(report.summary.qualified, 1);
  assert.equal(report.summary.insufficient_data, 5);
});

test('riskTier is reported per task class', () => {
  const report = ev([]);
  assert.equal(bucket(report, 'repo_summary').riskTier, 'low');
  assert.equal(bucket(report, 'docs_prep').riskTier, 'low');
  assert.equal(bucket(report, 'review_prep').riskTier, 'standard');
  assert.equal(bucket(report, 'structured_extraction').riskTier, 'standard');
  assert.equal(bucket(report, 'codegen').riskTier, 'high');
  assert.equal(bucket(report, 'tool_driving').riskTier, 'high');
});

test('low-tier evidence cannot qualify high-risk codegen: no auto-upgrade', () => {
  const lowTier = bucket(ev([obs({ taskClass: 'codegen', tier: 'low', passed: 4, total: 4 })]), 'codegen');
  assert.equal(lowTier.status, 'insufficient_data');
  assert.equal(lowTier.qualified, false);
  assert.equal(lowTier.tierIneligibleObservationCount, 1);
  assert.deepEqual(lowTier.reasonCodes, ['evidence_tier_below_task_class_risk']);
  const standardTier = bucket(ev([obs({ taskClass: 'codegen', tier: 'standard', passed: 4, total: 4 })]), 'codegen');
  assert.equal(standardTier.status, 'insufficient_data');
  const defaultTier = bucket(ev([obs({ taskClass: 'codegen', passed: 4, total: 4 })]), 'codegen');
  assert.equal(defaultTier.status, 'qualified');
});

test('standard-risk classes require at least standard evidence; low-risk classes accept low tier', () => {
  assert.equal(bucket(ev([obs({ taskClass: 'review_prep', tier: 'low', passed: 4, total: 4 })]), 'review_prep').status, 'insufficient_data');
  assert.equal(bucket(ev([obs({ taskClass: 'review_prep', tier: 'standard', passed: 4, total: 4 })]), 'review_prep').status, 'qualified');
  assert.equal(bucket(ev([obs({ taskClass: 'structured_extraction', tier: 'standard', passed: 4, total: 4 })]), 'structured_extraction').status, 'qualified');
  assert.equal(bucket(ev([obs({ taskClass: 'docs_prep', tier: 'low', passed: 4, total: 4 })]), 'docs_prep').status, 'qualified');
});

test('high-tier docs_prep evidence still qualifies only docs_prep, never codegen', () => {
  const report = ev([obs({ taskClass: 'docs_prep', tier: 'high', passed: 4, total: 4 })]);
  assert.deepEqual(report.qualifiedTaskClasses, ['docs_prep']);
  assert.equal(bucket(report, 'codegen').status, 'insufficient_data');
});

// ---------------------------------------------------------------------------
// Harness provenance conflicts
// ---------------------------------------------------------------------------

test('conflicting harness versions make the bucket disputed and never merge', () => {
  const report = ev([
    obs({ id: 'h1', harnessVersion: 'harness-A', passed: 4, total: 4 }),
    obs({ id: 'h2', harnessVersion: 'harness-B', passed: 4, total: 4 }),
  ]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'disputed');
  assert.equal(entry.qualified, false);
  assert.deepEqual(entry.reasonCodes, ['conflicting_harness_versions']);
  assert.deepEqual(entry.harnessVersions, ['harness-A', 'harness-B']);
  assert.deepEqual(report.qualifiedTaskClasses, []);
});

test('same harness provenance aggregates normally across observations', () => {
  const report = ev([
    obs({ id: 'a', passed: 4, total: 4 }),
    obs({ id: 'b', passed: 4, total: 4 }),
  ]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'qualified');
  assert.equal(entry.total, 8);
  assert.deepEqual(entry.harnessVersions, ['w855-harness-v1']);
  assert.deepEqual(entry.baselines, ['w855-baseline-v1']);
});

test('conflicting baselines with the same harnessVersion are disputed', () => {
  const report = ev([
    obs({ id: 'b1', baseline: 'baseline-A', passed: 4, total: 4 }),
    obs({ id: 'b2', baseline: 'baseline-B', passed: 4, total: 4 }),
  ]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'disputed');
  assert.deepEqual(entry.reasonCodes, ['conflicting_harness_versions']);
  assert.deepEqual(entry.baselines, ['baseline-A', 'baseline-B']);
});

test('harnessVersion may be omitted when baseline supplies provenance', () => {
  const report = ev([
    obs({ harnessVersion: undefined, baseline: 'baseline-only', passed: 4, total: 4 }),
  ]);
  assert.equal(bucket(report, 'docs_prep').status, 'qualified');
  assert.deepEqual(bucket(report, 'docs_prep').baselines, ['baseline-only']);
  assert.deepEqual(bucket(report, 'docs_prep').harnessVersions, []);
});

// ---------------------------------------------------------------------------
// Malformed / unknown observations fail closed
// ---------------------------------------------------------------------------

test('malformed observation shapes are excluded with explicit reasons and never counted', () => {
  const cases = [
    ['observation_not_object', null],
    ['id_invalid', { id: '' }],
    ['modelId_missing_or_invalid', { modelId: '   ' }],
    ['modelDigest_invalid', { modelDigest: '' }],
    ['taskClass_missing_or_invalid', { taskClass: '  ' }],
    ['unknown_task_class', { taskClass: 'secret_backdoor' }],
    ['tier_invalid', { tier: 'extreme' }],
    ['passed_invalid', { passed: -1 }],
    ['passed_invalid', { passed: 1.5 }],
    ['total_invalid', { total: 0 }],
    ['total_invalid', { total: 1_000_000_001 }],
    ['passed_exceeds_total', { passed: 6, total: 5 }],
    ['strict_missing_or_invalid', { strict: 'yes' }],
    ['strict_missing_or_invalid', { strict: undefined }],
    ['harnessVersion_invalid', { harnessVersion: '  ' }],
    ['baseline_invalid', { baseline: 9 }],
    ['harness_provenance_missing', { harnessVersion: undefined, baseline: undefined }],
    ['recordedAt_invalid', { recordedAt: 'yesterday' }],
    ['recordedAt_invalid', { recordedAt: Number.NaN }],
  ];
  for (const [reason, overrides] of cases) {
    const raw = overrides === null ? null : obs({ ...overrides });
    const report = ev([raw]);
    assert.equal(report.counts.observationsExcluded, 1, JSON.stringify(overrides));
    assert.equal(report.excludedObservations[0].reason, reason, JSON.stringify(overrides));
    assert.deepEqual(report.qualifiedTaskClasses, [], JSON.stringify(overrides));
    assert.equal(bucket(report, 'docs_prep').status, 'insufficient_data');
    assert.equal(bucket(report, 'docs_prep').total, 0);
  }
});

test('an unknown taskClass is excluded and cannot appear in qualifiedTaskClasses', () => {
  const report = ev([obs({ taskClass: 'secret_backdoor', passed: 100, total: 100 })]);
  assert.deepEqual(report.qualifiedTaskClasses, []);
  assert.equal(report.excludedObservations.length, 1);
  assert.equal(report.excludedObservations[0].reason, 'unknown_task_class');
  assert.equal(report.excludedObservations[0].taskClass, 'secret_backdoor');
  assert.equal(report.counts.excludedByReason.unknown_task_class, 1);
});

test('a malformed observation does not poison a valid observation in the same bucket', () => {
  const report = ev([
    obs({ id: 'valid', passed: 4, total: 4 }),
    obs({ id: 'bad', passed: -3, total: 4 }),
  ]);
  const entry = bucket(report, 'docs_prep');
  assert.equal(entry.status, 'qualified');
  assert.equal(entry.total, 4);
  assert.equal(entry.observationCount, 1);
  assert.equal(report.counts.observationsAccepted, 1);
  assert.equal(report.counts.observationsExcluded, 1);
  assert.equal(report.excludedObservations[0].reason, 'passed_invalid');
});

test('missing or empty observations give insufficient_data for every class, without throwing', () => {
  const missing = evaluateLocalModelQuality({ now: NOW, model: MODEL, policy: POLICY });
  const empty = ev([]);
  for (const report of [missing, empty]) {
    assert.deepEqual(report.qualifiedTaskClasses, []);
    assert.equal(report.classes.length, 6);
    assert.equal(report.byStatus.insufficient_data.length, 6);
    assert.ok(report.classes.every((entry) => entry.status === 'insufficient_data'));
    assert.ok(report.classes.every((entry) => entry.reasonCodes.join() === 'no_observations'));
    assert.equal(report.summary.total, 0);
    assert.equal(report.summary.passRate, null);
    assert.equal(report.summary.passRatePpm, null);
  }
  assert.deepEqual(missing.classes, empty.classes);
});

// ---------------------------------------------------------------------------
// Determinism, mutation safety and deep freeze
// ---------------------------------------------------------------------------

test('inputs are never mutated and the whole report is deeply frozen', () => {
  const observations = [
    obs({ id: 'a', passed: 4, total: 4 }),
    obs({ id: 'b', taskClass: 'codegen', tier: 'low' }),
    { nope: true },
  ];
  const model = { id: MODEL.id, digest: DIGEST };
  const policy = { ...POLICY };
  const beforeObservations = JSON.parse(JSON.stringify(observations));
  const beforeModel = JSON.parse(JSON.stringify(model));
  const beforePolicy = JSON.parse(JSON.stringify(policy));

  const report = evaluateLocalModelQuality({ now: NOW, model, observations, policy });

  assert.deepEqual(JSON.parse(JSON.stringify(observations)), beforeObservations);
  assert.deepEqual(model, beforeModel);
  assert.deepEqual(policy, beforePolicy);
  assert.equal(Object.isFrozen(observations), false);
  assert.equal(Object.isFrozen(observations[0]), false);
  assert.ok(Object.isFrozen(report));
  assert.ok(Object.isFrozen(report.classes));
  assert.ok(Object.isFrozen(report.classes[0]));
  assert.ok(Object.isFrozen(report.classes[0].reasonCodes));
  assert.ok(Object.isFrozen(report.ledger));
  assert.ok(Object.isFrozen(report.ledger[0]));
  assert.ok(Object.isFrozen(report.ledger[0].classes[0]));
  assert.ok(Object.isFrozen(report.excludedObservations));
  assert.ok(Object.isFrozen(report.excludedObservations[0]));
  assert.ok(Object.isFrozen(report.policy));
  assert.ok(Object.isFrozen(report.composition));
  assert.ok(Object.isFrozen(report.byStatus.qualified));
  assert.throws(() => { report.qualifiedTaskClasses.push('codegen'); }, TypeError);
  assert.throws(() => { report.classes[0].status = 'qualified'; }, TypeError);
  assert.throws(() => { report.policy.requireStrict = false; }, TypeError);
});

test('reordering observations yields the same JSON report', () => {
  const observations = [
    obs({ id: 'a', passed: 4, total: 4 }),
    obs({ id: 'b', taskClass: 'repo_summary', passed: 2, total: 4 }),
    obs({ id: 'c', strict: false, passed: 4, total: 4 }),
    obs({ id: 'd', taskClass: 'codegen', tier: 'low', passed: 4, total: 4 }),
    obs({ id: 'e', taskClass: 'made_up', passed: 4, total: 4 }),
    obs({ id: 'dup', passed: 4, total: 4 }),
    obs({ id: 'dup', passed: 1, total: 4 }),
    obs({ id: 'other', modelId: 'other-model', passed: 4, total: 4 }),
  ];
  const baseline = JSON.stringify(ev(observations));
  const orders = [
    [7, 6, 5, 4, 3, 2, 1, 0],
    [3, 0, 6, 1, 7, 4, 2, 5],
    [5, 4, 3, 2, 1, 0, 7, 6],
  ];
  for (const order of orders) {
    const permuted = order.map((index) => observations[index]);
    assert.equal(JSON.stringify(ev(permuted)), baseline);
  }
});

test('repeated calls with identical input are deterministic', () => {
  const observations = [obs({ id: 'a' }), obs({ id: 'b', taskClass: 'repo_summary', passed: 2, total: 4 })];
  const first = ev(observations);
  const second = ev(observations);
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(first), JSON.stringify(second));
});

test('excluded observations are canonically sorted independent of input order', () => {
  const a = ev([{ nope: 1 }, null, obs({ id: 'x', taskClass: 'bogus' })]);
  const b = ev([obs({ id: 'x', taskClass: 'bogus' }), { nope: 1 }, null]);
  assert.deepEqual(a.excludedObservations, b.excludedObservations);
  assert.deepEqual(a.excludedObservations.map((row) => row.reason), [
    'modelId_missing_or_invalid', 'observation_not_object', 'unknown_task_class',
  ]);
});

// ---------------------------------------------------------------------------
// Explicit integration with the unchanged concurrency planner
// ---------------------------------------------------------------------------

test('qualifiedTaskClasses can be passed explicitly to localModelConcurrencyPolicy to allow only the qualified class', () => {
  const ledger = ev([obs({ taskClass: 'docs_prep', passed: 4, total: 4 })]);
  assert.deepEqual(ledger.qualifiedTaskClasses, ['docs_prep']);

  const device = {
    id: 'device-b',
    architecture: 'x64',
    totalMemoryBytes: 16 * GIB,
    availableMemoryBytes: 6 * GIB,
    cpuCount: 12,
    loadAverage1m: 2.4,
    ci: { running: 0, pending: 0 },
    thermal: 'nominal',
    power: { onAc: true },
    observedAt: NOW - 1_000,
  };
  const model = {
    id: MODEL.id,
    weightsBytes: 397_822_176,
    contextTokensPerSlot: 2048,
  };
  const requests = [
    { id: 'helper', taskClass: 'docs_prep', priority: 100, queuedAt: NOW - 1_000 },
    { id: 'complex', taskClass: 'codegen', priority: 100, queuedAt: NOW - 1_000 },
  ];

  const unqualified = planLocalModelConcurrency({ now: NOW, device, model, requests });
  assert.equal(unqualified.blocked, true);
  assert.equal(unqualified.slotsAllowed, 0);
  assert.equal(unqualified.blocker.reasonCode, CONCURRENCY_RC.DEFER_MODEL_QUALITY);
  assert.equal(unqualified.blocker.detail, 'model_qualification_unknown');

  const explicit = planLocalModelConcurrency({
    now: NOW,
    device,
    model: { ...model, qualifiedTaskClasses: ledger.qualifiedTaskClasses },
    requests,
  });
  assert.equal(explicit.blocked, false);
  assert.equal(explicit.blocker, null);
  assert.equal(explicit.slotsAllowed, 1);
  const decisions = new Map(explicit.decisions.map((entry) => [entry.requestId, entry]));
  assert.equal(decisions.get('helper').outcome, 'admit');
  assert.equal(decisions.get('complex').outcome, 'defer');
  assert.equal(decisions.get('complex').reasonCode, CONCURRENCY_RC.DEFER_MODEL_QUALITY);
  assert.equal(decisions.get('complex').detail, 'task_class_not_qualified');
});

test('evaluation alone never changes how the concurrency planner treats the same model', () => {
  const model = {
    id: MODEL.id,
    weightsBytes: 397_822_176,
    contextTokensPerSlot: 2048,
  };
  const device = {
    id: 'device-b',
    architecture: 'x64',
    totalMemoryBytes: 16 * GIB,
    availableMemoryBytes: 6 * GIB,
    cpuCount: 12,
    loadAverage1m: 2.4,
    ci: { running: 0, pending: 0 },
    thermal: 'nominal',
    power: { onAc: true },
    observedAt: NOW - 1_000,
  };
  const requests = [{ id: 'helper', taskClass: 'docs_prep', priority: 100, queuedAt: NOW - 1_000 }];
  const before = planLocalModelConcurrency({ now: NOW, device, model, requests });
  ev([obs({ taskClass: 'docs_prep', passed: 4, total: 4 })]);
  const after = planLocalModelConcurrency({ now: NOW, device, model, requests });
  assert.deepEqual(after, before);
  assert.equal(after.blocker.detail, 'model_qualification_unknown');
  assert.equal(model.qualifiedTaskClasses, undefined);
});

// ---------------------------------------------------------------------------
// Static purity guard
// ---------------------------------------------------------------------------

test('purity: the source has zero imports and no ambient clock, random, timer, fs, net or process APIs', () => {
  const source = readFileSync(new URL('../src/localModelQualityLedger.js', import.meta.url), 'utf8');
  assert.equal(/^\s*import\b/m.test(source), false, 'no static imports');
  assert.equal(/^\s*export\s+(?:\*|\{[^}]*\})\s+from\b/m.test(source), false, 'no re-exports');
  assert.equal(/\bimport\s*\(/.test(source), false, 'no dynamic imports');
  assert.equal(/\brequire\s*\(/.test(source), false, 'no require calls');
  assert.equal(/['"]node:/.test(source), false, 'no node: builtin specifiers');
  for (const pattern of [
    /\bDate\s*\.\s*now\s*\(/,
    /\bnew\s+Date\b/,
    /\bMath\s*\.\s*random\s*\(/,
    /\bsetTimeout\s*\(/,
    /\bsetInterval\s*\(/,
    /\bsetImmediate\s*\(/,
    /\bqueueMicrotask\s*\(/,
    /\bperformance\s*\.\s*now\s*\(/,
    /\bfetch\s*\(/,
    /\bXMLHttpRequest\b/,
    /\bprocess\s*\./,
    /\bglobalThis\b/,
    /\bBy\s*\.\s*require\b/,
  ]) {
    assert.equal(pattern.test(source), false, `forbidden API: ${pattern}`);
  }
  assert.ok(source.includes('sideEffects: false'));
  assert.ok(source.includes('advisoryOnly: true'));
  assert.ok(source.includes('performsModelCalls: false'));
});

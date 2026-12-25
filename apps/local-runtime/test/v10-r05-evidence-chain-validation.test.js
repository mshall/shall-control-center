// V10 R05 / SW-480 — independent validation of the cascading w417/w434/w436
// evidence chain (evidence files, fingerprints, plan/report digests, counts,
// claims and refresh provenance).
//
// SCOPE: validation-only. Three NEW files: this test, its handoff doc and its
// evidence JSON. No product source, existing test, existing evidence JSON or
// existing doc is edited, and no fact/count/digest claim is changed.
//
// This audit re-derives the stored w417/w436 reports through the PUBLIC
// faultLab API from the stored mappings (not from the originating test's
// functions). Every recorded file fingerprint is recomputed from current
// bytes. The chain blocks are read directly from the three evidence JSONs.
//
// FINDINGS recorded by the original audit, both FIXED by SW-488/R05 (full
// detail in docs/implementation/workstreams/v10-r05-evidence-chain-validation.md
// and .../v10-r05-evidence-timestamp-chain-fix.md):
//   W480-F1 (Medium, FIXED) w417 mappings used to store observedAt
//                     2026-12-23T06:00:09.000Z, before the plan predeclaredAt
//                     2026-12-23T09:00:00.000Z, so exact replay raised
//                     faultLab/observation-before-plan. SW-488 corrected all
//                     16 values to the fixed 2026-12-23T10:00:09.000Z clock.
//                     This test now requires exact stored-mapping replay to be
//                     accepted and to reproduce the recorded report.
//   W480-F2 (Low, FIXED) The original w417 handoff doc used to quote pre-SW-425
//                     counts (9/22/0, 44 blockers) and the superseded report
//                     digest 1b4047... with no note. SW-488 added a top
//                     supersession note carrying the current 1/9, 8/31,
//                     23 missing, 46 blockers, 4c07... digest while keeping
//                     the historical snapshot.
//
// SW-488/R05 also refreshed every cascading fingerprint pin through the
// W482 and W488 refresh blocks; assertions verify the current bytes.
//
// SW-496/R05 (branch swarm/v10-r05-evidence-final-pin-refresh, base bec43408):
// SW-484's signing gate changed app.js from 997382 to 998704 bytes after the
// W488 pins. The four evidence JSONs were re-pinned through W496 (all four
// now carry fingerprintRefreshW496); facts, mappings, counts, digests and the
// strict fail verdicts are unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-final-pin-refresh.md.
//
// SW-520/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w513, base f3c1d5c5):
// main's merge of SW-513's permission-admin change grew app.js from 998704 to
// 999014 bytes after the W496 pins. The four evidence JSONs were re-pinned
// through W520 (all four now carry fingerprintRefreshW520); facts, mappings,
// counts, digests and the strict fail verdicts are unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w513.md.
//
// SW-529/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w521, base d1a7f94b):
// main's merge of SW-521's plugin health route grew app.js from 999014 to
// 999517 bytes after the W520 pins. The four evidence JSONs were re-pinned
// through W529 (all four now carry fingerprintRefreshW529); facts, mappings,
// counts, digests and the strict fail verdicts are unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w521.md.
//
// SW-533/R05 (branch swarm/v10-r05-evidence-pin-refresh-after-w531, base 8f6fa92b):
// main's merge of SW-531's project graph owner GET route grew app.js from
// 999517 to 999858 bytes after the W529 pins. The four evidence JSONs were
// re-pinned through W533 (all four now carry fingerprintRefreshW533); facts,
// mappings, counts, digests and the strict fail verdicts are unchanged. See
// docs/implementation/workstreams/v10-r05-evidence-pin-refresh-after-w531.md.
//
// SW-550/R05 (branch swarm/v7-appjs-pins-after-w549, base eaea4553):
// main's merge of SW-549's runtime build observation grew app.js from
// 999858 to 999901 bytes after the W533 pins. The four evidence JSONs were
// re-pinned through W550 (all four now carry fingerprintRefreshW550); facts,
// mappings, counts, digests and the strict fail verdicts are unchanged. See
// docs/implementation/workstreams/v7-appjs-pins-after-w549.md.
//
// SW-601/R05 (branch swarm/v7-r05-runtime-current-validation-reconcile, base 3aa3f402):
// later legitimate merges changed app.js to 1001927 bytes, v7Runtime.js to
// 99017 bytes and promptQueueOperations.js to 66598 bytes after the W550
// pins. The four evidence JSONs were re-pinned through W601 (all four now
// carry fingerprintRefreshW601); facts, mappings, counts, digests and the
// strict fail verdicts are unchanged. See
// docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md.
//
// Harness: node --test apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  evaluateFaultLabRun,
  evaluateInvariant,
  faultLabCriterionTemplate,
  predeclareFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

const W417_JSON = 'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json';
const W434_JSON = 'reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json';
const W436_JSON = 'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json';
const W480_JSON = 'reports/evidence/v10-r05-evidence-chain-validation-2026-12-23.json';
const W417_TEST = 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js';
const W434_TEST = 'apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js';
const W436_TEST = 'apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js';
const W417_DOC = 'docs/implementation/workstreams/v10-r05-additional-fault-evidence.md';
const W434_DOC = 'docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md';
const W436_DOC = 'docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md';
const W471_DOC = 'docs/implementation/workstreams/v10-r05-fault-evidence-fingerprints-refresh.md';

// Fixed observation clock required by the w417 mappings after SW-488 fixed
// W480-F1 (the JSON used to store 06:00:09Z, four hours before its plan).
const W417_FIXED_OBSERVED_AT = Date.parse('2026-12-23T10:00:09.000Z');
// The w436 report has no evaluatedAt field. Its test fixes EVALUATED_AT to
// 2026-12-23T10:10:00.000Z; that clock re-derives the recorded report digest.
const W436_EVALUATED_AT = Date.parse('2026-12-23T10:10:00.000Z');

const W417_EXPECTED_COUNTS = {
  scenarios: 9,
  scenariosPassed: 1,
  scenariosFailed: 0,
  scenariosBlocked: 8,
  criteria: 31,
  criteriaPassed: 8,
  criteriaFailed: 0,
  criteriaMissing: 23,
  criteriaBlocked: 0,
  criticalCriteria: 31,
  observations: 8,
  negativeControls: 8,
  negativeControlsRequired: 31,
  negativeControlsDetected: 8,
  negativeControlsMissing: 23,
  negativeControlsMissed: 0,
};

const W436_EXPECTED_COUNTS = {
  scenarios: 9,
  scenariosPassed: 3,
  scenariosFailed: 0,
  scenariosBlocked: 6,
  criteria: 31,
  criteriaPassed: 11,
  criteriaFailed: 0,
  criteriaMissing: 20,
  criteriaBlocked: 0,
  criticalCriteria: 31,
  observations: 11,
  negativeControls: 11,
  negativeControlsRequired: 31,
  negativeControlsDetected: 11,
  negativeControlsMissing: 20,
  negativeControlsMissed: 0,
};

function readText(relPath) {
  return readFileSync(join(REPO_ROOT, relPath), 'utf8');
}

function readJson(relPath) {
  return JSON.parse(readText(relPath));
}

function sha256Hex(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function currentFingerprint(relPath) {
  const bytes = readFileSync(join(REPO_ROOT, relPath));
  return { bytes: bytes.length, sha256: sha256Hex(bytes) };
}

function fingerprintMap(evidence) {
  return Object.fromEntries(evidence.referencedFileFingerprints.map((entry) => [entry.path, {
    bytes: entry.bytes,
    sha256: entry.sha256,
  }]));
}

function assertRepoRelativeFile(pathPart, context) {
  assert.equal(typeof pathPart, 'string', `${context}: path must be a string`);
  assert.ok(pathPart.length > 0 && !isAbsolute(pathPart), `${context}: path must be repo-relative: ${pathPart}`);
  const absolute = resolve(REPO_ROOT, pathPart);
  const rel = relative(REPO_ROOT, absolute);
  assert.ok(rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel),
    `${context}: path escapes the repository: ${pathPart}`);
  assert.ok(existsSync(absolute) && statSync(absolute).isFile(), `${context}: file does not exist: ${pathPart}`);
  return absolute;
}

function assertRepoReference(ref) {
  assert.equal(typeof ref, 'string', 'evidenceRef must be a string');
  assert.ok(ref.startsWith('repo:'), `evidenceRef must use repo:: ${ref}`);
  const body = ref.slice('repo:'.length);
  const hash = body.indexOf('#');
  const pathPart = hash === -1 ? body : body.slice(0, hash);
  const locator = hash === -1 ? null : body.slice(hash + 1);
  const absolute = assertRepoRelativeFile(pathPart, 'evidenceRef');
  const text = readFileSync(absolute, 'utf8');
  assert.ok(text.length > 0, `evidenceRef file is empty: ${ref}`);
  if (locator !== null) {
    assert.ok(text.includes(locator), `evidenceRef text anchor does not occur: ${ref}`);
  }
}

function fingerprintMismatches(evidence) {
  const mismatches = [];
  for (const entry of evidence.referencedFileFingerprints ?? []) {
    const absolute = resolve(REPO_ROOT, entry.path);
    if (!existsSync(absolute) || !statSync(absolute).isFile()) {
      mismatches.push(`${entry.path}:missing`);
      continue;
    }
    const actual = currentFingerprint(entry.path);
    if (actual.bytes !== entry.bytes) mismatches.push(`${entry.path}:bytes:${entry.bytes}->${actual.bytes}`);
    if (actual.sha256 !== entry.sha256) mismatches.push(`${entry.path}:sha256`);
  }
  return mismatches;
}

function buildReportFromStoredMappings(evidence, options = {}) {
  const plan = predeclareFaultLabPlan(
    { planId: evidence.plan.planId },
    { now: Date.parse(evidence.plan.predeclaredAt) },
  );
  const observedAtFor = (record) => (
    options.observedAt === undefined ? Date.parse(record.observedAt) : options.observedAt
  );
  const observations = evidence.mappings.map((mapping) => ({
    scenarioId: mapping.scenarioId,
    criterionId: mapping.criterionId,
    outcome: mapping.observation.outcome,
    facts: mapping.observation.facts,
    evidenceRef: mapping.observation.evidenceRef,
    fixtureId: mapping.observation.fixtureId,
    observedAt: observedAtFor(mapping.observation),
    notes: mapping.observation.notes,
  }));
  const negativeControls = evidence.mappings.map((mapping) => ({
    scenarioId: mapping.scenarioId,
    criterionId: mapping.criterionId,
    outcome: mapping.negativeControl.outcome,
    facts: mapping.negativeControl.facts,
    evidenceRef: mapping.negativeControl.evidenceRef,
    fixtureId: mapping.negativeControl.fixtureId,
    observedAt: observedAtFor(mapping.negativeControl),
    notes: mapping.negativeControl.notes,
    deliberatelyBroken: mapping.negativeControl.deliberatelyBroken,
    brokenFixture: mapping.negativeControl.brokenFixture,
  }));
  const report = evaluateFaultLabRun({ plan, observations, negativeControls }, { now: options.now });
  return { plan, report };
}

function criterionFor(report, scenarioId, criterionId) {
  const scenario = report.scenarios.find((entry) => entry.scenarioId === scenarioId);
  assert.ok(scenario, `expected scenario ${scenarioId}`);
  const criterion = scenario.criteria.find((entry) => entry.criterionId === criterionId);
  assert.ok(criterion, `expected criterion ${scenarioId}/${criterionId}`);
  return criterion;
}

function collectTruePassClaimPaths(value, pointer = '$') {
  const hits = [];
  if (Array.isArray(value)) {
    value.forEach((entry, index) => hits.push(...collectTruePassClaimPaths(entry, `${pointer}[${index}]`)));
    return hits;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (child === true && /r05pass|qualificationclaimed|qualifiedclaim/i.test(key)) {
        hits.push(`${pointer}.${key}`);
      }
      hits.push(...collectTruePassClaimPaths(child, `${pointer}.${key}`));
    }
  }
  return hits;
}

/* ------------------------------------------------------------------ */
/* 1. Parse + exact strict counts and verdicts                         */
/* ------------------------------------------------------------------ */

test('evidence JSONs parse: w417 1/9 scenarios, 8/31 criteria, 23 missing, 46 blockers; w436 3/9, 11/31, 20 missing, 40 blockers — both verdict fail', () => {
  const w417 = readJson(W417_JSON);
  const w434 = readJson(W434_JSON);
  const w436 = readJson(W436_JSON);

  for (const [name, evidence] of [['w417', w417], ['w434', w434], ['w436', w436]]) {
    assert.equal(typeof evidence, 'object', `${name} evidence must parse to an object`);
    assert.ok(evidence !== null, `${name} evidence must not be null`);
  }

  assert.equal(w417.schema, 'shall.evidence.v1');
  assert.equal(w417.task, 'SW-417/R05');
  assert.equal(w417.worker, 'w417-fault-evidence');
  assert.equal(w417.sourceEditsByValidation, 0);
  assert.equal(w417.report.verdict, 'fail');
  assert.deepEqual(w417.report.counts, W417_EXPECTED_COUNTS);
  assert.equal(w417.report.counts.scenariosPassed, 1);
  assert.equal(w417.report.counts.criteriaPassed, 8);
  assert.equal(w417.report.counts.criteriaMissing, 23);
  assert.equal(w417.report.blockerCount, 46);
  assert.deepEqual(w417.report.blockersByCode, {
    'faultLab/evidence-missing': 23,
    'faultLab/negative-control-missing': 23,
  });
  assert.deepEqual(w417.passedScenarios, ['duplicate_events']);
  assert.equal(w417.blockedScenarios.length, 8);
  assert.equal(w417.blockedScenarios.includes('model_exhaustion'), true);
  const w417Statuses = Object.fromEntries(w417.report.scenarioStatuses.map((entry) => [entry.scenarioId, entry]));
  assert.equal(w417Statuses.duplicate_events.status, 'pass');
  assert.deepEqual(
    { passed: w417Statuses.duplicate_events.passed, missing: w417Statuses.duplicate_events.missing },
    { passed: 3, missing: 0 },
  );
  assert.equal(w417Statuses.model_exhaustion.status, 'blocked');
  assert.deepEqual(
    { passed: w417Statuses.model_exhaustion.passed, missing: w417Statuses.model_exhaustion.missing },
    { passed: 2, missing: 1 },
  );
  assert.equal(w417.report.scenarioStatuses.length, 9);

  assert.equal(w436.schema, 'shall.evidence.v1');
  assert.equal(w436.task, 'SW-436/R05');
  assert.equal(w436.worker, 'w436-fault-remaining');
  assert.equal(w436.sourceEditsByValidation, 0);
  assert.equal(w436.report.verdict, 'fail');
  assert.deepEqual(w436.report.counts, W436_EXPECTED_COUNTS);
  assert.equal(w436.report.counts.scenariosPassed, 3);
  assert.equal(w436.report.counts.criteriaPassed, 11);
  assert.equal(w436.report.counts.criteriaMissing, 20);
  assert.equal(w436.w442Refresh.countsAfter.blockers, 40);
  assert.deepEqual(w436.passedScenarios, [
    'process_loss_during_write', 'network_interruption', 'disk_pressure',
  ]);
  assert.deepEqual(w436.blockedScenarios, [
    'worker_timeout', 'model_exhaustion', 'duplicate_events', 'stalled_tool',
    'partial_backup', 'concurrent_pause_cancel_steer_send_now',
  ]);
  assert.equal(w436.blockedScenarios.includes('model_exhaustion'), true);

  // w434 is the independent SW-425 watchdog validation: 13 tests, 12 claims,
  // all recorded pass. Its PASS label is scoped to that fixture validation,
  // not to R05 as a whole (limits are asserted in test 7).
  assert.equal(w434.schema, 'shall.v10.r05WatchdogQuotaValidation.v1');
  assert.equal(w434.task, 'SW-434/R05');
  assert.equal(w434.validatedTask, 'SW-425/P1-04/R05');
  assert.equal(w434.sourceEditsByValidation, 0);
  assert.equal(w434.claims.length, 12);
  assert.ok(w434.claims.every((claim) => claim.result === 'pass'));
  assert.equal(w434.verification.newTest.tests, 13);
  assert.equal(w434.verification.newTest.pass, 13);
  assert.equal(w434.verification.w417Test.tests, 8);
  assert.equal(w434.verification.w417Test.pass, 8);
  assert.match(w434.evidenceLabel, /^INDEPENDENT_FIXTURE_TESTED/);
  assert.deepEqual(w434.scope.newFiles, [W434_TEST, W434_DOC, W434_JSON]);
  assert.deepEqual(w434.scope.productSourceFilesModified, []);
});

/* ------------------------------------------------------------------ */
/* 2. References and current file fingerprints                         */
/* ------------------------------------------------------------------ */

test('every referenced file exists and all 48 current fingerprints match file bytes and SHA-256 (w417 9, w434 12, w436 12, w480 15)', () => {
  const w417 = readJson(W417_JSON);
  const w434 = readJson(W434_JSON);
  const w436 = readJson(W436_JSON);
  const w480 = readJson(W480_JSON);

  let checked = 0;
  for (const [name, evidence, expected] of [
    ['w417', w417, 9], ['w434', w434, 12], ['w436', w436, 12],
  ]) {
    assert.ok(Array.isArray(evidence.referencedFileFingerprints), `${name}: referencedFileFingerprints must be an array`);
    assert.equal(evidence.referencedFileFingerprints.length, expected, `${name}: fingerprint count`);
    for (const entry of evidence.referencedFileFingerprints) {
      assertEqFingerprint(entry, name);
      checked += 1;
    }
    assert.deepEqual(fingerprintMismatches(evidence), [], `${name}: stale fingerprint`);
  }
  assert.equal(checked, 33);
  assert.equal(w480.referencedFileFingerprints.length, 15);
  for (const entry of w480.referencedFileFingerprints) {
    assertEqFingerprint(entry, 'w480');
    checked += 1;
  }
  assert.deepEqual(fingerprintMismatches(w480), [], 'w480: stale fingerprint');
  assert.equal(checked, 48);

  // The w480 chain-pin refresh rides the W482, W488, W496, W520, W529, W533 and W550 states: every pin
  // in its own evidence JSON is chained from the previously recorded value to
  // the current bytes without claiming a fact/count/report change.
  const w480Refresh = w480.fingerprintRefreshW488;
  assert.equal(w480Refresh.task, 'SW-488/R05');
  assert.equal(w480Refresh.planDigestUnchanged, true);
  assert.equal(w480Refresh.reportDigestUnchanged, true);
  assert.equal(w480Refresh.factsChanged, false);
  assert.equal(w480Refresh.countsChanged, false);
  assert.equal(w480Refresh.sourceEdits, 0);
  assert.equal(
    w480Refresh.unchangedFingerprintCount,
    15 - w480Refresh.changedFingerprints.length,
    'w480 W488: unchangedFingerprintCount must reconcile to 15 pins',
  );
  const w480RefreshW496 = w480.fingerprintRefreshW496;
  assert.equal(w480RefreshW496.task, 'SW-496/R05');
  assert.equal(w480RefreshW496.worker, 'w496-r05-final-refresh');
  assert.equal(w480RefreshW496.branch, 'swarm/v10-r05-evidence-final-pin-refresh');
  assert.equal(w480RefreshW496.baseCommit, 'bec434088ab18a8481fb934be6f5e296596f0cee');
  assert.equal(w480RefreshW496.planDigestUnchanged, true);
  assert.equal(w480RefreshW496.reportDigestUnchanged, true);
  assert.equal(w480RefreshW496.factsChanged, false);
  assert.equal(w480RefreshW496.countsChanged, false);
  assert.equal(w480RefreshW496.sourceEdits, 0);
  assert.equal(
    w480RefreshW496.unchangedFingerprintCount,
    15 - w480RefreshW496.changedFingerprints.length,
    'w480 W496: unchangedFingerprintCount must reconcile to 15 pins',
  );
  const w480RefreshW520 = w480.fingerprintRefreshW520;
  assert.equal(w480RefreshW520.task, 'SW-520/R05');
  assert.equal(w480RefreshW520.worker, 'w520-r05-refresh');
  assert.equal(w480RefreshW520.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w513');
  assert.equal(w480RefreshW520.baseCommit, 'f3c1d5c505e1443c9e8676452d9fc158fd993ae3');
  assert.equal(w480RefreshW520.planDigestUnchanged, true);
  assert.equal(w480RefreshW520.reportDigestUnchanged, true);
  assert.equal(w480RefreshW520.factsChanged, false);
  assert.equal(w480RefreshW520.countsChanged, false);
  assert.equal(w480RefreshW520.sourceEdits, 0);
  assert.equal(
    w480RefreshW520.unchangedFingerprintCount,
    15 - w480RefreshW520.changedFingerprints.length,
    'w480 W520: unchangedFingerprintCount must reconcile to 15 pins',
  );
  assert.equal(w480RefreshW520.changedFingerprints.length, 11);
  const w480PinnedPaths = new Set(w480.referencedFileFingerprints.map((entry) => entry.path));
  for (const change of w480Refresh.changedFingerprints) {
    const next = w480RefreshW496.changedFingerprints
      .find((entry) => entry.path === change.path);
    assert.ok(next, `w480 W496: W488 path ${change.path} must be re-pinned`);
    assert.deepEqual(change.after, next.before,
      `w480 W496: W488 after != W496 before for ${change.path}`);
    assert.notEqual(change.before.sha256, change.after.sha256,
      `w480 W488: ${change.path} must change`);
    assert.equal(w480PinnedPaths.has(change.path), true,
      `w480 W488: ${change.path} must be one of its 15 recorded pins`);
  }
  for (const change of w480RefreshW496.changedFingerprints) {
    const next = w480RefreshW520.changedFingerprints
      .find((entry) => entry.path === change.path);
    assert.ok(next, `w480 W520: W496 path ${change.path} must be re-pinned`);
    assert.deepEqual(change.after, next.before,
      `w480 W520: W496 after != W520 before for ${change.path}`);
    assert.notEqual(change.before.sha256, change.after.sha256,
      `w480 W496: ${change.path} must change`);
    assert.equal(w480PinnedPaths.has(change.path), true,
      `w480 W496: ${change.path} must be one of its 15 recorded pins`);
  }
  const w480RefreshW529 = w480.fingerprintRefreshW529;
  for (const change of w480RefreshW520.changedFingerprints) {
    const next = w480RefreshW529.changedFingerprints
      .find((entry) => entry.path === change.path);
    assert.ok(next, `w480 W529: W520 path ${change.path} must be re-pinned`);
    assert.deepEqual(change.after, next.before,
      `w480 W529: W520 after != W529 before for ${change.path}`);
    assert.notEqual(change.before.sha256, change.after.sha256,
      `w480 W520: ${change.path} must change`);
    assert.equal(w480PinnedPaths.has(change.path), true,
      `w480 W520: ${change.path} must be one of its 15 recorded pins`);
  }
  assert.equal(w480RefreshW529.task, 'SW-529/R05');
  assert.equal(w480RefreshW529.worker, 'w529-r05-refresh');
  assert.equal(w480RefreshW529.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w521');
  assert.equal(w480RefreshW529.baseCommit, 'd1a7f94be3bcf80cc84903c494b959c30d32865a');
  assert.equal(w480RefreshW529.planDigestUnchanged, true);
  assert.equal(w480RefreshW529.reportDigestUnchanged, true);
  assert.equal(w480RefreshW529.factsChanged, false);
  assert.equal(w480RefreshW529.countsChanged, false);
  assert.equal(w480RefreshW529.sourceEdits, 0);
  assert.equal(
    w480RefreshW529.unchangedFingerprintCount,
    15 - w480RefreshW529.changedFingerprints.length,
    'w480 W529: unchangedFingerprintCount must reconcile to 15 pins',
  );
  assert.equal(w480RefreshW529.changedFingerprints.length, 11);
  for (const change of w480RefreshW529.changedFingerprints) {
    const next = w480.fingerprintRefreshW533.changedFingerprints
      .find((entry) => entry.path === change.path);
    assert.ok(next, `w480 W533: W529 path ${change.path} must be re-pinned`);
    assert.deepEqual(change.after, next.before,
      `w480 W533: W529 after != W533 before for ${change.path}`);
    assert.notEqual(change.before.sha256, change.after.sha256,
      `w480 W529: ${change.path} must change`);
    assert.equal(w480PinnedPaths.has(change.path), true,
      `w480 W529: ${change.path} must be one of its 15 recorded pins`);
  }
  const w480RefreshW533 = w480.fingerprintRefreshW533;
  assert.equal(w480RefreshW533.task, 'SW-533/R05');
  assert.equal(w480RefreshW533.worker, 'w533-r05-refresh');
  assert.equal(w480RefreshW533.branch, 'swarm/v10-r05-evidence-pin-refresh-after-w531');
  assert.equal(w480RefreshW533.baseCommit, '8f6fa92bbed1b0f0f2fd71e5b47525793720fafe');
  assert.equal(w480RefreshW533.planDigestUnchanged, true);
  assert.equal(w480RefreshW533.reportDigestUnchanged, true);
  assert.equal(w480RefreshW533.factsChanged, false);
  assert.equal(w480RefreshW533.countsChanged, false);
  assert.equal(w480RefreshW533.sourceEdits, 0);
  assert.equal(
    w480RefreshW533.unchangedFingerprintCount,
    15 - w480RefreshW533.changedFingerprints.length,
    'w480 W533: unchangedFingerprintCount must reconcile to 15 pins',
  );
  assert.equal(w480RefreshW533.changedFingerprints.length, 11);
  const w480RefreshW550 = w480.fingerprintRefreshW550;
  const w480RefreshW601 = w480.fingerprintRefreshW601;
  const w480RefreshW617 = w480.fingerprintRefreshW617;
  for (const change of w480RefreshW533.changedFingerprints) {
    const next = w480RefreshW550.changedFingerprints
      .find((entry) => entry.path === change.path);
    assert.ok(next, `w480 W550: W533 path ${change.path} must be re-pinned`);
    assert.deepEqual(change.after, next.before,
      `w480 W550: W533 after != W550 before for ${change.path}`);
    assert.notEqual(change.before.sha256, change.after.sha256,
      `w480 W533: ${change.path} must change`);
    assert.equal(w480PinnedPaths.has(change.path), true,
      `w480 W533: ${change.path} must be one of its 15 recorded pins`);
  }
  assert.equal(w480RefreshW550.task, 'SW-550/R05');
  assert.equal(w480RefreshW550.worker, 'w550-appjs-pins');
  assert.equal(w480RefreshW550.branch, 'swarm/v7-appjs-pins-after-w549');
  assert.equal(w480RefreshW550.baseCommit, 'eaea455372fb968841f2cb67a18a3686c924c72b');
  assert.equal(w480RefreshW550.planDigestUnchanged, true);
  assert.equal(w480RefreshW550.reportDigestUnchanged, true);
  assert.equal(w480RefreshW550.factsChanged, false);
  assert.equal(w480RefreshW550.countsChanged, false);
  assert.equal(w480RefreshW550.sourceEdits, 0);
  assert.equal(
    w480RefreshW550.unchangedFingerprintCount,
    15 - w480RefreshW550.changedFingerprints.length,
    'w480 W550: unchangedFingerprintCount must reconcile to 15 pins',
  );
  assert.equal(w480RefreshW550.changedFingerprints.length, 11);
  for (const change of w480RefreshW550.changedFingerprints) {
    const next = w480RefreshW601.changedFingerprints
      .find((entry) => entry.path === change.path);
    assert.ok(next, `w480 W601: W550 path ${change.path} must be re-pinned`);
    assert.deepEqual(change.after, next.before,
      `w480 W601: W550 after != W601 before for ${change.path}`);
    assert.notEqual(change.before.sha256, change.after.sha256,
      `w480 W550: ${change.path} must change`);
    assert.equal(w480PinnedPaths.has(change.path), true,
      `w480 W550: ${change.path} must be one of its 15 recorded pins`);
  }
  // SW-601 refresh: later legitimate merges changed the three R05 evidence
  // JSONs, their tests/docs, this test/doc, plus app.js, v7Runtime.js and
  // promptQueueOperations.js after the W550 pins. Historical W550 after values
  // stay recorded; W601 carries the chain to current bytes. Facts, counts,
  // digests and the strict fail verdicts are unchanged.
  assert.equal(w480RefreshW601.task, 'SW-601/R05');
  assert.equal(w480RefreshW601.worker, 'w601-runtime-pins-batch');
  assert.equal(w480RefreshW601.branch, 'swarm/v7-r05-runtime-current-validation-reconcile');
  assert.equal(w480RefreshW601.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.equal(w480RefreshW601.planDigestUnchanged, true);
  assert.equal(w480RefreshW601.reportDigestUnchanged, true);
  assert.equal(w480RefreshW601.factsChanged, false);
  assert.equal(w480RefreshW601.countsChanged, false);
  assert.equal(w480RefreshW601.sourceEdits, 0);
  assert.equal(
    w480RefreshW601.unchangedFingerprintCount,
    15 - w480RefreshW601.changedFingerprints.length,
    'w480 W601: unchangedFingerprintCount must reconcile to 15 pins',
  );
  assert.equal(w480RefreshW601.changedFingerprints.length, 11);
  assert.deepEqual(w480RefreshW601.changedFingerprints.map((entry) => entry.path), [
    'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json',
    'reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json',
    'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json',
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
    'apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js',
    'apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js',
    'apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js',
    'docs/implementation/workstreams/v10-r05-additional-fault-evidence.md',
    'docs/implementation/workstreams/v10-r05-watchdog-quota-validation.md',
    'docs/implementation/workstreams/v10-r05-remaining-fault-scenarios.md',
    'docs/implementation/workstreams/v10-r05-evidence-chain-validation.md',
  ]);
  for (const change of w480RefreshW601.changedFingerprints) {
    const current = currentFingerprint(change.path);
    const next = w480RefreshW617.changedFingerprints
      .find((entry) => entry.path === change.path);
    if (next) {
      assert.deepEqual(change.after, next.before,
        `w480 W617: W601 after != W617 before for ${change.path}`);
      assert.deepEqual(next.after, current, `w480 W617: after != current for ${change.path}`);
      assert.notEqual(next.before.sha256, next.after.sha256,
        `w480 W617: ${change.path} must change`);
    } else {
      assert.deepEqual(change.after, current, `w480 W601: after != current for ${change.path}`);
    }
    assert.notEqual(change.before.sha256, change.after.sha256,
      `w480 W601: ${change.path} must change`);
    assert.equal(w480PinnedPaths.has(change.path), true,
      `w480 W601: ${change.path} must be one of its 15 recorded pins`);
  }
  // SW-617 refresh block (current-pin block, re-pinned in place by SW-627 after
  // w620 changed app.js to 1003917 bytes at the same 16410 lines, cascading
  // through the three R05 evidence JSONs, their tests and this test). W601
  // after values stay recorded; W617.before is unchanged and its after values
  // now carry the SW-627 current pins. Facts, counts, digests and the strict
  // fail verdicts are unchanged.
  assert.equal(w480RefreshW617.task, 'SW-617/R05');
  assert.equal(w480RefreshW617.worker, 'w617-final-pins');
  assert.equal(w480RefreshW617.branch, 'swarm/v7-final-current-validation-pins-0c113267');
  assert.equal(w480RefreshW617.baseCommit, '0c1132672cf3bb7d52c791faf2522634a043c44a');
  assert.equal(w480RefreshW617.planDigestUnchanged, true);
  assert.equal(w480RefreshW617.reportDigestUnchanged, true);
  assert.equal(w480RefreshW617.factsChanged, false);
  assert.equal(w480RefreshW617.countsChanged, false);
  assert.equal(w480RefreshW617.sourceEdits, 0);
  assert.equal(
    w480RefreshW617.unchangedFingerprintCount,
    15 - w480RefreshW617.changedFingerprints.length,
    'w480 W617: unchangedFingerprintCount must reconcile to 15 pins',
  );
  assert.equal(w480RefreshW617.changedFingerprints.length, 7);
  assert.deepEqual(w480RefreshW617.changedFingerprints.map((entry) => entry.path), [
    'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json',
    'reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json',
    'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json',
    'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js',
    'apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js',
    'apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js',
    'apps/local-runtime/test/v10-r05-evidence-chain-validation.test.js',
  ]);
  for (const change of w480RefreshW617.changedFingerprints) {
    const current = currentFingerprint(change.path);
    assert.deepEqual(change.after, current, `w480 W617: after != current for ${change.path}`);
    assert.notEqual(change.before.sha256, change.after.sha256,
      `w480 W617: ${change.path} must change`);
    assert.equal(w480PinnedPaths.has(change.path), true,
      `w480 W617: ${change.path} must be one of its 15 recorded pins`);
  }

  // Every repo: reference (list and mapping observation/control) must resolve
  // to an existing file; an optional #anchor must occur in that file.
  for (const [name, evidence] of [['w417', w417], ['w436', w436]]) {
    assert.ok(Array.isArray(evidence.references), `${name}: references must be an array`);
    for (const ref of evidence.references) assertRepoReference(ref);
    for (const mapping of evidence.mappings) {
      assertRepoReference(mapping.observation.evidenceRef);
      assertRepoReference(mapping.negativeControl.evidenceRef);
    }
    for (const path of evidence.scope.newFiles) assertRepoRelativeFile(path, `${name} scope.newFiles`);
  }

  function assertEqFingerprint(entry, name) {
    assertRepoRelativeFile(entry.path, `${name} fingerprint`);
    const actual = currentFingerprint(entry.path);
    assert.equal(entry.bytes, actual.bytes, `${name}: bytes mismatch for ${entry.path}`);
    assert.equal(entry.sha256, actual.sha256, `${name}: SHA-256 mismatch for ${entry.path}`);
    assert.match(entry.sha256, /^[0-9a-f]{64}$/, `${name}: SHA-256 format for ${entry.path}`);
    assert.ok(Number.isInteger(entry.bytes));
  }
});

/* ------------------------------------------------------------------ */
/* 3. w417 digest re-derivation and the observedAt finding (W480-F1)   */
/* ------------------------------------------------------------------ */

test('w417 plan/report digests re-derive exactly from the stored mappings; every stored observedAt is the fixed 10:00:09Z clock and faultLab accepts the replay (W480-F1 fixed)', () => {
  const w417 = readJson(W417_JSON);
  const plan = predeclareFaultLabPlan(
    { planId: w417.plan.planId },
    { now: Date.parse(w417.plan.predeclaredAt) },
  );
  assert.equal(plan.digest, w417.plan.digest, 'w417 plan digest must recompute');
  assert.equal(plan.scenarios.length, w417.plan.scenarioCount);
  assert.equal(plan.scenarios.reduce((sum, scenario) => sum + scenario.criteria.length, 0), w417.plan.criterionCount);
  assert.equal(w417.report.planDigest, w417.plan.digest);
  assert.equal(w417.report.scenarioStatuses.length, 9);

  // Every stored observation and negative-control timestamp is exactly the
  // fixed 10:00:09Z clock already used by the w417 test/doc, and it is at or
  // after the plan's predeclaredAt (09:00:00Z). The old 06:00:09Z value is gone.
  const storedTimes = new Set();
  for (const mapping of w417.mappings) {
    storedTimes.add(mapping.observation.observedAt);
    storedTimes.add(mapping.negativeControl.observedAt);
  }
  assert.deepEqual([...storedTimes], ['2026-12-23T10:00:09.000Z']);
  assert.equal([...storedTimes][0], new Date(W417_FIXED_OBSERVED_AT).toISOString());
  assert.equal(Date.parse([...storedTimes][0]) >= Date.parse(w417.plan.predeclaredAt), true,
    'w417 stored observedAt must not precede the plan');
  assert.equal(w417.mappings.length * 2, 16, '16 stored mapping timestamps (8 observations + 8 controls)');
  assert.equal(JSON.stringify(w417.mappings).includes('T06:00:09.000Z'), false,
    'the pre-plan 06:00:09Z timestamp must be gone from every w417 mapping');
  assert.equal(Date.parse(w417.plan.predeclaredAt), Date.parse('2026-12-23T09:00:00.000Z'));

  // The w417 handoff doc records observations at 10:00:09Z and its test builds
  // OBSERVED_AT = 10:00:00Z + 9s. Those constants must match the stored data.
  const w417Doc = readText(W417_DOC);
  const w417Test = readText(W417_TEST);
  assert.ok(w417Doc.includes('2026-12-23T10:00:09.000Z'), 'w417 doc must document the fixed observation clock');
  assert.ok(w417Test.includes("const T0 = Date.parse('2026-12-23T10:00:00.000Z')"));
  assert.ok(w417Test.includes('const OBSERVED_AT = T0 + 9_000;'));

  // Exact replay of the JSON AS STORED (no observedAt override) must be
  // accepted by faultLab — no faultLab/observation-before-plan — and re-derive
  // the recorded report digest, counts, blockers and per-scenario statuses.
  const { report } = buildReportFromStoredMappings(w417, { now: w417.report.evaluatedAt });
  assert.equal(report.digest, w417.report.digest, 'w417 report digest must recompute from the stored mappings');
  assert.equal(report.verdict, 'fail');
  assert.equal(report.planDigest, w417.plan.digest);
  assert.deepEqual(report.counts, w417.report.counts);
  assert.equal(report.blockers.length, 46);
  const blockersByCode = {};
  for (const blocker of report.blockers) blockersByCode[blocker.code] = (blockersByCode[blocker.code] ?? 0) + 1;
  assert.deepEqual(blockersByCode, w417.report.blockersByCode);
  assert.ok(report.blockers.every((blocker) => blocker.severity === 'blocking'));
  assert.deepEqual(
    report.scenarios.map((scenario) => ({
      scenarioId: scenario.scenarioId,
      status: scenario.status,
      passed: scenario.counts.passed,
      missing: scenario.counts.missing,
      blocked: scenario.counts.blocked,
      failed: scenario.counts.failed,
    })),
    w417.report.scenarioStatuses,
  );
  assert.equal(verifyFaultLabReport(report).valid, true);
  assert.equal(report.counts.scenariosPassed, 1);
  assert.equal(report.counts.criteriaPassed, 8);
  assert.equal(report.counts.criteriaMissing, 23);

  // Every mapping is a passing observation paired with a detected deliberately
  // broken negative control (the gate's adversarial direction).
  for (const mapping of w417.mappings) {
    const criterion = criterionFor(report, mapping.scenarioId, mapping.criterionId);
    assert.equal(criterion.status, 'passed');
    assert.equal(criterion.evidence?.outcome, 'pass');
    assert.equal(criterion.negativeControl?.status, 'detected');
    assert.equal(criterion.negativeControl?.deliberatelyBroken, true);
  }

  // The current digests are the literals used by the w417 test and by the
  // current w434/w471 docs.
  assert.ok(w417Test.includes(w417.plan.digest), 'w417 test must use the current plan digest');
  assert.ok(w417Test.includes(w417.report.digest), 'w417 test must use the current report digest');
  assert.ok(w417Doc.includes(w417.plan.digest), 'w417 doc must use the current plan digest');
  assert.ok(readText(W434_DOC).includes(w417.report.digest), 'w434 doc must carry the current w417 report digest');
  assert.ok(readText(W471_DOC).includes(w417.report.digest), 'w471 doc must carry the current w417 report digest');
});

/* ------------------------------------------------------------------ */
/* 4. w436 digest re-derivation (exact from stored mappings)           */
/* ------------------------------------------------------------------ */

test('w436 plan/report digests and 40 blocking blockers re-derive exactly from the stored mappings; disk_pressure passes 3/3 and model_exhaustion stays blocked', () => {
  const w436 = readJson(W436_JSON);
  const { plan, report } = buildReportFromStoredMappings(w436, { now: W436_EVALUATED_AT });
  assert.equal(plan.digest, w436.plan.digest, 'w436 plan digest must recompute');
  assert.equal(w436.plan.scenarioCount, 9);
  assert.equal(w436.plan.criterionCount, 31);
  assert.equal(report.digest, w436.report.digest, 'w436 report digest must recompute exactly from the JSON');
  assert.equal(report.verdict, 'fail');
  assert.deepEqual(report.counts, w436.report.counts);
  assert.equal(report.blockers.length, 40);
  const blockersByCode = {};
  for (const blocker of report.blockers) blockersByCode[blocker.code] = (blockersByCode[blocker.code] ?? 0) + 1;
  assert.deepEqual(blockersByCode, {
    'faultLab/evidence-missing': 20,
    'faultLab/negative-control-missing': 20,
  });
  assert.ok(report.blockers.every((blocker) => blocker.severity === 'blocking'));
  assert.equal(report.retestPaths.length, 40);
  assert.equal(verifyFaultLabReport(report).valid, true);

  const statuses = Object.fromEntries(report.scenarios.map((scenario) => [scenario.scenarioId, {
    status: scenario.status,
    passed: scenario.counts.passed,
    missing: scenario.counts.missing,
    blocked: scenario.counts.blocked,
  }]));
  assert.deepEqual(statuses, {
    process_loss_during_write: { status: 'pass', passed: 4, missing: 0, blocked: 0 },
    network_interruption: { status: 'pass', passed: 4, missing: 0, blocked: 0 },
    disk_pressure: { status: 'pass', passed: 3, missing: 0, blocked: 0 },
    worker_timeout: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    model_exhaustion: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    duplicate_events: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    stalled_tool: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    partial_backup: { status: 'blocked', passed: 0, missing: 3, blocked: 0 },
    concurrent_pause_cancel_steer_send_now: { status: 'blocked', passed: 0, missing: 5, blocked: 0 },
  });
  const disk = report.scenarios.find((scenario) => scenario.scenarioId === 'disk_pressure');
  assert.equal(disk.counts.passed, 3);
  assert.equal(disk.criteria.length, 3);
  assert.equal(disk.status, 'pass');
  const diskRetry = criterionFor(report, 'disk_pressure', 'bounded_retry_backoff');
  assert.equal(diskRetry.status, 'passed');
  assert.equal(diskRetry.negativeControl?.status, 'detected');

  for (const mapping of w436.mappings) {
    const criterion = criterionFor(report, mapping.scenarioId, mapping.criterionId);
    assert.equal(criterion.status, 'passed');
    assert.equal(criterion.evidence?.outcome, 'pass');
    assert.equal(criterion.negativeControl?.status, 'detected');
    assert.equal(criterion.negativeControl?.deliberatelyBroken, true);
  }

  // Current digests match the literal constants in the w436 test and the
  // current w436/w471 docs.
  const w436Test = readText(W436_TEST);
  const w436Doc = readText(W436_DOC);
  assert.ok(w436Test.includes(w436.plan.digest));
  assert.ok(w436Test.includes(w436.report.digest));
  assert.ok(w436Doc.includes(w436.plan.digest));
  assert.ok(w436Doc.includes(w436.report.digest));
  assert.ok(readText(W471_DOC).includes(w436.plan.digest));
  assert.ok(readText(W471_DOC).includes(w436.report.digest));
  for (const fragment of ['3/9 scenarios pass', '11/31 criteria passed', '20 missing', '40 blocking blockers']) {
    assert.ok(w436Doc.includes(fragment), `w436 doc should state "${fragment}"`);
  }
  for (const fragment of ['1` scenario passed', '8/31` criteria passed', '23` missing', '46` blockers']) {
    assert.ok(readText(W434_DOC).includes(fragment), `w434 doc should state the current w417 count fragment "${fragment}"`);
  }
});

/* ------------------------------------------------------------------ */
/* 5. Chain provenance continuity across the three evidence files      */
/* ------------------------------------------------------------------ */

test('chain provenance blocks are continuous (w417 W426→W434→W471→W482→W488→W496→W520→W529→W533→W550→W601; w434 W471→W482→W488→W496→W520→W529→W533→W550→W601; w436 w442→W471→W482→W488→W496→W520→W529→W533→W550→W601), with unchanged counts reconciling to current fingerprints', () => {
  const w417 = readJson(W417_JSON);
  const w434 = readJson(W434_JSON);
  const w436 = readJson(W436_JSON);
  // W482 recorded its before snapshots with an extra historical `path` key;
  // compare only the fingerprint fields so byte/sha continuity is still exact.
  const bytesAndSha = ({ bytes, sha256 }) => ({ bytes, sha256 });

  const current417 = fingerprintMap(w417);
  const blocks417 = [
    ['W426', w417.fingerprintRefresh],
    ['W434', w417.fingerprintRefreshW434],
    ['W471', w417.fingerprintRefreshW471],
    ['W482', w417.fingerprintRefreshW482],
    ['W488', w417.fingerprintRefreshW488],
    ['W496', w417.fingerprintRefreshW496],
    ['W520', w417.fingerprintRefreshW520],
    ['W529', w417.fingerprintRefreshW529],
    ['W533', w417.fingerprintRefreshW533],
    ['W550', w417.fingerprintRefreshW550],
    ['W601', w417.fingerprintRefreshW601],
    ['W617', w417.fingerprintRefreshW617],
  ];
  const changedPaths417 = new Set(blocks417.flatMap(([, block]) => block.changedFingerprints.map((entry) => entry.path)));
  for (const path of changedPaths417) {
    let previousAfter = null;
    let name = null;
    for (const [blockName, block] of blocks417) {
      const change = block.changedFingerprints.find((entry) => entry.path === path);
      if (!change) continue;
      if (previousAfter !== null) {
        assert.deepEqual(bytesAndSha(change.before), previousAfter,
          `${path}: ${blockName}.before must equal the previous refresh after`);
      }
      assert.notEqual(change.before.sha256, change.after.sha256, `${path}: ${blockName} must change the sha256`);
      previousAfter = bytesAndSha(change.after);
      name = blockName;
    }
    assert.ok(previousAfter, `${path} must be in at least one block`);
    assert.deepEqual(previousAfter, current417[path],
      `${path}: the last ${name} after value must equal the current referenced fingerprint`);
  }
  for (const [blockName, block] of blocks417) {
    assert.equal(
      block.unchangedFingerprintCount,
      w417.referencedFileFingerprints.length - block.changedFingerprints.length,
      `w417 ${blockName}: unchangedFingerprintCount must reconcile`,
    );
    assert.equal(block.planDigestUnchanged, true);
    assert.equal(block.reportDigestUnchanged, true);
    if ('factsChanged' in block) assert.equal(block.factsChanged, false);
    if ('countsChanged' in block) assert.equal(block.countsChanged, false);
    if ('sourceEdits' in block) assert.equal(block.sourceEdits, 0);
  }
  for (const block of [
    w417.fingerprintRefreshW434,
    w417.fingerprintRefreshW471,
    w417.fingerprintRefreshW482,
    w417.fingerprintRefreshW488,
    w417.fingerprintRefreshW496,
    w417.fingerprintRefreshW520,
    w417.fingerprintRefreshW529,
    w417.fingerprintRefreshW533,
    w417.fingerprintRefreshW550,
    w417.fingerprintRefreshW601,
    w417.fingerprintRefreshW617,
  ]) {
    assert.equal(block.planDigest, w417.plan.digest);
    assert.equal(block.reportDigest, w417.report.digest);
  }
  assert.equal(w417.fingerprintRefreshW434.worker, 'w434-watchdog-validation');
  assert.equal(w417.fingerprintRefreshW471.worker, 'w471-fault-evidence-refresh');
  assert.equal(w417.fingerprintRefreshW482.worker, 'w482-fault-evidence-refresh');
  assert.equal(w417.fingerprintRefreshW488.worker, 'w488-r05-timestamp-fix');
  assert.equal(w417.fingerprintRefreshW496.worker, 'w496-r05-final-refresh');
  assert.equal(w417.fingerprintRefreshW520.worker, 'w520-r05-refresh');
  assert.equal(w417.fingerprintRefreshW529.worker, 'w529-r05-refresh');
  assert.equal(w417.fingerprintRefreshW533.worker, 'w533-r05-refresh');
  assert.equal(w417.fingerprintRefreshW550.worker, 'w550-appjs-pins');
  assert.equal(w417.fingerprintRefreshW601.worker, 'w601-runtime-pins-batch');
  assert.equal(w417.fingerprintRefreshW617.worker, 'w617-final-pins');

  // w434: W471 → W482 → W488 must chain to the current fingerprints and each
  // block's unchanged count must reconcile (12 - changed). Its
  // w417Refresh.appAfter must be the W471 before value for app.js (the
  // SW-428 app.js refresh line).
  const current434 = fingerprintMap(w434);
  const block434 = w434.fingerprintRefreshW471;
  const blocks434 = [
    ['W471', w434.fingerprintRefreshW471],
    ['W482', w434.fingerprintRefreshW482],
    ['W488', w434.fingerprintRefreshW488],
    ['W496', w434.fingerprintRefreshW496],
    ['W520', w434.fingerprintRefreshW520],
    ['W529', w434.fingerprintRefreshW529],
    ['W533', w434.fingerprintRefreshW533],
    ['W550', w434.fingerprintRefreshW550],
    ['W601', w434.fingerprintRefreshW601],
    ['W617', w434.fingerprintRefreshW617],
  ];
  const changedPaths434 = new Set(blocks434.flatMap(([, block]) => block.changedFingerprints.map((entry) => entry.path)));
  for (const path of changedPaths434) {
    let previousAfter = null;
    for (const [blockName, block] of blocks434) {
      const change = block.changedFingerprints.find((entry) => entry.path === path);
      if (!change) continue;
      if (previousAfter !== null) {
        assert.deepEqual(bytesAndSha(change.before), previousAfter,
          `w434 ${path}: ${blockName}.before must equal the previous refresh after`);
      }
      assert.notEqual(change.before.sha256, change.after.sha256, `w434 ${path}: ${blockName} must change the sha256`);
      previousAfter = bytesAndSha(change.after);
    }
    assert.ok(previousAfter, `w434 ${path} must be in at least one block`);
    assert.deepEqual(previousAfter, current434[path],
      `w434 ${path}: the last block's after value must equal the current referenced fingerprint`);
  }
  for (const [, block] of blocks434) {
    assert.equal(block.unchangedFingerprintCount, 12 - block.changedFingerprints.length,
      'w434: unchangedFingerprintCount must reconcile');
    assert.equal(block.planDigest, w417.plan.digest);
    assert.equal(block.reportDigest, w417.report.digest);
    assert.equal(block.factsChanged, false);
    assert.equal(block.countsChanged, false);
    assert.equal(block.planDigestUnchanged, true);
    assert.equal(block.reportDigestUnchanged, true);
    assert.equal(block.sourceEdits, 0);
  }
  const appChangeW434 = block434.changedFingerprints.find((entry) => entry.path === 'apps/local-runtime/src/app.js');
  assert.ok(appChangeW434, 'w434 W471 must carry the app.js change');
  assert.deepEqual(appChangeW434.before, w434.w417Refresh.appAfter);
  assert.deepEqual(w434.w417Refresh.appAfter, appChangeW434.before);
  assert.equal(w434.w417Refresh.planDigest, w417.plan.digest);
  assert.equal(w434.w417Refresh.reportDigest, w417.report.digest);
  assert.equal(w434.w417Refresh.factsChanged, false);
  assert.equal(w434.w417Refresh.countsChanged, false);
  assert.equal(w434.w417Refresh.w417Verdict, 'fail');

  // Cross-file continuity: the w417 test fingerprint after W434 is the before
  // value in both the w434 and w417 W471 blocks; app.js has one shared
  // before/after across w417 and w434.
  const w417TestW434After = w417.fingerprintRefreshW434.changedFingerprints
    .find((entry) => entry.path === W417_TEST).after;
  const w417TestW471Before = w417.fingerprintRefreshW471.changedFingerprints
    .find((entry) => entry.path === W417_TEST).before;
  const w434W417TestBefore = block434.changedFingerprints
    .find((entry) => entry.path === W417_TEST).before;
  assert.deepEqual(w417TestW434After, w417TestW471Before);
  assert.deepEqual(w417TestW434After, w434W417TestBefore);
  const app417 = w417.fingerprintRefreshW471.changedFingerprints
    .find((entry) => entry.path === 'apps/local-runtime/src/app.js');
  assert.deepEqual(app417.before, appChangeW434.before);
  assert.deepEqual(app417.after, appChangeW434.after);

  // w436: w442 refresh → W471 chain. w442's report digest after refresh must
  // equal the stored digest; countsAfter must equal the stored counts; the
  // w442 w417 JSON after value must be the W471 before value and the shared
  // 45698 → 48423 step must match the w434 W471 before value.
  const current436 = fingerprintMap(w436);
  const w442 = w436.w442Refresh;
  assert.equal(w442.reportDigestAfter, w436.report.digest);
  assert.notEqual(w442.reportDigestBefore, w442.reportDigestAfter);
  assert.equal(w442.planDigest, w436.plan.digest);
  assert.equal(w442.planDigestUnchanged, true);
  assert.equal(w442.strictVerdict, 'fail');
  assert.deepEqual(w442.countsAfter, {
    scenariosPassed: w436.report.counts.scenariosPassed,
    scenariosBlocked: w436.report.counts.scenariosBlocked,
    criteriaPassed: w436.report.counts.criteriaPassed,
    criteriaMissing: w436.report.counts.criteriaMissing,
    observations: w436.report.counts.observations,
    negativeControls: w436.report.counts.negativeControls,
    negativeControlsDetected: w436.report.counts.negativeControlsDetected,
    negativeControlsMissing: w436.report.counts.negativeControlsMissing,
    blockers: 40,
  });
  assert.equal(w442.countsBefore.scenariosPassed, 2);
  assert.equal(w442.countsBefore.criteriaPassed, 10);
  assert.equal(w442.countsBefore.blockers, 42);

  const block436 = w436.fingerprintRefreshW471;
  const blocks436 = [
    ['W471', w436.fingerprintRefreshW471],
    ['W482', w436.fingerprintRefreshW482],
    ['W488', w436.fingerprintRefreshW488],
    ['W496', w436.fingerprintRefreshW496],
    ['W520', w436.fingerprintRefreshW520],
    ['W529', w436.fingerprintRefreshW529],
    ['W533', w436.fingerprintRefreshW533],
    ['W550', w436.fingerprintRefreshW550],
    ['W601', w436.fingerprintRefreshW601],
    ['W617', w436.fingerprintRefreshW617],
  ];
  const changedPaths436 = new Set(blocks436.flatMap(([, block]) => block.changedFingerprints.map((entry) => entry.path)));
  for (const path of changedPaths436) {
    let previousAfter = null;
    for (const [blockName, block] of blocks436) {
      const change = block.changedFingerprints.find((entry) => entry.path === path);
      if (!change) continue;
      if (previousAfter !== null) {
        assert.deepEqual(bytesAndSha(change.before), previousAfter,
          `w436 ${path}: ${blockName}.before must equal the previous refresh after`);
      }
      assert.notEqual(change.before.sha256, change.after.sha256, `w436 ${path}: ${blockName} must change the sha256`);
      previousAfter = bytesAndSha(change.after);
    }
    assert.ok(previousAfter, `w436 ${path} must be in at least one block`);
    assert.deepEqual(previousAfter, current436[path],
      `w436 ${path}: the last block's after value must equal the current referenced fingerprint`);
  }
  for (const [, block] of blocks436) {
    assert.equal(block.unchangedFingerprintCount, 12 - block.changedFingerprints.length,
      'w436: unchangedFingerprintCount must reconcile');
    assert.equal(block.planDigest, w436.plan.digest);
    assert.equal(block.reportDigest, w436.report.digest);
    assert.equal(block.factsChanged, false);
    assert.equal(block.countsChanged, false);
    assert.equal(block.planDigestUnchanged, true);
    assert.equal(block.reportDigestUnchanged, true);
    assert.equal(block.sourceEdits, 0);
  }
  const w417JsonChangeW436 = block436.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  assert.ok(w417JsonChangeW436);
  assert.deepEqual(w417JsonChangeW436.before, w442.w417FingerprintRefresh.after);
  assert.deepEqual(w417JsonChangeW436.before, w434.fingerprintRefreshW471.changedFingerprints
    .find((entry) => entry.path === W417_JSON).before);
  assert.deepEqual(w417JsonChangeW436.after, w434.fingerprintRefreshW471.changedFingerprints
    .find((entry) => entry.path === W417_JSON).after);
  const w417JsonW482 = w436.fingerprintRefreshW482.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  const w417JsonW488 = w436.fingerprintRefreshW488.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  const w417JsonW496 = w436.fingerprintRefreshW496.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  const w417JsonW520 = w436.fingerprintRefreshW520.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  const w417JsonW529 = w436.fingerprintRefreshW529.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  const w417JsonW533 = w436.fingerprintRefreshW533.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  const w417JsonW550 = w436.fingerprintRefreshW550.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  const w417JsonW601 = w436.fingerprintRefreshW601.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  const w417JsonW617 = w436.fingerprintRefreshW617.changedFingerprints
    .find((entry) => entry.path === W417_JSON);
  assert.deepEqual(w417JsonChangeW436.after, bytesAndSha(w417JsonW482.before));
  assert.deepEqual(w417JsonW482.after, w417JsonW488.before);
  assert.deepEqual(w417JsonW488.after, w417JsonW496.before);
  assert.deepEqual(w417JsonW496.after, w417JsonW520.before);
  assert.deepEqual(w417JsonW520.after, w417JsonW529.before);
  assert.deepEqual(w417JsonW529.after, w417JsonW533.before);
  assert.deepEqual(w417JsonW533.after, w417JsonW550.before);
  assert.deepEqual(w417JsonW550.after, w417JsonW601.before);
  assert.deepEqual(w417JsonW601.after, w417JsonW617.before);
  assert.deepEqual(w417JsonW617.after, current436[W417_JSON]);

});

/* ------------------------------------------------------------------ */
/* 6. W471 before values are the previous committed bytes               */
/* ------------------------------------------------------------------ */

test('W471 before values equal the real previous committed file bytes/SHA-256, and after values chain to the current files through W482/W488/W496/W520/W529/W533/W550/W601', () => {
  const evidenceByPath = new Map([
    [W417_JSON, readJson(W417_JSON)],
    [W434_JSON, readJson(W434_JSON)],
    [W436_JSON, readJson(W436_JSON)],
  ]);
  for (const evidencePath of [W417_JSON, W434_JSON, W436_JSON]) {
    const evidence = evidenceByPath.get(evidencePath);
    // Locate the commit that introduced the W471 refresh block for THIS
    // evidence file (not simply the second-most-recent commit: later W482 and
    // W488 refreshes also touched the file). The last commit touching the
    // evidence file before that refresh holds the actual committed bytes the
    // W471 `before` snapshot claims.
    const w471Commits = execFileSync(
      'git', ['log', '--format=%H', '-S', '"fingerprintRefreshW471"', '--', evidencePath],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    ).trim().split('\n').filter(Boolean);
    const w471Commit = w471Commits[w471Commits.length - 1];
    assert.match(w471Commit, /^[0-9a-f]{40}$/, `${evidencePath}: W471 introducing commit must exist`);
    const beforeCommit = execFileSync(
      'git', ['log', '-1', '--format=%H', `${w471Commit}^`, '--', evidencePath],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    ).trim();
    assert.match(beforeCommit, /^[0-9a-f]{40}$/, `${evidencePath}: previous evidence commit must exist`);
    const laterBlocks = [
      evidence.fingerprintRefreshW482,
      evidence.fingerprintRefreshW488,
      evidence.fingerprintRefreshW496,
      evidence.fingerprintRefreshW520,
      evidence.fingerprintRefreshW529,
      evidence.fingerprintRefreshW533,
      evidence.fingerprintRefreshW550,
      evidence.fingerprintRefreshW601,
      evidence.fingerprintRefreshW617,
    ];
    for (const change of evidence.fingerprintRefreshW471.changedFingerprints) {
      const previousBytes = execFileSync(
        'git', ['show', `${beforeCommit}:${change.path}`],
        { cwd: REPO_ROOT, maxBuffer: 64 * 1024 * 1024 },
      );
      assert.equal(change.before.bytes, previousBytes.length,
        `${evidencePath}: W471 before bytes != previous committed bytes for ${change.path}`);
      assert.equal(change.before.sha256, sha256Hex(previousBytes),
        `${evidencePath}: W471 before sha256 != previous committed bytes for ${change.path}`);
      const nextChange = laterBlocks
        .map((block) => block.changedFingerprints.find((entry) => entry.path === change.path))
        .find(Boolean);
      const expectedAfter = nextChange
        ? { bytes: nextChange.before.bytes, sha256: nextChange.before.sha256 }
        : currentFingerprint(change.path);
      assert.deepEqual(change.after, expectedAfter,
        `${evidencePath}: W471 after must equal the next refresh before or current bytes for ${change.path}`);
      assert.notEqual(change.before.sha256, change.after.sha256,
        `${evidencePath}: W471 must change the sha256 for ${change.path}`);
    }
  }
});

/* ------------------------------------------------------------------ */
/* 7. No R05 pass / qualification claim, no overclaim                   */
/* ------------------------------------------------------------------ */

test('no R05 pass or qualification is claimed: true claim flags are absent, strict verdicts fail, and the docs keep the limitation language', () => {
  const w417 = readJson(W417_JSON);
  const w434 = readJson(W434_JSON);
  const w436 = readJson(W436_JSON);

  for (const [name, evidence] of [['w417', w417], ['w434', w434], ['w436', w436]]) {
    assert.deepEqual(
      collectTruePassClaimPaths(evidence),
      [],
      `${name}: a true r05Pass/qualificationClaimed-style flag must not exist`,
    );
  }
  assert.equal(w436.qualificationClaimed, false);
  assert.equal(w436.r05PassClaimed, false);
  assert.equal(w417.report.verdict, 'fail');
  assert.equal(w436.report.verdict, 'fail');
  assert.deepEqual(w417.strictVerdict.overall, 'fail');
  assert.equal(w417.strictVerdict.r05Status, 'blocked');
  assert.equal(w417.strictVerdict.selfCertified, false);
  assert.equal(w436.strictVerdict, 'fail');
  assert.ok(w417.evidenceLabel.includes('not an R05 pass'));
  assert.ok(w417.evidenceLabel.includes('not a live qualification'));
  assert.ok(w434.limits.some((line) => /not an R05 pass/i.test(line)));
  assert.ok(w434.limits.some((line) => /not a live qualification/i.test(line)));

  const docs = [
    ['w417 doc', readText(W417_DOC)],
    ['w434 doc', readText(W434_DOC)],
    ['w436 doc', readText(W436_DOC)],
    ['w471 doc', readText(W471_DOC)],
  ];
  for (const [name, doc] of docs) {
    assert.match(doc, /(not an R05 pass|R05 remains BLOCKED|not live qualification|not a live qualification)/i,
      `${name} must retain the not-an-R05-pass / blocked limitation`);
    assert.equal(/\bR05\s+(PASS|PASSED)\b/.test(doc), false, `${name}: no uppercase R05 PASS claim`);
  }
  // The w434 "PASS with low observations" is scoped to SW-425 behavior
  // validation; the same file's limits say it is not an R05 pass.
  assert.match(w434.evidenceLabel, /PASS WITH LOW OBSERVATIONS/);
  assert.ok(w434.limits.join(' ').includes('not an R05 pass'));
});

/* ------------------------------------------------------------------ */
/* 8. Negative controls: tampering must be detected                     */
/* ------------------------------------------------------------------ */

test('negative controls: altering a report digest, a recorded fingerprint, or a mapped fact is detected', () => {
  const w417 = readJson(W417_JSON);
  const w436 = readJson(W436_JSON);

  // Every stored mapping must be a real pass/fail pair for its invariant.
  for (const [name, evidence] of [['w417', w417], ['w436', w436]]) {
    for (const mapping of evidence.mappings) {
      const template = faultLabCriterionTemplate(mapping.scenarioId, mapping.criterionId);
      assert.equal(template.critical, true, `${name}: criterion must be catalog-critical`);
      assert.deepEqual(
        Object.keys(mapping.observation.facts).sort(),
        [...template.facts].sort(),
        `${name}: observation fact keys must match the catalog template`,
      );
      assert.deepEqual(
        Object.keys(mapping.negativeControl.facts).sort(),
        [...template.facts].sort(),
        `${name}: negative-control fact keys must match the catalog template`,
      );
      assert.equal(evaluateInvariant(mapping.invariant, mapping.observation.facts).ok, true,
        `${name}: positive facts must satisfy the invariant`);
      assert.equal(evaluateInvariant(mapping.invariant, mapping.negativeControl.facts).ok, false,
        `${name}: deliberately broken facts must fail the invariant`);
      assert.equal(mapping.negativeControl.deliberatelyBroken, true);
      assert.equal(mapping.observation.outcome, 'pass');
      assert.equal(mapping.negativeControl.outcome, 'fail');
    }
  }

  const { report } = buildReportFromStoredMappings(w436, { now: W436_EVALUATED_AT });
  assert.equal(verifyFaultLabReport(report).valid, true);

  const badDigest = structuredClone(report);
  badDigest.digest = `${badDigest.digest.slice(0, -1)}${badDigest.digest.endsWith('0') ? '1' : '0'}`;
  assert.notEqual(badDigest.digest, report.digest);
  const digestVerdict = verifyFaultLabReport(badDigest);
  assert.equal(digestVerdict.valid, false, 'an altered report digest must be rejected');
  assert.match(String(digestVerdict.reason), /digest/i);

  const badCount = structuredClone(report);
  badCount.counts.criteriaPassed += 1;
  assert.equal(verifyFaultLabReport(badCount).valid, false, 'an altered count must be rejected');

  assert.deepEqual(fingerprintMismatches(w436), []);
  const badSha = structuredClone(w436);
  badSha.referencedFileFingerprints[0].sha256 = badSha.referencedFileFingerprints[0].sha256
    .replace(/^./, (char) => (char === '0' ? '1' : '0'));
  assert.equal(fingerprintMismatches(badSha).length, 1, 'an altered sha256 must be detected');
  const badBytes = structuredClone(w436);
  badBytes.referencedFileFingerprints[0].bytes += 1;
  assert.equal(fingerprintMismatches(badBytes).length, 1, 'altered bytes must be detected');
  const badPath = structuredClone(w436);
  badPath.referencedFileFingerprints[0].path = 'does/not/exist.txt';
  assert.equal(fingerprintMismatches(badPath).length, 1, 'a missing referenced file must be detected');

  const badFact = structuredClone(w436.mappings[0]);
  for (const key of Object.keys(badFact.observation.facts)) badFact.observation.facts[key] = null;
  assert.equal(evaluateInvariant(badFact.invariant, badFact.observation.facts).ok, false,
    'altered mapped facts must fail the invariant');
});

/* ------------------------------------------------------------------ */
/* 9. W480-F2: w417 doc top supersession note; history retained          */
/* ------------------------------------------------------------------ */

test('W480-F2 fixed: the w417 handoff doc top carries the SW-425 supersession note with current counts/digest while the original pre-SW-425 snapshot is retained as history', () => {
  const w417 = readJson(W417_JSON);
  const w417Doc = readText(W417_DOC);
  const w471Doc = readText(W471_DOC);
  const topEnd = w417Doc.indexOf('## 1.');
  const top = w417Doc.slice(0, topEnd);
  const history = w417Doc.slice(topEnd);
  assert.ok(topEnd > 0, 'w417 doc must have its §1 heading');

  // The top note (before §1) now states the current amended counts/digest and
  // marks the original snapshot below as superseded history.
  assert.match(top, /SW-425 amendment supersedes the counts below/i);
  assert.match(top, /W480-F2 fixed by SW-488\/R05/i);
  for (const fragment of [
    '1/9 scenarios passed',
    '8/31 criteria passed',
    '23 missing',
    '46 blocking blockers',
    '23 `faultLab/evidence-missing`',
    '23 `faultLab/negative-control-missing`',
  ]) {
    assert.ok(top.includes(fragment), `w417 doc top must state the current count fragment "${fragment}"`);
  }
  assert.ok(top.includes(w417.report.digest), 'w417 doc top must carry the current report digest');
  assert.ok(top.includes(w417.plan.digest), 'w417 doc top must carry the current plan digest');
  assert.ok(top.includes('W480-F1 fixed'), 'w417 doc top must record the W480-F1 timestamp fix');
  assert.ok(top.includes('2026-12-23T10:00:09.000Z'), 'w417 doc top must record the fixed observation clock');

  // The original pre-SW-425 snapshot is deliberately retained (history is not
  // rewritten): old counts row, old blockers row and old digest stay present.
  assert.equal(history.includes('**9 / 22 / 0**'), true, 'w417 doc history still shows the pre-SW-425 9/22/0 criteria row');
  assert.equal(history.includes('**44** — 22 evidence-missing + 22 negative-control-missing'), true,
    'w417 doc history still shows the pre-SW-425 44 blockers row');
  assert.equal(history.includes('1b4047b25e046246bf1be3b2e6670e62686d619a4b8f3de0470eca00d1dec231'), true,
    'w417 doc history still shows the superseded report digest');

  assert.ok(Array.isArray(w417.amendments) && w417.amendments.length >= 1);
  const amendment = w417.amendments.find((entry) => entry.task === 'SW-425/P1-04/R05');
  assert.ok(amendment, 'w425 amendment must be recorded in the JSON');
  assert.match(amendment.summary, /1 scenario passed/);
  assert.match(amendment.summary, /8\/31 criteria passed/);
  assert.match(amendment.summary, /23 missing/);
  assert.match(amendment.summary, /46 blockers/);
  assert.match(amendment.summary, /still fail/i);
  assert.match(amendment.summary, /no R05 pass/i);
  const timestampAmendment = w417.amendments.find((entry) => entry.task === 'SW-488/R05');
  assert.ok(timestampAmendment, 'SW-488 timestamp amendment must be recorded in the JSON');
  assert.deepEqual(timestampAmendment.findings, ['W480-F1', 'W480-F2']);
  assert.match(timestampAmendment.summary, /2026-12-23T10:00:09\.000Z/);
  assert.match(timestampAmendment.summary, /report digest/i);
  assert.match(w471Doc, /Historical prose\/docs out of scope still quote earlier hashes/);
  assert.ok(w471Doc.includes(W417_DOC), 'w471 doc must name the stale w417 doc among the historical snapshots');

  // The W480 findings in the w480 evidence JSON are closed and tied to SW-488.
  const w480 = readJson(W480_JSON);
  for (const id of ['W480-F1', 'W480-F2']) {
    const finding = w480.findings.find((entry) => entry.id === id);
    assert.ok(finding, `w480 finding ${id} must exist`);
    assert.equal(finding.status, 'fixed', `w480 finding ${id} must be fixed`);
    assert.equal(finding.fixedBy, 'SW-488/R05');
    assert.ok(typeof finding.resolution === 'string' && finding.resolution.length > 0);
  }
});

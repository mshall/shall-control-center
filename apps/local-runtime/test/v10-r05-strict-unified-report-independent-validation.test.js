// V10 R05 / SW-573 — independent validation of the SW-570 strict unified
// nine-scenario / 31-criterion faultLab plan+report.
//
// Validation only: this file reads the committed w570 evidence and the four
// source R05 evidence files, and re-derives the sealed plan / strict report
// from the pure faultLab module with its own assertions. No source is edited
// and no historical evidence file is rewritten.
//
// CRITICAL KEYCHAIN STOP: never run the full npm test suite for this task.
// This file imports only Node builtins and packages/shall-product/src/faultLab.js
// (a pure module; no app.js, Keychain, SecureStore or credentials imports).
//
// Anchors this validation test's own evidence references:
/* W573_ANCHOR independent strict unified report validation */
//
// SW-601/R05 amendment (base 3aa3f402): W573-F1 pins refreshed (w417/w436/
// w434/w570 evidence + test/doc through fingerprintRefreshW601); W573-F2
// stale 'Steer UI not shipped' wording superseded by SW-583, without changing
// the sealed w570 plan/report digests or any w570 evidence bytes beyond pin
// refresh. See docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md.
//
// SW-617/R05 amendment (base 0c113267): SW-614's Help v1.4.3 sync changed
// app.js (1001927->1003465 bytes, 16276->16374 lines), cascading through the
// w417/w434/w436 evidence JSONs/tests and the w560 evidence JSON after the
// W601 pins. W573 historical file SHA-256 pins refreshed (same sealed w570
// plan/report digests and counts). See
// docs/implementation/workstreams/v7-final-current-validation-pins-0c113267.md.
//
// SW-627 re-pinned the current W617 fingerprints in place after w620 changed
// app.js to 1003917 bytes at the same 16374 lines; the w570 plan/report
// digests, counts and historical fail verdicts are unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

import {
  createFaultLabRunner,
  digestFaultLabPlan,
  digestFaultLabReport,
  evaluateInvariant,
  faultLabCriterionTemplate,
  getFaultLabCatalog,
  predeclareFaultLabPlan,
  validateFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));

const W570_EVIDENCE_FILE = 'reports/evidence/v10-r05-strict-nine-scenario-validation-2026-12-23.json';
const W570_TEST_FILE = 'apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js';
const W570_DOC_FILE = 'docs/implementation/workstreams/v10-r05-strict-nine-scenario-report.md';

const W417_EVIDENCE_FILE = 'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json';
const W436_EVIDENCE_FILE = 'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json';
const W560_EVIDENCE_FILE = 'reports/evidence/v10-r05-watchdog-stall-exhaustion-evidence-2026-12-23.json';
const W561_EVIDENCE_FILE = 'reports/evidence/v10-r05-partial-backup-stop-evidence-2026-12-23.json';
const W434_EVIDENCE_FILE = 'reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json';

const W417_TEST_FILE = 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js';
const W436_TEST_FILE = 'apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js';
const W560_TEST_FILE = 'apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js';
const W561_TEST_FILE = 'apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js';

const SOURCE_EVIDENCE = Object.freeze({
  w417: W417_EVIDENCE_FILE,
  w436: W436_EVIDENCE_FILE,
  w560: W560_EVIDENCE_FILE,
  w561: W561_EVIDENCE_FILE,
});

const SOURCE_TESTS = Object.freeze({
  w417: W417_TEST_FILE,
  w436: W436_TEST_FILE,
  w560: W560_TEST_FILE,
  w561: W561_TEST_FILE,
});

const EXPECTED_PLAN_ID = 'v10-r05-strict-nine-scenario-unified-mapping';
const EXPECTED_PLAN_AT = Date.parse('2026-12-23T09:00:00.000Z');
const EXPECTED_EVALUATED_AT = Date.parse('2026-12-23T11:16:00.000Z');
const EXPECTED_PLAN_DIGEST = 'sha256:488b5374281227de6ca79b07d7ed779b2db8b9002900dec83e53c3ecd4fadfaa';
const EXPECTED_REPORT_DIGEST = 'sha256:f765243ed9d19745439edb8910ea76db0defc83520d74ef578f151d6c0d40a86';

const EXPECTED_REPORT_COUNTS = Object.freeze({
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

// Pinned historical snapshot written by SW-570; SW-601/R05 refreshed the
// w417/w436 file SHA-256 pins after the W601 evidence pin refresh (their plan
// and report digests, counts and fail verdicts are unchanged). The w560/w561
// file bytes are unchanged from the W570 snapshot.
const HISTORICAL_PINS = Object.freeze([
  {
    file: W417_EVIDENCE_FILE,
    task: 'SW-417/R05',
    evaluatedAt: '2026-12-23T10:10:00.000Z',
    planDigest: 'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac',
    reportDigest: 'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c',
    fileSha256: '2b8b778dfb50fa8ec8c0c917c4c233e673e206ab2710be8aff2dc7f9fd40361a',
    counts: {
      scenariosPassed: 1, criteriaPassed: 8, criteriaMissing: 23,
      negativeControlsDetected: 8, negativeControlsMissing: 23,
    },
  },
  {
    file: W436_EVIDENCE_FILE,
    task: 'SW-436/R05',
    evaluatedAt: '2026-12-23T10:10:00.000Z',
    planDigest: 'sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011',
    reportDigest: 'sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455',
    fileSha256: '62359f83924aeb2af6099348d966ea0d79447709c78305a517049b1b924cb750',
    counts: {
      scenariosPassed: 3, criteriaPassed: 11, criteriaMissing: 20,
      negativeControlsDetected: 11, negativeControlsMissing: 20,
    },
  },
  {
    file: W560_EVIDENCE_FILE,
    task: 'SW-560/R05/P0',
    evaluatedAt: '2026-12-23T10:50:00.000Z',
    planDigest: 'sha256:dfb103c4be8c6f433c718dbc2966c109bb1af3e3066e40a1437499debeadbd96',
    reportDigest: 'sha256:9bee87f256914a65baf3a3a6168dc28b4da80538f082b7fc3049c0d02c9e00c0',
    fileSha256: 'a38b94e090e68fdfd6555a904bdc52dd5ed371f30f650278f5b3e8e0ca1429d4',
    counts: {
      scenariosPassed: 7, criteriaPassed: 23, criteriaMissing: 8,
      negativeControlsDetected: 23, negativeControlsMissing: 8,
    },
  },
  {
    file: W561_EVIDENCE_FILE,
    task: 'SW-561/R05/P0',
    evaluatedAt: '2026-12-23T11:10:00.000Z',
    planDigest: 'sha256:8ae18b66afdc44f19bcf49b10a34eb62d83d24022d08e90037c1f7965beaabb0',
    reportDigest: 'sha256:5ff2a4a8a7ac3a110f4aaa3ba866be9e291fcaf4499eb88399f04b63448f1d20',
    fileSha256: '4c9e5501594c17c559be14513219d9a476c1d4656e2ec4decad2aadde092d012',
    counts: {
      scenariosPassed: 2, criteriaPassed: 8, criteriaMissing: 23,
      negativeControlsDetected: 8, negativeControlsMissing: 23,
    },
  },
]);

const EXPECTED_SUPERSEDED = Object.freeze([
  'model_exhaustion/idempotency',
  'model_exhaustion/no_silent_loss',
  'stalled_tool/bounded_retry_backoff',
  'stalled_tool/no_duplicate_side_effect',
  'worker_timeout/no_duplicate_side_effect',
]);

/* ------------------------------------------------------------------ */
/* Helpers — independent of w570's test helpers                        */
/* ------------------------------------------------------------------ */

function readJson(relPath) {
  return JSON.parse(readFileSync(join(REPO_ROOT, relPath), 'utf8'));
}

function fileSha256(relPath) {
  return createHash('sha256').update(readFileSync(join(REPO_ROOT, relPath))).digest('hex');
}

function fingerprint(relPath) {
  const bytes = readFileSync(join(REPO_ROOT, relPath));
  return { path: relPath, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

function pairKey(entry) {
  return `${entry.scenarioId}/${entry.criterionId}`;
}

function catalogPairs() {
  return getFaultLabCatalog().scenarios.flatMap((scenario) =>
    scenario.criteria.map((criterion) => `${scenario.scenarioId}/${criterion.criterionId}`));
}

// Own canonical JSON + SHA-256, so the digest assertions do not depend solely on
// the same helper that produced the digest. Objects: keys sorted; arrays in order.
function canonicalForAudit(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalForAudit).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value).sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalForAudit(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function independentDigest(value) {
  const copy = { ...value };
  delete copy.digest;
  return `sha256:${createHash('sha256').update(canonicalForAudit(copy)).digest('hex')}`;
}

/**
 * Return every balanced-brace block in a JS source text, ignoring strings and
 * comments. This lets fixtureId occurrences be tied to their enclosing spec
 * object instead of only "the string appears somewhere in the file".
 */
function balancedBraceBlocks(text) {
  const stack = [];
  const blocks = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '/' && text[i + 1] === '/') {
      i = text.indexOf('\n', i);
      if (i < 0) break;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      const quote = c;
      i += 1;
      while (i < text.length) {
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (c === '{') stack.push(i);
    else if (c === '}' && stack.length > 0) blocks.push([stack.pop(), i]);
    i += 1;
  }
  return blocks;
}

const sourceBlockCache = new Map();
function sourceWithBlocks(relPath) {
  if (!sourceBlockCache.has(relPath)) {
    const text = readFileSync(join(REPO_ROOT, relPath), 'utf8');
    sourceBlockCache.set(relPath, { text, blocks: balancedBraceBlocks(text) });
  }
  return sourceBlockCache.get(relPath);
}

/** FixtureId must resolve to a quoted literal inside a spec block for this pair. */
function fixtureResolvesToSpec(relPath, fixtureId, scenarioId, criterionId) {
  const { text, blocks } = sourceWithBlocks(relPath);
  const quoted = [`'${fixtureId}'`, `"${fixtureId}"`, `\`${fixtureId}\``];
  if (!quoted.some((literal) => text.includes(literal))) return false;
  let from = 0;
  for (;;) {
    const index = text.indexOf(fixtureId, from);
    if (index < 0) return false;
    from = index + fixtureId.length;
    const enclosing = blocks
      .filter(([start, end]) => start < index && index < end)
      .sort((a, b) => a[0] - b[0]);
    if (enclosing.length === 0) continue;
    const body = text.slice(enclosing[0][0] + 1, enclosing[0][1]);
    if (body.includes(`scenarioId: '${scenarioId}'`)
      && body.includes(`criterionId: '${criterionId}'`)) return true;
  }
}

/**
 * Resolve repo:<test>#<anchor> to a file and anchor. Literal anchors must exist
 * verbatim. The one allowed template shape is w561's executed anchor comment
 * template (`W561_ANCHOR ${spec.scenarioId} positive|negative`); both the exact
 * template source line and the actual scenario in the ref must be validated.
 */
function assertAnchorResolves(reference, scenarioId, kind) {
  assert.equal(typeof reference, 'string');
  assert.equal(reference.startsWith('repo:'), true, `expected repo: reference: ${reference}`);
  const raw = reference.slice('repo:'.length);
  const hash = raw.indexOf('#');
  assert.ok(hash > 0, `reference must carry an anchor: ${reference}`);
  const pathPart = raw.slice(0, hash);
  const anchor = raw.slice(hash + 1);
  assert.equal(isAbsolute(pathPart), false, `reference path must be repo-relative: ${reference}`);
  assert.ok(Object.values(SOURCE_TESTS).includes(pathPart),
    `reference must point at one of the four executed R05 source tests: ${reference}`);
  const fullPath = join(REPO_ROOT, pathPart);
  assert.ok(existsSync(fullPath), `reference file missing: ${reference}`);
  assert.equal(relative(REPO_ROOT, fullPath).startsWith('..'), false, `reference escapes repo: ${reference}`);
  assert.ok(statSync(fullPath).size > 0, `reference file is empty: ${reference}`);
  assert.ok(anchor.length > 0, `reference anchor empty: ${reference}`);
  assert.equal(anchor.includes(scenarioId), true, `anchor must name its scenario: ${reference}`);
  assert.equal(anchor.endsWith(` ${kind}`), true, `anchor kind must be ${kind}: ${reference}`);
  const text = readFileSync(fullPath, 'utf8');
  assert.equal(text.includes('test('), true, `reference source test has no node:test calls: ${reference}`);
  if (text.includes(anchor)) return;

  const template = /^W561_ANCHOR (partial_backup|concurrent_pause_cancel_steer_send_now) (positive|negative)$/.exec(anchor);
  assert.ok(template, `anchor not found in source: ${reference}`);
  assert.equal(template[1], scenarioId, `w561 template anchor scenario mismatch: ${reference}`);
  assert.equal(template[2], kind, `w561 template anchor kind mismatch: ${reference}`);
  assert.ok(text.includes(`#W561_ANCHOR \${spec.scenarioId} ${kind}`),
    `w561 anchor template line not found: ${reference}`);
  assert.ok(text.includes(`scenarioId: '${scenarioId}'`),
    `w561 template scenario not present in its fixture specs: ${reference}`);
}

function evidenceByPair(evidence) {
  return new Map(evidence.mappings.map((mapping) => [pairKey(mapping), mapping]));
}

/** Build a fresh report from the committed sealed plan and committed mappings. */
function rebuildReport(plan, mappings, evaluatedAt) {
  const runner = createFaultLabRunner({ plan, clock: () => evaluatedAt });
  for (const mapping of mappings) {
    runner.recordObservation({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      ...mapping.observation,
    });
    runner.recordNegativeControl({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      ...mapping.negativeControl,
    });
  }
  return runner.evaluate();
}

// Non-vacuous positive facts: every invariant must be exercised with at least
// one real quantity/value, not satisfied by all-zero or absent defaults.
const NON_VACUOUS = Object.freeze({
  safe_checkpoint: (f) =>
    f.checkpointWritten === true && f.checkpointVerified === true && f.resumable === true,
  no_silent_loss: (f) =>
    f.acknowledged > 0 && f.recovered + f.reportedLost > 0
      && f.recovered + f.reportedLost === f.acknowledged && f.silentLost === 0,
  idempotency: (f) =>
    f.replays > 0 && f.identicalResponses === f.replays && f.additionalEffects === 0,
  no_duplicate_side_effect: (f) =>
    f.expectedEffects > 0 && f.appliedEffects === f.expectedEffects && f.duplicateEffects === 0,
  bounded_retry_backoff: (f) =>
    f.retries > 0 && f.maxRetries > 0 && f.retries === f.maxRetries
      && f.exhausted === true && f.escalated === true
      && Array.isArray(f.delaysMs) && f.delaysMs.length === f.retries
      && f.delaysMs.every((delay) => delay > 0 && delay <= f.maxDelayMs),
  conflict_reporting: (f) =>
    f.conflicts > 0 && f.reportedConflicts === f.conflicts && f.silentOverwrites === 0,
  dedupe: (f) =>
    f.receivedEvents > 0 && f.uniqueEvents > 0 && f.dedupedEvents > 0
      && f.duplicateEffects === 0,
  emergency_stop_blocks_new_work: (f) =>
    f.attemptsAfterStop > 0 && f.admittedAfterStop === 0,
  in_flight_unrecoverable_reported: (f) =>
    f.inFlightUnrecoverable > 0
      && f.reportedUnrecoverable === f.inFlightUnrecoverable
      && f.falselyReportedStopped === false,
});

/* ------------------------------------------------------------------ */
/* Tests                                                              */
/* ------------------------------------------------------------------ */

test('W573 w570 plan digest and sealed catalog recompute: exact 9 scenarios / 31 unique critical criteria, no extras', () => {
  const ev = readJson(W570_EVIDENCE_FILE);
  const catalog = getFaultLabCatalog();
  assert.equal(catalog.scenarios.length, 9);
  assert.equal(catalog.scenarios.flatMap((s) => s.criteria).length, 31);
  assert.equal(ev.plan.schema, 'shall.faultLab.plan.v1');
  assert.equal(ev.plan.version, 1);
  assert.equal(ev.plan.planId, EXPECTED_PLAN_ID);
  assert.equal(ev.plan.predeclaredAt, EXPECTED_PLAN_AT);
  validateFaultLabPlan(ev.plan);
  assert.equal(digestFaultLabPlan(ev.plan), EXPECTED_PLAN_DIGEST);
  assert.equal(independentDigest(ev.plan), EXPECTED_PLAN_DIGEST,
    'independent canonical SHA-256 must equal the sealed plan digest');
  assert.equal(ev.plan.digest, EXPECTED_PLAN_DIGEST);

  const fresh = predeclareFaultLabPlan({ planId: ev.plan.planId }, { now: ev.plan.predeclaredAt });
  assert.deepEqual(ev.plan, JSON.parse(JSON.stringify(fresh)),
    'the sealed plan must equal a fresh predeclaration from the pure catalog at the recorded clock');

  const planPairs = ev.plan.scenarios.flatMap((scenario) =>
    scenario.criteria.map((criterion) => `${scenario.scenarioId}/${criterion.criterionId}`));
  assert.equal(planPairs.length, 31);
  assert.equal(new Set(planPairs).size, 31);
  assert.deepEqual([...planPairs].sort(), [...catalogPairs()].sort(),
    'plan pairs must exactly equal the 31 catalog pairs');
  assert.equal(ev.plan.scenarios.flatMap((s) => s.criteria).every((c) => c.critical === true), true,
    'every one of the 31 criteria must be critical');
  assert.deepEqual(ev.plan.scenarios.map((s) => s.scenarioId),
    catalog.scenarios.map((s) => s.scenarioId));
});

test('W573 w570 report digest recomputes and the strict verdict is pass with 9/9 scenarios, 31/31 criteria, 0 failed/missing/blocked', () => {
  const ev = readJson(W570_EVIDENCE_FILE);
  const report = ev.report;
  assert.equal(report.schema, 'shall.faultLab.report.v1');
  assert.equal(report.version, 1);
  assert.equal(report.planId, EXPECTED_PLAN_ID);
  assert.equal(report.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(report.planDigest, ev.plan.digest);
  assert.equal(report.predeclaredAt, EXPECTED_PLAN_AT);
  assert.equal(report.evaluatedAt, EXPECTED_EVALUATED_AT);
  assert.equal(report.digest, EXPECTED_REPORT_DIGEST);
  assert.equal(digestFaultLabReport(report), EXPECTED_REPORT_DIGEST);
  assert.equal(independentDigest(report), EXPECTED_REPORT_DIGEST,
    'independent canonical SHA-256 must equal the sealed report digest');
  assert.deepEqual(verifyFaultLabReport(report), {
    valid: true, digest: EXPECTED_REPORT_DIGEST, expectedDigest: EXPECTED_REPORT_DIGEST, reason: null,
  });
  assert.equal(report.verdict, 'pass');
  assert.deepEqual(report.counts, EXPECTED_REPORT_COUNTS);
  assert.equal(report.blockers.length, 0);
  assert.equal(report.retestPaths.length, 0);
  assert.equal(report.scenarios.length, 9);

  let passed = 0;
  let failed = 0;
  let missing = 0;
  let blocked = 0;
  for (const [index, scenario] of report.scenarios.entries()) {
    const planScenario = ev.plan.scenarios[index];
    assert.equal(scenario.scenarioId, planScenario.scenarioId);
    assert.equal(scenario.status, 'pass', `${scenario.scenarioId} status`);
    assert.equal(scenario.criteria.length, planScenario.criteria.length);
    assert.deepEqual(scenario.counts, {
      criteria: scenario.criteria.length,
      passed: scenario.criteria.length,
      failed: 0,
      missing: 0,
      blocked: 0,
    });
    for (const [criterionIndex, criterion] of scenario.criteria.entries()) {
      const planCriterion = planScenario.criteria[criterionIndex];
      assert.equal(criterion.criterionId, planCriterion.criterionId);
      assert.equal(criterion.invariant, planCriterion.invariant);
      assert.equal(criterion.critical, true);
      assert.equal(criterion.title, planCriterion.title);
      assert.equal(criterion.expectation, planCriterion.expectation);
      assert.equal(criterion.evidence.present, true);
      assert.equal(criterion.evidence.outcome, 'pass');
      assert.equal(criterion.evidence.evaluatedOutcome, 'pass');
      assert.deepEqual(criterion.evidence.failures, []);
      assert.equal(criterion.negativeControl.present, true);
      assert.equal(criterion.negativeControl.required, true);
      assert.equal(criterion.negativeControl.status, 'detected');
      assert.equal(criterion.negativeControl.outcome, 'fail');
      assert.equal(criterion.negativeControl.evaluatedOutcome, 'fail');
      assert.equal(criterion.negativeControl.deliberatelyBroken, true);
      assert.ok(criterion.negativeControl.failures.length > 0);
      if (criterion.status === 'passed') passed += 1;
      else if (criterion.status === 'failed') failed += 1;
      else if (criterion.status === 'missing') missing += 1;
      else if (criterion.status === 'blocked') blocked += 1;
    }
  }
  assert.deepEqual({ passed, failed, missing, blocked }, { passed: 31, failed: 0, missing: 0, blocked: 0 },
    'all 31 criteria must be passed, with no failed/missing/blocked criteria');
});

test('W573 the committed report is exactly rebuilt from evidence.plan + all 31 evidence mappings at the recorded clock', () => {
  const ev = readJson(W570_EVIDENCE_FILE);
  assert.equal(ev.mappings.length, 31);
  assert.equal(ev.mappingSummary.observations, 31);
  assert.equal(ev.mappingSummary.negativeControls, 31);
  assert.equal(ev.mappingSummary.detectedNegativeControls, 31);
  assert.equal(ev.mappingSummary.missingNegativeControls, 0);
  assert.equal(ev.mappingSummary.missedNegativeControls, 0);
  for (const scenario of ev.report.scenarios) {
    assert.equal(ev.mappingSummary.scenarioStatuses[scenario.scenarioId], scenario.status);
  }

  const rebuilt = rebuildReport(ev.plan, ev.mappings, ev.report.evaluatedAt);
  assert.deepEqual(JSON.parse(JSON.stringify(rebuilt)), ev.report,
    'the committed report must equal a fresh evaluation of the committed plan and mappings');
  assert.equal(rebuilt.verdict, 'pass');
  assert.equal(rebuilt.digest, EXPECTED_REPORT_DIGEST);

  // A fresh catalog plan (same planId/clock) must reproduce the same report too.
  const freshPlan = predeclareFaultLabPlan({ planId: ev.plan.planId }, { now: ev.plan.predeclaredAt });
  const freshReport = rebuildReport(freshPlan, ev.mappings, ev.report.evaluatedAt);
  assert.deepEqual(JSON.parse(JSON.stringify(freshReport)), ev.report);
});

test('W573 composition keeps 31 unique catalog pairs exactly equal to the authoritative source mappings; only the 5 w417/w560 overlaps are superseded', () => {
  const ev = readJson(W570_EVIDENCE_FILE);
  const source = Object.fromEntries(
    Object.entries(SOURCE_EVIDENCE).map(([key, path]) => [key, readJson(path)]));
  const byPair = evidenceByPair(ev);
  const unifiedPairs = ev.mappings.map(pairKey);
  assert.equal(unifiedPairs.length, 31);
  assert.equal(new Set(unifiedPairs).size, 31, 'no duplicate (scenario, criterion) pair');
  assert.deepEqual([...unifiedPairs].sort(), [...catalogPairs()].sort(),
    'unified mappings must cover the exact 31 catalog pairs');
  assert.equal(byPair.size, 31);

  // Authoritative selection: all w436, w561 and w560 mappings, plus w417's
  // mappings for pairs not re-run by w560. No other overlap exists.
  const expectedByPair = new Map();
  for (const key of ['w436', 'w561', 'w560']) {
    for (const mapping of source[key].mappings) {
      assert.equal(expectedByPair.has(pairKey(mapping)), false, `unexpected ${key} pair overlap`);
      expectedByPair.set(pairKey(mapping), { source: key, mapping });
    }
  }
  for (const mapping of source.w417.mappings) {
    if (expectedByPair.has(pairKey(mapping))) continue;
    expectedByPair.set(pairKey(mapping), { source: 'w417', mapping });
  }
  assert.equal(expectedByPair.size, 31);
  assert.deepEqual([...expectedByPair.keys()].sort(), [...catalogPairs()].sort());

  for (const [key, expected] of expectedByPair) {
    assert.deepEqual(byPair.get(key), expected.mapping,
      `${key} must be exactly the authoritative ${expected.source} mapping (facts, refs, fixtures, timestamps, notes)`);
  }
  const w417OnlySelected = [...expectedByPair.entries()]
    .filter(([, value]) => value.source === 'w417').map(([key]) => key).sort();
  assert.deepEqual(w417OnlySelected,
    ['duplicate_events/dedupe', 'duplicate_events/idempotency', 'duplicate_events/no_duplicate_side_effect']);

  // Source overlap accounting: 36 source mappings, 5 duplicates, 31 unique pairs.
  const allSourceMappings = Object.values(source).flatMap((evidence) => evidence.mappings);
  assert.equal(allSourceMappings.length, 36);
  assert.equal(new Set(allSourceMappings.map(pairKey)).size, 31);
  const w417Pairs = new Set(source.w417.mappings.map(pairKey));
  const w560Pairs = new Set(source.w560.mappings.map(pairKey));
  const overlap = [...w417Pairs].filter((key) => w560Pairs.has(key)).sort();
  assert.deepEqual(overlap, EXPECTED_SUPERSEDED, 'the only source overlap is exactly these 5 w417/w560 pairs');
  const pairSets = Object.fromEntries(Object.entries(source).map(([key, evidence]) =>
    [key, new Set(evidence.mappings.map(pairKey))]));
  for (const [a, b] of [['w417', 'w436'], ['w417', 'w561'], ['w436', 'w560'], ['w436', 'w561'], ['w560', 'w561']]) {
    for (const key of pairSets[a]) assert.equal(pairSets[b].has(key), false, `unexpected ${a}/${b} overlap ${key}`);
  }
  assert.equal(source.w436.mappings.length, 11);
  assert.equal(source.w560.mappings.length, 9);
  assert.equal(source.w561.mappings.length, 8);
  assert.equal(source.w417.mappings.length, 8);

  // Supersession ledger: exactly the 5 excluded w417 pairs, old/new fixture facts match the source files.
  // The five older w417 mappings share a pair key with w560, so they are
  // excluded from the unified mapping objects even though the pair key remains
  // covered by the newer w560 mapping.
  const excluded = source.w417.mappings
    .filter((mapping) => w560Pairs.has(pairKey(mapping)))
    .map(pairKey).sort();
  assert.deepEqual(excluded, EXPECTED_SUPERSEDED);
  assert.equal(ev.composition.supersededCount, 5);
  assert.equal(ev.composition.superseded.length, 5);
  const w417ByPair = evidenceByPair(source.w417);
  const w560ByPair = evidenceByPair(source.w560);
  const differingFactPairs = [];
  for (const entry of ev.composition.superseded) {
    const key = pairKey(entry);
    const oldMapping = w417ByPair.get(key);
    const newMapping = w560ByPair.get(key);
    assert.ok(oldMapping && newMapping, `superseded key must exist in w417 and w560: ${key}`);
    assert.equal(entry.supersededBy, W560_EVIDENCE_FILE);
    assert.equal(entry.oldFixtureId, oldMapping.observation.fixtureId);
    assert.equal(entry.supersededFixtureId, newMapping.observation.fixtureId);
    assert.deepEqual(entry.oldFacts, oldMapping.observation.facts);
    assert.deepEqual(entry.newFacts, newMapping.observation.facts);
    assert.ok(typeof entry.reason === 'string' && entry.reason.length > 0);
    assert.equal(evaluateInvariant(oldMapping.invariant, oldMapping.observation.facts).ok, true);
    assert.equal(evaluateInvariant(oldMapping.invariant, oldMapping.negativeControl.facts).ok, false);
    if (!isDeepStrictEqual(oldMapping.observation.facts, newMapping.observation.facts)) differingFactPairs.push(key);
    assert.deepEqual(byPair.get(key), newMapping, `unified ${key} must use the newer w560 fixture, not w417`);
  }
  assert.deepEqual(differingFactPairs.sort(), ['model_exhaustion/no_silent_loss'],
    'exactly one superseded pair has different (non-conflicting, fixture-specific) positive facts');
  assert.deepEqual(w417ByPair.get('model_exhaustion/no_silent_loss').observation.facts,
    { acknowledged: 1, recovered: 0, reportedLost: 1, silentLost: 0 });
  assert.deepEqual(w560ByPair.get('model_exhaustion/no_silent_loss').observation.facts,
    { acknowledged: 1, recovered: 1, reportedLost: 0, silentLost: 0 });
  assert.equal(evaluateInvariant('no_silent_loss',
    w417ByPair.get('model_exhaustion/no_silent_loss').observation.facts).ok, true);
  assert.equal(evaluateInvariant('no_silent_loss',
    w560ByPair.get('model_exhaustion/no_silent_loss').observation.facts).ok, true);
});

test('W573 every positive fact set exactly matches the template and is non-vacuous; every negative control is deliberately broken, outcome fail, and fails the same invariant', () => {
  const ev = readJson(W570_EVIDENCE_FILE);
  assert.equal(ev.mappings.length, 31);
  const fixturePairs = new Set();
  for (const mapping of ev.mappings) {
    const key = pairKey(mapping);
    const template = faultLabCriterionTemplate(mapping.scenarioId, mapping.criterionId);
    assert.equal(mapping.invariant, template.invariant, `${key} invariant`);
    assert.equal(template.critical, true);
    assert.deepEqual(Object.keys(mapping.observation.facts).sort(), [...template.facts].sort(),
      `${key} positive keys must exactly equal the template facts`);
    assert.deepEqual(Object.keys(mapping.negativeControl.facts).sort(), [...template.facts].sort(),
      `${key} negative keys must exactly equal the template facts`);
    for (const field of template.facts) {
      assert.equal(typeof mapping.negativeControl.facts[field], typeof mapping.observation.facts[field],
        `${key} negative control field ${field} should keep the positive fact's type`);
    }

    const positive = mapping.observation;
    const negative = mapping.negativeControl;
    assert.equal(positive.outcome, 'pass');
    assert.equal(evaluateInvariant(template.invariant, positive.facts).ok, true,
      `${key} positive facts must satisfy the invariant`);
    assert.equal(NON_VACUOUS[template.invariant](positive.facts), true,
      `${key} positive facts must be non-vacuous`);

    assert.equal(negative.deliberatelyBroken, true, `${key} negative control must be deliberately broken`);
    assert.ok(typeof negative.brokenFixture === 'string' && negative.brokenFixture.trim().length > 0,
      `${key} brokenFixture must describe the deliberate break`);
    assert.equal(negative.outcome, 'fail');
    const negativeEval = evaluateInvariant(template.invariant, negative.facts);
    assert.equal(negativeEval.ok, false, `${key} negative facts must fail the same invariant`);
    assert.ok(negativeEval.failures.length > 0);
    assert.equal(isDeepStrictEqual(negative.facts, positive.facts), false,
      `${key} negative control must not reuse the positive facts`);
    assert.notEqual(negative.fixtureId, positive.fixtureId,
      `${key} negative control must be a distinct fixture`);
    fixturePairs.add(`${positive.fixtureId}|${negative.fixtureId}`);
    assert.ok(negative.fixtureId.length > 0 && positive.fixtureId.length > 0);
  }
  assert.equal(fixturePairs.size, 29,
    'the 31 criteria reuse 29 distinct executed positive/negative fixture pairs (not 31 independent runs)');
});

test('W573 all 62 evidenceRef anchors and 62 fixtureIds resolve to the four executed source test files and their matching fixture specs', () => {
  const ev = readJson(W570_EVIDENCE_FILE);
  let refsChecked = 0;
  let fixtureIdsChecked = 0;
  for (const mapping of ev.mappings) {
    for (const [kindKey, kind] of [['observation', 'positive'], ['negativeControl', 'negative']]) {
      const record = mapping[kindKey];
      assertAnchorResolves(record.evidenceRef, mapping.scenarioId, kind);
      refsChecked += 1;
      const refPath = record.evidenceRef.slice('repo:'.length, record.evidenceRef.indexOf('#'));
      assert.equal(fixtureResolvesToSpec(refPath, record.fixtureId, mapping.scenarioId, mapping.criterionId), true,
        `${pairKey(mapping)} ${kind} fixtureId must resolve inside a spec block for its scenario/criterion: ${record.fixtureId}`);
      fixtureIdsChecked += 1;
      assert.equal(existsSync(join(REPO_ROOT, refPath)), true);
    }
    // positive and negative anchors/fixtures must be on opposite sides.
    assert.equal(mapping.observation.evidenceRef.includes('positive'), true);
    assert.equal(mapping.negativeControl.evidenceRef.includes('negative'), true);
    for (const record of [mapping.observation, mapping.negativeControl]) {
      const observedAt = Date.parse(record.observedAt);
      assert.ok(Number.isFinite(observedAt));
      assert.ok(observedAt >= EXPECTED_PLAN_AT && observedAt <= EXPECTED_EVALUATED_AT,
        `${pairKey(mapping)} observedAt must be inside [plan, evaluation]`);
    }
  }
  assert.equal(refsChecked, 62);
  assert.equal(fixtureIdsChecked, 62);
  for (const [task, path] of Object.entries(SOURCE_TESTS)) {
    const text = readFileSync(join(REPO_ROOT, path), 'utf8');
    assert.equal(text.includes('test('), true, `${task} source test must contain node:test cases`);
  }
});

test('W573 historical evidence files are byte-unchanged: pinned SHA-256, plan/report digests, fail counts and all w570 fingerprints recompute', () => {
  const ev = readJson(W570_EVIDENCE_FILE);
  assert.equal(ev.historicalReportsUnchanged.length, HISTORICAL_PINS.length);
  assert.equal(ev.sourceEvidenceFingerprints.length, 5);
  assert.equal(ev.sourceEvidenceFingerprints.some((f) => f.path === W434_EVIDENCE_FILE), true);

  for (const pin of HISTORICAL_PINS) {
    assert.equal(fileSha256(pin.file), pin.fileSha256, `historical evidence bytes changed: ${pin.file}`);
    const historical = readJson(pin.file);
    assert.equal(historical.task, pin.task);
    assert.equal(historical.plan.digest, pin.planDigest);
    assert.equal(historical.report.digest, pin.reportDigest);
    // Historical evidence stores the compact plan summary (planId,
    // predeclaredAt, scenarioCount, criterionCount, digest), not the full
    // catalog plan bytes. Rebuild the full sealed plan from the catalog and
    // those recorded values and check it against the pinned digest.
    assert.equal(historical.plan.scenarioCount, 9);
    assert.equal(historical.plan.criterionCount, 31);
    const historicalPredeclaredAt = Date.parse(historical.plan.predeclaredAt);
    assert.ok(Number.isFinite(historicalPredeclaredAt));
    const historicalFullPlan = predeclareFaultLabPlan(
      { planId: historical.plan.planId }, { now: historicalPredeclaredAt });
    assert.equal(historicalFullPlan.digest, pin.planDigest,
      'a fresh catalog plan from the historical planId/predeclaredAt must reproduce the pinned plan digest');
    assert.equal(independentDigest(historicalFullPlan), pin.planDigest);

    // Historical evidence stores only a compact report summary, so
    // verifyFaultLabReport does not apply to the summary object. Rebuild the
    // full report from the record's own mappings at the recorded clock and
    // compare its digest/counts with the pinned summary. w560's composite
    // report reused w436 + w417 duplicate_events mappings re-observed at its
    // own 10:45:09Z observation clock (w560 reusedMappings()).
    let historicalMappings = historical.mappings;
    if (pin.file === W560_EVIDENCE_FILE) {
      const sourceW417 = readJson(W417_EVIDENCE_FILE);
      const sourceW436 = readJson(W436_EVIDENCE_FILE);
      const reobservedAt = '2026-12-23T10:45:09.000Z';
      const reused = [...sourceW436.mappings,
        ...sourceW417.mappings.filter((mapping) => mapping.scenarioId === 'duplicate_events')]
        .map((mapping) => ({
          ...mapping,
          observation: { ...mapping.observation, observedAt: reobservedAt },
          negativeControl: { ...mapping.negativeControl, observedAt: reobservedAt },
        }));
      historicalMappings = [...reused, ...historical.mappings];
      assert.equal(historicalMappings.length, 23);
    }
    const rebuiltHistorical = rebuildReport(
      historicalFullPlan, historicalMappings, Date.parse(pin.evaluatedAt));
    assert.equal(rebuiltHistorical.digest, pin.reportDigest,
      `a fresh full report from the historical mappings/clock must reproduce the pinned report digest: ${pin.file}`);
    assert.equal(independentDigest(rebuiltHistorical), pin.reportDigest);
    assert.equal(historical.report.digest, rebuiltHistorical.digest);
    assert.deepEqual(rebuiltHistorical.counts, historical.report.counts);
    if (historical.report.planDigest !== undefined) {
      assert.equal(historical.report.planDigest, historical.plan.digest);
    }
    assert.equal(rebuiltHistorical.planDigest, historical.plan.digest);
    assert.equal(historical.report.verdict, 'fail');
    assert.equal(rebuiltHistorical.verdict, 'fail');
    assert.equal(historical.report.counts.scenarios, 9);
    assert.equal(historical.report.counts.criteria, 31);
    for (const [key, value] of Object.entries(pin.counts)) {
      assert.equal(historical.report.counts[key], value, `${pin.file} counts.${key}`);
    }
    const recorded = ev.historicalReportsUnchanged.find((entry) => entry.file === pin.file);
    assert.ok(recorded, `w570 must record the historical pin for ${pin.file}`);
    assert.equal(recorded.planDigest, pin.planDigest);
    assert.equal(recorded.reportDigest, pin.reportDigest);
    assert.equal(recorded.fileSha256, pin.fileSha256);
    assert.equal(recorded.verdict, 'fail');
    assert.deepEqual(recorded.counts, pin.counts);
  }

  for (const entry of [...ev.sourceEvidenceFingerprints, ...ev.referencedFileFingerprints]) {
    assert.equal(existsSync(join(REPO_ROOT, entry.path)), true, `fingerprint path missing: ${entry.path}`);
    assert.deepEqual(entry, fingerprint(entry.path), `fingerprint does not recompute: ${entry.path}`);
  }
  const referencedPaths = ev.referencedFileFingerprints.map((entry) => entry.path);
  for (const required of [W570_TEST_FILE, W570_DOC_FILE, 'packages/shall-product/src/faultLab.js',
    W417_EVIDENCE_FILE, W436_EVIDENCE_FILE, W560_EVIDENCE_FILE, W561_EVIDENCE_FILE, W434_EVIDENCE_FILE]) {
    assert.ok(referencedPaths.includes(required), `w570 referenced fingerprints missing ${required}`);
  }
  // These two files changed in the later SW-568 merge; w570 never pinned them,
  // which is why its fingerprints still recompute at base 3de37c89. This is a
  // recorded limit, not a passing proof about current wiring.
  assert.equal(referencedPaths.includes('apps/local-runtime/src/v7Runtime.js'), false);
  assert.equal(referencedPaths.includes('apps/local-runtime/src/goalPromptWorker.js'), false);
});

test('W573 tamper/removal negatives: one-count report tamper and plan tamper invalidate; dropping an observation fails/missing; dropping a control blocks/fails; a violated fact fails', () => {
  const ev = readJson(W570_EVIDENCE_FILE);
  const clone = (value) => JSON.parse(JSON.stringify(value));

  // Tampered report: a single changed count breaks the report digest.
  const tamperedReport = clone(ev.report);
  tamperedReport.counts.criteriaPassed = 30;
  const reportVerification = verifyFaultLabReport(tamperedReport);
  assert.equal(reportVerification.valid, false);
  assert.equal(reportVerification.reason, 'report digest does not match canonical report contents');
  assert.notEqual(reportVerification.digest, reportVerification.expectedDigest);
  assert.notEqual(independentDigest(tamperedReport), EXPECTED_REPORT_DIGEST);
  assert.equal(verifyFaultLabReport(ev.report).valid, true);

  // Removing one criterion from the committed report also invalidates its digest.
  const trimmedReport = clone(ev.report);
  trimmedReport.scenarios[0].criteria.pop();
  assert.equal(verifyFaultLabReport(trimmedReport).valid, false);

  // Tampered plan: a changed catalog field is refused (even after re-digesting).
  const tamperedPlan = clone(ev.plan);
  tamperedPlan.scenarios[0].criteria[0].expectation = 'tampered expectation';
  assert.throws(() => validateFaultLabPlan(tamperedPlan), (error) => error.code === 'faultLab/plan-tampered');
  const redigestedPlan = clone(tamperedPlan);
  redigestedPlan.digest = digestFaultLabPlan(redigestedPlan);
  assert.throws(() => validateFaultLabPlan(redigestedPlan), (error) => error.code === 'faultLab/plan-tampered');
  const badDigestPlan = clone(ev.plan);
  badDigestPlan.digest = 'sha256:0000000000000000000000000000000000000000000000000000000000000000';
  assert.throws(() => validateFaultLabPlan(badDigestPlan), (error) => error.code === 'faultLab/plan-digest-mismatch');

  // Remove one observation (and its mapping entirely): 30 passed, 1 missing, verdict fail.
  const withoutObservationMapping = ev.mappings.filter(
    (mapping) => pairKey(mapping) !== 'disk_pressure/bounded_retry_backoff');
  assert.equal(withoutObservationMapping.length, 30);
  const missingObservationReport = rebuildReport(ev.plan, withoutObservationMapping, ev.report.evaluatedAt);
  assert.equal(missingObservationReport.verdict, 'fail');
  assert.equal(missingObservationReport.counts.criteriaPassed, 30);
  assert.equal(missingObservationReport.counts.criteriaMissing, 1);
  assert.equal(missingObservationReport.counts.negativeControlsDetected, 30);
  assert.equal(missingObservationReport.counts.negativeControlsMissing, 1);
  assert.equal(missingObservationReport.counts.scenariosPassed, 8);
  assert.deepEqual(missingObservationReport.blockers.map((b) => b.code).sort(),
    ['faultLab/evidence-missing', 'faultLab/negative-control-missing']);
  assert.notEqual(missingObservationReport.digest, EXPECTED_REPORT_DIGEST);
  assert.equal(verifyFaultLabReport(missingObservationReport).valid, true,
    'the newly evaluated fail report is self-consistent but not the pass report');

  // Remove only one observation record while keeping every negative control: 1 missing, fail.
  const observationOnlyRunner = createFaultLabRunner({ plan: ev.plan, clock: () => ev.report.evaluatedAt });
  for (const mapping of ev.mappings) {
    if (pairKey(mapping) !== 'network_interruption/no_silent_loss') {
      observationOnlyRunner.recordObservation({
        scenarioId: mapping.scenarioId, criterionId: mapping.criterionId, ...mapping.observation,
      });
    }
    observationOnlyRunner.recordNegativeControl({
      scenarioId: mapping.scenarioId, criterionId: mapping.criterionId, ...mapping.negativeControl,
    });
  }
  const observationOnlyReport = observationOnlyRunner.evaluate();
  assert.equal(observationOnlyReport.verdict, 'fail');
  assert.equal(observationOnlyReport.counts.criteriaPassed, 30);
  assert.equal(observationOnlyReport.counts.criteriaMissing, 1);
  assert.equal(observationOnlyReport.counts.observations, 30);
  assert.equal(observationOnlyReport.counts.negativeControlsDetected, 31);
  assert.equal(observationOnlyReport.blockers.length, 1);
  assert.equal(observationOnlyReport.blockers[0].code, 'faultLab/evidence-missing');

  // Remove only one negative control: the criterion and scenario are blocked, verdict fail.
  const controlRemovedRunner = createFaultLabRunner({ plan: ev.plan, clock: () => ev.report.evaluatedAt });
  for (const mapping of ev.mappings) {
    controlRemovedRunner.recordObservation({
      scenarioId: mapping.scenarioId, criterionId: mapping.criterionId, ...mapping.observation,
    });
    if (pairKey(mapping) !== 'stalled_tool/safe_checkpoint') {
      controlRemovedRunner.recordNegativeControl({
        scenarioId: mapping.scenarioId, criterionId: mapping.criterionId, ...mapping.negativeControl,
      });
    }
  }
  const controlRemovedReport = controlRemovedRunner.evaluate();
  assert.equal(controlRemovedReport.verdict, 'fail');
  assert.equal(controlRemovedReport.counts.criteriaPassed, 30);
  assert.equal(controlRemovedReport.counts.criteriaBlocked, 1);
  assert.equal(controlRemovedReport.counts.criteriaMissing, 0);
  assert.equal(controlRemovedReport.counts.scenariosBlocked, 1);
  assert.equal(controlRemovedReport.counts.negativeControlsMissing, 1);
  assert.equal(controlRemovedReport.counts.negativeControlsMissed, 0);
  assert.equal(controlRemovedReport.blockers.length, 1);
  assert.equal(controlRemovedReport.blockers[0].code, 'faultLab/negative-control-missing');
  assert.equal(controlRemovedReport.scenarios.find((s) => s.scenarioId === 'stalled_tool').status, 'blocked');

  // Tamper one positive fact so the same invariant fails: the criterion is failed, not passed.
  const tamperedFacts = clone(ev.mappings).map((mapping) =>
    pairKey(mapping) === 'duplicate_events/dedupe'
      ? { ...mapping, observation: { ...mapping.observation,
        facts: { ...mapping.observation.facts, dedupedEvents: 0 } } }
      : mapping);
  const tamperedFactsReport = rebuildReport(ev.plan, tamperedFacts, ev.report.evaluatedAt);
  assert.equal(tamperedFactsReport.verdict, 'fail');
  assert.equal(tamperedFactsReport.counts.criteriaPassed, 30);
  assert.equal(tamperedFactsReport.counts.criteriaFailed, 1);
  assert.equal(tamperedFactsReport.counts.scenariosFailed, 1);
  assert.deepEqual(tamperedFactsReport.blockers.map((b) => b.code), ['faultLab/invariant-violated']);
  assert.equal(tamperedFactsReport.scenarios.find((s) => s.scenarioId === 'duplicate_events').status, 'fail');
  assert.notEqual(tamperedFactsReport.digest, EXPECTED_REPORT_DIGEST);

  // A "negative control" whose facts are actually the positive facts is missed and blocks the criterion.
  const fakeControl = clone(ev.mappings).map((mapping) =>
    pairKey(mapping) === 'worker_timeout/safe_checkpoint'
      ? { ...mapping, negativeControl: { ...mapping.negativeControl,
        facts: clone(mapping.observation.facts) } }
      : mapping);
  const fakeControlReport = rebuildReport(ev.plan, fakeControl, ev.report.evaluatedAt);
  assert.equal(fakeControlReport.verdict, 'fail');
  assert.equal(fakeControlReport.counts.negativeControlsMissed, 1);
  assert.equal(fakeControlReport.counts.criteriaBlocked, 1);
  assert.deepEqual(fakeControlReport.blockers.map((b) => b.code), ['faultLab/negative-control-missed']);
});

test('W573 limits are evidence-level only: no qualification/release claim, no full suite/Keychain, w570 wiring/Steer limits are base-time snapshots superseded by SW-568/SW-583 at 3aa3f402, and Steer/queue/HTTP were not driven by w570', () => {
  const ev = readJson(W570_EVIDENCE_FILE);
  assert.equal(ev.baseCommit, '55001ff5');
  assert.equal(ev.strictFaultLabVerdict, 'pass');
  assert.equal(ev.qualificationClaimed, false);
  assert.equal(ev.releaseGoClaimed, false);
  assert.deepEqual(ev.sourceEditsByValidation, []);
  assert.deepEqual(ev.scope.productionFilesEdited, []);
  assert.deepEqual(ev.scope.historicalFilesEdited, []);
  assert.equal(ev.verification.fullSuiteRun, false);
  assert.equal(ev.verification.keychainTestsRun, false);
  assert.match(ev.verification.fullSuiteNote, /Keychain stop/);
  assert.match(ev.verification.fullSuiteNote, /targeted keychain-free/);
  const limits = ev.limits.join('\n');
  for (const needle of [
    'evidence-level strict faultLab verdict',
    'NOT a release GO',
    'Steer UI is not shipped',
    'queue runtime',
    'HTTP routes were NOT driven',
    'watchdogRecovery',
    'SW-568',
    'no Keychain',
  ]) {
    assert.ok(limits.includes(needle), `w570 limits must record: ${needle}`);
  }
  // The w570 limit sentence was true at its recorded base 55001ff5: SW-568 was
  // still in progress. At the validation base 3de37c89 the SW-568 merge has
  // landed, so that sentence is a stale snapshot, not current wiring truth.
  assert.ok(limits.includes('Production wiring limits: watchdogRecovery (SW-568) is in progress'),
    'w570 records the pre-w568 wiring limit verbatim');
  const v7Runtime = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v7Runtime.js'), 'utf8');
  const goalPromptWorker = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/goalPromptWorker.js'), 'utf8');
  assert.ok(existsSync(join(REPO_ROOT, 'apps/local-runtime/src/watchdogRecoveryWiring.js')));
  assert.match(v7Runtime, /from '\.\/watchdogRecoveryWiring\.js'/);
  assert.match(v7Runtime, /createWatchdogRecoveryRuntime\(/);
  assert.match(goalPromptWorker, /watchdogRecovery/);
  // W573-F2 was a snapshot wording finding at base 3de37c89; the w570 limits
  // stay retained verbatim as history. At 3aa3f402 SW-583 ships the Steer
  // route/queue UI in the runtime client (and SW-568 is wired), so assert the
  // current UI markers rather than repeating the stale "not shipped" sentence.
  const client = readFileSync(join(REPO_ROOT, 'apps/local-runtime/src/v3-client.js'), 'utf8');
  assert.match(client, /\bqueue-steer-confirm\b/, 'current runtime client ships the SW-583 Steer confirm control');
  assert.match(client, /data-queue-steer=/, 'current runtime client ships the Steer queue row controls');
  assert.match(client, /\bopenQueueSteerModal\b/, 'current runtime client opens the Steer modal');
  assert.match(limits, /Steer arm.*not exercised/);
  assert.match(limits, /The queue runtime[\s\S]*HTTP routes were NOT driven/);
  assert.match(limits, /module-level pure fixtures only/);
});

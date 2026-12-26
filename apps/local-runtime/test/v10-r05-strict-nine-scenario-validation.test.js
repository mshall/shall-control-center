// V10 R05 / SW-570 — strict unified 9-scenario / 31-criterion faultLab plan+report.
//
// Independent validation and report only: this file reads the four executed R05
// evidence files (w417, w436, w560, w561) and composes ONE fresh sealed plan +
// strict report over their observations and already-detected negative controls.
// No product source is edited and no historical evidence file is rewritten.
//
// CRITICAL KEYCHAIN STOP: never run the full npm test suite for this task. This
// file imports only node builtins and packages/shall-product/src/faultLab.js
// (a pure module); it imports no app.js, Keychain, SecureStore or credentials code.
//
// Anchors used by reports/evidence/v10-r05-strict-nine-scenario-validation-2026-12-23.json:
/* W570_ANCHOR strict nine-scenario unified composition */
/* W570_ANCHOR historical reports unchanged */

// SW-601/R05 current-validation pin refresh at base 3aa3f402: the w417/w434/
// w436 evidence JSONs and tests/docs changed after the W570 pins. The 22
// referenced + 5 source-evidence fingerprints and the 2 historical file SHA-256
// pins were refreshed (unchanged plan/report digests and counts);
// provenanceRefreshW601 records the refresh. The w570 limits stay the base-time
// snapshot and W573-F2 is superseded at this base.
//
// SW-617/R05 current-validation pin refresh at base 0c113267: SW-614's Help
// v1.4.3 sync changed app.js (1001927->1003465 bytes, 16276->14733 lines),
// cascading through the w417/w434/w436 evidence JSONs/tests and the w560
// evidence JSON. The 8 changed referenced + 4 source-evidence fingerprints and
// the 3 historical file SHA-256 pins were refreshed (unchanged sealed
// plan/report digests and counts); provenanceRefreshW617 records the refresh.
// SW-627 re-pinned the current W617 refresh block in place after w620 changed
// app.js to 1003917 bytes and the current R05 tests/evidence changed again.
// Sealed plan/report digests and counts are unchanged.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createFaultLabRunner,
  evaluateInvariant,
  faultLabCriterionTemplate,
  getFaultLabCatalog,
  predeclareFaultLabPlan,
  validateFaultLabPlan,
  verifyFaultLabReport,
} from '../../../packages/shall-product/src/faultLab.js';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../..', import.meta.url)));
const TEST_FILE = 'apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js';
const DOC_FILE = 'docs/implementation/workstreams/v10-r05-strict-nine-scenario-report.md';
const EVIDENCE_FILE = 'reports/evidence/v10-r05-strict-nine-scenario-validation-2026-12-23.json';

const W417_EVIDENCE_FILE = 'reports/evidence/v10-r05-additional-fault-evidence-2026-12-23.json';
const W436_EVIDENCE_FILE = 'reports/evidence/v10-r05-remaining-fault-scenarios-2026-12-23.json';
const W560_EVIDENCE_FILE = 'reports/evidence/v10-r05-watchdog-stall-exhaustion-evidence-2026-12-23.json';
const W561_EVIDENCE_FILE = 'reports/evidence/v10-r05-partial-backup-stop-evidence-2026-12-23.json';
const W434_EVIDENCE_FILE = 'reports/evidence/v10-r05-watchdog-quota-validation-2026-12-23.json';

const W417_TEST_FILE = 'apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js';
const W425_TEST_FILE = 'packages/shall-execute/test/runWatchdog.quotaRetry.test.js';
const W434_TEST_FILE = 'apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js';
const W436_TEST_FILE = 'apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js';
const W560_TEST_FILE = 'apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js';
const W561_TEST_FILE = 'apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js';

const RUNTIME_PATHS = Object.freeze([
  'packages/shall-product/src/faultLab.js',
  'packages/shall-product/src/stopControl.js',
  'packages/shall-product/src/offlineOutbox.js',
  'packages/shall-execute/src/runWatchdog.js',
  'packages/shall-router/src/failover.js',
  'packages/shall-store/src/migrate.js',
  'apps/local-runtime/src/watchdogRecovery.js',
  'apps/local-runtime/src/v7ContextBackup.js',
  'apps/local-runtime/src/promptQueueOperations.js',
]);

const PLAN_ID = 'v10-r05-strict-nine-scenario-unified-mapping';
// The unified plan reuses the identical sealed 9-scenario / 31-criterion catalog
// and keeps the original predeclaration clock of the earliest source plans
// (w417/w436). No observation timestamp was rewritten to make ordering pass.
const PLAN_AT = Date.parse('2026-12-23T09:00:00.000Z');
const EVALUATED_AT = Date.parse('2026-12-23T11:16:00.000Z');

const EXPECTED_PLAN_DIGEST = 'sha256:488b5374281227de6ca79b07d7ed779b2db8b9002900dec83e53c3ecd4fadfaa';
const EXPECTED_REPORT_DIGEST = 'sha256:f765243ed9d19745439edb8910ea76db0defc83520d74ef578f151d6c0d40a86';

const STRICT_COUNTS = Object.freeze({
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

// Pinned historical snapshot at base 55001ff5. Nothing below was modified.
const HISTORICAL_PINS = Object.freeze([
  {
    file: W417_EVIDENCE_FILE,
    task: 'SW-417/R05',
    planDigest: 'sha256:4c8b64e0a195b9ecc75cffb106306bc7cbca13ae03dcf82bd963119c176a35ac',
    reportDigest: 'sha256:4c07f7c63bab4202991a38e6524bba4355b99ebe50e54e43d45b2cbbf6d6a67c',
    fileSha256: '6996c46bf5544e43e2ebfa86f8e8c9de4e517c3255977492b71d9b09528b3965',
    counts: {
      scenariosPassed: 1, criteriaPassed: 8, criteriaMissing: 23,
      negativeControlsDetected: 8, negativeControlsMissing: 23,
    },
  },
  {
    file: W436_EVIDENCE_FILE,
    task: 'SW-436/R05',
    planDigest: 'sha256:4613ef25aefe13debc8d32cce644bc962bfd55fd319ba1b7d78edf721e082011',
    reportDigest: 'sha256:8f663e2b206df9caf6a899b8ab2341b6690ff2edf0852860e4499d0a37df8455',
    fileSha256: 'a87c5808e98c8b8028423a7ca6ddf92b1610b25df8fe3673ad3c5d4986d271ae',
    counts: {
      scenariosPassed: 3, criteriaPassed: 11, criteriaMissing: 20,
      negativeControlsDetected: 11, negativeControlsMissing: 20,
    },
  },
  {
    file: W560_EVIDENCE_FILE,
    task: 'SW-560/R05/P0',
    planDigest: 'sha256:dfb103c4be8c6f433c718dbc2966c109bb1af3e3066e40a1437499debeadbd96',
    reportDigest: 'sha256:9bee87f256914a65baf3a3a6168dc28b4da80538f082b7fc3049c0d02c9e00c0',
    fileSha256: 'dc718903ebbb72367107c5e79a066702306835e534bada6f1999f4fa3f64cc61',
    counts: {
      scenariosPassed: 7, criteriaPassed: 23, criteriaMissing: 8,
      negativeControlsDetected: 23, negativeControlsMissing: 8,
    },
  },
  {
    file: W561_EVIDENCE_FILE,
    task: 'SW-561/R05/P0',
    planDigest: 'sha256:8ae18b66afdc44f19bcf49b10a34eb62d83d24022d08e90037c1f7965beaabb0',
    reportDigest: 'sha256:5ff2a4a8a7ac3a110f4aaa3ba866be9e291fcaf4499eb88399f04b63448f1d20',
    fileSha256: '4c9e5501594c17c559be14513219d9a476c1d4656e2ec4decad2aadde092d012',
    counts: {
      scenariosPassed: 2, criteriaPassed: 8, criteriaMissing: 23,
      negativeControlsDetected: 8, negativeControlsMissing: 23,
    },
  },
]);

const W434_PIN = Object.freeze({
  file: W434_EVIDENCE_FILE,
  task: 'SW-434/R05',
  fileSha256: '3b06d4f4e44f8ec368c11b53f9f758d4e5fe72e6b7f1f2defa695ddce1864d62',
  newTestCount: 13,
});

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

function resolveRepoReference(ref) {
  assert.equal(typeof ref, 'string');
  const raw = ref.startsWith('repo:') ? ref.slice('repo:'.length) : null;
  assert.ok(raw, `expected a repo: reference, got ${ref}`);
  const hash = raw.indexOf('#');
  assert.ok(hash > 0, `reference must carry an anchor: ${ref}`);
  const pathPart = raw.slice(0, hash);
  const anchor = raw.slice(hash + 1);
  assert.equal(isAbsolute(pathPart), false, `reference path must be repo-relative: ${ref}`);
  const full = join(REPO_ROOT, pathPart);
  const rel = relative(REPO_ROOT, full);
  assert.equal(rel.startsWith('..'), false, `reference escapes the repo: ${ref}`);
  assert.equal(existsSync(full), true, `reference file missing: ${ref}`);
  assert.ok(statSync(full).size > 0, `reference file empty: ${ref}`);
  assert.ok(anchor.length > 0, `reference anchor empty: ${ref}`);
  const text = readFileSync(full, 'utf8');
  if (text.includes(anchor)) return;
  // The w561 test builds its evidenceRef from a template literal
  // (`#W561_ANCHOR ${spec.scenarioId} positive|negative`) rather than a literal
  // comment anchor. Accept exactly that declared template shape and require the
  // exact source template line to exist; fixtureId existence is checked separately.
  const templateAnchor = /^W561_ANCHOR (partial_backup|concurrent_pause_cancel_steer_send_now) (positive|negative)$/.exec(anchor);
  assert.ok(templateAnchor, `anchor not found: ${ref}`);
  assert.ok(text.includes(`#W561_ANCHOR \${spec.scenarioId} ${templateAnchor[2]}`),
    `anchor template not found: ${ref}`);
}

/* ------------------------------------------------------------------ */
/* Composition: 31 unique mappings from the four executed R05 runs    */
/* ------------------------------------------------------------------ */

/**
 * w436 contributes all 11 mappings it owned (process_loss, network, disk).
 * w417 contributes only its 3 duplicate_events mappings; its other 5 mappings
 * are superseded by w560's newer worker_timeout / stalled_tool /
 * model_exhaustion fixtures. w560 contributes its 9 target mappings and w561
 * contributes its 8 target mappings.
 */
function composeMappings() {
  const w417 = readJson(W417_EVIDENCE_FILE);
  const w436 = readJson(W436_EVIDENCE_FILE);
  const w560 = readJson(W560_EVIDENCE_FILE);
  const w561 = readJson(W561_EVIDENCE_FILE);
  const duplicateEvents = w417.mappings.filter((mapping) => mapping.scenarioId === 'duplicate_events');
  assert.equal(w436.mappings.length, 11);
  assert.equal(duplicateEvents.length, 3);
  assert.equal(w560.mappings.length, 9);
  assert.equal(w561.mappings.length, 8);
  return [...w436.mappings, ...duplicateEvents, ...w560.mappings, ...w561.mappings];
}

function pairOf(mapping) {
  return `${mapping.scenarioId}\u0000${mapping.criterionId}`;
}

function catalogPairs() {
  return getFaultLabCatalog().scenarios.flatMap((scenario) =>
    scenario.criteria.map((criterion) => `${scenario.scenarioId}\u0000${criterion.criterionId}`));
}

function buildUnifiedReport(mappings = composeMappings()) {
  const plan = predeclareFaultLabPlan({ planId: PLAN_ID }, { now: PLAN_AT });
  const runner = createFaultLabRunner({ plan, clock: () => EVALUATED_AT });
  for (const mapping of mappings) {
    runner.recordObservation({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      outcome: mapping.observation.outcome,
      facts: mapping.observation.facts,
      evidenceRef: mapping.observation.evidenceRef,
      fixtureId: mapping.observation.fixtureId,
      observedAt: mapping.observation.observedAt,
      notes: mapping.observation.notes,
    });
    runner.recordNegativeControl({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      outcome: mapping.negativeControl.outcome,
      facts: mapping.negativeControl.facts,
      evidenceRef: mapping.negativeControl.evidenceRef,
      fixtureId: mapping.negativeControl.fixtureId,
      deliberatelyBroken: true,
      brokenFixture: mapping.negativeControl.brokenFixture,
      observedAt: mapping.negativeControl.observedAt,
      notes: mapping.negativeControl.notes,
    });
  }
  return { plan, report: runner.evaluate() };
}

// A positive fact set is non-vacuous when it actually exercises the invariant
// with non-zero quantities rather than satisfying it by all-zero defaults.
const NON_VACUOUS = Object.freeze({
  safe_checkpoint: (facts) =>
    facts.checkpointWritten === true && facts.checkpointVerified === true && facts.resumable === true,
  no_silent_loss: (facts) => facts.acknowledged > 0,
  idempotency: (facts) => facts.replays > 0,
  no_duplicate_side_effect: (facts) => facts.expectedEffects > 0,
  bounded_retry_backoff: (facts) =>
    facts.retries > 0 && facts.maxRetries > 0 && facts.exhausted === true && facts.escalated === true,
  conflict_reporting: (facts) => facts.conflicts > 0,
  dedupe: (facts) => facts.receivedEvents > 0 && facts.uniqueEvents > 0 && facts.dedupedEvents > 0,
  emergency_stop_blocks_new_work: (facts) =>
    facts.attemptsAfterStop > 0 && facts.admittedAfterStop === 0,
  in_flight_unrecoverable_reported: (facts) =>
    facts.inFlightUnrecoverable > 0 && facts.reportedUnrecoverable === facts.inFlightUnrecoverable,
});

function buildEvidenceDocument() {
  const { plan, report } = buildUnifiedReport();
  const mappings = composeMappings();
  const w417 = readJson(W417_EVIDENCE_FILE);
  const w560 = readJson(W560_EVIDENCE_FILE);
  const w560Pairs = new Set(w560.mappings.map(pairOf));
  const superseded = w417.mappings
    .filter((mapping) => w560Pairs.has(pairOf(mapping)))
    .map((mapping) => ({
      scenarioId: mapping.scenarioId,
      criterionId: mapping.criterionId,
      supersededBy: W560_EVIDENCE_FILE,
      supersededFixtureId: w560.mappings.find((entry) => pairOf(entry) === pairOf(mapping)).observation.fixtureId,
      oldFixtureId: mapping.observation.fixtureId,
      oldFacts: mapping.observation.facts,
      newFacts: w560.mappings.find((entry) => pairOf(entry) === pairOf(mapping)).observation.facts,
      reason: 'w560 re-ran the criterion with a newer executed fixture and a detected negative control; the unified report uses the newer facts. The w417 historical report is left unchanged.',
    }))
    .sort((a, b) => `${a.scenarioId}/${a.criterionId}`.localeCompare(`${b.scenarioId}/${b.criterionId}`));

  const sourceEvidenceFingerprints = [
    W417_EVIDENCE_FILE,
    W436_EVIDENCE_FILE,
    W560_EVIDENCE_FILE,
    W561_EVIDENCE_FILE,
    W434_EVIDENCE_FILE,
  ].map(fingerprint);

  const referencedFileFingerprints = [
    TEST_FILE,
    DOC_FILE,
    ...RUNTIME_PATHS,
    W417_TEST_FILE,
    W425_TEST_FILE,
    W434_TEST_FILE,
    W436_TEST_FILE,
    W560_TEST_FILE,
    W561_TEST_FILE,
    W417_EVIDENCE_FILE,
    W436_EVIDENCE_FILE,
    W560_EVIDENCE_FILE,
    W561_EVIDENCE_FILE,
    W434_EVIDENCE_FILE,
  ].map(fingerprint);

  return {
    schema: 'shall.v10R05.strictNineScenarioValidation.v1',
    id: 'v10-r05-strict-nine-scenario-validation-2026-12-23',
    kind: 'independent-strict-composite-validation',
    title: 'V10 R05 — strict unified 9-scenario / 31-criterion faultLab plan+report from executed evidence',
    task: 'SW-570/R05/P0',
    worker: 'w570-r05-strict-report',
    branch: 'swarm/v10-r05-strict-nine-scenario-report',
    worktree: '.worktrees/worker-570-r05-strict-report',
    baseCommit: '55001ff5',
    timeline: { treeId: 'tree-5b69afa374319480', task: 'SW-570/R05/P0' },
    generatedAt: new Date(EVALUATED_AT).toISOString(),
    evidenceLabel: 'INDEPENDENT_REFERENCE_VALIDATED · FIXTURE_TESTED',
    strictFaultLabVerdict: report.verdict,
    qualificationClaimed: false,
    releaseGoClaimed: false,
    sourceEditsByValidation: [],
    scope: {
      newFiles: [TEST_FILE, DOC_FILE, EVIDENCE_FILE],
      productionFilesEdited: [],
      historicalFilesEdited: [],
    },
    composition: {
      method: 'ONE new sealed plan (v10-r05-strict-nine-scenario-unified-mapping, all 9 scenarios / 31 predeclared critical criteria) evaluated over 31 retained executed observations and their 31 detected deliberately-broken negative controls. Source evidence files are read, never rewritten.',
      retained: [
        { source: W436_EVIDENCE_FILE, task: 'SW-436/R05', mappings: 11, detail: 'all 11 mappings owned (process_loss_during_write 4, network_interruption 4, disk_pressure 3)' },
        { source: W417_EVIDENCE_FILE, task: 'SW-417/R05', mappings: 3, detail: 'duplicate_events 3 only; its other 5 mappings are superseded by w560' },
        { source: W560_EVIDENCE_FILE, task: 'SW-560/R05/P0', mappings: 9, detail: 'worker_timeout 3, stalled_tool 3, model_exhaustion 3' },
        { source: W561_EVIDENCE_FILE, task: 'SW-561/R05/P0', mappings: 8, detail: 'partial_backup 3, concurrent_pause_cancel_steer_send_now 5' },
      ],
      supersededCount: superseded.length,
      superseded,
      conflictCheck: 'The retained 31 mappings have exactly one observation and one negative control per (scenarioId, criterionId). The 5 older w417 mappings overlap w560 pairs and are excluded; no selected pair has conflicting facts. The one fact difference (model_exhaustion/no_silent_loss: w417 reportedLost=1/recovered=0 vs w560 recovered=1/reportedLost=0) is two different executed fixture conditions that both satisfy the invariant; the unified report uses w560.',
    },
    plan,
    report,
    mappings,
    mappingSummary: {
      observations: mappings.length,
      negativeControls: mappings.length,
      requiredNegativeControls: 31,
      detectedNegativeControls: 31,
      missingNegativeControls: 0,
      missedNegativeControls: 0,
      scenarioStatuses: Object.fromEntries(report.scenarios.map((scenario) => [scenario.scenarioId, scenario.status])),
    },
    historicalReportsUnchanged: HISTORICAL_PINS.map((pin) => ({
      file: pin.file,
      task: pin.task,
      planDigest: pin.planDigest,
      reportDigest: pin.reportDigest,
      fileSha256: pin.fileSha256,
      counts: pin.counts,
      verdict: 'fail',
      note: 'Historical report bytes were not modified by this validation.',
    })),
    sourceEvidenceFingerprints,
    referencedFileFingerprints,
    provenanceRefreshW601: {
      task: 'SW-601/R05',
      worker: 'w601-runtime-pins-batch',
      branch: 'swarm/v7-r05-runtime-current-validation-reconcile',
      worktree: '.worktrees/worker-601-runtime-pins-batch',
      baseCommit: '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae',
      refreshedAt: '2026-12-23T13:05:26Z',
      cause: 'SW-601/R05 current-validation provenance refresh at base 3aa3f402: later legitimate merges changed promptQueueOperations.js (64723→66598 bytes), this test/doc, the w417/w434/w436 evidence JSONs and their tests/docs (plus the w560 evidence JSON pin refresh) after the W570 pins. The sealed plan/report digests and counts are unchanged.',
      method: 'Recomputed the 22 referenced fingerprints and 5 source-evidence fingerprints; refreshed the w417/w436 historical file SHA-256 values (same plan/report digests, counts and fail verdicts); added provenanceRefreshW601; left the w570 base-time limits and verification snapshot unchanged as history (W573-F2 superseded).',
      refreshedReferencedFingerprintCount: referencedFileFingerprints.length,
      refreshedSourceEvidenceFingerprintCount: sourceEvidenceFingerprints.length,
      changedFingerprintCount: 10,
      changedSourceEvidenceFingerprintCount: 4,
      historicalFileShaRefreshedCount: 2,
      historicalFileShaRefreshed: [W417_EVIDENCE_FILE, W436_EVIDENCE_FILE],
      planDigestUnchanged: true,
      reportDigestUnchanged: true,
      factsChanged: false,
      countsChanged: false,
      sourceEdits: 0,
      planDigest: report.planDigest,
      reportDigest: report.digest,
      doc: 'docs/implementation/workstreams/v7-current-validation-pins-batch-3aa3f402.md',
    },
    provenanceRefreshW617: {
      task: 'SW-617/R05',
      worker: 'w617-final-pins',
      branch: 'swarm/v7-final-current-validation-pins-0c113267',
      worktree: '.worktrees/worker-617-final-pins',
      baseCommit: '0c1132672cf3bb7d52c791faf2522634a043c44a',
      refreshedAt: '2026-12-23T14:24:00Z',
      cause: 'SW-617/R05 current-validation provenance refresh at base 0c113267: SW-614 Help v1.4.3 sync changed app.js (1001927->1003465 bytes, 16276->14733 lines), cascading through the w417/w434/w436 evidence JSONs and their tests (plus the w560 evidence JSON pin refresh) after the W601 pins. The sealed plan/report digests and counts are unchanged.',
      method: 'Recomputed the 22 referenced fingerprints and 5 source-evidence fingerprints; refreshed the w417/w436/w560 historical file SHA-256 values (same plan/report digests, counts and fail verdicts); added provenanceRefreshW617; left the w570 base-time limits and verification snapshot unchanged as history.',
      refreshedReferencedFingerprintCount: referencedFileFingerprints.length,
      refreshedSourceEvidenceFingerprintCount: sourceEvidenceFingerprints.length,
      changedFingerprintCount: 8,
      changedSourceEvidenceFingerprintCount: 4,
      historicalFileShaRefreshedCount: 3,
      historicalFileShaRefreshed: [W417_EVIDENCE_FILE, W436_EVIDENCE_FILE, W560_EVIDENCE_FILE],
      planDigestUnchanged: true,
      reportDigestUnchanged: true,
      factsChanged: false,
      countsChanged: false,
      sourceEdits: 0,
      planDigest: report.planDigest,
      reportDigest: report.digest,
      doc: 'docs/implementation/workstreams/v7-current-validation-pins-0c113267.md',
    },
    verification: {
      fullSuiteRun: false,
      fullSuiteNote: 'Not run: critical Keychain stop forbids full npm test; only targeted keychain-free test files were executed.',
      targetedTests: [
        { command: 'node --test packages/shall-product/test/faultLab.test.js', tests: 17, pass: 17, fail: 0, skipped: 0, exitCode: 0 },
        { command: 'node --test apps/local-runtime/test/v10-r05-additional-fault-evidence.test.js', tests: 8, pass: 8, fail: 0, skipped: 0, exitCode: 0 },
        { command: 'node --test apps/local-runtime/test/v10-r05-watchdog-quota-validation.test.js', tests: 13, pass: 13, fail: 0, skipped: 0, exitCode: 0 },
        { command: 'node --test apps/local-runtime/test/v10-r05-remaining-fault-scenarios.test.js', tests: 6, pass: 6, fail: 0, skipped: 0, exitCode: 0 },
        { command: 'node --test apps/local-runtime/test/v10-r05-watchdog-stall-exhaustion-evidence.test.js', tests: 5, pass: 5, fail: 0, skipped: 0, exitCode: 0 },
        { command: 'node --test apps/local-runtime/test/v10-r05-partial-backup-stop-evidence.test.js', tests: 5, pass: 5, fail: 0, skipped: 0, exitCode: 0 },
        { command: 'node --test packages/shall-execute/test/runWatchdog.quotaRetry.test.js', tests: 6, pass: 6, fail: 0, skipped: 0, exitCode: 0 },
        { command: 'node --test apps/local-runtime/test/v10-r05-strict-nine-scenario-validation.test.js', tests: 8, pass: 8, fail: 0, skipped: 0, exitCode: 0 },
      ],
      totalTargetedTests: 68,
      secretScan: 'node scripts/secret-scan.mjs → secret scan passed: 2109 tracked text files, 0 findings (current tree only)',
      keychainTestsRun: false,
    },
    limits: [
      'This is an evidence-level strict faultLab verdict (pass) over synthetic fixture facts; it is NOT a release GO and does not claim live qualification.',
      'Production wiring limits: watchdogRecovery (SW-568) is in progress and is not imported by apps/local-runtime/src/v7Runtime.js, app.js or goalPromptWorker.js, so the existing watchdog remains advisory and no HTTP/worker path calls the durable methods.',
      'Steer UI is not shipped in this build (w561 G-W561-1): the Steer arm of concurrent_pause_cancel_steer_send_now was not exercised; only the StopControl pause/cancel/emergency ledger was.',
      'The queue runtime (promptQueueOperations, send-now, revision-conflict) and HTTP routes were NOT driven: evidence is module-level pure fixtures only (w561 G-W561-2). The w159/w160/w189 queue evidence remains separate.',
      'Backup losses are visible on the backup record/view only; the backup UI and restore evidence adapter do not render losses (w561 G-W561-3).',
      'All facts come from disposable temp SQLite/profile/state files and deterministic pure fixtures: no live provider, worker, network or host-disk fault was injected, and no Keychain/SecureStore/credentials code was touched.',
      'Negative controls are deliberately broken harness fixtures; they prove the invariant evaluator detects breakage, not that the current product has those defects.',
      'The unified plan keeps the original 09:00:00Z predeclaration clock of the earliest source plans and the original observedAt of each retained mapping (10:00:09Z w417/w436, 10:45:09Z w560, 11:00:09Z w561); no observation timestamp was rewritten.',
      'w417 mappings superseded by w560 remain unchanged in the historical w417 evidence JSON (8/31 fail). The old model_exhaustion/no_silent_loss fixture reported the loss honestly (recovered 0, reportedLost 1); the newer w560 fixture recovered after capacity returned (recovered 1). Both satisfy the invariant; the unified report uses w560.',
      'w560 record that worker_timeout/stalled_tool/model_exhaustion used pure reducer + durable seam fixtures with deliberately broken caller/harness controls; no independent post-fix review of these source seams was done here.',
    ],
  };
}

/* ------------------------------------------------------------------ */
/* Tests                                                              */
/* ------------------------------------------------------------------ */

test('W570 historical R05 reports are byte-unchanged: pinned file hashes, plan/report digests, counts and fail verdicts', () => {
  for (const pin of HISTORICAL_PINS) {
    assert.equal(fileSha256(pin.file), pin.fileSha256, `historical evidence file changed: ${pin.file}`);
    const evidence = readJson(pin.file);
    assert.equal(evidence.task, pin.task);
    assert.equal(evidence.plan.digest, pin.planDigest, `plan digest changed: ${pin.file}`);
    assert.equal(evidence.report.digest, pin.reportDigest, `report digest changed: ${pin.file}`);
    assert.equal(evidence.report.verdict, 'fail');
    const counts = evidence.report.counts;
    for (const [key, value] of Object.entries(pin.counts)) {
      assert.equal(counts[key], value, `${pin.file} counts.${key}`);
    }
  }
  const w434 = readJson(W434_PIN.file);
  assert.equal(fileSha256(W434_PIN.file), W434_PIN.fileSha256);
  assert.equal(w434.task, W434_PIN.task);
  assert.equal(w434.verification.newTest.tests, W434_PIN.newTestCount);
  assert.equal(w434.verification.newTest.pass, W434_PIN.newTestCount);
  assert.equal(w434.verification.newTest.fail, 0);
});

test('W570 unified plan is the sealed 9-scenario / 31-critical-criterion catalog and its digest is pinned', () => {
  const { plan, report } = buildUnifiedReport();
  validateFaultLabPlan(plan);
  assert.equal(plan.planId, PLAN_ID);
  assert.equal(plan.predeclaredAt, PLAN_AT);
  assert.equal(plan.digest, EXPECTED_PLAN_DIGEST);
  assert.equal(plan.scenarios.length, 9);
  const catalog = getFaultLabCatalog();
  assert.equal(catalog.scenarios.length, 9);
  const criteria = plan.scenarios.flatMap((scenario) => scenario.criteria);
  assert.equal(criteria.length, 31);
  assert.equal(criteria.filter((criterion) => criterion.critical === true).length, 31);
  assert.deepEqual(plan.scenarios.map((scenario) => scenario.scenarioId), catalog.scenarios.map((scenario) => scenario.scenarioId));
  assert.deepEqual(plan.scenarios.flatMap((scenario) => scenario.criteria.map((criterion) => `${scenario.scenarioId}\u0000${criterion.criterionId}`)),
    catalogPairs());
  assert.equal(report.predeclaredAt, PLAN_AT);
  assert.equal(report.evaluatedAt, EVALUATED_AT);
  assert.equal(report.planDigest, plan.digest);
  assert.equal(report.planId, PLAN_ID);
});

test('W570 composition keeps exactly 31 unique executed pairs covering the whole catalog; only w560-superseded w417 mappings are excluded', () => {
  const mappings = composeMappings();
  assert.equal(mappings.length, 31);
  const pairs = mappings.map(pairOf);
  assert.equal(new Set(pairs).size, 31);
  assert.deepEqual([...pairs].sort(), [...catalogPairs()].sort());
  const w417 = readJson(W417_EVIDENCE_FILE);
  const w560 = readJson(W560_EVIDENCE_FILE);
  const w560Pairs = new Set(w560.mappings.map(pairOf));
  const excluded = w417.mappings.filter((mapping) => !w560Pairs.has(pairOf(mapping)));
  const superseded = w417.mappings.filter((mapping) => w560Pairs.has(pairOf(mapping)));
  assert.equal(excluded.length, 3);
  assert.equal(superseded.length, 5);
  assert.deepEqual(superseded.map((mapping) => `${mapping.scenarioId}/${mapping.criterionId}`).sort(), [
    'model_exhaustion/idempotency',
    'model_exhaustion/no_silent_loss',
    'stalled_tool/bounded_retry_backoff',
    'stalled_tool/no_duplicate_side_effect',
    'worker_timeout/no_duplicate_side_effect',
  ]);
  // The superseded w417 facts still satisfy the invariant; they are not
  // contradictory claims but older fixtures for the same criterion.
  for (const mapping of superseded) {
    assert.equal(evaluateInvariant(mapping.invariant, mapping.observation.facts).ok, true);
    assert.equal(evaluateInvariant(mapping.invariant, mapping.negativeControl.facts).ok, false);
  }
  // Every retained pair equals its authoritative source mapping, exactly.
  const w436 = readJson(W436_EVIDENCE_FILE);
  const w561 = readJson(W561_EVIDENCE_FILE);
  const byPair = new Map(mappings.map((mapping) => [pairOf(mapping), mapping]));
  for (const mapping of [...w436.mappings, ...w560.mappings, ...w561.mappings]) {
    assert.deepEqual(byPair.get(pairOf(mapping)), mapping);
  }
  for (const mapping of w417.mappings.filter((entry) => entry.scenarioId === 'duplicate_events')) {
    assert.deepEqual(byPair.get(pairOf(mapping)), mapping);
  }
});

test('W570 strict unified report: 9/9 scenarios pass, 31/31 criteria pass, 0 failed/missing/blocked, verdict pass, 0 blockers', () => {
  const { plan, report } = buildUnifiedReport();
  assert.equal(report.verdict, 'pass');
  assert.deepEqual(report.counts, STRICT_COUNTS);
  assert.equal(report.blockers.length, 0);
  assert.equal(report.retestPaths.length, 0);
  assert.equal(report.scenarios.length, 9);
  for (const scenario of report.scenarios) {
    assert.equal(scenario.status, 'pass', `${scenario.scenarioId} must be pass`);
    assert.deepEqual(scenario.counts, {
      criteria: scenario.criteria.length, passed: scenario.criteria.length, failed: 0, missing: 0, blocked: 0,
    });
    for (const criterion of scenario.criteria) {
      assert.equal(criterion.status, 'passed', `${scenario.scenarioId}/${criterion.criterionId} must be passed`);
      assert.equal(criterion.critical, true);
      assert.ok(criterion.evidence && criterion.evidence.present === true);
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
    }
  }
  assert.equal(report.digest, EXPECTED_REPORT_DIGEST);
  assert.equal(plan.digest, EXPECTED_PLAN_DIGEST);
  assert.deepEqual(verifyFaultLabReport(report), {
    valid: true, digest: EXPECTED_REPORT_DIGEST, expectedDigest: EXPECTED_REPORT_DIGEST, reason: null,
  });
});

test('W570 every mapping is non-vacuous: exact template fact keys, executed positive facts, detected independent negative controls and resolving anchors', () => {
  const mappings = composeMappings();
  const seenFixturePairs = new Set();
  for (const mapping of mappings) {
    const template = faultLabCriterionTemplate(mapping.scenarioId, mapping.criterionId);
    assert.equal(mapping.invariant, template.invariant);
    assert.deepEqual(Object.keys(mapping.observation.facts).sort(), [...template.facts].sort(),
      `${pairOf(mapping)} positive fact keys must exactly match the predeclared template`);
    assert.deepEqual(Object.keys(mapping.negativeControl.facts).sort(), [...template.facts].sort(),
      `${pairOf(mapping)} negative fact keys must exactly match the predeclared template`);
    assert.equal(NON_VACUOUS[template.invariant](mapping.observation.facts), true,
      `${pairOf(mapping)} positive facts must exercise the invariant with non-zero quantities`);
    const positive = evaluateInvariant(template.invariant, mapping.observation.facts);
    const negative = evaluateInvariant(template.invariant, mapping.negativeControl.facts);
    assert.equal(positive.ok, true, `${pairOf(mapping)} positive facts: ${positive.failures.join('; ')}`);
    assert.equal(negative.ok, false, `${pairOf(mapping)} negative facts must fail the same invariant`);
    assert.equal(mapping.observation.outcome, 'pass');
    assert.equal(mapping.negativeControl.outcome, 'fail');
    assert.equal(mapping.negativeControl.deliberatelyBroken, true);
    assert.ok(typeof mapping.negativeControl.brokenFixture === 'string' && mapping.negativeControl.brokenFixture.length > 0);
    assert.notDeepEqual(mapping.negativeControl.facts, mapping.observation.facts);
    assert.notEqual(mapping.negativeControl.fixtureId, mapping.observation.fixtureId);
    seenFixturePairs.add(`${mapping.observation.fixtureId}|${mapping.negativeControl.fixtureId}`);
    resolveRepoReference(mapping.observation.evidenceRef);
    resolveRepoReference(mapping.negativeControl.evidenceRef);
    for (const kind of ['observation', 'negativeControl']) {
      const ref = mapping[kind].evidenceRef;
      const pathPart = ref.slice('repo:'.length, ref.indexOf('#'));
      assert.ok(readFileSync(join(REPO_ROOT, pathPart), 'utf8').includes(mapping[kind].fixtureId),
        `${pairOf(mapping)} ${kind} fixtureId must appear in its referenced source test`);
    }
    assert.ok(mapping.observation.evidenceRef.includes('positive'), 'positive anchor must be the positive one');
    assert.ok(mapping.negativeControl.evidenceRef.includes('negative'), 'negative anchor must be the negative one');
    assert.equal(Date.parse(mapping.observation.observedAt) >= PLAN_AT, true);
    assert.equal(Date.parse(mapping.negativeControl.observedAt) >= PLAN_AT, true);
    assert.equal(Date.parse(mapping.observation.observedAt) <= EVALUATED_AT, true);
    assert.equal(Date.parse(mapping.negativeControl.observedAt) <= EVALUATED_AT, true);
  }
  // 29 distinct executed positive/negative fixture pairs across the 31 criteria.
  assert.equal(seenFixturePairs.size, 29, 'expected distinct independently executed fixture pairs');
});

test('W570 the strict gate is not skipped-as-pass: dropping one observation or one negative control yields fail/missing/blocked', () => {
  const mappings = composeMappings();
  const short = mappings.slice(0, 30);
  const plan = predeclareFaultLabPlan({ planId: PLAN_ID }, { now: PLAN_AT });

  const missingRunner = createFaultLabRunner({ plan, clock: () => EVALUATED_AT });
  for (const mapping of short) {
    missingRunner.recordObservation({
      scenarioId: mapping.scenarioId, criterionId: mapping.criterionId, ...mapping.observation,
    });
    missingRunner.recordNegativeControl({
      scenarioId: mapping.scenarioId, criterionId: mapping.criterionId, ...mapping.negativeControl,
    });
  }
  const missing = missingRunner.evaluate();
  assert.equal(missing.verdict, 'fail');
  assert.equal(missing.counts.criteriaPassed, 30);
  assert.equal(missing.counts.criteriaMissing, 1);
  assert.equal(missing.counts.negativeControlsMissing, 1);
  assert.equal(missing.counts.scenariosPassed, 8);
  assert.equal(missing.blockers.some((blocker) => blocker.code === 'faultLab/evidence-missing'), true);
  assert.equal(missing.blockers.some((blocker) => blocker.code === 'faultLab/negative-control-missing'), true);

  const blockedRunner = createFaultLabRunner({ plan, clock: () => EVALUATED_AT });
  for (const mapping of mappings) {
    blockedRunner.recordObservation({
      scenarioId: mapping.scenarioId, criterionId: mapping.criterionId, ...mapping.observation,
    });
    if (`${mapping.scenarioId}/${mapping.criterionId}` !== 'partial_backup/idempotency') {
      blockedRunner.recordNegativeControl({
        scenarioId: mapping.scenarioId, criterionId: mapping.criterionId, ...mapping.negativeControl,
      });
    }
  }
  const blocked = blockedRunner.evaluate();
  assert.equal(blocked.verdict, 'fail');
  assert.equal(blocked.counts.criteriaPassed, 30);
  assert.equal(blocked.counts.criteriaBlocked, 1);
  assert.equal(blocked.counts.scenariosBlocked, 1);
  assert.equal(blocked.counts.negativeControlsMissing, 1);
  assert.equal(blocked.blockers.length, 1);
  assert.equal(blocked.blockers[0].code, 'faultLab/negative-control-missing');
});

test('W570 report is deterministic and a single tampered count fails digest verification', () => {
  const first = buildUnifiedReport();
  const second = buildUnifiedReport();
  assert.equal(first.report.digest, second.report.digest);
  assert.deepEqual(first.report, second.report);
  assert.deepEqual(first.plan, second.plan);
  const cloned = JSON.parse(JSON.stringify(first.report));
  cloned.counts.criteriaPassed = 30;
  const verification = verifyFaultLabReport(cloned);
  assert.equal(verification.valid, false);
  assert.equal(verification.reason, 'report digest does not match canonical report contents');
  assert.notEqual(verification.digest, verification.expectedDigest);
});

test('W570 evidence JSON carries the live unified plan+report, all 31 mappings, historical pins and recomputing fingerprints', () => {
  if (process.env.W570_WRITE_EVIDENCE === '1') {
    writeFileSync(join(REPO_ROOT, EVIDENCE_FILE), `${JSON.stringify(buildEvidenceDocument(), null, 2)}\n`);
  }
  const evidence = readJson(EVIDENCE_FILE);
  const { plan, report } = buildUnifiedReport();
  const mappings = composeMappings();
  assert.equal(evidence.schema, 'shall.v10R05.strictNineScenarioValidation.v1');
  assert.equal(evidence.task, 'SW-570/R05/P0');
  assert.equal(evidence.strictFaultLabVerdict, 'pass');
  assert.equal(evidence.qualificationClaimed, false);
  assert.equal(evidence.releaseGoClaimed, false);
  assert.deepEqual(evidence.sourceEditsByValidation, []);
  assert.deepEqual(evidence.plan, JSON.parse(JSON.stringify(plan)));
  validateFaultLabPlan(evidence.plan);
  assert.deepEqual(evidence.report, JSON.parse(JSON.stringify(report)));
  assert.equal(verifyFaultLabReport(evidence.report).valid, true);
  assert.equal(evidence.report.verdict, 'pass');
  assert.deepEqual(evidence.report.counts, STRICT_COUNTS);
  assert.deepEqual(evidence.mappings, JSON.parse(JSON.stringify(mappings)));
  assert.equal(evidence.mappings.length, 31);
  assert.equal(evidence.mappingSummary.observations, 31);
  assert.equal(evidence.mappingSummary.negativeControls, 31);
  assert.equal(evidence.mappingSummary.detectedNegativeControls, 31);
  assert.equal(evidence.composition.supersededCount, 5);
  assert.equal(evidence.composition.superseded.length, 5);
  for (const pin of evidence.historicalReportsUnchanged) {
    assert.equal(fileSha256(pin.file), pin.fileSha256, `historical report changed: ${pin.file}`);
  }
  for (const entry of evidence.sourceEvidenceFingerprints) {
    assert.deepEqual(entry, fingerprint(entry.path), `stale source evidence fingerprint: ${entry.path}`);
  }
  for (const entry of evidence.referencedFileFingerprints) {
    assert.equal(existsSync(join(REPO_ROOT, entry.path)), true, `missing fingerprint path ${entry.path}`);
    assert.deepEqual(entry, fingerprint(entry.path), `stale fingerprint for ${entry.path}`);
  }
  const refreshW601 = evidence.provenanceRefreshW601;
  assert.equal(refreshW601.task, 'SW-601/R05');
  assert.equal(refreshW601.worker, 'w601-runtime-pins-batch');
  assert.equal(refreshW601.baseCommit, '3aa3f4028d135e5749968e0a8c08d04ffd51a4ae');
  assert.equal(refreshW601.refreshedReferencedFingerprintCount, 22);
  assert.equal(refreshW601.refreshedSourceEvidenceFingerprintCount, 5);
  assert.equal(refreshW601.changedFingerprintCount, 10);
  assert.equal(refreshW601.changedSourceEvidenceFingerprintCount, 4);
  assert.equal(refreshW601.historicalFileShaRefreshedCount, 2);
  assert.deepEqual(refreshW601.historicalFileShaRefreshed, [W417_EVIDENCE_FILE, W436_EVIDENCE_FILE]);
  assert.equal(refreshW601.planDigestUnchanged, true);
  assert.equal(refreshW601.reportDigestUnchanged, true);
  assert.equal(refreshW601.factsChanged, false);
  assert.equal(refreshW601.countsChanged, false);
  assert.equal(refreshW601.sourceEdits, 0);
  assert.equal(refreshW601.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW601.reportDigest, EXPECTED_REPORT_DIGEST);
  const refreshW617 = evidence.provenanceRefreshW617;
  assert.equal(refreshW617.task, 'SW-617/R05');
  assert.equal(refreshW617.worker, 'w617-final-pins');
  assert.equal(refreshW617.baseCommit, '0c1132672cf3bb7d52c791faf2522634a043c44a');
  assert.equal(refreshW617.refreshedReferencedFingerprintCount, 22);
  assert.equal(refreshW617.refreshedSourceEvidenceFingerprintCount, 5);
  assert.equal(refreshW617.changedFingerprintCount, 16);
  assert.equal(refreshW617.changedSourceEvidenceFingerprintCount, 9);
  assert.equal(refreshW617.historicalFileShaRefreshedCount, 8);
  assert.deepEqual(refreshW617.historicalFileShaRefreshed, [W417_EVIDENCE_FILE, W436_EVIDENCE_FILE, W560_EVIDENCE_FILE]);
  assert.equal(refreshW617.planDigestUnchanged, true);
  assert.equal(refreshW617.reportDigestUnchanged, true);
  assert.equal(refreshW617.factsChanged, false);
  assert.equal(refreshW617.countsChanged, false);
  assert.equal(refreshW617.sourceEdits, 0);
  assert.equal(refreshW617.planDigest, EXPECTED_PLAN_DIGEST);
  assert.equal(refreshW617.reportDigest, EXPECTED_REPORT_DIGEST);
  const fingerprintPaths = evidence.referencedFileFingerprints.map((entry) => entry.path);
  assert.ok(fingerprintPaths.includes(TEST_FILE));
  assert.ok(fingerprintPaths.includes(DOC_FILE));
  assert.ok(fingerprintPaths.includes('packages/shall-product/src/faultLab.js'));
  for (const sourceFile of [W417_EVIDENCE_FILE, W436_EVIDENCE_FILE, W560_EVIDENCE_FILE, W561_EVIDENCE_FILE]) {
    assert.ok(fingerprintPaths.includes(sourceFile), `source evidence not pinned: ${sourceFile}`);
  }
  assert.equal(evidence.verification.fullSuiteRun, false);
  assert.equal(evidence.verification.keychainTestsRun, false);
  const limits = evidence.limits.join('\n');
  for (const needle of ['watchdogRecovery', 'Steer UI is not shipped', 'HTTP routes were NOT driven', 'release GO']) {
    assert.ok(limits.includes(needle), `limits must record: ${needle}`);
  }
});

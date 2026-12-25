// IMM-02 — release/delivery evidence-gate precondition helper.
// Synthetic in-memory KV only; reuses the real evidenceGate core through the
// goal evidence gate producer (no network, no real credentials, no spend).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { digestEvidenceRecord } from '../../../packages/shall-product/src/evidenceGate.js';
import {
  goalEvidenceCriterionId,
  produceGoalEvidenceGate,
} from '../../../packages/shall-product/src/goalEvidenceGate.js';
import {
  RELEASE_EVIDENCE_GATE_CODES,
  RELEASE_EVIDENCE_GATE_PRECONDITION_SCHEMA,
  evaluateReleaseEvidenceGatePrecondition,
  loadGoalEvidenceGateBundles,
} from '../src/evidenceGateReleasePrecondition.js';

const NOW_MS = Date.parse('2026-12-22T10:00:00.000Z');
const DISPATCH_AT = NOW_MS + 60_000;
const OBSERVED_AT = DISPATCH_AT + 60_000;
const REVIEWED_AT = OBSERVED_AT + 60_000;
const EVALUATED_AT = REVIEWED_AT + 60_000;
const MAX_AGE_MS = 60 * 60 * 1000;
const SOURCE = 'sha256:release-source-candidate-a';
const INTEGRATION_ID = 'release-integration-a';

function kvDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)');
  return db;
}

function goalView() {
  return {
    id: 'goal_release_1',
    revision: { number: 1, contentHash: 'hash-release-revision-1' },
    acceptanceCriteria: [{ id: 'crit_a' }, { id: 'crit_b' }],
  };
}

function binding() {
  return {
    sourceDigest: SOURCE,
    dependencies: [{ name: 'node', version: '24.15.0' }],
    model: { name: 'fixture-model', version: '1' },
    dataset: { name: 'synthetic', version: '1' },
    policy: { name: 'release-policy', version: '1' },
    build: { id: 'release-build-a' },
    environment: { os: 'synthetic', arch: 'temp' },
  };
}

function planInput() {
  return {
    dispatchAt: DISPATCH_AT, maxAgeMs: MAX_AGE_MS, requiredDomains: ['correctness'],
    declaredChangedFiles: ['src/a.js'],
    criteria: [
      { id: 'crit_a', title: 'Criterion A', domain: 'correctness', risk: 'high', threshold: { metric: 'passRate', comparator: 'gte', value: 1 }, test: { command: 'test a', version: '1' } },
      { id: 'crit_b', title: 'Criterion B', domain: 'correctness', risk: 'high', threshold: { metric: 'passRate', comparator: 'gte', value: 1 }, test: { command: 'test b', version: '1' } },
    ],
  };
}

function gateRecords() {
  const b = binding();
  const evidence = ['crit_a', 'crit_b'].map((id) => ({
    id: `ev-${id}`, criterionId: goalEvidenceCriterionId(id), implementerId: 'worker-release',
    outcome: 'passed', observedAt: OBSERVED_AT, binding: b,
    test: { command: `test ${id === 'crit_a' ? 'a' : 'b'}`, version: '1' }, metrics: { passRate: 1 },
    integrated: true, integrationId: INTEGRATION_ID,
  }));
  const reviews = evidence.map((record) => ({
    id: `review-${record.id}`, reviewerId: 'independent-reviewer', criterionId: record.criterionId,
    evidenceId: record.id, evidenceDigest: digestEvidenceRecord(record), candidateDigest: SOURCE,
    verdict: 'approved', reviewedAt: REVIEWED_AT,
  }));
  return { b, evidence, reviews };
}

function candidate() {
  return { id: 'release-candidate-a', sourceDigest: SOURCE, integrated: true, integrationId: INTEGRATION_ID, actualChangedFiles: ['src/a.js'] };
}

test('IMM-02 release precondition: pass only for a sealed gate bound to the exact candidate source at the evaluation clock', () => {
  const db = kvDb();
  try {
    const { b, evidence, reviews } = gateRecords();
    const produced = produceGoalEvidenceGate({
      db, goal: goalView(), now: NOW_MS, evaluatedAt: EVALUATED_AT, planInput: planInput(),
      candidate: candidate(), currentBinding: b, evidence, reviews, waivers: [],
    });
    assert.equal(produced.verdict, 'pass');
    const loaded = loadGoalEvidenceGateBundles(db);
    assert.equal(loaded.bundles.length, 1);
    assert.equal(loaded.bundles[0].goalId, 'goal_release_1');

    const ok = evaluateReleaseEvidenceGatePrecondition({ db, now: EVALUATED_AT, expectedSourceDigest: SOURCE });
    assert.equal(ok.schema, RELEASE_EVIDENCE_GATE_PRECONDITION_SCHEMA);
    assert.equal(ok.allowed, true);
    assert.equal(ok.verdict, 'pass');
    assert.deepEqual(ok.passingGoalIds, ['goal_release_1']);
    assert.equal(ok.evaluated[0].verdict, 'pass');
    assert.match(ok.evaluated[0].reportDigest, /^sha256:[0-9a-f]{64}$/);

    // Other candidate source -> explicit source mismatch, never a pass.
    const wrongSource = evaluateReleaseEvidenceGatePrecondition({ db, now: EVALUATED_AT, expectedSourceDigest: 'sha256:other-source' });
    assert.equal(wrongSource.allowed, false);
    assert.equal(wrongSource.code, RELEASE_EVIDENCE_GATE_CODES.sourceMismatch);

    // Evidence older than the plan maxAge no longer passes (re-evaluated at now).
    const expired = evaluateReleaseEvidenceGatePrecondition({ db, now: OBSERVED_AT + MAX_AGE_MS + 1000, expectedSourceDigest: SOURCE });
    assert.equal(expired.allowed, false);
    assert.equal(expired.code, RELEASE_EVIDENCE_GATE_CODES.blocked);
    assert.ok(expired.blockers.some((blocker) => blocker.detail === 'evidence_expired'));

    // A different goal filter does not borrow the passing bundle.
    const otherGoal = evaluateReleaseEvidenceGatePrecondition({ db, now: EVALUATED_AT, goalId: 'goal_other', expectedSourceDigest: SOURCE });
    assert.equal(otherGoal.allowed, false);
    assert.equal(otherGoal.code, RELEASE_EVIDENCE_GATE_CODES.required);
  } finally { db.close(); }
});

test('IMM-02 release precondition: missing, blocked and corrupt gate state fail closed with explicit codes', () => {
  const empty = kvDb();
  try {
    const missing = evaluateReleaseEvidenceGatePrecondition({ db: empty, now: EVALUATED_AT, expectedSourceDigest: SOURCE });
    assert.equal(missing.allowed, false);
    assert.equal(missing.code, RELEASE_EVIDENCE_GATE_CODES.required);
  } finally { empty.close(); }

  const db = kvDb();
  try {
    // Blocked: negative control that PASSED cannot satisfy the criterion.
    const { b, evidence, reviews } = gateRecords();
    const badEvidence = evidence.map((record, index) => index === 0
      ? { ...record, negativeControls: undefined }
      : record);
    // Produce with a failing threshold instead: cleanest blocked pure gate.
    badEvidence[0] = { ...badEvidence[0], metrics: { passRate: 0 } };
    const blocked = produceGoalEvidenceGate({
      db, goal: goalView(), now: NOW_MS, evaluatedAt: EVALUATED_AT, planInput: planInput(),
      candidate: candidate(), currentBinding: b, evidence: badEvidence,
      reviews: badEvidence.map((record, index) => ({
        ...reviews[index], evidenceDigest: digestEvidenceRecord(record),
      })), waivers: [],
    });
    assert.equal(blocked.verdict, 'blocked');
    const result = evaluateReleaseEvidenceGatePrecondition({ db, now: EVALUATED_AT, expectedSourceDigest: SOURCE });
    assert.equal(result.allowed, false);
    assert.equal(result.code, RELEASE_EVIDENCE_GATE_CODES.blocked);
    assert.ok(result.blockers.some((blocker) => blocker.detail === 'threshold_not_met'));

    // Corrupt stored JSON is invalid, not silently ignored.
    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key LIKE ?').run('{oops', 'goal.evidenceGate.v1.%');
    const corrupt = evaluateReleaseEvidenceGatePrecondition({ db, now: EVALUATED_AT, expectedSourceDigest: SOURCE });
    assert.equal(corrupt.allowed, false);
    assert.equal(corrupt.code, RELEASE_EVIDENCE_GATE_CODES.invalid);
    assert.equal(corrupt.corrupted.length, 1);
  } finally { db.close(); }
});

test('IMM-02 release precondition: injected gateBundles and no-store input are supported without touching a database', () => {
  const db = kvDb();
  try {
    const { b, evidence, reviews } = gateRecords();
    const produced = produceGoalEvidenceGate({
      db, goal: goalView(), now: NOW_MS, evaluatedAt: EVALUATED_AT, planInput: planInput(),
      candidate: candidate(), currentBinding: b, evidence, reviews, waivers: [],
    });
    const viaInjected = evaluateReleaseEvidenceGatePrecondition({
      gateBundles: [{ goalId: 'goal_release_1', bundle: produced.bundle }],
      now: EVALUATED_AT, expectedSourceDigest: SOURCE,
    });
    assert.equal(viaInjected.allowed, true);

    const noStore = evaluateReleaseEvidenceGatePrecondition({ gateBundles: [], now: EVALUATED_AT });
    assert.equal(noStore.allowed, false);
    assert.equal(noStore.code, RELEASE_EVIDENCE_GATE_CODES.required);
  } finally { db.close(); }
});

// V7.1 P1-07 (SW-393) — read-only SQLite -> lifecycle scorecard adapter.
//
// Every test uses a temp SQLite file migrated with the REAL 70-migration
// shall-store schema (migrate() applies 67 files) and synthetic lifecycle /
// integration-state documents inserted into workforce_settings. No real
// owner data, provider, network, route, scheduler or repository is touched.
// The fixtures use synthetic sentinel text and secret-shaped markers only to
// prove the content-free projection; they are not credentials.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../../../packages/shall-store/src/migrate.js';
import {
  SCORECARD_SQLITE_ADAPTER_INPUT_SCHEMA,
  SCORECARD_SQLITE_ADAPTER_SCHEMA,
  SCORECARD_SQLITE_ADAPTER_VERSION,
  SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY,
  SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA,
  SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX,
  SCORECARD_SQLITE_LIFECYCLE_SCHEMA,
  SCORECARD_SQLITE_LIFECYCLE_VERSION,
  SCORECARD_SQLITE_LIMITATIONS,
  SCORECARD_SQLITE_PROVENANCE_SCHEMA,
  SCORECARD_SQLITE_SOURCES_SCHEMA,
  SCORECARD_SQLITE_SOURCES_VERSION,
  ScorecardSqliteAdapterError,
  buildScorecardFromSqlite,
  buildScorecardSqliteBundle,
  loadScorecardSqliteSources,
  mapScorecardSqliteInput,
  sanitizeScorecardCostReceipts,
  sanitizeScorecardIntegrationState,
  sanitizeScorecardLifecycleDoc,
} from '../src/scorecardSqliteAdapter.js';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const BASE_MS = Date.parse('2026-12-23T00:00:00.000Z');
const T = (minutes) => new Date(BASE_MS + minutes * 60_000).toISOString();
const NOW = T(60);

const RUN_DELIVERED = 'lr_w393_delivered';
const RUN_FAILED = 'lr_w393_integration_failed';
const RUN_PENDING = 'lr_w393_pending_review';
const RUN_UNRECORDABLE = 'lr_w393_unrecordable';

const CAND_DELIVERED = 'cand_w393_delivered';
const CAND_FAILED = 'cand_w393_integration_failed';
const CAND_OTHER = 'cand_w393_unrelated_sentinel';

const REPO = '/repos/w393-synthetic';
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_I = 'c'.repeat(40);

const SENTINELS = Object.freeze([
  'W393_TITLE_SENTINEL', 'W393_GOAL_SENTINEL', 'W393_TASK_TITLE_SENTINEL',
  'W393_INSTRUCTIONS_SENTINEL', 'W393_FINDING_STATEMENT_SENTINEL',
  'W393_EVIDENCE_REASON_SENTINEL', 'W393_RECEIPT_ERROR_SENTINEL',
  'W393_QUEUE_TITLE_SENTINEL', 'W393_CHANGED_FILE_SENTINEL',
  'W393_BUNDLE_SENTINEL', 'W393_OTHER_QUEUE_SENTINEL', 'W393_COST_NOTE_SENTINEL',
]);
const SECRET_MARKER = 'w393syntheticsecret0001';
const COST_SECRET_MARKER = 'w393syntheticsecret0002';

const LABELS = Object.freeze({
  taskType: 'coding',
  difficultyBucket: 'standard',
  sensitivity: 'synthetic',
  policyArm: 'candidate',
});
const POLICY = Object.freeze({ minSamples: 1 });
const BASE_OPTIONS = Object.freeze({ labels: LABELS, policy: POLICY, now: NOW });

function criteria() {
  return [
    {
      id: 'crit-artifact',
      statement: `artifact matches the accepted sha api_key=${SECRET_MARKER}`,
      verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: 'd'.repeat(64) },
    },
    {
      id: 'crit-tests',
      statement: 'the feature-tests check exits zero',
      verification: { type: 'test', name: 'feature-tests', command: 'node test.mjs', expectExitCode: 0 },
    },
  ];
}

function workerReceipt(overrides = {}) {
  return {
    id: 'lrc_w393_work_1', at: T(8), kind: 'prompt_outcome', phase: 'implement',
    taskId: 'task-impl', attempt: 1, promptId: 'pr_w393_1', promptStatus: 'completed', accepted: true,
    provider: 'fixture-provider', model: 'fixture-coder-v1', workerOwner: 'worker-w393',
    errorSummary: 'W393_RECEIPT_ERROR_SENTINEL', outputDigest: 'W393_OUTPUT_DIGEST_SENTINEL',
    ...overrides,
  };
}

function deliveredDoc() {
  return {
    schema: SCORECARD_SQLITE_LIFECYCLE_SCHEMA, version: 1, runId: RUN_DELIVERED,
    correlationId: 'corr-w393-delivered', revision: 33, createdAt: T(0), updatedAt: T(30),
    status: 'delivered', planRevision: 1,
    title: 'W393_TITLE_SENTINEL',
    goal: { id: 'goal-w393', revision: 'g1', statement: 'W393_GOAL_SENTINEL' },
    tasks: [{
      id: 'task-impl', title: 'W393_TASK_TITLE_SENTINEL', instructions: 'W393_INSTRUCTIONS_SENTINEL',
      role: 'engineer', identity: 'engineer-w393', attempt: 2,
      acceptanceCriteria: criteria(),
      outcome: { outputDigest: 'W393_OUTPUT_DIGEST_SENTINEL' },
    }],
    review: { role: 'reviewer', identity: 'reviewer-w393' },
    events: [
      { seq: 1, at: T(0), type: 'run_planned', planRevision: 1 },
      { seq: 2, at: T(5), type: 'task_dispatch_intent', taskId: 'task-impl', attempt: 1, planRevision: 1, phase: 'implement' },
      { seq: 6, at: T(20), type: 'task_dispatch_intent', taskId: 'task-impl', attempt: 2, planRevision: 1, phase: 'correction' },
      { seq: 9, at: T(28), type: 'integration_delivered', candidateId: CAND_DELIVERED, integratedSha: SHA_I, verifiedRefSha: SHA_I },
    ],
    receipts: [
      workerReceipt(),
      {
        id: 'lrc_w393_review_1', at: T(12), kind: 'prompt_outcome', phase: 'review', attempt: 1,
        promptStatus: 'completed', accepted: true, verdict: 'defect', findingsCount: 1,
        reviewerIdentity: 'reviewer-w393', reviewerRole: 'reviewer', evidenceDigest: 'sha256:def',
        provider: 'fixture-review-provider', model: 'fixture-reviewer-v1',
      },
      workerReceipt({
        id: 'lrc_w393_work_2', at: T(22), phase: 'correction', attempt: 2, promptId: 'pr_w393_2',
      }),
      {
        id: 'lrc_w393_review_2', at: T(26), kind: 'prompt_outcome', phase: 'review', attempt: 2,
        promptStatus: 'completed', accepted: true, verdict: 'pass', findingsCount: 0,
        reviewerIdentity: 'reviewer-w393', reviewerRole: 'reviewer', evidenceDigest: 'sha256:def',
        provider: 'fixture-review-provider', model: 'fixture-reviewer-v1',
      },
    ],
    evidence: [
      { id: 'le_w393_1', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 1, criterionId: 'crit-artifact', satisfied: false, stale: false, reason: 'W393_EVIDENCE_REASON_SENTINEL' },
      { id: 'le_w393_2', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 1, criterionId: 'crit-tests', satisfied: true, stale: false, reason: 'W393_EVIDENCE_REASON_SENTINEL' },
      { id: 'le_w393_3', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 2, criterionId: 'crit-artifact', satisfied: true, stale: false },
      { id: 'le_w393_4', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 2, criterionId: 'crit-tests', satisfied: true, stale: false },
    ],
    findings: [{
      id: 'fd-w393-1', taskId: 'task-impl', criterionId: 'crit-artifact', attempt: 1,
      stale: false, statement: 'W393_FINDING_STATEMENT_SENTINEL', severity: 'high', status: 'resolved',
    }],
    integration: {
      candidateId: CAND_DELIVERED, candidateSha: SHA_A, baseSha: SHA_B, repository: REPO,
      targetBranch: 'main', checks: ['feature-tests'], phase: 'delivered', integratedSha: SHA_I,
      lastOutcome: { type: 'integration_delivered', status: 'integrated' },
    },
    delivery: {
      status: 'delivered', integratedSha: SHA_I, verifiedRefSha: SHA_I, candidateId: CAND_DELIVERED,
      repository: REPO, targetBranch: 'main', checks: [{ name: 'feature-tests', passed: true }],
    },
  };
}

function failedIntegrationDoc() {
  const doc = deliveredDoc();
  doc.runId = RUN_FAILED;
  doc.correlationId = 'corr-w393-failed';
  doc.status = 'ready_for_integration';
  doc.tasks[0].attempt = 1;
  doc.tasks[0].acceptanceCriteria = criteria();
  doc.events = [
    { seq: 1, at: T(0), type: 'run_planned', planRevision: 1 },
    { seq: 2, at: T(5), type: 'task_dispatch_intent', taskId: 'task-impl', attempt: 1, planRevision: 1, phase: 'implement' },
    { seq: 8, at: T(20), type: 'integration_blocked', code: 'combined_check_failed' },
  ];
  doc.receipts = [
    workerReceipt(),
    {
      id: 'lrc_w393_review_pass', at: T(12), kind: 'prompt_outcome', phase: 'review', attempt: 1,
      promptStatus: 'completed', accepted: true, verdict: 'pass', findingsCount: 0,
      reviewerIdentity: 'reviewer-w393', reviewerRole: 'reviewer', evidenceDigest: 'sha256:pass',
      provider: 'fixture-review-provider', model: 'fixture-reviewer-v1',
    },
  ];
  doc.evidence = [
    { id: 'le_f_1', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 1, criterionId: 'crit-artifact', satisfied: true, stale: false },
    { id: 'le_f_2', source: 'review', phase: 'review', taskId: 'task-impl', attempt: 1, criterionId: 'crit-tests', satisfied: true, stale: false },
  ];
  doc.findings = [];
  doc.integration = {
    candidateId: CAND_FAILED, candidateSha: SHA_A, baseSha: SHA_B, repository: REPO,
    targetBranch: 'main', checks: ['feature-tests'], phase: 'blocked',
    lastOutcome: { type: 'integration_blocked', code: 'combined_check_failed' },
  };
  doc.delivery = null;
  return doc;
}

function pendingReviewDoc() {
  return {
    schema: SCORECARD_SQLITE_LIFECYCLE_SCHEMA, version: 1, runId: RUN_PENDING,
    correlationId: 'corr-w393-pending', revision: 5, createdAt: T(0), updatedAt: T(10),
    status: 'review', planRevision: 1,
    tasks: [{
      id: 'task-impl', role: 'engineer', identity: 'engineer-w393', attempt: 1,
      acceptanceCriteria: criteria(),
    }],
    review: { role: 'reviewer', identity: 'reviewer-w393' },
    events: [
      { seq: 1, at: T(0), type: 'run_planned', planRevision: 1 },
      { seq: 2, at: T(5), type: 'task_dispatch_intent', taskId: 'task-impl', attempt: 1, planRevision: 1, phase: 'implement' },
    ],
    receipts: [workerReceipt()],
    evidence: [],
    findings: [],
    integration: null,
    delivery: null,
  };
}

function unrecordableDoc() {
  const doc = pendingReviewDoc();
  doc.runId = RUN_UNRECORDABLE;
  doc.correlationId = 'corr-w393-unrecordable';
  doc.receipts = [workerReceipt({ provider: null, model: null })];
  return doc;
}

function deliveredCandidate() {
  return {
    schema: 'shall.integrationQueue.candidate.v1', id: CAND_DELIVERED, queueKey: 'queue-w393-delivered',
    title: 'W393_QUEUE_TITLE_SENTINEL', submittedSha: SHA_A, candidateSha: SHA_A, baseSha: SHA_B,
    originBaseSha: SHA_B, changedFiles: ['W393_CHANGED_FILE_SENTINEL.js'], resourceKeys: ['W393_RESOURCE_SENTINEL'],
    author: { id: 'W393_AUTHOR_SENTINEL' }, status: 'integrated', attempts: 1,
    validation: {
      status: 'passed', stage: 'combined_checks', at: T(26),
      candidateSha: SHA_A, baseSha: SHA_B, integratedSha: SHA_I,
      checks: [{ name: 'feature-tests', passed: true }],
    },
    integrated: {
      candidateSha: SHA_A, baseSha: SHA_B, integratedSha: SHA_I,
      checks: [{ name: 'feature-tests', passed: true }], verifiedAt: T(28), writerId: 'integration-writer', token: 1, attempt: 1,
    },
    conflict: null,
  };
}

function failedCandidate() {
  return {
    schema: 'shall.integrationQueue.candidate.v1', id: CAND_FAILED, queueKey: 'queue-w393-failed',
    title: 'W393_QUEUE_TITLE_SENTINEL', submittedSha: SHA_A, candidateSha: SHA_A, baseSha: SHA_B,
    changedFiles: ['W393_CHANGED_FILE_SENTINEL.js'], status: 'conflict', attempts: 1,
    validation: {
      status: 'failed', stage: 'combined_checks', code: 'combined_check_failed',
      checks: [{ name: 'feature-tests', passed: false }],
    },
    integrated: null,
    conflict: { code: 'combined_check_failed', at: T(20) },
  };
}

function integrationState() {
  return {
    schema: SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA, version: 1,
    queue: {
      schema: 'shall.integrationQueue.state.v1', version: 1,
      queues: {
        'queue-w393-delivered': {
          key: 'queue-w393-delivered',
          target: { repository: REPO, targetBranch: 'main' },
          candidates: { [CAND_DELIVERED]: deliveredCandidate() },
        },
        'queue-w393-failed': {
          key: 'queue-w393-failed',
          target: { repository: REPO, targetBranch: 'main' },
          candidates: { [CAND_FAILED]: failedCandidate() },
        },
        'queue-w393-other': {
          key: 'queue-w393-other',
          target: { repository: '/repos/w393-other-sentinel', targetBranch: 'other' },
          candidates: { [CAND_OTHER]: { status: 'integrated', title: 'W393_OTHER_QUEUE_SENTINEL' } },
        },
      },
    },
    bindings: {
      [RUN_DELIVERED]: {
        schema: 'shall.v7Lifecycle.integration.binding.v1', runId: RUN_DELIVERED,
        correlationId: 'corr-w393-delivered', repository: REPO, targetBranch: 'main',
        candidateId: CAND_DELIVERED, candidateSha: SHA_A, baseSha: SHA_B, checks: ['feature-tests'],
        changedFiles: ['W393_CHANGED_FILE_SENTINEL.js'], bundle: 'W393_BUNDLE_SENTINEL',
        writerId: 'integration-writer', ownershipToken: 1,
      },
      [RUN_FAILED]: {
        schema: 'shall.v7Lifecycle.integration.binding.v1', runId: RUN_FAILED,
        correlationId: 'corr-w393-failed', repository: REPO, targetBranch: 'main',
        candidateId: CAND_FAILED, candidateSha: SHA_A, baseSha: SHA_B, checks: ['feature-tests'],
        changedFiles: ['W393_CHANGED_FILE_SENTINEL.js'], bundle: 'W393_BUNDLE_SENTINEL',
      },
    },
    targetChecks: { W393_TARGET_CHECK_SENTINEL: true },
    updatedAt: T(30),
  };
}

function createFixtureDb(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w393-scorecard-sqlite-'));
  const dbPath = join(dir, 'scorecard.db');
  const db = new DatabaseSync(dbPath);
  let applied;
  try {
    db.exec('PRAGMA journal_mode = WAL');
    applied = migrate(db);
    // Keep the read-only byte assertion exact (no WAL/shm sidecars).
    db.exec('PRAGMA journal_mode = DELETE');
  } finally {
    db.close();
  }
  assert.equal(applied.length, 70, 'the real schema must apply all 70 migrations');

  const docs = options.docs ?? [deliveredDoc(), failedIntegrationDoc(), pendingReviewDoc(), unrecordableDoc()];
  const writer = new DatabaseSync(dbPath);
  try {
    const insert = writer.prepare('INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)');
    for (const doc of docs) insert.run(SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + doc.runId, JSON.stringify(doc), doc.updatedAt ?? NOW);
    if (options.integrationState !== null) {
      const state = options.integrationState ?? integrationState();
      insert.run(SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, JSON.stringify(state), NOW);
    }
  } finally {
    writer.close();
  }
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return { dir, dbPath, applied };
}

function fileSha(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function assertAdapterError(fn, code) {
  assert.throws(fn, (error) => error instanceof ScorecardSqliteAdapterError && error.code === code,
    `expected ScorecardSqliteAdapterError(${code})`);
}

test('scorecard SQLite adapter exports are stable and document its honest limits', () => {
  assert.equal(SCORECARD_SQLITE_ADAPTER_SCHEMA, 'shall.scorecardSqliteAdapter.v1');
  assert.equal(SCORECARD_SQLITE_ADAPTER_VERSION, 1);
  assert.equal(SCORECARD_SQLITE_SOURCES_SCHEMA, 'shall.scorecardSqliteAdapter.sources.v1');
  assert.equal(SCORECARD_SQLITE_SOURCES_VERSION, 1);
  assert.equal(SCORECARD_SQLITE_ADAPTER_INPUT_SCHEMA, 'shall.scorecardSqliteAdapter.input.v1');
  assert.equal(SCORECARD_SQLITE_PROVENANCE_SCHEMA, 'shall.scorecardSqliteAdapter.provenance.v1');
  assert.equal(SCORECARD_SQLITE_LIFECYCLE_SCHEMA, 'shall.v7Lifecycle.run.v1');
  assert.equal(SCORECARD_SQLITE_LIFECYCLE_VERSION, 1);
  assert.equal(SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA, 'shall.v7Lifecycle.integration.state.v1');
  assert.equal(SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX, 'v7.lifecycle.run.');
  assert.equal(SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY, 'v7.lifecycle.integration.state');
  for (const fn of [loadScorecardSqliteSources, mapScorecardSqliteInput, buildScorecardSqliteBundle, buildScorecardFromSqlite]) {
    assert.equal(typeof fn, 'function');
  }
  assert.ok(SCORECARD_SQLITE_LIMITATIONS.length >= 5);
  assert.ok(SCORECARD_SQLITE_LIMITATIONS.some((line) => line.includes('no scorecard cost receipt')));
  assert.ok(SCORECARD_SQLITE_LIMITATIONS.some((line) => line.includes('Caller labels')));
});

test('loader reads the real 70-migration workforce_settings rows into frozen, sanitized adapter inputs', (t) => {
  const { dbPath } = createFixtureDb(t);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let sources;
  try {
    sources = loadScorecardSqliteSources(db, RUN_DELIVERED);
  } finally {
    db.close();
  }
  assert.equal(sources.schema, SCORECARD_SQLITE_SOURCES_SCHEMA);
  assert.equal(sources.version, 1);
  assert.equal(sources.readOnly, true);
  assert.equal(sources.runId, RUN_DELIVERED);
  assert.equal(sources.lifecycleDoc.schema, 'shall.v7Lifecycle.run.v1');
  assert.equal(sources.lifecycleDoc.version, 1);
  assert.equal(sources.lifecycleDoc.planRevision, 1);
  assert.equal(sources.lifecycleDoc.status, 'delivered');
  assert.equal(sources.lifecycleDoc.tasks.length, 1);
  assert.equal(sources.lifecycleDoc.events.length, 4, 'only adapter-read event types are kept');
  assert.equal(sources.lifecycleDoc.receipts.length, 4);
  assert.equal(sources.lifecycleDoc.evidence.length, 4);
  assert.equal(sources.lifecycleDoc.findings.length, 1);
  assert.equal(sources.lifecycleDoc.tasks[0].attempt, 2);
  assert.equal(sources.lifecycleDoc.review.identity, 'reviewer-w393');
  assert.equal(sources.lifecycleDoc.integration.candidateId, CAND_DELIVERED);
  assert.equal(sources.lifecycleDoc.delivery.integratedSha, SHA_I);
  assert.equal(sources.integrationState.schema, SCORECARD_SQLITE_INTEGRATION_STATE_SCHEMA);
  assert.equal(sources.integrationState.bindings[RUN_DELIVERED].candidateId, CAND_DELIVERED);
  assert.deepEqual(Object.keys(sources.integrationState.queue.queues), ['queue-w393-delivered'],
    'queues for other candidates are dropped');
  assert.deepEqual(sources.costReceipts, []);

  assert.equal(sources.provenance.schema, SCORECARD_SQLITE_PROVENANCE_SCHEMA);
  assert.equal(sources.provenance.readOnly, true);
  assert.equal(sources.provenance.lifecycle.found, true);
  assert.equal(sources.provenance.lifecycle.sha256, sha256(JSON.stringify(deliveredDoc())));
  assert.equal(sources.provenance.lifecycle.bytes, Buffer.byteLength(JSON.stringify(deliveredDoc()), 'utf8'));
  assert.equal(sources.provenance.integration.found, true);
  assert.equal(sources.provenance.integration.bindingFound, true);
  assert.equal(sources.provenance.integration.candidateMatched, true);
  assert.equal(sources.provenance.costReceipts.source, 'absent');
  assert.equal(sources.provenance.costReceipts.count, 0);

  assert.equal(Object.isFrozen(sources), true);
  assert.equal(Object.isFrozen(sources.lifecycleDoc), true);
  assert.equal(Object.isFrozen(sources.lifecycleDoc.tasks[0]), true);
  assert.equal(Object.isFrozen(sources.integrationState), true);

  // Content-free projection: prose fields are not carried at all.
  for (const dropped of ['title', 'goal']) assert.equal(Object.prototype.hasOwnProperty.call(sources.lifecycleDoc, dropped), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sources.lifecycleDoc.tasks[0], 'title'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sources.lifecycleDoc.tasks[0], 'instructions'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sources.lifecycleDoc.findings[0], 'statement'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sources.lifecycleDoc.evidence[0], 'reason'), false);

  const serialized = JSON.stringify(sources);
  for (const sentinel of SENTINELS) assert.equal(serialized.includes(sentinel), false, `sentinel leaked: ${sentinel}`);
  assert.equal(serialized.includes(SECRET_MARKER), false, 'secret-shaped marker in a criterion statement must be redacted');
  assert.ok(serialized.includes('[REDACTED]'));
});

test('delivered-after-correction lifecycle: real outcomes through the ledger/report and corroborated delivery', (t) => {
  const { dbPath } = createFixtureDb(t);
  const bundle = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, BASE_OPTIONS);
  assert.equal(bundle.schema, SCORECARD_SQLITE_ADAPTER_SCHEMA);
  assert.equal(bundle.version, SCORECARD_SQLITE_ADAPTER_VERSION);
  assert.equal(bundle.readOnly, true);
  assert.equal(bundle.result.schema, 'shall.scorecardOutcomeAdapter.v1');
  assert.equal(bundle.result.source.runId, RUN_DELIVERED);

  const attempts = bundle.result.attempts;
  assert.equal(attempts.length, 2);
  assert.equal(attempts[0].state, 'rejected');
  assert.equal(attempts[0].recordable, true);
  assert.equal(attempts[0].outcome.independentAcceptance, 'reject');
  assert.deepEqual(attempts[0].outcome.regressions, ['fd-w393-1']);
  assert.equal(attempts[0].modelVersion, 'fixture-coder-v1');
  assert.equal(attempts[0].provider, 'fixture-provider');

  assert.equal(attempts[1].state, 'verified');
  assert.equal(attempts[1].recordable, true);
  assert.equal(attempts[1].acceptedByReview, true);
  assert.equal(attempts[1].outcome.independentAcceptance, 'accept');
  assert.equal(attempts[1].outcome.reviewer, 'reviewer-w393');
  assert.equal(attempts[1].outcome.userAcceptance, 'unknown');
  assert.equal(attempts[1].retryOf, attempts[0].attemptId);
  assert.equal(attempts[1].retries, 1);

  assert.deepEqual(bundle.result.summary, {
    taskCount: 1, acceptanceCount: 1, attemptCount: 2, recordableAttempts: 2,
    unrecordableAttempts: 0, verified: 1, rejected: 1, pending: 0, failed: 0,
    completedAttempts: 2, costReceiptFailures: 0, unpricedAttempts: 2,
  });
  assert.equal(bundle.result.attemptInputs.length, 2);
  assert.equal(bundle.result.completionInputs.length, 2);
  assert.equal(bundle.result.completionInputs[0].independentAcceptance, 'reject');
  assert.equal(bundle.result.completionInputs[1].independentAcceptance, 'accept');

  assert.equal(bundle.result.delivery.verified, true);
  assert.equal(bundle.result.delivery.state, 'verified');
  assert.deepEqual(bundle.result.delivery.reasons, []);
  assert.equal(bundle.result.delivery.corroboratedByIntegrationState, true);
  assert.equal(bundle.result.delivery.candidateId, CAND_DELIVERED);
  assert.equal(bundle.result.delivery.integratedSha, SHA_I);
  assert.deepEqual(bundle.result.delivery.requiredChecks, ['feature-tests']);
  assert.deepEqual(bundle.result.delivery.checks, [{ name: 'feature-tests', passed: true }]);

  assert.equal(bundle.ledger.schema, 'shall.adaptiveRouting.scorecardLedger.v1');
  assert.equal(Object.keys(bundle.ledger.acceptances).length, 1);
  assert.equal(Object.keys(bundle.ledger.attempts).length, 2);
  assert.equal(bundle.report.schema, 'shall.adaptiveRouting.scorecardReport.v1');
  assert.equal(bundle.report.generatedAt, NOW);
  assert.equal(bundle.report.totals.attempts, 2);
  assert.equal(bundle.report.totals.verifiedOutcomes, 1);
  assert.equal(bundle.report.totals.rejectedOutcomes, 1);
  assert.equal(bundle.report.groups.length, 1);
  assert.equal(bundle.report.groups[0].series[0].cost.totalCostMinor, null, 'no cost receipt -> unpriced/null, never zero');
  assert.equal(bundle.report.groups[0].series[0].cost.costComplete, false);
  assert.ok(bundle.report.groups[0].series[0].flags.includes('unpriced_not_free'));

  assert.deepEqual(Object.keys(bundle.inputs).sort(), ['costReceipts', 'integrationState', 'labels', 'lifecycleDoc', 'now', 'policy']);
  assert.equal(bundle.inputs.now, NOW);
  assert.equal(bundle.inputs.labels, LABELS);
  assert.deepEqual(bundle.inputs.policy, POLICY);

  assert.equal(Object.isFrozen(bundle), true);
  assert.equal(Object.isFrozen(bundle.result), true);
  assert.equal(Object.isFrozen(bundle.result.attempts[0]), true);
  assert.equal(Object.isFrozen(bundle.report), true);

  const again = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, BASE_OPTIONS);
  assert.deepEqual(again, bundle);
  assert.equal(JSON.stringify(again), JSON.stringify(bundle), 'output is deterministic');
});

test('integration failed: candidate conflict/validation failure is reported as failed delivery; independent acceptance stays separate', (t) => {
  const { dbPath } = createFixtureDb(t);
  const bundle = buildScorecardFromSqlite(dbPath, RUN_FAILED, BASE_OPTIONS);
  assert.equal(bundle.result.delivery.verified, false);
  assert.equal(bundle.result.delivery.state, 'failed');
  assert.equal(bundle.result.delivery.runStatus, 'ready_for_integration');
  assert.equal(bundle.result.delivery.candidateId, CAND_FAILED);
  assert.ok(bundle.result.delivery.reasons.includes('combined_check_failed'));
  assert.ok(bundle.result.delivery.reasons.includes('integration_validation_combined_checks'));
  assert.equal(bundle.result.delivery.corroboratedByIntegrationState, true);
  assert.equal(bundle.result.attempts[0].state, 'verified', 'reviewer acceptance is reported separately from delivery');
  assert.equal(bundle.result.summary.verified, 1);
  assert.equal(bundle.report.totals.verifiedOutcomes, 1);
});

test('an integration candidate that does not corroborate delivery fails closed (state inconsistent) after sanitization', (t) => {
  const { dbPath } = createFixtureDb(t);
  const writer = new DatabaseSync(dbPath);
  try {
    const row = writer.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY);
    const state = JSON.parse(row.value_json);
    state.queue.queues['queue-w393-delivered'].candidates[CAND_DELIVERED].status = 'queued';
    writer.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(state), SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY);
  } finally {
    writer.close();
  }
  const bundle = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, BASE_OPTIONS);
  assert.equal(bundle.result.delivery.verified, false);
  assert.equal(bundle.result.delivery.state, 'inconsistent');
  assert.ok(bundle.result.delivery.reasons.includes('integration_candidate_not_integrated'));
  assert.equal(bundle.result.attempts[1].state, 'verified', 'acceptance stays separate from an uncorroborated delivery');
});

test('missing independent review and missing provider/model stay null with blockers, never fabricated', (t) => {
  const { dbPath } = createFixtureDb(t);

  const pending = buildScorecardFromSqlite(dbPath, RUN_PENDING, BASE_OPTIONS);
  assert.equal(pending.result.attempts.length, 1);
  assert.equal(pending.result.attempts[0].state, 'pending');
  assert.equal(pending.result.attempts[0].outcome, null);
  assert.ok(pending.result.attempts[0].blockers.includes('review_outcome_missing'));
  assert.equal(pending.result.completionInputs.length, 0);
  assert.equal(pending.result.summary.pending, 1);
  assert.equal(pending.report.totals.verifiedOutcomes, 0);
  assert.equal(pending.result.attempts[0].cost.costBasis, 'unpriced');
  assert.equal(pending.result.attempts[0].cost.costMinor, null);

  const unrecordable = buildScorecardFromSqlite(dbPath, RUN_UNRECORDABLE, BASE_OPTIONS);
  const attempt = unrecordable.result.attempts[0];
  assert.equal(attempt.state, 'unrecordable');
  assert.equal(attempt.recordable, false);
  assert.equal(attempt.modelVersion, null);
  assert.equal(attempt.provider, null);
  assert.ok(attempt.blockers.includes('provider_missing'));
  assert.ok(attempt.blockers.includes('model_version_missing'));
  assert.equal(unrecordable.result.attemptInputs.length, 0);
  assert.equal(unrecordable.result.completionInputs.length, 0);
  assert.equal(unrecordable.result.summary.unrecordableAttempts, 1);
  assert.equal(unrecordable.result.summary.recordableAttempts, 0);
  assert.equal(unrecordable.report.totals.attempts, 0);
  assert.equal(unrecordable.report.groups.length, 0);
});

test('explicit cost receipts: absent is unpriced/null; present measured amounts flow into the report; extra fields are dropped/redacted', (t) => {
  const { dbPath } = createFixtureDb(t);

  const absent = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, BASE_OPTIONS);
  assert.equal(absent.provenance.costReceipts.source, 'absent');
  assert.equal(absent.provenance.costReceipts.count, 0);
  assert.deepEqual(absent.result.attempts.map((a) => ({ status: a.cost.status, basis: a.cost.costBasis, minor: a.cost.costMinor })),
    [{ status: 'missing', basis: 'unpriced', minor: null }, { status: 'missing', basis: 'unpriced', minor: null }]);
  assert.equal(absent.result.summary.unpricedAttempts, 2);

  const explicit = [
    {
      id: 'cost-w393-a1', taskId: 'task-impl', attempt: 1, provider: 'fixture-provider', model: 'fixture-coder-v1',
      costBasis: 'measured', costMinor: 50, note: 'W393_COST_NOTE_SENTINEL', token: COST_SECRET_MARKER,
    },
    {
      id: 'cost-w393-a2', taskId: 'task-impl', attempt: 2, provider: 'fixture-provider', model: 'fixture-coder-v1',
      costBasis: 'measured', costMinor: 70,
    },
  ];
  const present = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, costReceipts: explicit });
  assert.equal(present.provenance.costReceipts.source, 'caller_supplied');
  assert.equal(present.provenance.costReceipts.count, 2);
  assert.equal(present.result.attempts[0].cost.costBasis, 'measured');
  assert.equal(present.result.attempts[0].cost.costMinor, 50);
  assert.equal(present.result.attempts[0].cost.receiptId, 'cost-w393-a1');
  assert.equal(present.result.attempts[1].cost.costMinor, 70);
  assert.equal(present.result.summary.unpricedAttempts, 0);
  assert.equal(present.result.summary.costReceiptFailures, 0);
  const cost = present.report.groups[0].series[0].cost;
  assert.equal(cost.totalCostMinor, 120, 'failed/rejected attempt cost is included in total cost');
  assert.equal(cost.costPerVerifiedOutcomeMinor, 120);
  assert.equal(cost.failedAttemptCostMinor, 50);
  assert.equal(cost.costComplete, true);
  assert.equal(present.report.groups[0].series[0].flags.includes('unpriced_not_free'), false);

  const serialized = JSON.stringify(present);
  assert.equal(serialized.includes('W393_COST_NOTE_SENTINEL'), false, 'extra cost receipt fields are dropped');
  assert.equal(serialized.includes(COST_SECRET_MARKER), false);

  // Object-keyed form: adapter attemptId linking must survive sanitization.
  const viaAttemptId = sanitizeScorecardCostReceipts({
    [`lcscore:${RUN_DELIVERED}:p1:task-impl:a2`]: {
      id: 'cost-obj-a2', provider: 'fixture-provider', model: 'fixture-coder-v1', costBasis: 'estimated', costMinor: 12.5,
    },
  });
  assert.equal(viaAttemptId.length, 1);
  assert.equal(viaAttemptId[0].attemptId, `lcscore:${RUN_DELIVERED}:p1:task-impl:a2`);

  // Metadata mismatch: present-but-different provider remains unpriceable.
  const mismatched = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, {
    ...BASE_OPTIONS,
    costReceipts: [{
      id: 'cost-mismatch', taskId: 'task-impl', attempt: 1, provider: 'another-provider',
      model: 'fixture-coder-v1', costBasis: 'measured', costMinor: 10,
    }],
  });
  assert.equal(mismatched.result.attempts[0].cost.costBasis, 'unpriced');
  assert.equal(mismatched.result.attempts[0].cost.costMinor, null);
  assert.equal(mismatched.result.attempts[0].cost.status, 'metadata_mismatch');
  assert.equal(mismatched.result.attempts[0].cost.reason, 'cost_receipt_provider_mismatch');
  assert.equal(mismatched.result.summary.costReceiptFailures, 1);
  assert.ok(mismatched.report.groups[0].series[0].flags.includes('unpriced_not_free'));
});

test('caller labels, policy and now are required; unknown fields fail closed; labels are never guessed', (t) => {
  const { dbPath } = createFixtureDb(t);
  const db = new DatabaseSync(dbPath, { readOnly: true });
  let sources;
  try {
    sources = loadScorecardSqliteSources(db, RUN_DELIVERED);
  } finally {
    db.close();
  }

  assertAdapterError(() => mapScorecardSqliteInput(sources, {}), 'scorecard_sqlite/missing_labels');
  assertAdapterError(() => mapScorecardSqliteInput(sources, { policy: POLICY, now: NOW }), 'scorecard_sqlite/missing_labels');
  assertAdapterError(() => mapScorecardSqliteInput(sources, { labels: LABELS, now: NOW }), 'scorecard_sqlite/missing_policy');
  assertAdapterError(() => mapScorecardSqliteInput(sources, { labels: LABELS, policy: POLICY }), 'scorecard_sqlite/missing_now');
  assertAdapterError(() => mapScorecardSqliteInput(sources, { ...BASE_OPTIONS, extra: true }), 'scorecard_sqlite/invalid_options');
  assertAdapterError(() => mapScorecardSqliteInput(sources), 'scorecard_sqlite/invalid_options');
  assertAdapterError(() => mapScorecardSqliteInput(null, BASE_OPTIONS), 'scorecard_sqlite/invalid_sources');
  assertAdapterError(() => mapScorecardSqliteInput({ schema: 'other' }, BASE_OPTIONS), 'scorecard_sqlite/invalid_sources');

  assertAdapterError(() => buildScorecardSqliteBundle(sources, { policy: POLICY, now: NOW }), 'scorecard_sqlite/missing_labels');
  assertAdapterError(() => buildScorecardFromSqlite(dbPath, RUN_DELIVERED, { policy: POLICY, now: NOW }), 'scorecard_sqlite/missing_labels');
  assertAdapterError(() => buildScorecardFromSqlite(dbPath, RUN_DELIVERED, { labels: LABELS, now: NOW }), 'scorecard_sqlite/missing_policy');
  assertAdapterError(() => buildScorecardFromSqlite(dbPath, RUN_DELIVERED, { labels: LABELS, policy: POLICY }), 'scorecard_sqlite/missing_now');
  assertAdapterError(() => buildScorecardFromSqlite(dbPath, RUN_DELIVERED, { ...BASE_OPTIONS, unknown: true }), 'scorecard_sqlite/invalid_options');
  assertAdapterError(() => buildScorecardFromSqlite(dbPath, RUN_DELIVERED, undefined), 'scorecard_sqlite/invalid_options');

  // An internal (non-allowlisted) sensitivity is refused by the adapter's
  // blockers; nothing is coerced, guessed or defaulted.
  const refusedLabels = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, {
    labels: { ...LABELS, sensitivity: 'internal' }, policy: POLICY, now: NOW,
  });
  assert.equal(refusedLabels.result.summary.acceptanceCount, 0);
  assert.equal(refusedLabels.result.summary.recordableAttempts, 0);
  assert.ok(refusedLabels.result.attempts[0].blockers.includes('label_sensitivity_not_allowed'));

  // Missing per-task label fields also fail closed with the adapter blockers.
  const missing = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, {
    labels: { sensitivity: 'synthetic' }, policy: POLICY, now: NOW,
  });
  assert.equal(missing.result.summary.acceptanceCount, 0);
  assert.equal(missing.result.summary.recordableAttempts, 0);
  assert.ok(missing.result.attempts[0].blockers.includes('label_task_type_missing'));
  assert.ok(missing.result.attempts[0].blockers.includes('label_policy_arm_missing'));

  // No wall clock fallback: the core's missing-clock error propagates.
  const clockless = mapScorecardSqliteInput(sources, { labels: LABELS, policy: POLICY, now: NOW });
  assert.equal(clockless.input.now, NOW);
  assert.equal(clockless.schema, SCORECARD_SQLITE_ADAPTER_INPUT_SCHEMA);
  assert.equal(clockless.readOnly, true);
});

test('content-free output/redaction: only adapter-read fields survive and secrets in retained text are masked', (t) => {
  const { dbPath } = createFixtureDb(t);
  const bundle = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, BASE_OPTIONS);
  const serialized = JSON.stringify(bundle);
  for (const sentinel of SENTINELS) assert.equal(serialized.includes(sentinel), false, `sentinel leaked: ${sentinel}`);
  assert.equal(serialized.includes(SECRET_MARKER), false);

  const criteriaOut = bundle.result.acceptances[0].criteria;
  assert.equal(criteriaOut.length, 2);
  assert.ok(criteriaOut[0].description.includes('api_key=[REDACTED]'), 'criterion statement is retained only after redaction');
  assert.equal(criteriaOut[1].description, 'the feature-tests check exits zero');
  assert.equal(bundle.inputs.lifecycleDoc.tasks[0].acceptanceCriteria[0].statement, criteriaOut[0].description);

  // Sanitizer preserves equality of compared identifiers: equal strings stay
  // equal and a long identity is replaced by a stable digest token.
  const longIdentity = `engineer-${'x'.repeat(220)}`;
  const doc = deliveredDoc();
  doc.tasks[0].identity = longIdentity;
  doc.tasks[0].role = longIdentity;
  doc.review = { role: longIdentity, identity: longIdentity };
  const docBefore = JSON.stringify(doc);
  const sanitized = sanitizeScorecardLifecycleDoc(doc);
  assert.equal(JSON.stringify(doc), docBefore, 'sanitizing must not mutate the parsed lifecycle doc');
  assert.equal(sanitized.tasks[0].identity, sanitized.tasks[0].role);
  assert.match(sanitized.tasks[0].identity, /^sha256:[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(sanitized).includes('x'.repeat(200)), false);

  // Integration state projection drops unrelated queues/candidates/prose.
  const rawState = integrationState();
  const stateBefore = JSON.stringify(rawState);
  const state = sanitizeScorecardIntegrationState(rawState, { runId: RUN_DELIVERED });
  assert.equal(JSON.stringify(rawState), stateBefore, 'sanitizing must not mutate the parsed integration state');
  assert.deepEqual(Object.keys(state.queue.queues), ['queue-w393-delivered']);
  assert.equal(JSON.stringify(state).includes('W393_OTHER_QUEUE_SENTINEL'), false);
  assert.equal(JSON.stringify(state).includes('W393_CHANGED_FILE_SENTINEL'), false);
});

test('missing integration state is reported as absent (doc-only delivery verification note) and invalid/missing sources fail closed', (t) => {
  const { dbPath } = createFixtureDb(t, { integrationState: null });
  const bundle = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, BASE_OPTIONS);
  assert.equal(bundle.provenance.integration.found, false);
  assert.equal(bundle.result.delivery.verified, true);
  assert.equal(bundle.result.delivery.corroboratedByIntegrationState, false);
  assert.ok(bundle.result.notes.some((note) => note.startsWith('integration_state_not_supplied:')));

  // Missing lifecycle run.
  assertAdapterError(() => buildScorecardFromSqlite(dbPath, 'lr_w393_missing', BASE_OPTIONS), 'scorecard_sqlite/run_not_found');
  assertAdapterError(() => buildScorecardFromSqlite('', RUN_DELIVERED, BASE_OPTIONS), 'scorecard_sqlite/invalid_db_path');
  assertAdapterError(() => buildScorecardFromSqlite(null, RUN_DELIVERED, BASE_OPTIONS), 'scorecard_sqlite/invalid_db_path');
  assertAdapterError(() => loadScorecardSqliteSources(null, RUN_DELIVERED), 'scorecard_sqlite/invalid_db');
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assertAdapterError(() => loadScorecardSqliteSources(db, ''), 'scorecard_sqlite/invalid_run_id');
    assertAdapterError(() => loadScorecardSqliteSources(db, RUN_DELIVERED, { unknown: true }), 'scorecard_sqlite/invalid_options');
  } finally {
    db.close();
  }

  const { dbPath: secondPath } = createFixtureDb(t);
  const writer = new DatabaseSync(secondPath);
  try {
    writer.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run('{not-json', SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + RUN_DELIVERED);
  } finally {
    writer.close();
  }
  assertAdapterError(() => buildScorecardFromSqlite(secondPath, RUN_DELIVERED, BASE_OPTIONS), 'scorecard_sqlite/invalid_lifecycle_json');

  const { dbPath: thirdPath } = createFixtureDb(t);
  const writer2 = new DatabaseSync(thirdPath);
  try {
    const wrongRun = { ...deliveredDoc(), runId: 'lr_w393_other_identity' };
    writer2.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(wrongRun), SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + RUN_DELIVERED);
  } finally {
    writer2.close();
  }
  assertAdapterError(() => buildScorecardFromSqlite(thirdPath, RUN_DELIVERED, BASE_OPTIONS), 'scorecard_sqlite/lifecycle_run_mismatch');

  const { dbPath: fourthPath } = createFixtureDb(t);
  const writer3 = new DatabaseSync(fourthPath);
  try {
    writer3.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify({ ...deliveredDoc(), schema: 'shall.someOther.doc' }), SCORECARD_SQLITE_LIFECYCLE_KEY_PREFIX + RUN_DELIVERED);
    writer3.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run('{not-json', SCORECARD_SQLITE_INTEGRATION_SETTINGS_KEY);
  } finally {
    writer3.close();
  }
  assertAdapterError(() => buildScorecardFromSqlite(fourthPath, RUN_DELIVERED, BASE_OPTIONS), 'scorecard_sqlite/invalid_lifecycle_doc');
  assertAdapterError(() => sanitizeScorecardIntegrationState({ schema: 'wrong' }, { runId: RUN_DELIVERED }), 'scorecard_sqlite/invalid_integration_state');
  assertAdapterError(() => sanitizeScorecardCostReceipts('nope'), 'scorecard_sqlite/invalid_cost_receipts');
});

test('read-only: bytes are unchanged, no rows change, only read-only SELECTs exist in the source', (t) => {
  const { dir, dbPath } = createFixtureDb(t);
  const before = fileSha(dbPath);
  const beforeEntries = readFileSync(dbPath).length;

  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const sources = loadScorecardSqliteSources(db, RUN_DELIVERED, {
      costReceipts: [{ id: 'cost-a', taskId: 'task-impl', attempt: 1, provider: 'fixture-provider', model: 'fixture-coder-v1', costBasis: 'measured', costMinor: 5 }],
    });
    assert.equal(sources.costReceipts.length, 1);
  } finally {
    db.close();
  }
  assert.equal(fileSha(dbPath), before, 'loadScorecardSqliteSources must not change database bytes');

  const bundle = buildScorecardFromSqlite(dbPath, RUN_DELIVERED, {
    ...BASE_OPTIONS,
    costReceipts: [{ id: 'cost-a', taskId: 'task-impl', attempt: 1, provider: 'fixture-provider', model: 'fixture-coder-v1', costBasis: 'measured', costMinor: 5 }],
  });
  assert.equal(bundle.result.attempts[0].cost.costMinor, 5);
  assert.equal(fileSha(dbPath), before, 'buildScorecardFromSqlite must not change database bytes');
  assert.equal(readFileSync(dbPath).length, beforeEntries);

  // The read-only handle itself refuses a mutating statement.
  const ro = new DatabaseSync(dbPath, { readOnly: true });
  try {
    assert.throws(() => ro.exec("INSERT INTO workforce_settings (key, value_json, updated_at) VALUES ('x', '{}', '2026-12-23T00:00:00.000Z')"));
    const count = ro.prepare('SELECT COUNT(*) AS c FROM workforce_settings').get().c;
    assert.equal(count, 5, '4 lifecycle runs + 1 integration state, unchanged');
  } finally {
    ro.close();
  }
  assert.equal(fileSha(dbPath), before, 'even a refused write attempt must not change bytes');

  const source = readFileSync(new URL('../src/scorecardSqliteAdapter.js', import.meta.url), 'utf8');
  assert.equal(/Date\.now\s*\(/.test(source), false, 'no implicit wall clock');
  assert.equal(/new Date\s*\(/.test(source), false, 'no implicit wall clock');
  assert.equal(/Math\.random\s*\(/.test(source), false, 'no randomness');
  assert.equal(/\bfetch\s*\(|https?\.request|http\.request/.test(source), false, 'no network');
  assert.equal(/\.exec\s*\(/.test(source), false, 'no exec');
  assert.equal(/\.run\s*\(/.test(source), false, 'no statement run()');
  assert.equal(/\b(?:INSERT|UPDATE|DELETE|REPLACE|CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX)\b/.test(source), false, 'no mutating SQL vocabulary');
  assert.match(source, /new DatabaseSync\(dbPath, \{ readOnly: true \}\)/, 'the convenience entry opens read-only');
  assert.match(source, /'SELECT value_json FROM workforce_settings WHERE key = \?'/, 'only a single SELECT is prepared');
  const codeOnly = source.split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
  assert.equal((codeOnly.match(/\.prepare\s*\(/g) ?? []).length, 1, 'one prepared SELECT statement');
});

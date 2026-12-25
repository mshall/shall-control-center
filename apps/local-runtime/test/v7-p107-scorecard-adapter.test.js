// IMM-02 legacy compatibility: these tests exercise pre-existing lifecycle delivery that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE = 'compat';

// V7.1 P1-07 (SW-333) — lifecycle/integration evidence -> adaptive scorecard adapter.
//
// The lifecycle documents used here are produced by the REAL
// createV7LifecycleRuntime against a minimal temp SQLite schema (workforce
// settings + owner/project scope rows), with deterministic local prompt/worker
// fixtures. One run is delivered after a real defect -> correction -> re-review
// cycle, one run fails at the worker, and one stops before the independent
// review. No provider/network is used.
//
// Integration state fixtures have the persisted
// shall.v7Lifecycle.integration.state.v1 shape (queue candidate + binding) and
// are cross-checked against the lifecycle delivery record/event.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createV7LifecycleRuntime } from '../src/lifecycleRuntime.js';
import { SCORECARD_LEDGER_SCHEMA } from '../../../packages/shall-product/src/adaptiveRoutingScorecards.js';
import {
  SCORECARD_OUTCOME_ADAPTER_SCHEMA,
  SCORECARD_OUTCOME_ADAPTER_VERSION,
  LifecycleScorecardAdapterError,
  buildLifecycleScorecardLedger,
  buildLifecycleScorecardReport,
  mapLifecycleScorecardInput,
} from '../src/scorecardOutcomeAdapter.js';

const OWNER_ID = 'u_w333_scorecard';
const ACTOR = { userId: OWNER_ID };
const WORKER_OWNER = 'fixture-worker-w333';
const CLOCK_START = Date.parse('2026-06-02T00:00:00Z');
const NOW = '2026-06-02T01:00:00.000Z';
const MODEL_IMPL = 'fixture-coder-v1';
const PROVIDER_IMPL = 'fixture-provider';
const MODEL_REVIEW = 'local-deterministic-acceptance-checker';
const PROVIDER_REVIEW = 'local-evidence-review';
const BAD_FEATURE = 'export function double(x) { return x + 1; }\n';
const GOOD_FEATURE = 'export function double(x) { return x * 2; }\n';
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const LABELS = Object.freeze({
  taskType: 'coding',
  difficultyBucket: 'standard',
  sensitivity: 'synthetic',
  policyArm: 'candidate',
});

const HARNESS_SCHEMA = `
CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE users (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT);
CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT);
CREATE TABLE workspaces (id TEXT PRIMARY KEY, org_id TEXT, name TEXT);
CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT, name TEXT, kind TEXT, description TEXT);
`;

function makeHarness() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w333-scorecard-'));
  const db = new DatabaseSync(join(dir, 'state.sqlite'));
  db.exec(HARNESS_SCHEMA);
  db.prepare('INSERT INTO users (id, tenant_id, status) VALUES (?, ?, ?)').run(OWNER_ID, 'tenant-w333', 'active');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-w333', 'tenant-w333', 'W333 Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-w333', 'org-w333', 'W333 Workspace');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?, ?, ?, ?, ?)')
    .run('project-w333', 'ws-w333', 'W333 Project', 'greenfield', null);

  let tick = 0;
  const clock = () => CLOCK_START + (tick++) * 1000;
  const runtime = createV7LifecycleRuntime({ db, ownerUserId: OWNER_ID, now: clock });
  let promptCounter = 0;
  let latest = null;
  let candidateCounter = 0;
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    const id = `pr_w333_${promptCounter}`;
    latest = { id, payload };
    return { status: 201, body: { id, status: 'queued' } };
  };
  const claimLatest = async (resultForPhase, outcomeOverrides = {}) => {
    assert.ok(latest, 'a prompt was dispatched');
    const { id, payload } = latest;
    const row = {
      id,
      metadata_json: JSON.stringify(payload.metadata),
      attempts: 1,
      lease_expires_at: new Date(CLOCK_START + 10 * 60 * 1000).toISOString(),
    };
    const claim = runtime.admitPromptClaim(row, { ownerId: WORKER_OWNER });
    assert.equal(claim.allowed, true, `lifecycle claim refused: ${JSON.stringify(claim)}`);
    const phase = payload.metadata.lifecycle.phase;
    const isReview = phase === 'review';
    const outcome = {
      status: 'completed',
      output: 'deterministic local fixture output',
      provider: isReview ? PROVIDER_REVIEW : PROVIDER_IMPL,
      model: isReview ? MODEL_REVIEW : MODEL_IMPL,
      ...outcomeOverrides,
    };
    if (typeof resultForPhase === 'function') outcome.lifecycleResult = resultForPhase(phase, payload);
    const result = runtime.recordPromptOutcome(row, { ownerId: WORKER_OWNER }, outcome);
    assert.equal(result.accepted, true, JSON.stringify(result));
    return result;
  };
  const nextCandidateId = () => {
    candidateCounter += 1;
    return `cand-w333-${candidateCounter}`;
  };
  return { dir, db, runtime, dispatchPrompt, claimLatest, nextCandidateId };
}

function planBody() {
  const goodSha = sha256(GOOD_FEATURE);
  return {
    projectId: 'project-w333',
    title: 'W333 add doubling helper',
    correlationId: 'corr-w333-scorecard',
    goal: { id: 'goal-w333', revision: 'g1', statement: 'Add a double() helper backed by objective evidence.' },
    tasks: [{
      id: 'task-impl',
      title: 'Implement double() in feature.mjs',
      instructions: 'Create feature.mjs exporting double(x).',
      role: 'engineer',
      identity: 'engineer-1',
      acceptanceCriteria: [
        {
          id: 'crit-artifact', statement: 'feature.mjs matches the accepted SHA-256',
          verification: { type: 'artifact_sha256', name: 'feature.mjs', sha256: goodSha },
        },
        {
          id: 'crit-tests', statement: 'the feature-tests check exits 0',
          verification: { type: 'test', name: 'feature-tests', command: 'node test.mjs', expectExitCode: 0 },
        },
      ],
    }],
    review: { role: 'reviewer', identity: 'reviewer-1' },
    maxCorrections: 1,
  };
}

const badEvidence = () => ({
  tests: [{ name: 'feature-tests', command: 'node test.mjs', exitCode: 1, outputSha256: sha256('fixture test failure') }],
  artifacts: [{ name: 'feature.mjs', sha256: sha256(BAD_FEATURE), bytes: BAD_FEATURE.length }],
});
const goodEvidence = () => ({
  tests: [{ name: 'feature-tests', command: 'node test.mjs', exitCode: 0, outputSha256: sha256('fixture test pass') }],
  artifacts: [{ name: 'feature.mjs', sha256: sha256(GOOD_FEATURE), bytes: GOOD_FEATURE.length }],
});

function recordIntegrationDelivery(harness, runId, doc) {
  const candidateSha = sha256(`${runId}:candidate`).replace(/^./, 'a');
  const baseSha = sha256(`${runId}:base`).replace(/^./, 'b');
  const integratedSha = sha256(`${runId}:integrated`).replace(/^./, 'c');
  const candidateId = harness.nextCandidateId();
  const checks = [{ name: 'feature-tests', argv: ['node', 'test.mjs'], expectExitCode: 0 }];
  let view = harness.runtime.recordIntegrationEnqueued(runId, {
    actor: ACTOR,
    binding: {
      candidateId, candidateSha, baseSha, changedFiles: ['feature.mjs'],
      repository: '/tmp/shall-w333-scorecard-repo', targetBranch: 'main', checks,
    },
  });
  view = harness.runtime.recordIntegrationAttempt(runId, {
    actor: ACTOR, type: 'integration_integrating',
    data: { candidateId, attempt: 1, candidateSha, baseSha },
  });
  view = harness.runtime.recordIntegrationDelivered(runId, {
    actor: ACTOR,
    delivery: {
      integratedSha, verifiedRefSha: integratedSha, repository: '/tmp/shall-w333-scorecard-repo',
      targetBranch: 'main', checks: [{ name: 'feature-tests', passed: true }],
    },
  });
  assert.equal(view.status, 'delivered');
  void doc;
  return { candidateId, candidateSha, baseSha, integratedSha, checks };
}

async function runDeliveredLifecycle(harness) {
  const { runtime, dispatchPrompt } = harness;
  const created = runtime.createRun(planBody(), { actor: ACTOR });
  const runId = created.runId;
  let view = created;
  await runtime.authorizeRun(runId, { expectedRevision: view.revision, confirm: true, mode: 'execute' }, { actor: ACTOR, dispatchPrompt });
  view = runtime.getRun(runId);

  await harness.claimLatest(() => ({ evidence: badEvidence() }));
  view = runtime.getRun(runId);

  await runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt });
  view = runtime.getRun(runId);

  await harness.claimLatest(() => ({
    verdict: 'defect',
    reviewedBy: 'reviewer-1',
    findings: [{ criterionId: 'crit-artifact', taskId: 'task-impl', statement: 'artifact hash does not match the accepted artifact' }],
    evidence: badEvidence(),
  }));
  view = runtime.getRun(runId);

  await runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt });
  view = runtime.getRun(runId);

  await harness.claimLatest(() => ({ evidence: goodEvidence() }));
  view = runtime.getRun(runId);

  await runtime.advance(runId, { expectedRevision: view.revision }, { actor: ACTOR, dispatchPrompt });
  view = runtime.getRun(runId);

  await harness.claimLatest(() => ({
    verdict: 'pass', reviewedBy: 'reviewer-1', findings: [], evidence: goodEvidence(),
  }));
  view = runtime.getRun(runId);

  const delivery = recordIntegrationDelivery(harness, runId, view);
  return { doc: runtime.getRun(runId), runId, delivery };
}

async function runFailedLifecycle(harness) {
  const { runtime, dispatchPrompt } = harness;
  const created = runtime.createRun(planBody(), { actor: ACTOR });
  const runId = created.runId;
  const authorized = await runtime.authorizeRun(runId, { expectedRevision: created.revision, confirm: true, mode: 'execute' }, { actor: ACTOR, dispatchPrompt });
  assert.equal(authorized.error, undefined);
  await harness.claimLatest(null, { status: 'failed', error: 'fixture worker failure' });
  return { doc: runtime.getRun(runId), runId, view: runtime.getRun(runId) };
}

async function runPendingReviewLifecycle(harness) {
  const { runtime, dispatchPrompt } = harness;
  const created = runtime.createRun(planBody(), { actor: ACTOR });
  const runId = created.runId;
  await runtime.authorizeRun(runId, { expectedRevision: created.revision, confirm: true, mode: 'execute' }, { actor: ACTOR, dispatchPrompt });
  await harness.claimLatest(() => ({ evidence: goodEvidence() }));
  return { doc: runtime.getRun(runId), runId };
}

async function buildFixtures() {
  const harness = makeHarness();
  try {
    const delivered = await runDeliveredLifecycle(harness);
    const failed = await runFailedLifecycle(harness);
    const pending = await runPendingReviewLifecycle(harness);
    return { delivered, failed, pending };
  } finally {
    harness.db.close();
    rmSync(harness.dir, { recursive: true, force: true });
  }
}

const fixtures = await buildFixtures();
const clone = (value) => JSON.parse(JSON.stringify(value));

function integrationStateFor(doc, options = {}) {
  const { binding: bindingOverride, candidate: candidateOverride, integratedSha: integratedOverride } = options;
  const binding = doc.integration;
  const integratedSha = integratedOverride ?? doc.delivery?.integratedSha ?? 'c'.repeat(40);
  const checks = doc.delivery?.checks ?? [];
  const candidate = {
    schema: 'shall.integrationQueue.candidate.v1',
    id: binding.candidateId,
    candidateSha: binding.candidateSha,
    baseSha: binding.baseSha,
    status: 'integrated',
    attempts: 1,
    validation: {
      status: 'passed', stage: 'combined_checks', at: doc.delivery?.verifiedAt ?? '2026-06-02T00:00:40.000Z',
      candidateSha: binding.candidateSha, baseSha: binding.baseSha, integratedSha, checks,
    },
    integrated: {
      candidateSha: binding.candidateSha, baseSha: binding.baseSha, integratedSha, checks,
      verifiedAt: doc.delivery?.verifiedAt ?? '2026-06-02T00:00:40.000Z', writerId: 'integration-writer', token: 1, attempt: 1,
    },
    conflict: null,
    ...(candidateOverride ?? {}),
  };
  return {
    schema: 'shall.v7Lifecycle.integration.state.v1',
    version: 1,
    queue: {
      schema: 'shall.integrationQueue.state.v1',
      version: 1,
      queues: {
        'queue-w333': {
          key: 'queue-w333',
          target: { repository: binding.repository, targetBranch: binding.targetBranch },
          candidates: { [binding.candidateId]: candidate },
        },
      },
    },
    bindings: {
      [doc.runId]: {
        schema: 'shall.v7Lifecycle.integration.binding.v1',
        runId: doc.runId,
        correlationId: doc.correlationId,
        repository: binding.repository,
        targetBranch: binding.targetBranch,
        candidateId: binding.candidateId,
        candidateSha: binding.candidateSha,
        baseSha: binding.baseSha,
        checks: binding.checks,
        ...(bindingOverride ?? {}),
      },
    },
    targetChecks: {},
    updatedAt: doc.delivery?.verifiedAt ?? '2026-06-02T00:00:40.000Z',
  };
}

function costReceiptsFor(doc) {
  return [
    { id: 'cost-a1', runId: doc.runId, taskId: 'task-impl', attempt: 1, provider: PROVIDER_IMPL, model: MODEL_IMPL, costBasis: 'measured', costMinor: 50 },
    { id: 'cost-a2', taskId: 'task-impl', attempt: 2, provider: PROVIDER_IMPL, model: MODEL_IMPL, costBasis: 'measured', costMinor: 70 },
  ];
}

function reviewReceipts(doc) {
  return doc.receipts.filter((receipt) => receipt.kind === 'prompt_outcome' && receipt.phase === 'review');
}

function implementationReceipts(doc) {
  return doc.receipts.filter((receipt) => receipt.kind === 'prompt_outcome' && (receipt.phase === 'implement' || receipt.phase === 'correction'));
}

test('adapter schema constants are stable and exports are present', () => {
  assert.equal(SCORECARD_OUTCOME_ADAPTER_SCHEMA, 'shall.scorecardOutcomeAdapter.v1');
  assert.equal(SCORECARD_OUTCOME_ADAPTER_VERSION, 1);
  assert.equal(typeof mapLifecycleScorecardInput, 'function');
  assert.equal(typeof buildLifecycleScorecardLedger, 'function');
  assert.equal(typeof buildLifecycleScorecardReport, 'function');
});

test('real delivered lifecycle: corrected attempt is verified, failed attempt is rejected with the reviewer finding', () => {
  const { doc } = fixtures.delivered;
  const before = JSON.stringify(doc);
  const state = integrationStateFor(doc);
  const mapped = mapLifecycleScorecardInput({ lifecycleDoc: doc, integrationState: state, labels: LABELS });
  const after = JSON.stringify(doc);

  assert.equal(after, before, 'lifecycle doc is not mutated');
  assert.equal(mapped.schema, SCORECARD_OUTCOME_ADAPTER_SCHEMA);
  assert.equal(mapped.version, SCORECARD_OUTCOME_ADAPTER_VERSION);
  assert.equal(mapped.readOnly, true);
  assert.equal(mapped.source.runId, doc.runId);
  assert.equal(mapped.source.status, 'delivered');
  assert.equal(mapped.source.planRevision, 1);
  assert.equal(mapped.acceptances.length, 1);
  assert.equal(mapped.acceptances[0].taskType, 'coding');
  assert.equal(mapped.acceptances[0].difficultyBucket, 'standard');
  assert.equal(mapped.acceptances[0].sensitivity, 'synthetic');
  assert.equal(mapped.acceptances[0].criteria.length, 2);
  assert.equal(mapped.acceptances[0].criteria.every((criterion) => criterion.required === true), true);
  assert.ok(mapped.acceptances[0].definedAt);

  assert.equal(mapped.summary.attemptCount, 2);
  assert.equal(mapped.summary.verified, 1);
  assert.equal(mapped.summary.rejected, 1);
  assert.equal(mapped.summary.pending, 0);
  assert.equal(mapped.summary.unrecordableAttempts, 0);
  assert.equal(mapped.attemptInputs.length, 2);
  assert.equal(mapped.completionInputs.length, 2);

  const [first, second] = mapped.attempts;
  assert.equal(first.state, 'rejected');
  assert.equal(first.outcome.independentAcceptance, 'reject');
  assert.equal(first.outcome.independent, true);
  assert.equal(first.outcome.reviewer, 'reviewer-1');
  assert.equal(first.outcome.userAcceptance, 'unknown');
  // One reviewer finding + one runtime-synthesized finding for the unmet test criterion.
  assert.equal(first.outcome.regressions.length, 2);
  assert.equal(first.outcome.regressions.every((id) => /^fd_/.test(id)), true);
  assert.deepEqual(first.blockers, []);
  assert.equal(first.workerId, 'engineer-1');
  assert.equal(first.modelVersion, MODEL_IMPL);
  assert.equal(first.provider, PROVIDER_IMPL);
  assert.equal(first.retries, 0);
  assert.equal(first.retryOf, null);

  assert.equal(second.state, 'verified');
  assert.equal(second.outcome.independentAcceptance, 'accept');
  assert.equal(second.outcome.reviewer, 'reviewer-1');
  assert.notEqual(second.outcome.reviewer, second.workerId);
  assert.equal(second.outcome.userAcceptance, 'unknown');
  assert.deepEqual(second.outcome.regressions, []);
  assert.equal(second.workerId, 'engineer-1');
  assert.equal(second.modelVersion, MODEL_IMPL);
  assert.equal(second.provider, PROVIDER_IMPL);
  assert.equal(second.retryOf, first.attemptId);
  assert.equal(second.retries, 1);
  assert.equal(second.completedAt, second.outcome.completedAt);
  assert.ok(second.latencyMs > 0, 'latency derives from persisted dispatch/outcome times');
  assert.equal(second.review.reviewerRole, 'reviewer');
  assert.equal(second.review.reviewerProvider, PROVIDER_REVIEW);
  assert.equal(second.review.reviewerModel, MODEL_REVIEW);

  assert.equal(mapped.delivery.verified, true);
  assert.equal(mapped.delivery.state, 'verified');
  assert.deepEqual(mapped.delivery.reasons, []);
  assert.equal(mapped.delivery.corroboratedByIntegrationState, true);
  assert.equal(mapped.delivery.integratedSha, doc.delivery.integratedSha);
  assert.equal(mapped.delivery.verifiedRefSha, doc.delivery.verifiedRefSha);
  assert.equal(mapped.delivery.checks.length, 1);
  assert.equal(mapped.delivery.checks[0].passed, true);
  assert.deepEqual(mapped.delivery.requiredChecks, ['feature-tests']);
  assert.equal(mapped.ignored.length, 0, 'healthy delivered doc has no stale/rejected evidence');

  // Deeply frozen and detached from source.
  assert.equal(Object.isFrozen(mapped), true);
  assert.equal(Object.isFrozen(mapped.attempts[0]), true);
  assert.equal(Object.isFrozen(mapped.attempts[0].outcome), true);
  assert.throws(() => { mapped.attempts[0].state = 'pending'; }, TypeError);
});

test('ledger builder applies defineAcceptance/recordAttempt/completeAttempt through the pure core', () => {
  const { doc } = fixtures.delivered;
  const bundle = buildLifecycleScorecardLedger({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS,
  });
  assert.equal(bundle.ledger.schema, SCORECARD_LEDGER_SCHEMA);
  assert.equal(Object.keys(bundle.ledger.acceptances).length, 1);
  const ledgerAttempts = Object.values(bundle.ledger.attempts);
  assert.equal(ledgerAttempts.length, 2);
  const byAttempt = new Map(ledgerAttempts.map((attempt) => [attempt.attemptId, attempt]));
  const [first, second] = bundle.attempts;
  assert.equal(byAttempt.get(first.attemptId).outcome.independentAcceptance, 'reject');
  assert.equal(byAttempt.get(first.attemptId).outcome.userAcceptance, 'unknown');
  assert.equal(byAttempt.get(second.attemptId).outcome.independentAcceptance, 'accept');
  assert.equal(byAttempt.get(second.attemptId).retryOf, first.attemptId);
  assert.equal(byAttempt.get(second.attemptId).outcome.reviewer, 'reviewer-1');
  assert.equal(byAttempt.get(second.attemptId).outcome.latencyMs, second.latencyMs);
  assert.equal(byAttempt.get(first.attemptId).costBasis, 'unpriced');
  assert.equal(byAttempt.get(first.attemptId).costMinor, null);
  assert.equal(Object.isFrozen(bundle), true);
  assert.equal(Object.isFrozen(bundle.ledger), true);
});

test('measured cost receipts count rejected/corrected attempts in total cost per verified outcome and retries', () => {
  const { doc } = fixtures.delivered;
  const costReceipts = costReceiptsFor(doc);
  const built = buildLifecycleScorecardReport({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS,
    costReceipts, now: NOW, policy: { minSamples: 1 },
  });
  const [first, second] = built.attempts;
  assert.equal(first.cost.costBasis, 'measured');
  assert.equal(first.cost.costMinor, 50);
  assert.equal(first.cost.status, 'measured');
  assert.equal(first.cost.receiptId, 'cost-a1');
  assert.equal(second.cost.costBasis, 'measured');
  assert.equal(second.cost.costMinor, 70);
  assert.equal(second.cost.receiptId, 'cost-a2');

  assert.equal(built.report.totals.attempts, 2);
  assert.equal(built.report.totals.completedAttempts, 2);
  assert.equal(built.report.totals.pendingAttempts, 0);
  assert.equal(built.report.totals.verifiedOutcomes, 1);
  assert.equal(built.report.totals.rejectedOutcomes, 1);
  const series = built.report.groups[0].series[0];
  assert.equal(series.attempts, 2);
  assert.equal(series.verifiedOutcomes, 1);
  assert.equal(series.rejectedOutcomes, 1);
  assert.equal(series.cost.totalCostMinor, 120);
  assert.equal(series.cost.costPerVerifiedOutcomeMinor, 120);
  assert.equal(series.cost.failedAttemptCostMinor, 50);
  assert.equal(series.cost.costComplete, true);
  assert.equal(series.cost.unpricedAttempts, 0);
  assert.equal(series.retries.total, 1);
  assert.equal(series.retries.mean, 0.5);
  assert.equal(series.userAcceptance.unknown, 2);
  assert.equal(series.userAcceptance.accepted, 0);
  assert.equal(series.flags.includes('unpriced_not_free'), false);
  assert.equal(series.flags.includes('regressions_present'), true);
  assert.equal(series.regressions.total, 2);
  assert.equal(series.regressions.ids.length, 2);
  assert.equal(series.latency.samples, 2);
  assert.equal(series.latency.missing, 0);

  // Duplicate delivery of the same cost receipt is the same cost fact.
  const duplicated = mapLifecycleScorecardInput({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS, costReceipts: [...costReceipts, costReceipts[0]],
  });
  const single = mapLifecycleScorecardInput({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS, costReceipts,
  });
  assert.deepEqual(duplicated.attempts, single.attempts);
});

test('missing cost receipts stay unpriced with null costMinor and a null/incomplete total (never zero)', () => {
  const { doc } = fixtures.delivered;
  const built = buildLifecycleScorecardReport({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS, now: NOW, policy: { minSamples: 1 },
  });
  for (const attempt of built.attempts) {
    assert.equal(attempt.cost.costBasis, 'unpriced');
    assert.equal(attempt.cost.costMinor, null);
    assert.equal(attempt.cost.status, 'missing');
    assert.equal(attempt.cost.receiptId, null);
  }
  for (const input of built.attemptInputs) {
    assert.equal(input.costBasis, 'unpriced');
    assert.equal(Object.hasOwn(input, 'costMinor'), false, 'unpriced recordAttempt input carries no amount');
  }
  const series = built.report.groups[0].series[0];
  assert.equal(series.cost.totalCostMinor, null);
  assert.equal(series.cost.costPerVerifiedOutcomeMinor, null);
  assert.equal(series.cost.costComplete, false);
  assert.equal(series.cost.unpricedAttempts, 2);
  assert.equal(series.cost.costBasisStatus, 'incomplete');
  assert.equal(series.flags.includes('unpriced_not_free'), true);
  // The verified/rejected outcome facts remain valid independent of cost.
  assert.equal(series.verifiedOutcomes, 1);
  assert.equal(series.rejectedOutcomes, 1);
});

test('cost receipts with explicit unpriced, invalid or mismatched metadata never become a number', () => {
  const { doc } = fixtures.delivered;
  const base = { runId: doc.runId, taskId: 'task-impl', attempt: 1, provider: PROVIDER_IMPL, model: MODEL_IMPL };

  const explicitUnpriced = mapLifecycleScorecardInput({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS,
    costReceipts: [{ ...base, id: 'cost-unpriced', costBasis: 'unpriced' }],
  });
  assert.equal(explicitUnpriced.attempts[0].cost.costBasis, 'unpriced');
  assert.equal(explicitUnpriced.attempts[0].cost.costMinor, null);
  assert.equal(explicitUnpriced.attempts[0].cost.status, 'unpriced');
  assert.equal(explicitUnpriced.attempts[0].cost.receiptId, 'cost-unpriced');
  assert.equal(explicitUnpriced.attempts[1].cost.status, 'missing');

  const invalidAmount = mapLifecycleScorecardInput({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS,
    costReceipts: [{ ...base, id: 'cost-invalid', costBasis: 'measured' }],
  });
  assert.equal(invalidAmount.attempts[0].cost.costBasis, 'unpriced');
  assert.equal(invalidAmount.attempts[0].cost.costMinor, null);
  assert.equal(invalidAmount.attempts[0].cost.status, 'invalid');
  assert.equal(invalidAmount.attempts[0].cost.reason, 'measured_estimated_receipt_requires_amount');

  const unpricedWithAmount = mapLifecycleScorecardInput({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS,
    costReceipts: [{ ...base, id: 'cost-bad-unpriced', costBasis: 'unpriced', costMinor: 5 }],
  });
  assert.equal(unpricedWithAmount.attempts[0].cost.costBasis, 'unpriced');
  assert.equal(unpricedWithAmount.attempts[0].cost.costMinor, null);
  assert.equal(unpricedWithAmount.attempts[0].cost.status, 'invalid');

  const mismatched = mapLifecycleScorecardInput({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS,
    costReceipts: [{ ...base, id: 'cost-mismatch', provider: 'another-provider', costBasis: 'measured', costMinor: 10 }],
  });
  assert.equal(mismatched.attempts[0].cost.costBasis, 'unpriced');
  assert.equal(mismatched.attempts[0].cost.costMinor, null);
  assert.equal(mismatched.attempts[0].cost.status, 'metadata_mismatch');
  assert.equal(mismatched.attempts[0].cost.reason, 'cost_receipt_provider_mismatch');

  const ambiguous = mapLifecycleScorecardInput({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS,
    costReceipts: [
      { ...base, id: 'cost-a', costBasis: 'measured', costMinor: 10 },
      { ...base, id: 'cost-b', costBasis: 'measured', costMinor: 20 },
    ],
  });
  assert.equal(ambiguous.attempts[0].cost.costBasis, 'unpriced');
  assert.equal(ambiguous.attempts[0].cost.costMinor, null);
  assert.equal(ambiguous.attempts[0].cost.status, 'ambiguous');
  assert.deepEqual(ambiguous.attempts[0].cost.receiptIds, ['cost-a', 'cost-b']);

  const invalid = buildLifecycleScorecardReport({
    lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS,
    costReceipts: [{ ...base, id: 'cost-invalid', costBasis: 'measured' }], now: NOW, policy: { minSamples: 1 },
  });
  assert.equal(invalid.report.groups[0].series[0].cost.totalCostMinor, null);
  assert.equal(invalid.report.groups[0].series[0].cost.costComplete, false);
});

test('worker-failed attempt is recorded, has no reviewer outcome, and its cost is counted', () => {
  const { doc } = fixtures.failed;
  assert.equal(doc.status, 'blocked');
  const receipt = implementationReceipts(doc)[0];
  assert.equal(receipt.promptStatus, 'failed');
  const costReceipts = [{
    id: 'cost-failed', runId: doc.runId, taskId: 'task-impl', attempt: 1,
    provider: PROVIDER_IMPL, model: MODEL_IMPL, costBasis: 'measured', costMinor: 33,
  }];
  const built = buildLifecycleScorecardReport({
    lifecycleDoc: doc, labels: LABELS, costReceipts, now: NOW, policy: { minSamples: 1 },
  });
  assert.equal(built.attempts.length, 1);
  const attempt = built.attempts[0];
  assert.equal(attempt.state, 'failed');
  assert.equal(attempt.recordable, true);
  assert.equal(attempt.outcome, null);
  assert.equal(attempt.completionInputs, undefined);
  assert.equal(attempt.blockers.includes('worker_outcome_failed'), true);
  assert.equal(attempt.modelVersion, MODEL_IMPL);
  assert.equal(attempt.provider, PROVIDER_IMPL);
  assert.equal(attempt.cost.costBasis, 'measured');
  assert.equal(attempt.cost.costMinor, 33);
  assert.equal(built.attemptInputs.length, 1);
  assert.equal(built.completionInputs.length, 0);
  const ledgerAttempt = Object.values(built.ledger.attempts)[0];
  assert.equal(ledgerAttempt.outcome, null);
  assert.equal(ledgerAttempt.costBasis, 'measured');
  assert.equal(ledgerAttempt.costMinor, 33);
  assert.equal(built.report.totals.attempts, 1);
  assert.equal(built.report.totals.pendingAttempts, 1);
  assert.equal(built.report.totals.completedAttempts, 0);
  assert.equal(built.report.totals.verifiedOutcomes, 0);
  const series = built.report.groups[0].series[0];
  assert.equal(series.cost.totalCostMinor, 33);
  assert.equal(series.cost.costPerVerifiedOutcomeMinor, null);
  assert.equal(series.cost.knownCostMinor, 33);
  assert.equal(series.flags.includes('missing_outcome'), true);
  assert.equal(built.delivery.verified, false);
  assert.equal(built.delivery.state, 'not_delivered');
  assert.equal(built.delivery.reasons.includes('run_blocked'), true);
});

test('worker completion before independent review stays pending, not verified', () => {
  const { doc } = fixtures.pending;
  assert.equal(doc.tasks[0].status, 'evidence_recorded');
  assert.equal(doc.reviewState.attempt, 0);
  const built = buildLifecycleScorecardLedger({ lifecycleDoc: doc, labels: LABELS });
  assert.equal(built.attempts.length, 1);
  const attempt = built.attempts[0];
  assert.equal(attempt.state, 'pending');
  assert.equal(attempt.recordable, true);
  assert.equal(attempt.outcome, null);
  assert.equal(attempt.completedAt, null);
  assert.equal(attempt.blockers.includes('review_outcome_missing'), true);
  assert.equal(attempt.modelVersion, MODEL_IMPL);
  assert.equal(attempt.provider, PROVIDER_IMPL);
  assert.equal(built.attemptInputs.length, 1);
  assert.equal(built.completionInputs.length, 0);
  const ledgerAttempt = Object.values(built.ledger.attempts)[0];
  assert.equal(ledgerAttempt.outcome, null);
  const report = buildLifecycleScorecardReport({ lifecycleDoc: doc, labels: LABELS, now: NOW, policy: { minSamples: 1 } }).report;
  assert.equal(report.totals.pendingAttempts, 1);
  assert.equal(report.totals.completedAttempts, 0);
  assert.equal(report.totals.verifiedOutcomes, 0);
  assert.equal(report.groups[0].series[0].flags.includes('missing_outcome'), true);
});

test('a reviewer whose identity is an implementer is never accepted (self-review)', () => {
  const doc = clone(fixtures.delivered.doc);
  doc.review.identity = 'engineer-1';
  for (const receipt of reviewReceipts(doc)) receipt.reviewerIdentity = 'engineer-1';
  const built = buildLifecycleScorecardLedger({ lifecycleDoc: doc, labels: LABELS });
  assert.equal(built.summary.attemptCount, 2);
  assert.equal(built.summary.verified, 0);
  assert.equal(built.summary.pending, 2);
  assert.equal(built.completionInputs.length, 0);
  for (const attempt of built.attempts) {
    assert.equal(attempt.recordable, true);
    assert.equal(attempt.outcome, null);
    assert.equal(attempt.state, 'pending');
    assert.equal(attempt.blockers.includes('self_review_forbidden'), true);
  }
  for (const attempt of Object.values(built.ledger.attempts)) assert.equal(attempt.outcome, null);
});

test('a review receipt without a declared reviewer identity does not complete the attempt', () => {
  const doc = clone(fixtures.delivered.doc);
  for (const receipt of reviewReceipts(doc)) delete receipt.reviewerIdentity;
  const built = buildLifecycleScorecardLedger({ lifecycleDoc: doc, labels: LABELS });
  assert.equal(built.summary.verified, 0);
  assert.equal(built.summary.rejected, 0);
  assert.equal(built.completionInputs.length, 0);
  for (const attempt of built.attempts) {
    assert.equal(attempt.outcome, null);
    assert.equal(attempt.state, 'pending');
    assert.equal(attempt.blockers.includes('reviewer_missing'), true);
  }
});

test('stale reviewer evidence is ignored and cannot verify or reject an attempt', () => {
  const doc = clone(fixtures.delivered.doc);
  for (const entry of doc.evidence) entry.stale = true;
  const built = buildLifecycleScorecardLedger({ lifecycleDoc: doc, labels: LABELS });
  assert.equal(built.summary.verified, 0);
  assert.equal(built.summary.rejected, 0);
  assert.equal(built.summary.pending, 2);
  assert.equal(built.completionInputs.length, 0);
  for (const attempt of built.attempts) {
    assert.equal(attempt.recordable, true);
    assert.equal(attempt.outcome, null);
    assert.equal(attempt.blockers.includes('review_evidence_stale'), true);
  }
});

test('a plan edit resets current attempts and old-plan dispatch attempts/receipts are ignored (stale doc)', () => {
  const doc = clone(fixtures.delivered.doc);
  doc.planRevision = 2;
  doc.status = 'plan';
  doc.delivery = null;
  doc.integration = null;
  doc.prDraft = null;
  doc.correctionsUsed = 0;
  doc.reviewState = { attempt: 0, promptId: null, lease: null, claim: null, outcome: null, status: null, lastResult: null, needsRereview: false };
  for (const task of doc.tasks) {
    task.attempt = 0;
    task.status = 'pending';
    task.promptId = null;
    task.lease = null;
    task.claim = null;
    task.outcome = null;
    task.criterionResults = null;
    task.evidenceRecordedAt = null;
    task.attemptArtifacts = null;
  }
  for (const entry of doc.evidence) entry.stale = true;
  for (const finding of doc.findings) if (finding.status === 'open') finding.stale = true;
  doc.events.push({
    seq: (Number.isInteger(doc.lastSeq) ? doc.lastSeq : doc.events.length) + 1,
    at: '2026-06-02T00:10:00.000Z',
    type: 'plan_edited',
    planRevision: 2,
  });
  const built = buildLifecycleScorecardLedger({ lifecycleDoc: doc, labels: LABELS });
  assert.equal(built.summary.attemptCount, 0);
  assert.equal(built.summary.verified, 0);
  assert.equal(built.summary.rejected, 0);
  assert.equal(built.attemptInputs.length, 0);
  assert.equal(Object.keys(built.ledger.attempts).length, 0);
  assert.equal(built.delivery.verified, false);
  assert.equal(built.delivery.state, 'not_delivered');
  assert.ok(built.ignored.some((entry) => entry.kind === 'dispatch_intent_ignored' && entry.reason === 'plan_revision_mismatch'));
  assert.ok(built.ignored.some((entry) => entry.kind === 'implementation_receipt_ignored'));
  assert.equal(built.ignored.some((entry) => entry.kind === 'runtime_rejected_outcome'), false);
});

test('a stale late outcome (runtime outcome_rejected) is surfaced, not mapped as an attempt', () => {
  const doc = clone(fixtures.delivered.doc);
  const firstReceipt = implementationReceipts(doc)[0];
  doc.events.push({
    seq: (Number.isInteger(doc.lastSeq) ? doc.lastSeq : doc.events.length) + 1,
    at: '2026-06-02T00:20:00.000Z',
    type: 'outcome_rejected',
    phase: 'implement',
    taskId: 'task-impl',
    attempt: 1,
    promptId: firstReceipt.promptId,
    code: 'lifecycle/stale-attempt',
  });
  doc.lastSeq = doc.events[doc.events.length - 1].seq;
  const mapped = mapLifecycleScorecardInput({ lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS });
  assert.equal(mapped.summary.attemptCount, 2);
  assert.equal(mapped.summary.verified, 1);
  assert.equal(mapped.summary.rejected, 1);
  assert.equal(mapped.delivery.verified, true);
  assert.ok(mapped.ignored.some((entry) => entry.kind === 'runtime_rejected_outcome' && entry.code === 'lifecycle/stale-attempt'));
});

test('integration combined-check failure is reported as failed delivery, separate from independent acceptance', () => {
  const doc = clone(fixtures.delivered.doc);
  doc.status = 'ready_for_integration';
  doc.delivery = null;
  doc.integration.lastOutcome = {
    type: 'integration_blocked', at: '2026-06-02T00:30:00.000Z', code: 'combined_check_failed',
    failedChecks: ['feature-tests'], candidateId: doc.integration.candidateId,
  };
  const baseState = integrationStateFor(doc, { integratedSha: 'd'.repeat(40) });
  const queue = baseState.queue.queues['queue-w333'];
  const candidateId = doc.integration.candidateId;
  const candidate = queue.candidates[candidateId];
  candidate.status = 'conflict';
  candidate.integrated = null;
  candidate.validation = {
    status: 'failed', stage: 'combined_checks', at: '2026-06-02T00:30:00.000Z',
    candidateSha: doc.integration.candidateSha, baseSha: doc.integration.baseSha,
    integratedSha: 'd'.repeat(40), checks: [{ name: 'feature-tests', passed: false }],
    failedChecks: [{ name: 'feature-tests', passed: false }],
  };
  candidate.conflict = { code: 'combined_check_failed', failedChecks: [{ name: 'feature-tests', passed: false }] };

  const mapped = mapLifecycleScorecardInput({ lifecycleDoc: doc, integrationState: baseState, labels: LABELS });
  assert.equal(mapped.delivery.verified, false);
  assert.equal(mapped.delivery.state, 'failed');
  assert.equal(mapped.delivery.reasons.includes('combined_check_failed'), true);
  assert.equal(mapped.delivery.reasons.includes('integration_validation_combined_checks'), true);
  assert.equal(mapped.delivery.checks[0].passed, false);
  // Reviewer acceptance is still its own fact; delivery failure is not substituted for it.
  assert.equal(mapped.summary.verified, 1);
  assert.equal(mapped.summary.rejected, 1);

  // Without integration state, the persisted lifecycle integration_blocked outcome is still failed.
  const docOnly = mapLifecycleScorecardInput({ lifecycleDoc: doc, labels: LABELS });
  assert.equal(docOnly.delivery.verified, false);
  assert.equal(docOnly.delivery.state, 'failed');
  assert.equal(docOnly.delivery.reasons.includes('combined_check_failed'), true);
});

test('delivery verification rejects SHA/binding mismatches and requires persisted delivery evidence', () => {
  const { doc } = fixtures.delivered;

  const docOnly = mapLifecycleScorecardInput({ lifecycleDoc: doc, labels: LABELS });
  assert.equal(docOnly.delivery.verified, true);
  assert.equal(docOnly.delivery.corroboratedByIntegrationState, false);
  assert.ok(docOnly.notes.some((note) => note.startsWith('integration_state_not_supplied')));

  const mismatchedState = mapLifecycleScorecardInput({
    lifecycleDoc: doc,
    integrationState: integrationStateFor(doc, { integratedSha: 'd'.repeat(40) }),
    labels: LABELS,
  });
  assert.equal(mismatchedState.delivery.verified, false);
  assert.equal(mismatchedState.delivery.state, 'inconsistent');
  assert.equal(mismatchedState.delivery.reasons.includes('integration_integrated_sha_mismatch'), true);

  const badRef = clone(doc);
  badRef.delivery.verifiedRefSha = 'e'.repeat(40);
  const badRefMapped = mapLifecycleScorecardInput({ lifecycleDoc: badRef, labels: LABELS });
  assert.equal(badRefMapped.delivery.verified, false);
  assert.equal(badRefMapped.delivery.state, 'inconsistent');
  assert.equal(badRefMapped.delivery.reasons.includes('verified_ref_sha_mismatch'), true);

  const missingDelivery = clone(doc);
  missingDelivery.delivery = null;
  const missingMapped = mapLifecycleScorecardInput({ lifecycleDoc: missingDelivery, labels: LABELS });
  assert.equal(missingMapped.delivery.verified, false);
  assert.equal(missingMapped.delivery.state, 'inconsistent');
  assert.equal(missingMapped.delivery.reasons.includes('delivery_record_missing'), true);

  const missingBindingState = integrationStateFor(doc);
  missingBindingState.bindings = {};
  const missingBinding = mapLifecycleScorecardInput({ lifecycleDoc: doc, integrationState: missingBindingState, labels: LABELS });
  assert.equal(missingBinding.delivery.verified, false);
  assert.equal(missingBinding.delivery.reasons.includes('integration_binding_missing'), true);
});

test('redelivery is idempotent: repeated mapping and duplicate persisted delivery/receipt records yield the same result', () => {
  const { doc } = fixtures.delivered;
  const input = { lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS, costReceipts: costReceiptsFor(doc) };
  const before = JSON.stringify(doc);
  const first = mapLifecycleScorecardInput(input);
  const second = mapLifecycleScorecardInput(input);
  assert.deepEqual(second, first);
  assert.equal(JSON.stringify(doc), before);

  const redelivered = clone(doc);
  const priorEvent = [...redelivered.events].reverse().find((event) => event.type === 'integration_delivered');
  redelivered.events.push({ ...priorEvent, seq: redelivered.events.length + 1 });
  const priorReview = reviewReceipts(redelivered).at(-1);
  redelivered.receipts.push({ ...priorReview });
  redelivered.receipts.push({ ...reviewReceipts(redelivered)[0] });
  const priorImpl = implementationReceipts(redelivered).at(-1);
  redelivered.receipts.push({ ...priorImpl });
  const replay = mapLifecycleScorecardInput({
    lifecycleDoc: redelivered, integrationState: integrationStateFor(redelivered), labels: LABELS, costReceipts: costReceiptsFor(redelivered),
  });
  assert.equal(replay.summary.attemptCount, first.summary.attemptCount);
  assert.equal(replay.summary.verified, first.summary.verified);
  assert.equal(replay.summary.rejected, first.summary.rejected);
  assert.equal(replay.attemptInputs.length, first.attemptInputs.length);
  assert.equal(replay.completionInputs.length, first.completionInputs.length);
  assert.equal(replay.delivery.verified, true);
  assert.equal(replay.delivery.state, 'verified');
  assert.equal(replay.ledger, undefined, 'mapping is not a ledger');
  // Ledger ids and values stay stable under redelivery.
  const ledgerA = buildLifecycleScorecardLedger(input).ledger;
  const ledgerB = buildLifecycleScorecardLedger({
    lifecycleDoc: redelivered, integrationState: integrationStateFor(redelivered), labels: LABELS, costReceipts: costReceiptsFor(redelivered),
  }).ledger;
  assert.deepEqual(ledgerB, ledgerA);
});

test('missing provider/model stays null and unrecordable (never fabricated)', () => {
  const doc = clone(fixtures.delivered.doc);
  const correction = implementationReceipts(doc).find((receipt) => receipt.phase === 'correction' && receipt.attempt === 2);
  assert.ok(correction);
  correction.provider = null;
  correction.model = null;
  const built = buildLifecycleScorecardLedger({ lifecycleDoc: doc, labels: LABELS });
  assert.equal(built.attempts.length, 2);
  const second = built.attempts[1];
  assert.equal(second.modelVersion, null);
  assert.equal(second.provider, null);
  assert.equal(second.recordable, false);
  assert.equal(second.state, 'unrecordable');
  assert.equal(second.blockers.includes('model_version_missing'), true);
  assert.equal(second.blockers.includes('provider_missing'), true);
  assert.equal(built.attemptInputs.length, 1);
  assert.equal(built.completionInputs.length, 1);
  assert.equal(Object.keys(built.ledger.attempts).length, 1);
  assert.equal(built.summary.unrecordableAttempts, 1);
  assert.equal(built.summary.verified, 0);
  assert.equal(built.summary.rejected, 1);
  assert.equal(built.attempts[0].attemptId, built.attemptInputs[0].attemptId);
  assert.equal(Object.values(built.ledger.attempts).every((attempt) => attempt.modelVersion === MODEL_IMPL), true);
  // The verified-second outcome must not leak into the report as verified.
  const report = buildLifecycleScorecardReport({ lifecycleDoc: doc, labels: LABELS, now: NOW, policy: { minSamples: 1 } }).report;
  assert.equal(report.totals.verifiedOutcomes, 0);
  assert.equal(report.totals.rejectedOutcomes, 1);
});

test('missing caller labels leave attempts unrecordable rather than guessing task type/sensitivity/policy arm', () => {
  const { doc } = fixtures.delivered;
  const mapped = mapLifecycleScorecardInput({ lifecycleDoc: doc, labels: null });
  assert.equal(mapped.acceptances.length, 0);
  assert.equal(mapped.attemptInputs.length, 0);
  assert.equal(mapped.completionInputs.length, 0);
  assert.equal(mapped.summary.unrecordableAttempts, 2);
  for (const attempt of mapped.attempts) {
    assert.equal(attempt.recordable, false);
    assert.equal(attempt.state, 'unrecordable');
    assert.equal(attempt.taskType, null);
    assert.equal(attempt.sensitivity, null);
    assert.equal(attempt.policyArm, null);
    assert.equal(attempt.blockers.includes('label_task_type_missing'), true);
    assert.equal(attempt.blockers.includes('label_sensitivity_missing'), true);
    assert.equal(attempt.blockers.includes('label_policy_arm_missing'), true);
  }
  // An invalid sensitivity label is refused, not coerced.
  const bad = mapLifecycleScorecardInput({ lifecycleDoc: doc, labels: { ...LABELS, sensitivity: 'internal' } });
  assert.equal(bad.acceptances.length, 0);
  assert.equal(bad.attempts[0].blockers.includes('label_sensitivity_not_allowed'), true);
});

test('invalid input shapes fail loudly with typed adapter errors', () => {
  assert.throws(() => mapLifecycleScorecardInput(null), (error) => error instanceof LifecycleScorecardAdapterError && error.code === 'scorecardOutcome/invalid-input');
  const { doc } = fixtures.delivered;
  assert.throws(() => mapLifecycleScorecardInput({ lifecycleDoc: { ...doc, schema: 'wrong' } }), (error) => error instanceof LifecycleScorecardAdapterError && error.code === 'scorecardOutcome/invalid-lifecycle-doc');
  assert.throws(() => mapLifecycleScorecardInput({ lifecycleDoc: doc, labels: { ...LABELS, bogus: true } }), (error) => error instanceof LifecycleScorecardAdapterError && error.code === 'scorecardOutcome/invalid-labels');
  assert.throws(() => mapLifecycleScorecardInput({ lifecycleDoc: doc, integrationState: { schema: 'wrong' } }), (error) => error instanceof LifecycleScorecardAdapterError && error.code === 'scorecardOutcome/invalid-integration-state');
  assert.throws(() => mapLifecycleScorecardInput({ lifecycleDoc: doc, unknownField: true }), (error) => error instanceof LifecycleScorecardAdapterError && error.code === 'scorecardOutcome/invalid-input');
  assert.throws(() => buildLifecycleScorecardReport({ lifecycleDoc: doc, labels: LABELS }), (error) => error && error.code === 'adaptiveRouting/missing-clock');
});

test('adapter source is pure/read-only and results are deterministic', () => {
  const source = readFileSync(new URL('../src/scorecardOutcomeAdapter.js', import.meta.url), 'utf8');
  for (const forbidden of [
    'Date.now', 'Math.random', 'new Date()', 'new Date ()', 'node:fs', 'node:sqlite', 'node:http', 'node:https',
    'node:net', 'node:child_process', 'DatabaseSync', 'fetch(', 'require(', 'process.env', 'writeFile', 'readFile',
  ]) {
    assert.equal(source.includes(forbidden), false, `adapter source must not contain ${forbidden}`);
  }
  assert.equal(/new Date\s*\(\s*\)/.test(source), false);
  const { doc } = fixtures.delivered;
  const input = { lifecycleDoc: doc, integrationState: integrationStateFor(doc), labels: LABELS, costReceipts: costReceiptsFor(doc) };
  const one = mapLifecycleScorecardInput(input);
  const two = mapLifecycleScorecardInput(input);
  assert.equal(JSON.stringify(one), JSON.stringify(two));
  assert.deepEqual(one, two);
  const before = JSON.stringify(input);
  mapLifecycleScorecardInput(input);
  buildLifecycleScorecardLedger(input);
  buildLifecycleScorecardReport({ ...input, now: NOW, policy: { minSamples: 1 } });
  assert.equal(JSON.stringify(input), before, 'mapping never mutates the doc, integration state, labels or receipts');
  assert.equal(Object.isFrozen(one.attempts[0].cost), true);
  assert.equal(Object.isFrozen(one.acceptances[0].criteria), true);
});

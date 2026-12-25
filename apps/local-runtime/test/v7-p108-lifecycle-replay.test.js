// IMM-02 legacy compatibility: these tests exercise pre-existing lifecycle delivery that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_V7_LIFECYCLE_EVIDENCE_GATE_MODE = 'compat';

// V7.1 P1-08 / P0-08 — lifecycle -> executionReplay adapter.
//
// The lifecycle documents in these tests are produced by the REAL
// createV7LifecycleRuntime against a minimal temp SQLite schema holding the
// canonical workforce_settings table plus the owner/project scope rows the
// runtime revalidates.  Prompt dispatch and the worker result are deterministic
// local fixtures (no provider/network).  The replay input/DTO is then built by
// the pure adapter and pure executionReplay core.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createV7LifecycleRuntime } from '../src/lifecycleRuntime.js';
import {
  LIFECYCLE_REPLAY_ADAPTER_SCHEMA,
  LIFECYCLE_REPLAY_INTEGRATION_SETTINGS_KEY,
  LifecycleReplayAdapterError,
  buildLifecycleReplay,
  buildLifecycleReplayBundle,
  loadLifecycleReplaySources,
  mapLifecycleReplayInput,
  replayLifecycleRunFromSqlite,
  verifyLifecycleReplayDelivery,
} from '../src/lifecycleReplayAdapter.js';

const OWNER_ID = 'u_w318_adapter';
const ACTOR = { userId: OWNER_ID };
const WORKER_OWNER = 'worker-w318-adapter';
const CLOCK_START = Date.parse('2026-06-01T00:00:00Z');
const BAD_FEATURE = 'export function double(x) { return x + 1; }\n';
const GOOD_FEATURE = 'export function double(x) { return x * 2; }\n';
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const HARNESS_SCHEMA = `
CREATE TABLE workforce_settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE users (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT);
CREATE TABLE organizations (id TEXT PRIMARY KEY, tenant_id TEXT, name TEXT);
CREATE TABLE workspaces (id TEXT PRIMARY KEY, org_id TEXT, name TEXT);
CREATE TABLE projects (id TEXT PRIMARY KEY, workspace_id TEXT, name TEXT, kind TEXT, description TEXT);
`;

function createHarness(db) {
  db.exec(HARNESS_SCHEMA);
  db.prepare('INSERT INTO users (id, tenant_id, status) VALUES (?, ?, ?)').run(OWNER_ID, 'tenant-w318', 'active');
  db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?, ?, ?)').run('org-w318', 'tenant-w318', 'W318 Org');
  db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?, ?, ?)').run('ws-w318', 'org-w318', 'W318 Workspace');
  db.prepare('INSERT INTO projects (id, workspace_id, name, kind, description) VALUES (?, ?, ?, ?, ?)')
    .run('project-w318', 'ws-w318', 'W318 Project', 'greenfield', null);

  let tick = 0;
  const clock = () => CLOCK_START + tick * 1000;
  const runtime = createV7LifecycleRuntime({ db, ownerUserId: OWNER_ID, now: clock });
  let promptCounter = 0;
  let latest = null;
  const runRows = new Map();
  const dispatchPrompt = async (payload) => {
    promptCounter += 1;
    const id = `pr_w318_${promptCounter}`;
    latest = { id, payload };
    return { status: 201, body: { id, status: 'queued' } };
  };
  const runRow = (id, payload) => ({
    id,
    metadata_json: JSON.stringify(payload.metadata),
    attempts: 1,
    lease_expires_at: new Date(CLOCK_START + 10 * 60 * 1000).toISOString(),
  });
  const claimLatest = async (resultForPhase) => {
    assert.ok(latest, 'a prompt was dispatched');
    const { id, payload } = latest;
    const row = runRow(id, payload);
    const claim = runtime.admitPromptClaim(row, { ownerId: WORKER_OWNER });
    assert.equal(claim.allowed, true, `lifecycle claim refused: ${JSON.stringify(claim)}`);
    runRows.set(id, row);
    const outcome = runtime.recordPromptOutcome(row, { ownerId: WORKER_OWNER }, {
      status: 'completed',
      output: 'deterministic local fixture output',
      lifecycleResult: resultForPhase(payload.metadata.lifecycle.phase, payload),
    });
    assert.equal(outcome.accepted, true, JSON.stringify(outcome));
    return outcome;
  };
  return { db, runtime, dispatchPrompt, claimLatest, runRows, latest: () => latest };
}

function planBody() {
  const goodSha = sha256(GOOD_FEATURE);
  return {
    projectId: 'project-w318',
    title: 'W318 add doubling helper',
    correlationId: 'corr-w318-lifecycle-replay',
    goal: { id: 'goal-w318', revision: 'g1', statement: 'Add a double() helper backed by objective evidence.' },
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

async function runDeliveredLifecycle(harness, { staleLateOutcome = false, integrationEventToken = null } = {}) {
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

  if (staleLateOutcome) {
    const firstRunRow = harness.runRows.values().next().value;
    const stale = runtime.recordPromptOutcome(firstRunRow, { ownerId: WORKER_OWNER }, {
      status: 'completed', output: 'late duplicate outcome', lifecycleResult: { evidence: badEvidence() },
    });
    assert.equal(stale.accepted, false);
    assert.equal(stale.code, 'lifecycle/stale-attempt');
    view = runtime.getRun(runId);
  }

  const candidateSha = 'a'.repeat(40);
  const baseSha = 'b'.repeat(40);
  const integratedSha = 'c'.repeat(40);
  view = runtime.recordIntegrationEnqueued(runId, {
    actor: ACTOR,
    binding: {
      candidateId: 'cand-w318', candidateSha, baseSha,
      changedFiles: ['feature.mjs'], repository: '/tmp/shall-w318-replay-repo', targetBranch: 'main',
    },
  });
  view = runtime.recordIntegrationAttempt(runId, {
    actor: ACTOR, type: 'integration_integrating',
    data: {
      candidateId: 'cand-w318', attempt: 1, candidateSha, baseSha,
      ...(integrationEventToken ? { token: integrationEventToken } : {}),
    },
  });
  view = runtime.recordIntegrationDelivered(runId, {
    actor: ACTOR,
    delivery: {
      integratedSha, verifiedRefSha: integratedSha, repository: '/tmp/shall-w318-replay-repo',
      targetBranch: 'main', checks: [{ name: 'feature-tests', passed: true }],
    },
  });
  assert.equal(view.status, 'delivered');
  return { doc: runtime.getRun(runId), runId };
}

async function runStoppedAndResumedLifecycle(harness, { revoke = false } = {}) {
  const { runtime, dispatchPrompt } = harness;
  const created = runtime.createRun(planBody(), { actor: ACTOR });
  const runId = created.runId;
  await runtime.authorizeRun(runId, {
    expectedRevision: created.revision, confirm: true, mode: 'execute',
  }, { actor: ACTOR, dispatchPrompt });
  let view;
  if (revoke) {
    view = runtime.revoke(runId, { reason: 'owner revoked fixture authorization' }, { actor: ACTOR });
  } else {
    view = runtime.stop(runId, { reason: 'owner stop fixture' }, { actor: ACTOR });
  }
  const stoppedDoc = runtime.getRun(runId);
  assert.equal(stoppedDoc.status, 'cancelled');
  const resumed = runtime.resume(runId, { expectedRevision: stoppedDoc.revision, confirm: true }, { actor: ACTOR });
  assert.equal(resumed.status, 'plan');
  return { stoppedDoc, resumedDoc: runtime.getRun(runId), runId };
}

function makeIntegrationState(doc, options = {}) {
  const integration = doc.integration;
  const delivery = doc.delivery;
  const candidateId = integration.candidateId;
  const integrated = {
    candidateSha: integration.candidateSha,
    baseSha: integration.baseSha,
    integratedSha: delivery.integratedSha,
    checks: [{
      name: 'feature-tests', passed: true,
      ...(options.checkMessage ? { message: options.checkMessage } : {}),
    }],
    token: options.integratedToken ?? 7,
  };
  const candidate = {
    id: candidateId,
    candidateSha: integration.candidateSha,
    baseSha: integration.baseSha,
    status: 'integrated',
    integrated,
  };
  const queue = {
    schema: 'shall.integrationQueue.state.v1', version: 1, key: 'target-w318',
    target: { repository: integration.repository, targetBranch: integration.targetBranch },
    candidates: { [candidateId]: candidate },
    events: [],
  };
  return {
    schema: 'shall.v7Lifecycle.integration.state.v1',
    version: 1,
    queue: { schema: 'shall.integrationQueue.state.v1', version: 1, queues: { 'target-w318': queue } },
    bindings: {
      [doc.runId]: {
        schema: 'shall.v7Lifecycle.integration.binding.v1',
        runId: doc.runId, correlationId: doc.correlationId,
        repository: integration.repository, targetBranch: integration.targetBranch,
        candidateId,
        ...(options.bindingSecret ? { ownershipToken: options.bindingSecret } : {}),
      },
    },
    targetChecks: {},
  };
}

let deliveredFixturePromise = null;
function getDeliveredFixture() {
  if (!deliveredFixturePromise) {
    deliveredFixturePromise = (async () => {
      const db = new DatabaseSync(':memory:');
      try {
        const harness = createHarness(db);
        const { doc } = await runDeliveredLifecycle(harness);
        return { doc };
      } finally {
        db.close();
      }
    })();
  }
  return deliveredFixturePromise;
}

function stageOf(replay, name) {
  return replay.stages.find((stage) => stage.stage === name);
}

test('V7.1 P1-08 adapter: a real plan->authorize->execute->evidence->review->correction->re-review->integration->delivered run maps to a confirmed replay', async () => {
  const { doc } = await getDeliveredFixture();
  const before = JSON.stringify(doc);
  const bundle = buildLifecycleReplayBundle(doc);
  const { replay } = bundle;
  assert.equal(bundle.schema, LIFECYCLE_REPLAY_ADAPTER_SCHEMA);
  assert.equal(bundle.readOnly, true);
  assert.equal(replay.schema, 'shall.executionReplay.v1');
  assert.equal(replay.readOnly, true);
  assert.equal(replay.timeline.length, doc.events.length);
  assert.deepEqual(replay.timeline.map((entry) => entry.seq), doc.events.map((event) => event.seq));
  assert.equal(replay.sourceCounts.receipts, replay.receipts.length);
  assert.ok(replay.receipts.length > doc.receipts.length, 'prompt receipts are attached to each confirmed outcome event');

  const dispatchEvent = doc.events.find((event) => event.type === 'task_dispatch_intent');
  const mappedDispatch = replay.timeline.find((entry) => entry.seq === dispatchEvent.seq);
  assert.equal(mappedDispatch.type, 'claim');
  assert.equal(mappedDispatch.stage, 'claim');
  assert.equal(mappedDispatch.refs.originalType, 'task_dispatch_intent');
  const reviewDispatch = doc.events.find((event) => event.type === 'review_dispatch_intent');
  const mappedReview = replay.timeline.find((entry) => entry.seq === reviewDispatch.seq);
  assert.equal(mappedReview.type, 'review');
  assert.equal(mappedReview.stage, 'review');
  assert.equal(mappedReview.refs.originalType, 'review_dispatch_intent');
  const integrating = doc.events.find((event) => event.type === 'integration_integrating');
  const mappedIntegrating = replay.timeline.find((entry) => entry.seq === integrating.seq);
  assert.equal(mappedIntegrating.type, 'integration');
  assert.equal(mappedIntegrating.stage, 'integration');
  assert.equal(mappedIntegrating.refs.originalType, 'integration_integrating');
  assert.equal(mappedIntegrating.refs.integrationAttempt, 1);

  assert.equal(stageOf(replay, 'plan').status, 'started');
  assert.equal(stageOf(replay, 'authorize').status, 'completed');
  assert.equal(stageOf(replay, 'authorize').confirmed, true);
  assert.equal(stageOf(replay, 'claim').status, 'completed');
  assert.equal(stageOf(replay, 'claim').confirmed, true);
  assert.equal(stageOf(replay, 'execute').status, 'started');
  assert.equal(stageOf(replay, 'evidence').status, 'completed');
  assert.equal(stageOf(replay, 'evidence').confirmed, true);
  assert.equal(stageOf(replay, 'review').status, 'completed');
  assert.equal(stageOf(replay, 'review').confirmed, true);
  assert.equal(stageOf(replay, 'correction').status, 'started');
  assert.equal(stageOf(replay, 'integration').status, 'started');
  assert.equal(stageOf(replay, 'delivery').status, 'completed');
  assert.equal(stageOf(replay, 'delivery').confirmed, true);
  assert.equal(stageOf(replay, 'stop').status, 'not_started');

  assert.equal(replay.outcome.status, 'delivered');
  assert.equal(replay.outcome.confirmed, true);
  assert.equal(replay.outcome.terminal, true);
  assert.equal(replay.outcome.lastStage, 'delivery');
  assert.equal(replay.integrity.clean, true);
  assert.equal(replay.integrity.errorCount, 0);
  assert.equal(replay.integrity.missingReceipts, 0);
  assert.equal(replay.integrity.ambiguousReceipts, 0);
  assert.equal(replay.integrity.uncertainStages, 0);
  assert.equal(replay.issues.some((issue) => issue.code === 'missing_scope_field'), false);
  assert.deepEqual(
    replay.statusTransitions.map((transition) => `${transition.from}>${transition.to}`),
    [
      'plan>authorized', 'authorized>executing', 'executing>review', 'review>correction',
      'correction>re_review', 're_review>ready_for_integration', 'ready_for_integration>delivered',
    ],
  );
  assert.ok(replay.statusTransitions.every((transition) => transition.allowed === true));

  assert.equal(bundle.delivery.verified, true);
  assert.equal(bundle.delivery.outcomeConfirmed, true);
  assert.equal(bundle.delivery.outcomeStatus, 'delivered');
  assert.equal(bundle.delivery.integratedSha, doc.delivery.integratedSha);
  assert.equal(bundle.delivery.verifiedRefSha, doc.delivery.verifiedRefSha);
  assert.equal(bundle.delivery.reason, 'verified');
  assert.equal(bundle.delivery.eventSeq, doc.events.find((event) => event.type === 'integration_delivered').seq);

  const deliveryReceipt = replay.receipts.find((receipt) => receipt.refs.lifecycleDelivery === true);
  assert.ok(deliveryReceipt);
  assert.equal(deliveryReceipt.refs.verified, true);
  assert.equal(deliveryReceipt.status, 'completed');
  assert.equal(deliveryReceipt.refs.integratedSha, doc.delivery.integratedSha);
  assert.equal(deliveryReceipt.refs.verifiedRefSha, doc.delivery.verifiedRefSha);
  assert.equal(deliveryReceipt.refs.candidateId, doc.integration.candidateId);
  assert.equal(stageOf(replay, 'delivery').receiptIds.includes(deliveryReceipt.receiptId), true);
  assert.ok(stageOf(replay, 'evidence').receiptIds.length > 0);
  assert.ok(stageOf(replay, 'review').receiptIds.length > 0);

  assert.equal(replay.approvals.length, 1);
  assert.equal(replay.approvals[0].approvalId, doc.authorization.grantId);
  assert.equal(replay.approvals[0].status, 'granted');
  assert.ok(replay.artifacts.length >= 4);
  for (const artifact of replay.artifacts) {
    assert.match(artifact.sha256, /^[0-9a-f]{64}$/);
    assert.equal(artifact.hashValid, true);
    assert.equal(Object.hasOwn(artifact, 'content'), false);
    assert.equal(Object.hasOwn(artifact, 'body'), false);
    assert.equal(Object.hasOwn(artifact, 'data'), false);
  }
  assert.ok(bundle.notes.some((note) => note.includes('adapter remapped')));
  assert.ok(bundle.notes.some((note) => note.includes('integration queue state was not supplied')));
  assert.equal(JSON.stringify(doc), before, 'mapping/build must not mutate the lifecycle document');
});

test('V7.1 P1-08 adapter: a real owner stop resolves the stop stage and a real resume archives stopHistory', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const harness = createHarness(db);
    const { stoppedDoc, resumedDoc } = await runStoppedAndResumedLifecycle(harness);
    const stopped = buildLifecycleReplayBundle(stoppedDoc);
    assert.equal(stopped.replay.outcome.status, 'stopped');
    assert.equal(stopped.replay.outcome.confirmed, true);
    assert.equal(stopped.replay.stop.requested, true);
    assert.equal(stopped.replay.stop.resolved, true);
    assert.equal(stopped.replay.stop.pending, false);
    assert.equal(stopped.replay.stop.reason, 'owner stop fixture');
    assert.equal(stageOf(stopped.replay, 'stop').status, 'completed');
    assert.equal(stopped.delivery.verified, false);
    assert.ok(stopped.replay.timeline.some((entry) => entry.type === 'stop_requested'));
    assert.ok(stopped.replay.timeline.some((entry) => entry.type === 'run_cancelled'));

    const resumed = buildLifecycleReplayBundle(resumedDoc);
    assert.equal(resumed.replay.stopHistory.length, 1);
    assert.equal(resumed.replay.stopHistory[0].reason, 'owner stop fixture');
    assert.equal(resumed.replay.stopHistory[0].resolved, true);
    assert.equal(resumed.replay.stop.requested, false);
    assert.equal(resumed.replay.stop.resolved, false);
    assert.ok(resumed.replay.timeline.some((entry) => entry.type === 'run_resumed_to_plan'));
    assert.ok(resumed.replay.statusTransitions.some((transition) => transition.from === 'cancelled' && transition.to === 'plan' && transition.allowed === true));
    assert.equal(resumed.replay.approvals.length, 0, 'resume invalidates the authorization grant');
  } finally {
    db.close();
  }
});

test('V7.1 P1-08 adapter: a real authorization revocation is surfaced as stop.revoked plus approval_not_granted uncertainty', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const harness = createHarness(db);
    const { stoppedDoc } = await runStoppedAndResumedLifecycle(harness, { revoke: true });
    const bundle = buildLifecycleReplayBundle(stoppedDoc);
    assert.equal(bundle.replay.stop.revoked, true);
    assert.equal(bundle.replay.stop.requested, true);
    assert.equal(bundle.replay.stop.resolved, true);
    assert.equal(bundle.replay.approvals.length, 1);
    assert.equal(bundle.replay.approvals[0].status, 'revoked');
    assert.ok(bundle.replay.issues.some((issue) => issue.code === 'approval_not_granted' && issue.stage === 'authorize'));
    assert.equal(stageOf(bundle.replay, 'authorize').status, 'uncertain');
    assert.equal(stageOf(bundle.replay, 'authorize').confirmed, false);
    assert.equal(bundle.replay.outcome.status, 'uncertain');
    assert.equal(bundle.replay.outcome.claimedStatus, 'stopped');
    assert.equal(bundle.replay.outcome.confirmed, false);
    assert.ok(bundle.replay.integrity.errorCount > 0);
  } finally {
    db.close();
  }
});

test('V7.1 P1-08 adapter: a real stale late worker outcome is marked stale and does not disturb the confirmed delivery', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    const harness = createHarness(db);
    const { doc } = await runDeliveredLifecycle(harness, { staleLateOutcome: true });
    const staleEvent = doc.events.find((event) => event.type === 'outcome_rejected' && event.code === 'lifecycle/stale-attempt');
    assert.ok(staleEvent);
    assert.equal(staleEvent.attempt, 1);
    const bundle = buildLifecycleReplayBundle(doc);
    const entry = bundle.replay.timeline.find((item) => item.seq === staleEvent.seq);
    assert.equal(entry.stale, true);
    assert.equal(entry.applied, false);
    assert.ok(bundle.replay.issues.some((issue) => issue.code === 'stale_attempt' && issue.seq === staleEvent.seq));
    assert.equal(bundle.replay.integrity.staleAttempts, 1);
    assert.equal(stageOf(bundle.replay, 'evidence').status, 'completed');
    assert.equal(bundle.replay.outcome.status, 'delivered');
    assert.equal(bundle.replay.outcome.confirmed, true);
    assert.equal(bundle.delivery.verified, true);
  } finally {
    db.close();
  }
});

test('V7.1 P1-08 adapter: delivery confirmation requires the persisted delivery record and matching verifiedRefSha, not status alone', async () => {
  const { doc } = await getDeliveredFixture();
  const missingDelivery = structuredClone(doc);
  delete missingDelivery.delivery;
  assert.equal(missingDelivery.status, 'delivered');
  const missingBundle = buildLifecycleReplayBundle(missingDelivery);
  assert.equal(stageOf(missingBundle.replay, 'delivery').status, 'uncertain');
  assert.equal(stageOf(missingBundle.replay, 'delivery').confirmed, false);
  assert.ok(missingBundle.replay.issues.some((issue) => issue.code === 'missing_receipt' && issue.stage === 'delivery'));
  assert.equal(missingBundle.delivery.verified, false);
  assert.notEqual(missingBundle.replay.outcome.status, 'delivered');
  assert.equal(missingBundle.replay.outcome.confirmed, false);

  const badRef = structuredClone(doc);
  badRef.delivery.verifiedRefSha = 'd'.repeat(40);
  const badRefBundle = buildLifecycleReplayBundle(badRef);
  assert.equal(stageOf(badRefBundle.replay, 'delivery').status, 'uncertain');
  assert.equal(stageOf(badRefBundle.replay, 'delivery').confirmed, false);
  assert.ok(badRefBundle.replay.issues.some((issue) => issue.code === 'ambiguous_receipt' && issue.stage === 'delivery'));
  assert.equal(badRefBundle.delivery.verified, false);
  assert.equal(badRefBundle.delivery.reason, 'verified_ref_sha_mismatch');
  assert.notEqual(badRefBundle.replay.outcome.status, 'delivered');
});

test('V7.1 P1-08 adapter: a missing prompt outcome receipt makes the outcome uncertain even when the delivery receipt itself is verified', async () => {
  const { doc } = await getDeliveredFixture();
  const withoutReviewReceipt = structuredClone(doc);
  const passReceipt = withoutReviewReceipt.receipts.find((receipt) => receipt.phase === 'review' && receipt.verdict === 'pass');
  assert.ok(passReceipt);
  withoutReviewReceipt.receipts = withoutReviewReceipt.receipts.filter((receipt) => receipt !== passReceipt);
  const bundle = buildLifecycleReplayBundle(withoutReviewReceipt);
  assert.ok(bundle.replay.issues.some((issue) => issue.code === 'missing_receipt' && issue.stage === 'review'));
  assert.equal(stageOf(bundle.replay, 'review').status, 'uncertain');
  assert.equal(stageOf(bundle.replay, 'review').confirmed, false);
  assert.equal(bundle.replay.outcome.status, 'uncertain');
  assert.equal(bundle.replay.outcome.claimedStatus, 'delivered');
  assert.equal(bundle.replay.outcome.confirmed, false);
  assert.equal(bundle.delivery.verified, true);
  assert.equal(bundle.delivery.outcomeConfirmed, false);
  assert.equal(verifyLifecycleReplayDelivery(bundle.replay).verified, true);
});

test('V7.1 P1-08 adapter: mapping is side-effect free, deterministic and deeply frozen across reruns', async () => {
  const { doc } = await getDeliveredFixture();
  const before = JSON.stringify(doc);
  const inputA = mapLifecycleReplayInput(doc);
  const inputB = mapLifecycleReplayInput(doc);
  assert.deepEqual(inputA, inputB);
  assert.notEqual(inputA, inputB);
  assert.notEqual(inputA.events[0], doc.events[0]);
  const inputBefore = JSON.stringify(inputA);
  const bundleA = buildLifecycleReplayBundle(doc);
  const bundleB = buildLifecycleReplayBundle(doc);
  const replayA = buildLifecycleReplay(doc);
  assert.equal(bundleA.replay.digest, bundleB.replay.digest);
  assert.equal(bundleA.replay.digest, replayA.digest);
  assert.equal(JSON.stringify(bundleA), JSON.stringify(bundleB));
  assert.equal(JSON.stringify(inputA), inputBefore);
  assert.equal(JSON.stringify(doc), before);
  assert.equal(Object.isFrozen(bundleA), true);
  assert.equal(Object.isFrozen(bundleA.replay), true);
  assert.equal(Object.isFrozen(bundleA.replay.timeline[0]), true);
  assert.equal(Object.isFrozen(bundleA.notes), true);
  // Mutating the mapped input must not reach the source document.
  inputA.events[0].refs.planRevision = 999;
  inputA.title = 'mutated-after-mapping';
  assert.equal(JSON.stringify(doc), before);
  assert.equal(buildLifecycleReplayBundle(doc).replay.digest, bundleA.replay.digest);
});

test('V7.1 P1-08 adapter: tokens, ownership tokens, credential-shaped strings and sensitive markers are not copied or are redacted', async () => {
  const { doc: base } = await getDeliveredFixture();
  const doc = structuredClone(base);
  doc.title = 'Fix double using Bearer TITLE_SECRET_W318_ABCDEFGH';
  doc.integration.ownershipToken = 'OWNERSHIP_SECRET_W318_ABCDEFGH';
  const integrating = doc.events.find((event) => event.type === 'integration_integrating');
  integrating.token = 'EVENT_TOKEN_SECRET_W318_ABCDEFGH';
  integrating.reason = 'note with CUSTOM_SECRET_MARKER_W318';
  const integrationState = makeIntegrationState(doc, {
    bindingSecret: 'BINDING_SECRET_W318_ABCDEFGH',
    checkMessage: 'CHECK_MESSAGE_SECRET_W318_ABCDEFGH',
    integratedToken: 999,
  });
  const options = { sensitiveMarkers: ['CUSTOM_SECRET_MARKER_W318'] };
  const input = mapLifecycleReplayInput(doc, integrationState, options);
  const inputJson = JSON.stringify(input);
  assert.equal(inputJson.includes('OWNERSHIP_SECRET_W318_ABCDEFGH'), false);
  assert.equal(inputJson.includes('EVENT_TOKEN_SECRET_W318_ABCDEFGH'), false);
  assert.equal(inputJson.includes('BINDING_SECRET_W318_ABCDEFGH'), false);
  assert.equal(inputJson.includes('CHECK_MESSAGE_SECRET_W318_ABCDEFGH'), false);
  const bundle = buildLifecycleReplayBundle(doc, integrationState, options);
  const dtoJson = JSON.stringify(bundle);
  assert.equal(dtoJson.includes('TITLE_SECRET_W318_ABCDEFGH'), false);
  assert.equal(dtoJson.includes('CUSTOM_SECRET_MARKER_W318'), false);
  assert.equal(dtoJson.includes('OWNERSHIP_SECRET_W318_ABCDEFGH'), false);
  assert.equal(dtoJson.includes('EVENT_TOKEN_SECRET_W318_ABCDEFGH'), false);
  assert.equal(dtoJson.includes('BINDING_SECRET_W318_ABCDEFGH'), false);
  assert.equal(dtoJson.includes('CHECK_MESSAGE_SECRET_W318_ABCDEFGH'), false);
  assert.ok(bundle.replay.redactions.redactedValues > 0);
  assert.ok(dtoJson.includes('lifecycleDelivery'));
  assert.equal(bundle.delivery.verified, true);
  assert.equal(bundle.delivery.queue.corroborated, true);
});

test('V7.1 P1-08 adapter: integration queue state must corroborate the integrated SHA or delivery becomes uncertain', async () => {
  const { doc } = await getDeliveredFixture();
  const state = makeIntegrationState(doc);
  const good = buildLifecycleReplayBundle(doc, state);
  assert.equal(good.delivery.verified, true);
  assert.equal(good.delivery.queue.corroborated, true);
  assert.equal(good.replay.outcome.status, 'delivered');
  assert.equal(good.replay.outcome.confirmed, true);

  const bad = structuredClone(state);
  for (const queue of Object.values(bad.queue.queues)) {
    for (const candidate of Object.values(queue.candidates)) {
      candidate.integrated.integratedSha = 'e'.repeat(40);
    }
  }
  const bundle = buildLifecycleReplayBundle(doc, bad);
  assert.equal(bundle.delivery.verified, false);
  assert.equal(bundle.delivery.queue.corroborated, false);
  assert.ok(bundle.delivery.queue.reasons.includes('integration_queue_integrated_sha_mismatch'));
  assert.equal(stageOf(bundle.replay, 'delivery').status, 'uncertain');
  assert.equal(bundle.replay.outcome.confirmed, false);
  assert.notEqual(bundle.replay.outcome.status, 'delivered');
  assert.ok(bundle.replay.issues.some((issue) => issue.code === 'ambiguous_receipt' && issue.stage === 'delivery'));
});

test('V7.1 P1-08 adapter: the read-only SQLite loader reproduces the replay-with-queue bundle and leaves the database bytes unchanged', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w318-replay-'));
  const dbPath = join(dir, 'lifecycle-replay.db');
  try {
    const db = new DatabaseSync(dbPath);
    let doc;
    let integrationState;
    try {
      const harness = createHarness(db);
      const result = await runDeliveredLifecycle(harness, { integrationEventToken: 'SQLITE_EVENT_TOKEN_SECRET_W318' });
      doc = result.doc;
      integrationState = makeIntegrationState(doc, { bindingSecret: 'SQLITE_BINDING_SECRET_W318' });
      db.prepare(`INSERT INTO workforce_settings (key, value_json, updated_at) VALUES (?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
        .run(LIFECYCLE_REPLAY_INTEGRATION_SETTINGS_KEY, JSON.stringify(integrationState), '2026-06-01T00:05:00.000Z');
    } finally {
      db.close();
    }
    const hashFile = () => createHash('sha256').update(readFileSync(dbPath)).digest('hex');
    const before = hashFile();
    const viaLoader = replayLifecycleRunFromSqlite(dbPath, doc.runId);
    assert.equal(hashFile(), before, 'the loader must not change the SQLite file bytes');
    const direct = buildLifecycleReplayBundle(doc, integrationState);
    assert.equal(viaLoader.replay.digest, direct.replay.digest);
    assert.equal(JSON.stringify(viaLoader), JSON.stringify(direct));
    assert.equal(viaLoader.delivery.verified, true);
    assert.equal(viaLoader.delivery.queue.corroborated, true);
    assert.equal(JSON.stringify(viaLoader).includes('SQLITE_EVENT_TOKEN_SECRET_W318'), false);
    assert.equal(JSON.stringify(viaLoader).includes('SQLITE_BINDING_SECRET_W318'), false);
    assert.equal(viaLoader.lifecycle.runId, doc.runId);
    assert.equal(viaLoader.lifecycle.finalStatus, 'delivered');

    const ro = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const sources = loadLifecycleReplaySources(ro, doc.runId);
      assert.equal(sources.lifecycleDoc.runId, doc.runId);
      assert.equal(sources.integrationDoc.schema, 'shall.v7Lifecycle.integration.state.v1');
      assert.throws(
        () => loadLifecycleReplaySources(ro, 'lr_missing_w318'),
        (error) => error instanceof LifecycleReplayAdapterError && error.code === 'lifecycle_replay/run_not_found',
      );
    } finally {
      ro.close();
    }
    assert.equal(hashFile(), before, 'direct source reads must not change the database file bytes');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('V7.1 P1-08 adapter: malformed lifecycle documents and invalid options fail with typed adapter errors', () => {
  assert.throws(
    () => buildLifecycleReplayBundle(null),
    (error) => error instanceof LifecycleReplayAdapterError && error.code === 'lifecycle_replay/invalid_lifecycle_doc',
  );
  assert.throws(
    () => buildLifecycleReplayBundle({ schema: 'something.else', runId: 'lr_x', events: [], receipts: [] }),
    (error) => error instanceof LifecycleReplayAdapterError && error.code === 'lifecycle_replay/unsupported_lifecycle_schema',
  );
  assert.throws(
    () => buildLifecycleReplayBundle({ schema: 'shall.v7Lifecycle.run.v1', runId: 'lr_x', events: 'nope', receipts: [] }),
    (error) => error instanceof LifecycleReplayAdapterError && error.code === 'lifecycle_replay/invalid_lifecycle_doc',
  );
  assert.throws(
    () => buildLifecycleReplayBundle({ schema: 'shall.v7Lifecycle.run.v1', runId: 'lr_x', events: [], receipts: [] }, [], 'nope'),
    (error) => error instanceof LifecycleReplayAdapterError && error.code === 'lifecycle_replay/invalid_options',
  );
  assert.equal(verifyLifecycleReplayDelivery(null).verified, false);
});

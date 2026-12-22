import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  EXECUTION_REPLAY_SCHEMA,
  EXECUTION_REPLAY_VERSION,
  EXECUTION_REPLAY_REDACTED,
  EXECUTION_REPLAY_STAGES,
  EXECUTION_REPLAY_CAPABILITIES,
  ExecutionReplayError,
  buildExecutionReplay,
  digestExecutionReplay,
  createExecutionReplayViewer,
  checkFreshExecutionIdentity,
} from '../src/executionReplay.js';

const CORRELATION = 'corr-v71-replay';
const RUN = 'run-v71-replay';
const APPROVAL_ID = 'approval-1';
const GRANT_ID = 'grant-1';
const OPERATION_ID = 'operation-original-1';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SECRET_MARKER = 'SYNTHETIC_SECRET_MARKER_V71_NEVER_LEAK';

const ts = (seq) => `2026-12-23T00:00:${String(seq).padStart(2, '0')}.000Z`;
const receiptTs = (seq) => `2026-12-23T00:10:${String(seq).padStart(2, '0')}.000Z`;
const common = (seq) => ({ correlationId: CORRELATION, runId: RUN, seq });
const ev = (seq, type, over = {}) => ({
  ...common(seq),
  timestamp: ts(seq),
  actor: 'worker-1',
  type,
  ...over,
});

function makeCompleteInput() {
  const events = [
    ev(1, 'plan', { status: 'completed', runStatus: 'plan' }),
    ev(2, 'run_authorized', { status: 'succeeded', runStatus: 'authorized', refs: { approvalId: APPROVAL_ID, grantId: GRANT_ID } }),
    ev(3, 'attempt_claimed', { status: 'succeeded', runStatus: 'executing', taskId: 'task-1', attempt: 1, refs: { operationId: OPERATION_ID } }),
    ev(4, 'execute', { status: 'succeeded', taskId: 'task-1', attempt: 1, refs: { operationId: OPERATION_ID } }),
    ev(5, 'evidence', { status: 'succeeded', taskId: 'task-1', attempt: 1, runStatus: 'review' }),
    ev(6, 'review_passed', { status: 'succeeded', taskId: 'task-1', attempt: 1 }),
    ev(7, 'integration', { status: 'succeeded', runStatus: 'ready_for_integration' }),
    ev(8, 'delivery', { status: 'succeeded', runStatus: 'delivered' }),
  ];
  const receipts = [4, 5, 6, 7, 8].map((seq) => ({
    ...common(10 + seq),
    timestamp: receiptTs(seq),
    actor: 'worker-1',
    receiptId: `receipt-${seq}`,
    action: 'external_action',
    status: 'succeeded',
    eventSeq: seq,
    attempt: seq <= 6 ? 1 : null,
  }));
  const artifacts = [{
    ...common(5),
    timestamp: ts(5),
    actor: 'worker-1',
    artifactId: 'artifact-1',
    name: 'build.tar',
    ref: 'artifact://run-v71-replay/build.tar',
    sha256: SHA_A,
    bytes: 1024,
    seq: 5,
  }];
  const checkpoints = [{
    ...common(8),
    timestamp: ts(8),
    actor: 'worker-1',
    checkpointId: 'checkpoint-1',
    label: 'replay end',
    lastEventSeq: 8,
    digest: 'sha256:checkpoint-1',
  }];
  const approvals = [{
    ...common(2),
    timestamp: ts(2),
    actor: 'owner-1',
    approvalId: APPROVAL_ID,
    status: 'granted',
    scope: { action: 'run', taskId: 'task-1' },
  }];
  return {
    correlationId: CORRELATION,
    runId: RUN,
    title: 'P1-08 replay fixture',
    events,
    receipts,
    artifacts,
    checkpoints,
    approvals,
  };
}

const byStage = (replay, stage) => replay.stages.find((entry) => entry.stage === stage);
const issueCodes = (replay) => replay.issues.map((issue) => issue.code);
const clone = (value) => structuredClone(value);

function stopInput({ resolved = false, withLateSuccess = false } = {}) {
  const input = makeCompleteInput();
  input.events = input.events.filter((event) => event.seq <= 4);
  input.receipts = input.receipts.filter((receipt) => receipt.eventSeq <= 4);
  input.checkpoints = [];
  input.events.push(ev(5, 'stop_requested', { status: 'started', refs: { reason: 'owner requested stop' } }));
  if (resolved) input.events.push(ev(6, 'run_cancelled', { status: 'stopped', runStatus: 'cancelled' }));
  if (withLateSuccess) {
    input.events.push(ev(6, 'delivery', { status: 'succeeded' }));
    input.receipts.push({
      ...common(16),
      timestamp: receiptTs(6),
      actor: 'worker-1',
      receiptId: 'receipt-6',
      action: 'external_action',
      status: 'succeeded',
      eventSeq: 6,
    });
  }
  return input;
}

test('reconstructs the complete ordered timeline and all lifecycle stages, with a deterministic digest', () => {
  const input = makeCompleteInput();
  const before = JSON.stringify(input);
  const replay = buildExecutionReplay(input);

  assert.equal(replay.schema, EXECUTION_REPLAY_SCHEMA);
  assert.equal(replay.version, EXECUTION_REPLAY_VERSION);
  assert.equal(replay.readOnly, true);
  assert.deepEqual(replay.scope, { correlationId: CORRELATION, runId: RUN });
  assert.equal(replay.title, 'P1-08 replay fixture');
  assert.equal(JSON.stringify(input), before, 'input must not be mutated');
  assert.ok(Object.isFrozen(replay));
  assert.ok(Object.isFrozen(replay.timeline[0]));
  assert.ok(Object.isFrozen(replay.stages[0]));

  assert.deepEqual(replay.timeline.map((entry) => entry.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(replay.timeline.map((entry) => entry.position), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(replay.timeline.map((entry) => entry.stage), [
    'plan', 'authorize', 'claim', 'execute', 'evidence', 'review', 'integration', 'delivery',
  ]);
  assert.ok(replay.timeline.every((entry) => entry.applied === true));
  assert.ok(replay.timeline.every((entry) => entry.confirmed === true));
  assert.ok(replay.timeline.every((entry) => entry.claim === 'success'));

  assert.deepEqual(replay.stages.map((entry) => entry.stage), [...EXECUTION_REPLAY_STAGES]);
  assert.equal(byStage(replay, 'plan').status, 'completed');
  assert.equal(byStage(replay, 'authorize').status, 'completed');
  assert.equal(byStage(replay, 'claim').status, 'completed');
  assert.equal(byStage(replay, 'execute').status, 'completed');
  assert.equal(byStage(replay, 'evidence').status, 'completed');
  assert.equal(byStage(replay, 'review').status, 'completed');
  assert.equal(byStage(replay, 'integration').status, 'completed');
  assert.equal(byStage(replay, 'delivery').status, 'completed');
  assert.equal(byStage(replay, 'correction').status, 'not_started');
  assert.equal(byStage(replay, 'stop').status, 'not_started');
  for (const stage of ['plan', 'authorize', 'claim', 'execute', 'evidence', 'review', 'integration', 'delivery']) {
    assert.equal(byStage(replay, stage).confirmed, true, `${stage} should be confirmed`);
    assert.equal(byStage(replay, stage).uncertain, false, `${stage} should not be uncertain`);
  }

  assert.equal(replay.outcome.status, 'delivered');
  assert.equal(replay.outcome.confirmed, true);
  assert.equal(replay.outcome.uncertain, false);
  assert.equal(replay.outcome.terminal, true);
  assert.equal(replay.outcome.claimedStatus, null);
  assert.equal(replay.outcome.lastStage, 'delivery');
  assert.equal(replay.outcome.lastSeq, 8);
  assert.equal(replay.outcome.observedStatus, 'delivered');

  assert.equal(replay.integrity.complete, true);
  assert.equal(replay.integrity.clean, true);
  assert.equal(replay.integrity.errorCount, 0);
  assert.deepEqual(replay.integrity.gaps, []);
  assert.equal(replay.issues.length, 0);
  assert.equal(replay.statusTransitions.length, 5);
  assert.ok(replay.statusTransitions.every((transition) => transition.allowed === true));
  assert.deepEqual(replay.statusTransitions.map((transition) => `${transition.from}->${transition.to}`), [
    'plan->authorized',
    'authorized->executing',
    'executing->review',
    'review->ready_for_integration',
    'ready_for_integration->delivered',
  ]);

  assert.equal(replay.artifacts.length, 1);
  assert.equal(replay.artifacts[0].sha256, SHA_A);
  assert.equal(replay.artifacts[0].ref, 'artifact://run-v71-replay/build.tar');
  assert.equal(replay.artifacts[0].hashValid, true);
  assert.equal(replay.checkpoints.length, 1);
  assert.equal(replay.checkpoints[0].checkpointId, 'checkpoint-1');
  assert.equal(replay.approvals.length, 1);
  assert.equal(replay.approvals[0].status, 'granted');
  assert.equal(replay.receipts.length, 5);
  assert.ok(replay.receipts.every((receipt) => receipt.linked === true));

  assert.match(replay.digest, /^sha256:[0-9a-f]{64}$/);
  assert.equal(replay.digest, `sha256:${digestExecutionReplay(replay)}`);
  assert.equal(buildExecutionReplay(input).digest, replay.digest);
});

test('read-only capability flags are all false and the viewer exposes only replay()', () => {
  for (const [name, value] of Object.entries(EXECUTION_REPLAY_CAPABILITIES)) {
    if (name === 'readOnly' || name === 'requiresFreshAuthorizationOutsideReplay') {
      assert.equal(value, true, `${name} must be true`);
    } else {
      assert.equal(value, false, `${name} must be false`);
    }
  }
  assert.equal(EXECUTION_REPLAY_CAPABILITIES.canExecute, false);
  assert.equal(EXECUTION_REPLAY_CAPABILITIES.canCancel, false);
  assert.equal(EXECUTION_REPLAY_CAPABILITIES.canRetry, false);
  assert.equal(EXECUTION_REPLAY_CAPABILITIES.canApprove, false);
  assert.equal(EXECUTION_REPLAY_CAPABILITIES.canReserveBudget, false);
  assert.equal(EXECUTION_REPLAY_CAPABILITIES.canMutateLedger, false);
  assert.equal(EXECUTION_REPLAY_CAPABILITIES.canInvokeTools, false);

  const viewer = createExecutionReplayViewer();
  assert.ok(Object.isFrozen(viewer));
  assert.equal(typeof viewer.replay, 'function');
  assert.deepEqual(Object.keys(viewer).sort(), ['capabilities', 'replay', 'schema', 'version']);
  for (const forbidden of ['execute', 'cancel', 'retry', 'approve', 'reserveBudget', 'mutateLedger', 'invokeTool', 'run']) {
    assert.equal(viewer[forbidden], undefined, `viewer must not expose ${forbidden}`);
    assert.equal(Object.keys(viewer).includes(forbidden), false);
  }
  const first = viewer.replay(makeCompleteInput());
  const second = viewer.replay(makeCompleteInput());
  assert.equal(first.digest, second.digest);
  assert.equal(first.outcome.status, 'delivered');
});

test('replaying twice cannot consume approvals or budget and cannot mutate the input ledger', () => {
  const input = makeCompleteInput();
  input.budget = { reservedCents: 500, remainingCents: 500 };
  input.ledger = [{ kind: 'reserve', amount: 500 }];
  const snapshot = JSON.stringify(input);
  const first = buildExecutionReplay(input);
  const second = buildExecutionReplay(input);
  assert.equal(JSON.stringify(input), snapshot, 'input budget/approvals/ledger must be byte-identical');
  assert.deepEqual(first.approvals.map((approval) => approval.status), ['granted']);
  assert.deepEqual(second.approvals.map((approval) => approval.status), ['granted']);
  assert.equal(first.approvals[0].status, second.approvals[0].status);
  assert.equal('consumed' in first.approvals[0], false);
  assert.equal(JSON.stringify(first).includes('reservedCents'), false);
  assert.equal(JSON.stringify(second).includes('reservedCents'), false);
  assert.equal(first.digest, second.digest);
  assert.equal(first.executionBoundary.replayCanReserveBudget, false);
  assert.equal(first.executionBoundary.replayCanMutateLedger, false);
  assert.equal(first.executionBoundary.replayCanApprove, false);
});

test('out-of-order input is canonicalised by seq and surfaced; canonical stage state is unchanged', () => {
  const sorted = buildExecutionReplay(makeCompleteInput());
  const shuffledInput = makeCompleteInput();
  shuffledInput.events.reverse();
  shuffledInput.receipts.reverse();
  const shuffled = buildExecutionReplay(shuffledInput);

  assert.deepEqual(shuffled.timeline.map((entry) => entry.seq), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(shuffled.integrity.outOfOrderEvents > 0);
  assert.ok(issueCodes(shuffled).includes('out_of_order_event'));
  assert.equal(shuffled.outcome.status, 'delivered');
  assert.equal(shuffled.outcome.confirmed, true);
  assert.deepEqual(
    shuffled.stages.map((stage) => [stage.stage, stage.status, stage.confirmed, stage.uncertain]),
    sorted.stages.map((stage) => [stage.stage, stage.status, stage.confirmed, stage.uncertain]),
  );
  assert.equal(buildExecutionReplay(shuffledInput).digest, shuffled.digest, 'reordered input is still deterministic');
});

test('a later seq with an earlier timestamp is surfaced', () => {
  const input = makeCompleteInput();
  input.events[4].timestamp = '2026-12-22T00:00:00.000Z';
  const replay = buildExecutionReplay(input);
  assert.ok(replay.integrity.timestampOutOfOrder > 0);
  assert.ok(issueCodes(replay).includes('timestamp_out_of_order'));
});

test('exact duplicate events collapse; conflicting duplicates at one seq are surfaced and never silently chosen', () => {
  const exact = makeCompleteInput();
  exact.events.push(clone(exact.events[2]));
  const collapsed = buildExecutionReplay(exact);
  assert.equal(collapsed.timeline.length, 8);
  assert.equal(collapsed.integrity.duplicateEvents, 1);
  assert.ok(issueCodes(collapsed).includes('duplicate_event'));
  assert.equal(collapsed.timeline.find((entry) => entry.seq === 3).duplicateCount, 1);
  assert.equal(collapsed.outcome.status, 'delivered');
  assert.equal(collapsed.outcome.confirmed, true);

  const conflict = makeCompleteInput();
  const variant = clone(conflict.events[2]);
  variant.attempt = 2;
  conflict.events.push(variant);
  const replay = buildExecutionReplay(conflict);
  assert.equal(replay.integrity.duplicateEventConflicts, 1);
  assert.ok(issueCodes(replay).includes('duplicate_event_conflict'));
  const seq3 = replay.timeline.filter((entry) => entry.seq === 3);
  assert.equal(seq3.length, 2);
  assert.ok(seq3.every((entry) => entry.conflict === true));
  assert.ok(seq3.every((entry) => entry.applied === false));
  assert.equal(replay.outcome.confirmed, false);
  assert.equal(replay.outcome.status, 'uncertain');
  assert.equal(replay.outcome.claimedStatus, 'delivered');
  assert.ok(issueCodes(replay).includes('inconsistent_stage_transition'));
});

test('sequence gaps are surfaced, stop trust, and a gapped success claim cannot be confirmed', () => {
  const input = makeCompleteInput();
  input.events = input.events.filter((event) => event.seq !== 4 && event.seq !== 5);
  input.receipts = input.receipts.filter((receipt) => receipt.eventSeq !== 4 && receipt.eventSeq !== 5);
  const replay = buildExecutionReplay(input);

  assert.equal(replay.integrity.complete, false);
  assert.equal(replay.integrity.gaps.length, 1);
  assert.deepEqual(replay.integrity.gaps[0], {
    afterSeq: 3,
    beforeSeq: 6,
    missingCount: 2,
    missingSeqs: [4, 5],
    truncated: false,
  });
  assert.ok(issueCodes(replay).includes('sequence_gap'));
  assert.ok(issueCodes(replay).includes('stage_prerequisite_not_observed'));
  assert.equal(replay.outcome.status, 'uncertain');
  assert.equal(replay.outcome.claimedStatus, 'delivered');
  assert.equal(replay.outcome.confirmed, false);
  assert.equal(replay.outcome.uncertain, true);
});

test('unknown event types are shown in the timeline but not applied and not treated as success', () => {
  const input = makeCompleteInput();
  input.events.push(ev(9, 'mystery_happened', { status: 'succeeded' }));
  const replay = buildExecutionReplay(input);
  assert.equal(replay.integrity.unknownEventTypes, 1);
  assert.ok(issueCodes(replay).includes('unknown_event_type'));
  const entry = replay.timeline.find((item) => item.seq === 9);
  assert.equal(entry.knownType, false);
  assert.equal(entry.stage, null);
  assert.equal(entry.applied, false);
  assert.equal(entry.confirmed, false);
  assert.equal(replay.outcome.status, 'delivered');
  assert.equal(replay.outcome.confirmed, true);
  assert.equal(replay.timeline.length, 9);
});

test('unknown event status falls back to the type default and is surfaced', () => {
  const input = makeCompleteInput();
  input.events[5].status = 'who_knows';
  const replay = buildExecutionReplay(input);
  assert.ok(issueCodes(replay).includes('unknown_event_status'));
  assert.equal(replay.timeline.find((entry) => entry.seq === 6).claim, 'success');
  assert.equal(replay.outcome.status, 'delivered');
  assert.equal(replay.outcome.confirmed, true);
});

test('inconsistent stage transitions are surfaced and prevent a confirmed success', () => {
  const input = makeCompleteInput();
  input.events = [
    ev(1, 'plan', { status: 'completed', runStatus: 'plan' }),
    ev(2, 'review_passed', { status: 'succeeded' }),
    ev(3, 'delivery', { status: 'succeeded' }),
  ];
  input.receipts = [
    { ...common(12), timestamp: receiptTs(2), actor: 'worker-1', receiptId: 'receipt-2', action: 'review', status: 'succeeded', eventSeq: 2 },
    { ...common(13), timestamp: receiptTs(3), actor: 'worker-1', receiptId: 'receipt-3', action: 'delivery', status: 'succeeded', eventSeq: 3 },
  ];
  const replay = buildExecutionReplay(input);
  assert.ok(replay.integrity.inconsistentStageTransitions >= 2);
  const review = replay.timeline.find((entry) => entry.seq === 2);
  assert.equal(review.stage, 'review');
  assert.equal(review.applied, true);
  const boundary = replay.issues.filter((issue) => issue.code === 'inconsistent_stage_transition');
  assert.deepEqual(boundary.map((issue) => issue.stage).sort(), ['delivery', 'review']);
  assert.equal(replay.outcome.confirmed, false);
  assert.equal(replay.outcome.status, 'uncertain');
  assert.equal(replay.outcome.claimedStatus, 'delivered');
});

test('illegal and unknown runStatus transitions are surfaced', () => {
  const illegal = makeCompleteInput();
  illegal.events[1].runStatus = 'delivered';
  const replay = buildExecutionReplay(illegal);
  const transition = replay.statusTransitions.find((item) => item.seq === 2);
  assert.equal(transition.from, 'plan');
  assert.equal(transition.to, 'delivered');
  assert.equal(transition.allowed, false);
  assert.ok(issueCodes(replay).includes('inconsistent_status_transition'));
  assert.equal(replay.outcome.confirmed, false);
  assert.equal(replay.outcome.status, 'uncertain');
  assert.equal(replay.outcome.claimedStatus, 'delivered');

  const unknown = makeCompleteInput();
  unknown.events[1].runStatus = 'teleported';
  const unknownReplay = buildExecutionReplay(unknown);
  assert.ok(issueCodes(unknownReplay).includes('unknown_run_status'));
  assert.equal(unknownReplay.integrity.unknownRunStatuses, 1);
});

test('stale attempt evidence is surfaced, not applied, and cannot downgrade the current attempt state', () => {
  const input = makeCompleteInput();
  for (const index of [3, 4, 5]) input.events[index].attempt = 2;
  for (const receipt of input.receipts) {
    if (receipt.eventSeq >= 4 && receipt.eventSeq <= 6) receipt.attempt = 2;
  }
  const late = ev(9, 'execute', { status: 'succeeded', taskId: 'task-1', attempt: 1, refs: { operationId: 'operation-stale' } });
  input.events.push(late);
  input.receipts.push({
    ...common(19),
    timestamp: receiptTs(9),
    actor: 'worker-1',
    receiptId: 'receipt-9',
    action: 'external_action',
    status: 'succeeded',
    eventSeq: 9,
    attempt: 1,
  });
  const replay = buildExecutionReplay(input);
  assert.equal(replay.integrity.staleAttempts, 1);
  assert.ok(issueCodes(replay).includes('stale_attempt'));
  const entry = replay.timeline.find((item) => item.seq === 9);
  assert.equal(entry.stale, true);
  assert.equal(entry.applied, false);
  assert.equal(byStage(replay, 'execute').status, 'completed');
  assert.equal(replay.outcome.status, 'delivered');
  assert.equal(replay.outcome.confirmed, true);
  assert.equal(issueCodes(replay).includes('transition_after_delivery'), false);
});

test('a plan edit resets the attempt high-water mark so a fresh attempt 1 is not stale', () => {
  const input = makeCompleteInput();
  input.events = [
    ev(1, 'plan', { status: 'completed' }),
    ev(2, 'run_authorized', { status: 'succeeded' }),
    ev(3, 'attempt_claimed', { status: 'succeeded', taskId: 'task-1', attempt: 2 }),
    ev(4, 'plan_edited', { status: 'completed' }),
    ev(5, 'run_authorized', { status: 'succeeded' }),
    ev(6, 'attempt_claimed', { status: 'succeeded', taskId: 'task-1', attempt: 1 }),
  ];
  input.receipts = [];
  input.artifacts = [];
  input.checkpoints = [];
  const replay = buildExecutionReplay(input);
  const freshClaim = replay.timeline.find((entry) => entry.seq === 6);
  assert.equal(freshClaim.stale, false);
  assert.equal(freshClaim.applied, true);
  assert.equal(replay.integrity.staleAttempts, 0);
});

test('missing, ambiguous, contradicting and mismatched receipts are uncertain, never inferred success', () => {
  const missing = makeCompleteInput();
  missing.receipts = missing.receipts.filter((receipt) => receipt.eventSeq !== 4);
  const missingReplay = buildExecutionReplay(missing);
  assert.equal(byStage(missingReplay, 'execute').status, 'uncertain');
  assert.equal(byStage(missingReplay, 'execute').confirmed, false);
  assert.equal(byStage(missingReplay, 'execute').uncertain, true);
  assert.ok(issueCodes(missingReplay).includes('missing_receipt'));
  assert.equal(missingReplay.integrity.missingReceipts, 1);
  assert.equal(missingReplay.outcome.status, 'uncertain');
  assert.equal(missingReplay.outcome.claimedStatus, 'delivered');
  assert.equal(missingReplay.outcome.confirmed, false);
  assert.equal(missingReplay.timeline.find((entry) => entry.seq === 4).confirmed, false);

  const pending = makeCompleteInput();
  pending.receipts.find((receipt) => receipt.eventSeq === 4).status = 'pending';
  const pendingReplay = buildExecutionReplay(pending);
  assert.equal(byStage(pendingReplay, 'execute').status, 'uncertain');
  assert.ok(issueCodes(pendingReplay).includes('ambiguous_receipt'));
  assert.equal(pendingReplay.outcome.confirmed, false);

  const ambiguous = makeCompleteInput();
  ambiguous.receipts.push({
    ...common(24),
    timestamp: receiptTs(4),
    actor: 'worker-1',
    receiptId: 'receipt-4',
    action: 'different_action',
    status: 'failed',
    eventSeq: 4,
  });
  const ambiguousReplay = buildExecutionReplay(ambiguous);
  assert.ok(issueCodes(ambiguousReplay).includes('duplicate_receipt_conflict'));
  assert.ok(issueCodes(ambiguousReplay).includes('ambiguous_receipt'));
  assert.equal(byStage(ambiguousReplay, 'execute').status, 'uncertain');
  assert.equal(ambiguousReplay.outcome.confirmed, false);

  const contradicted = makeCompleteInput();
  contradicted.receipts.find((receipt) => receipt.eventSeq === 4).status = 'failed';
  const contradictedReplay = buildExecutionReplay(contradicted);
  assert.equal(byStage(contradictedReplay, 'execute').status, 'failed');
  assert.ok(issueCodes(contradictedReplay).includes('receipt_contradicts_event'));
  assert.equal(contradictedReplay.outcome.confirmed, false);

  const mismatched = makeCompleteInput();
  mismatched.receipts.push({
    ...common(25),
    timestamp: receiptTs(4),
    actor: 'worker-1',
    receiptId: 'receipt-4b',
    action: 'external_action',
    status: 'succeeded',
    eventSeq: 4,
    attempt: 99,
  });
  const mismatchedReplay = buildExecutionReplay(mismatched);
  assert.ok(issueCodes(mismatchedReplay).includes('receipt_attempt_mismatch'));
  assert.ok(issueCodes(mismatchedReplay).includes('ambiguous_receipt'));
  assert.equal(byStage(mismatchedReplay, 'execute').status, 'uncertain');
  assert.equal(mismatchedReplay.outcome.confirmed, false);
});

test('orphan and unlinked receipts cannot confirm an event', () => {
  const input = makeCompleteInput();
  input.receipts = input.receipts.filter((receipt) => receipt.eventSeq !== 4);
  input.receipts.push({
    ...common(30),
    timestamp: receiptTs(4),
    actor: 'worker-1',
    receiptId: 'receipt-orphan',
    action: 'external_action',
    status: 'succeeded',
    eventSeq: 999,
  }, {
    ...common(31),
    timestamp: receiptTs(4),
    actor: 'worker-1',
    receiptId: 'receipt-unlinked',
    action: 'external_action',
    status: 'succeeded',
  });
  const replay = buildExecutionReplay(input);
  assert.ok(issueCodes(replay).includes('orphan_receipt'));
  assert.ok(issueCodes(replay).includes('unlinked_receipt'));
  assert.equal(byStage(replay, 'execute').status, 'uncertain');
  assert.equal(replay.outcome.confirmed, false);
});

test('an authorization that references a missing or ungranted approval is uncertain', () => {
  const missing = makeCompleteInput();
  missing.approvals = [];
  const missingReplay = buildExecutionReplay(missing);
  assert.ok(issueCodes(missingReplay).includes('missing_approval'));
  assert.equal(byStage(missingReplay, 'authorize').status, 'uncertain');
  assert.equal(byStage(missingReplay, 'authorize').confirmed, false);
  assert.equal(missingReplay.outcome.confirmed, false);

  const pending = makeCompleteInput();
  pending.approvals[0].status = 'pending';
  const pendingReplay = buildExecutionReplay(pending);
  assert.ok(issueCodes(pendingReplay).includes('approval_not_granted'));
  assert.equal(pendingReplay.approvals[0].status, 'pending');
  assert.equal(byStage(pendingReplay, 'authorize').status, 'uncertain');
  assert.equal(pendingReplay.outcome.confirmed, false);
});

test('stop state: pending stop is stopping, resolved stop is stopped, and late success is not applied', () => {
  const pendingReplay = buildExecutionReplay(stopInput());
  assert.equal(pendingReplay.stop.requested, true);
  assert.equal(pendingReplay.stop.resolved, false);
  assert.equal(pendingReplay.stop.pending, true);
  assert.equal(pendingReplay.stop.requestedAtSeq, 5);
  assert.equal(pendingReplay.stop.reason, 'owner requested stop');
  assert.equal(pendingReplay.outcome.status, 'stopping');
  assert.equal(pendingReplay.outcome.confirmed, false);
  assert.equal(byStage(pendingReplay, 'stop').status, 'started');

  const resolvedReplay = buildExecutionReplay(stopInput({ resolved: true }));
  assert.equal(resolvedReplay.stop.requested, true);
  assert.equal(resolvedReplay.stop.resolved, true);
  assert.equal(resolvedReplay.stop.pending, false);
  assert.equal(resolvedReplay.stop.resolvedAtSeq, 6);
  assert.equal(resolvedReplay.outcome.status, 'stopped');
  assert.equal(resolvedReplay.outcome.confirmed, true);
  assert.equal(resolvedReplay.outcome.terminal, true);
  assert.equal(byStage(resolvedReplay, 'stop').status, 'completed');
  assert.equal(byStage(resolvedReplay, 'stop').confirmed, true);
  assert.equal(resolvedReplay.integrity.clean, true);

  const lateInput = stopInput({ withLateSuccess: true });
  const lateReplay = buildExecutionReplay(lateInput);
  const lateEntry = lateReplay.timeline.find((entry) => entry.seq === 6);
  assert.equal(lateEntry.afterStop, true);
  assert.equal(lateEntry.applied, false);
  assert.equal(lateEntry.confirmed, false);
  assert.ok(issueCodes(lateReplay).includes('success_after_stop'));
  assert.equal(byStage(lateReplay, 'delivery').status, 'not_started');
  assert.equal(lateReplay.outcome.status, 'stopping');
  assert.equal(lateReplay.outcome.confirmed, false);

  const resumedInput = stopInput({ resolved: true });
  resumedInput.events.push(ev(7, 'run_resumed_to_plan', { status: 'completed', runStatus: 'plan' }));
  const resumed = buildExecutionReplay(resumedInput);
  assert.equal(resumed.stop.requested, false);
  assert.equal(resumed.stopHistory.length, 1);
  assert.equal(resumed.stopHistory[0].resolved, true);
  assert.equal(resumed.outcome.status, 'in_progress');
});

test('redaction removes secrets, tokens and raw content from the DTO before hashing', () => {
  const input = makeCompleteInput();
  input.title = `Run ${SECRET_MARKER}`;
  input.events[2].actor = `worker-${SECRET_MARKER}`;
  input.events[2].promptText = `RAW PROMPT ${SECRET_MARKER}`;
  input.events[2].rawOutput = `RAW OUTPUT ${SECRET_MARKER}`;
  input.events[2].refs = {
    operationId: OPERATION_ID,
    token: SECRET_MARKER,
    authorization: `Bearer ${SECRET_MARKER}`,
    content: `RAW CONTENT ${SECRET_MARKER}`,
  };
  input.events[3].refs = { operationId: OPERATION_ID, note: 'Bearer abcdefghijklmnop' };
  input.receipts[0].rawOutput = `RAW RECEIPT ${SECRET_MARKER}`;
  input.receipts[0].refs = { cookie: SECRET_MARKER };
  input.artifacts[0].content = `RAW ARTIFACT ${SECRET_MARKER}`;
  input.artifacts[0].body = `RAW BODY ${SECRET_MARKER}`;
  input.approvals[0].scope = { action: 'run', token: SECRET_MARKER, note: `owner ${SECRET_MARKER}` };
  input.events.push(ev(9, 'mystery_event', { status: 'succeeded', refs: { secret: SECRET_MARKER } }));

  const replay = buildExecutionReplay(input, { sensitiveMarkers: [SECRET_MARKER] });
  const text = JSON.stringify(replay);
  assert.equal(text.includes(SECRET_MARKER), false, 'synthetic secret marker must not appear anywhere');
  assert.equal(text.includes('abcdefghijklmnop'), false, 'credential-shaped bearer value must be redacted');
  assert.ok(text.includes(EXECUTION_REPLAY_REDACTED));
  assert.ok(replay.redactions.redactedFields > 0);
  assert.ok(replay.redactions.redactedValues > 0);
  assert.ok(replay.redactions.strippedContentFields > 0);

  const secretEvent = replay.timeline.find((entry) => entry.seq === 3);
  assert.equal(secretEvent.refs.token, EXECUTION_REPLAY_REDACTED);
  assert.equal(secretEvent.refs.authorization, EXECUTION_REPLAY_REDACTED);
  assert.equal(secretEvent.refs.content, EXECUTION_REPLAY_REDACTED);
  assert.equal(secretEvent.refs.operationId, OPERATION_ID);
  assert.equal(secretEvent.promptText, undefined);
  assert.equal(secretEvent.rawOutput, undefined);
  const execEvent = replay.timeline.find((entry) => entry.seq === 4);
  assert.equal(execEvent.refs.note, 'Bearer [REDACTED]');
  assert.equal(execEvent.refs.operationId, OPERATION_ID);
  assert.equal(replay.title.includes(SECRET_MARKER), false);

  const artifact = replay.artifacts[0];
  assert.equal(artifact.content, undefined);
  assert.equal(artifact.body, undefined);
  assert.equal(artifact.sha256, SHA_A);
  assert.equal(artifact.ref, 'artifact://run-v71-replay/build.tar');
  assert.deepEqual(Object.keys(artifact).sort(), [
    'actor', 'artifactId', 'attempt', 'bytes', 'duplicateCount', 'generatedId', 'hashValid', 'mediaType',
    'name', 'operationId', 'recordDigest', 'ref', 'refs', 'seq', 'sha256', 'status', 'taskId', 'timestamp',
  ]);
  assert.equal(replay.outcome.status, 'delivered');
  assert.equal(replay.outcome.confirmed, true);
  assert.equal(replay.timeline.find((entry) => entry.seq === 3).actor, 'worker-[REDACTED]');
});

test('invalid artifact hashes are surfaced as null hashes and never treated as content', () => {
  const input = makeCompleteInput();
  input.artifacts.push({
    ...common(7),
    timestamp: ts(7),
    actor: 'worker-1',
    artifactId: 'artifact-bad',
    name: 'bad.bin',
    sha256: 'not-a-sha',
    seq: 7,
  });
  const replay = buildExecutionReplay(input);
  const bad = replay.artifacts.find((artifact) => artifact.artifactId === 'artifact-bad');
  assert.equal(bad.sha256, null);
  assert.equal(bad.hashValid, false);
  assert.ok(issueCodes(replay).includes('invalid_artifact_hash'));
  assert.equal(replay.outcome.status, 'delivered');
});

test('fresh execution needs a new operationId and fresh authorization outside replay', () => {
  const replay = buildExecutionReplay(makeCompleteInput());
  assert.deepEqual(replay.observation.observedOperationIds, [OPERATION_ID]);
  assert.deepEqual(replay.observation.observedAuthorizationIds, [APPROVAL_ID, GRANT_ID]);
  assert.equal(replay.executionBoundary.newExecutionRequired, true);
  assert.equal(replay.executionBoundary.newExecution.operationId, null);
  assert.equal(replay.executionBoundary.newExecution.authorization, null);
  assert.equal(replay.executionBoundary.newExecution.freshOperationIdRequired, true);
  assert.equal(replay.executionBoundary.newExecution.freshAuthorizationRequired, true);
  assert.equal(replay.executionBoundary.newExecution.issuedOutsideReplay, true);
  assert.equal(replay.executionBoundary.newExecution.reusable, false);

  const reused = checkFreshExecutionIdentity(replay, { operationId: OPERATION_ID, authorizationId: APPROVAL_ID });
  assert.equal(reused.fresh, false);
  assert.deepEqual(reused.reasons, ['operation_id_reused', 'authorization_id_reused']);
  assert.equal(reused.grantsAuthorization, false);
  assert.equal(reused.mustBeAuthorizedOutsideReplay, true);

  const reusedGrant = checkFreshExecutionIdentity(replay, { operationId: 'operation-new-1', authorizationId: GRANT_ID });
  assert.equal(reusedGrant.fresh, false);
  assert.deepEqual(reusedGrant.reasons, ['authorization_id_reused']);

  const fresh = checkFreshExecutionIdentity(replay, { operationId: 'operation-new-1', authorizationId: 'authorization-new-1' });
  assert.equal(fresh.fresh, true);
  assert.deepEqual(fresh.reasons, []);
  assert.equal(fresh.grantsAuthorization, false);
  assert.equal(fresh.mustBeAuthorizedOutsideReplay, true);

  const missing = checkFreshExecutionIdentity(replay, {});
  assert.equal(missing.fresh, false);
  assert.deepEqual(missing.reasons, ['missing_operation_id', 'missing_authorization_id']);
  assert.throws(() => checkFreshExecutionIdentity({}, {}), ExecutionReplayError);
});

test('the digest is canonical over key order, changes with meaningful data, and recomputes from the DTO', () => {
  const a = makeCompleteInput();
  a.events[3].refs = { operationId: OPERATION_ID, zeta: 'z', alpha: 'a' };
  const b = makeCompleteInput();
  b.events[3].refs = { alpha: 'a', zeta: 'z', operationId: OPERATION_ID };
  const replayA = buildExecutionReplay(a);
  const replayB = buildExecutionReplay(b);
  assert.equal(replayA.digest, replayB.digest);

  const changed = makeCompleteInput();
  changed.artifacts[0].sha256 = SHA_B;
  const replayChanged = buildExecutionReplay(changed);
  assert.notEqual(replayChanged.digest, replayA.digest);
  assert.equal(replayA.digest, `sha256:${digestExecutionReplay(replayA)}`);
  assert.equal(replayChanged.digest, `sha256:${digestExecutionReplay(replayChanged)}`);
});

test('empty and malformed inputs are handled without throwing except for non-object input', () => {
  const empty = buildExecutionReplay({ events: [] });
  assert.equal(empty.outcome.status, 'empty');
  assert.equal(empty.timeline.length, 0);
  assert.equal(empty.integrity.clean, true);
  assert.ok(empty.stages.every((stage) => stage.status === 'not_started'));
  assert.match(empty.digest, /^sha256:[0-9a-f]{64}$/);

  const invalid = buildExecutionReplay({ events: [{ seq: 0, type: 'plan' }, { seq: 1, type: 'plan', status: 'completed' }] });
  assert.equal(invalid.integrity.invalidRecords, 1);
  assert.ok(issueCodes(invalid).includes('invalid_event_seq'));
  assert.equal(invalid.timeline.length, 1);
  assert.equal(invalid.timeline[0].seq, 1);

  assert.throws(() => buildExecutionReplay(null), (error) => error instanceof ExecutionReplayError && error.code === 'invalid_input');
});

test('out-of-scope records are excluded and counted, and ambiguous scopes throw', () => {
  const input = makeCompleteInput();
  input.events.push({ ...ev(9, 'plan', { status: 'completed' }), runId: 'another-run' });
  const replay = buildExecutionReplay(input);
  assert.equal(replay.integrity.excludedRecords.events, 1);
  assert.equal(replay.timeline.some((entry) => entry.seq === 9), false);
  assert.ok(issueCodes(replay).includes('excluded_out_of_scope'));
  assert.equal(replay.outcome.status, 'delivered');
  assert.equal(replay.outcome.confirmed, true);

  const ambiguousScope = makeCompleteInput();
  ambiguousScope.events.push({ ...ev(9, 'plan'), runId: 'another-run' });
  delete ambiguousScope.runId;
  assert.throws(() => buildExecutionReplay(ambiguousScope), (error) => error instanceof ExecutionReplayError && error.code === 'scope_ambiguous_run_id');
});

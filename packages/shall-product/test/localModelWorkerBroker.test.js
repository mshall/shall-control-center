import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  planLocalModelWorkerBroker,
  resolveLocalModelWorkerBrokerPolicy,
  LocalModelWorkerBrokerError,
  LOCAL_MODEL_WORKER_BROKER_REPORT_FORMAT,
  LOCAL_MODEL_WORKER_BROKER_REPORT_VERSION,
  LOCAL_MODEL_WORKER_BROKER_STATE_VERSION,
  LOCAL_MODEL_WORKER_BROKER_TASK_CLASSES,
  LOCAL_MODEL_WORKER_BROKER_QUALITY_TIERS,
  LOCAL_MODEL_WORKER_BROKER_POLICY,
  LOCAL_MODEL_WORKER_BROKER_REASON_CODES as RC,
  LOCAL_MODEL_WORKER_BROKER_EVIDENCE,
} from '../src/localModelWorkerBroker.js';
import {
  LOCAL_MODEL_CONCURRENCY_TASK_CLASSES,
  LOCAL_MODEL_CONCURRENCY_QUALITY_TIERS,
  DEVICE_B_TESTED_SAFE_MAX_SLOTS,
} from '../src/localModelConcurrencyPolicy.js';

const NOW = 1800000000000;
const T = (delta) => NOW + delta;

function slot(id, over = {}) {
  return {
    id,
    modelId: 'qwen2.5:0.5b',
    deviceId: 'device-b',
    qualityTier: 'high',
    qualifiedTaskClasses: ['repo_summary', 'docs_prep', 'codegen'],
    status: 'idle',
    ...over,
  };
}
function job(id, over = {}) {
  return {
    id,
    taskClass: 'repo_summary',
    priority: 10,
    submittedAt: NOW - 1000,
    requiredTier: 'low',
    idempotencyKey: `key:${id}`,
    attempts: 0,
    maxAttempts: 3,
    owner: 'owner-a',
    ...over,
  };
}
function queue(over = {}) {
  return { slotsAllowed: 4, blocked: false, blocker: null, maxQueueDepth: 16, ...over };
}
function lease(over = {}) {
  return {
    leaseId: 'L1',
    jobId: 'a',
    slotId: 's1',
    fencingToken: 1,
    attempt: 1,
    expiresAt: NOW + 5000,
    ...over,
  };
}
function plan(over = {}) {
  return planLocalModelWorkerBroker({ now: NOW, slots: [], queue: queue(), jobs: [], leases: [], ...over });
}
function decision(report, id) {
  return report.decisions.find((d) => d.jobId === id);
}
function outcomeOf(report, id) {
  return decision(report, id)?.outcome;
}

test('report shape: format, version, injected now, and explicit no-side-effect claims', () => {
  const r = plan({ slots: [slot('s1')], jobs: [job('a')], queue: queue({ slotsAllowed: 1 }) });
  assert.equal(r.format, LOCAL_MODEL_WORKER_BROKER_REPORT_FORMAT);
  assert.equal(r.version, LOCAL_MODEL_WORKER_BROKER_REPORT_VERSION);
  assert.equal(r.now, NOW);
  assert.equal(r.sideEffects, false);
  assert.equal(r.advisoryOnly, true);
  assert.equal(r.spawnsWorkers, false);
  assert.equal(r.performsActions, false);
  assert.equal(r.measuredSpeedup, null);
  assert.deepEqual(r.boundaries, {
    spawnsWorkers: false,
    spawnsSubagents: false,
    usesCloud: false,
    killsOrSignalsWorkers: false,
    loadsOrUnloadsModels: false,
    readsClockOrRandomness: false,
    startsTimers: false,
    performsActions: false,
    writesFiles: false,
  });
  assert.equal(r.claims.measuredSpeedup, null);
  assert.equal(r.claims.concurrencySpeedupAssumed, false);
  assert.equal(r.claims.workersActuallyStarted, 0);
  assert.equal(r.evidence.testedSafeMaxConcurrent, 4);
  assert.equal(LOCAL_MODEL_WORKER_BROKER_EVIDENCE.testedSafeMaxConcurrent, 4);
});

test('missing or non-finite now throws a typed invalid_clock error', () => {
  assert.throws(() => planLocalModelWorkerBroker({ jobs: [] }), (e) => e instanceof LocalModelWorkerBrokerError && e.code === 'invalid_clock');
  assert.throws(() => planLocalModelWorkerBroker({ now: Number.NaN, jobs: [] }), (e) => e.code === 'invalid_clock');
  assert.throws(() => planLocalModelWorkerBroker({ now: '1000', jobs: [] }), (e) => e.code === 'invalid_clock');
});

test('invalid top-level input shapes throw typed errors and never schedule', () => {
  assert.throws(() => planLocalModelWorkerBroker(null), (e) => e.code === 'invalid_input');
  assert.throws(() => plan({ jobs: 'not-an-array' }), (e) => e.code === 'invalid_input');
  assert.throws(() => plan({ slots: {} }), (e) => e.code === 'invalid_input');
  assert.throws(() => plan({ leases: 7 }), (e) => e.code === 'invalid_input');
  assert.throws(() => plan({ events: [] }), (e) => e.code === 'invalid_input');
  assert.throws(() => plan({ state: 'nope' }), (e) => e.code === 'invalid_state');
  assert.throws(() => plan({ policy: { nope: 1 } }), (e) => e.code === 'invalid_policy');
});

test('slotsAllowed 0 honours zero capacity: no starts and no renewals', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2'), slot('s3')],
    jobs: [job('a'), job('b')],
    queue: queue({ slotsAllowed: 0 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(r.activeLeases.length, 0);
  assert.equal(r.admission.effectiveSlotsAllowed, 0);
  assert.equal(r.admission.capacityForNew, 0);
  for (const id of ['a', 'b']) {
    assert.equal(decision(r, id).outcome, 'defer');
    assert.equal(decision(r, id).reasonCode, RC.DEFER_SLOTS_ALLOWED_ZERO);
  }
});

test('blocked planner is passed through and stops every start', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    queue: queue({ slotsAllowed: 4, blocked: true, blocker: { reasonCode: 'defer_ci_priority', detail: 'ci_running' } }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(r.admission.blockedByPlanner, true);
  assert.equal(r.admission.upstreamReasonCode, 'defer_ci_priority');
  const d = decision(r, 'a');
  assert.equal(d.outcome, 'defer');
  assert.equal(d.reasonCode, RC.DEFER_ADMISSION_BLOCKED);
  assert.equal(d.upstreamReasonCode, 'defer_ci_priority');
});

test('missing admission fails closed with zero capacity', () => {
  const r = plan({ slots: [slot('s1')], jobs: [job('a')], queue: undefined });
  assert.equal(r.assignments.length, 0);
  assert.equal(r.admission.provided, false);
  assert.equal(r.admission.effectiveSlotsAllowed, 0);
  assert.equal(decision(r, 'a').reasonCode, RC.DEFER_ADMISSION_BLOCKED);
  assert.equal(decision(r, 'a').detail, 'queue_admission_missing_or_invalid');
});

test('one slot and one job create a deterministic leased assignment', () => {
  const r = plan({ slots: [slot('s1')], jobs: [job('a')], queue: queue({ slotsAllowed: 1 }) });
  assert.equal(r.assignments.length, 1);
  assert.deepEqual(r.assignments[0], {
    jobId: 'a',
    slotId: 's1',
    leaseId: 'lease:s1:a:1:1',
    fencingToken: 1,
    attempt: 1,
    startedAt: NOW,
    expiresAt: T(30000),
  });
  assert.equal(r.activeLeases.length, 1);
  assert.equal(decision(r, 'a').outcome, 'start');
  assert.equal(decision(r, 'a').leaseId, 'lease:s1:a:1:1');
  assert.equal(r.admission.capacityForNew, 1);
});

test('two slots admit two jobs on distinct slots', () => {
  const r = plan({ slots: [slot('s1'), slot('s2')], jobs: [job('a'), job('b')], queue: queue({ slotsAllowed: 2 }) });
  assert.equal(r.assignments.length, 2);
  assert.equal(new Set(r.assignments.map((a) => a.slotId)).size, 2);
  assert.equal(new Set(r.assignments.map((a) => a.jobId)).size, 2);
  assert.equal(r.activeLeases.length, 2);
});

test('three slots admit three jobs and a fourth waits capacity', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2'), slot('s3')],
    jobs: [job('a'), job('b'), job('c'), job('d')],
    queue: queue({ slotsAllowed: 3 }),
  });
  assert.equal(r.assignments.length, 3);
  assert.deepEqual(r.assignments.map((a) => a.jobId), ['a', 'b', 'c']);
  assert.equal(decision(r, 'd').reasonCode, RC.DEFER_CAPACITY_BUSY);
  assert.equal(r.backpressure.waiting, 1);
});

test('four slots admit four jobs; the fifth defers with capacity busy', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2'), slot('s3'), slot('s4')],
    jobs: [job('a'), job('b'), job('c'), job('d'), job('e')],
    queue: queue({ slotsAllowed: 4 }),
  });
  assert.equal(r.assignments.length, 4);
  assert.deepEqual(r.assignments.map((a) => a.jobId), ['a', 'b', 'c', 'd']);
  assert.equal(decision(r, 'e').outcome, 'defer');
  assert.equal(decision(r, 'e').reasonCode, RC.DEFER_CAPACITY_BUSY);
  assert.equal(r.admission.capacityForNew, 4);
});

test('never assigns more than slotsAllowed when more slots are supplied', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2'), slot('s3'), slot('s4')],
    jobs: [job('a'), job('b'), job('c'), job('d')],
    queue: queue({ slotsAllowed: 2 }),
  });
  assert.equal(r.assignments.length, 2);
  assert.equal(r.admission.effectiveSlotsAllowed, 2);
  assert.equal(r.activeLeases.length, 2);
  assert.equal(decision(r, 'c').reasonCode, RC.DEFER_CAPACITY_BUSY);
  assert.equal(decision(r, 'd').reasonCode, RC.DEFER_CAPACITY_BUSY);
});

test('policy maxSlots can only tighten the planner allowance, never raise it', () => {
  const tightened = plan({
    slots: [slot('s1'), slot('s2'), slot('s3'), slot('s4')],
    jobs: [job('a'), job('b'), job('c'), job('d')],
    queue: queue({ slotsAllowed: 4 }),
    policy: { maxSlots: 2 },
  });
  assert.equal(tightened.admission.effectiveSlotsAllowed, 2);
  assert.equal(tightened.admission.clampedByPolicy, true);
  assert.equal(tightened.assignments.length, 2);

  const notRaised = plan({
    slots: [slot('s1'), slot('s2')],
    jobs: [job('a'), job('b')],
    queue: queue({ slotsAllowed: 1 }),
    policy: { maxSlots: 4 },
  });
  assert.equal(notRaised.admission.effectiveSlotsAllowed, 1);
  assert.equal(notRaised.admission.clampedByPolicy, false);
  assert.equal(notRaised.assignments.length, 1);
});

test('one live lease per slot and per job invariant holds under contention', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2'), slot('s3')],
    jobs: [job('a'), job('b'), job('c'), job('d'), job('e')],
    queue: queue({ slotsAllowed: 3 }),
  });
  assert.equal(r.assignments.length, 3);
  assert.equal(new Set(r.activeLeases.map((l) => l.slotId)).size, 3);
  assert.equal(new Set(r.activeLeases.map((l) => l.jobId)).size, 3);
  assert.equal(r.activeLeases.length, 3);
});

test('task-class incompatibility fails closed with an explicit reason', () => {
  const r = plan({
    slots: [slot('s1', { qualifiedTaskClasses: ['repo_summary'] })],
    jobs: [job('a', { taskClass: 'codegen' })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').reasonCode, RC.DEFER_TASK_CLASS);
});

test('quality tier below requiredTier is rejected fail-closed', () => {
  const r = plan({
    slots: [slot('s1', { qualityTier: 'low' })],
    jobs: [job('a', { requiredTier: 'standard' })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').reasonCode, RC.DEFER_TIER);
});

test('a slot whose quality tier meets or exceeds requiredTier is compatible', () => {
  const r = plan({
    slots: [slot('s1', { qualityTier: 'high' })],
    jobs: [job('a', { requiredTier: 'standard' })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 1);
});

test('model mismatch is rejected fail-closed', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { modelId: 'another-model' })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').reasonCode, RC.DEFER_MODEL_MISMATCH);
});

test('device mismatch is rejected fail-closed', () => {
  const r = plan({
    slots: [slot('s1', { deviceId: 'device-b' })],
    jobs: [job('a', { deviceId: 'device-a' })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').reasonCode, RC.DEFER_DEVICE_MISMATCH);
});

test('a slot with an unknown quality tier is rejected and cannot receive work', () => {
  const r = plan({
    slots: [slot('s1', { qualityTier: 'ultra' })],
    jobs: [job('a')],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.rejectedSlots.length, 1);
  assert.equal(r.rejectedSlots[0].reasonCode, RC.REJECT_INVALID_SLOT);
  assert.equal(r.validSlots, undefined);
  assert.equal(r.slots.length, 0);
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').reasonCode, RC.DEFER_NO_VALID_SLOT);
});

test('unknown taskClass is rejected as an invalid job', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { taskClass: 'invented_class' })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').outcome, 'reject');
  assert.equal(decision(r, 'a').reasonCode, RC.REJECT_INVALID_JOB);
});

test('priority ordering starts the highest effective-priority job first', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('low', { priority: 10 }), job('high', { priority: 20 })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].jobId, 'high');
});

test('aging lets an older low-priority job overtake a newer higher-priority job', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [
      job('old', { priority: 10, submittedAt: NOW - 120000 }),
      job('new', { priority: 25, submittedAt: NOW - 1000 }),
    ],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].jobId, 'old');
  assert.equal(decision(r, 'old').agingBoost, 20);
  assert.equal(decision(r, 'old').effectivePriority, 30);
  assert.equal(decision(r, 'new').effectivePriority, 25);
});

test('aging boost is capped by maxAgingBoost', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { priority: 10, submittedAt: NOW - 600000 })],
    queue: queue({ slotsAllowed: 1 }),
    policy: { maxAgingBoost: 15 },
  });
  assert.equal(decision(r, 'a').agingBoost, 15);
  assert.equal(decision(r, 'a').effectivePriority, 25);
});

test('starvation flag is set at the exact threshold', () => {
  const atThreshold = plan({
    slots: [slot('s1')],
    jobs: [job('a', { submittedAt: NOW - 300000 })],
    queue: queue({ slotsAllowed: 0 }),
  });
  assert.equal(decision(atThreshold, 'a').starved, true);
  assert.equal(decision(atThreshold, 'a').waitedMs, 300000);

  const belowThreshold = plan({
    slots: [slot('s1')],
    jobs: [job('a', { submittedAt: NOW - 299999 })],
    queue: queue({ slotsAllowed: 0 }),
  });
  assert.equal(decision(belowThreshold, 'a').starved, false);
});

test('FIFO tie-break starts the earlier submitted job at equal priority', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('b', { submittedAt: NOW - 2000 }), job('a', { submittedAt: NOW - 1000 })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments[0].jobId, 'b');
});

test('job id tie-break is used when priority and submittedAt are equal', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('b', { submittedAt: NOW - 1000 }), job('a', { submittedAt: NOW - 1000 })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments[0].jobId, 'a');
});

test('the submitedAt spelling alias is accepted', () => {
  const j = job('a');
  delete j.submittedAt;
  j.submitedAt = NOW - 1000;
  const r = plan({ slots: [slot('s1')], jobs: [j], queue: queue({ slotsAllowed: 1 }) });
  assert.equal(r.assignments.length, 1);
});

test('dependency readiness: unmet dependency defers, ready job starts', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2')],
    jobs: [job('a'), job('b', { dependencies: ['a'] })],
    queue: queue({ slotsAllowed: 2 }),
  });
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].jobId, 'a');
  const d = decision(r, 'b');
  assert.equal(d.reasonCode, RC.DEFER_DEPENDENCY_UNMET);
  assert.deepEqual(d.unmetDependencies, ['a']);
});

test('dependency satisfied by a completed record allows the dependent to start', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('b', { dependencies: ['dep'] })],
    completed: [{ jobId: 'dep', idempotencyKey: 'key:dep' }],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].jobId, 'b');
});

test('dependency satisfied by a same-tick completion frees its slot for the dependent', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a'), job('b', { dependencies: ['a'] })],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    events: { completions: [{ jobId: 'a', leaseId: 'L1', fencingToken: 1, attempt: 1, outcome: 'succeeded' }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(decision(r, 'a').outcome, 'completed');
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].jobId, 'b');
  assert.equal(r.assignments[0].slotId, 's1');
  assert.equal(r.completed.length, 1);
});

test('a dependency cycle is blocked and starts nobody', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2')],
    jobs: [job('a', { dependencies: ['b'] }), job('b', { dependencies: ['a'] })],
    queue: queue({ slotsAllowed: 2 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').reasonCode, RC.DEFER_DEPENDENCY_CYCLE);
  assert.equal(decision(r, 'b').reasonCode, RC.DEFER_DEPENDENCY_CYCLE);
});

test('an unknown dependency stays unmet rather than starting early', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('b', { dependencies: ['ghost'] })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'b').reasonCode, RC.DEFER_DEPENDENCY_UNMET);
  assert.deepEqual(decision(r, 'b').unmetDependencies, ['ghost']);
});

test('an active idempotency key suppresses a second job with the same key', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a'), job('b', { idempotencyKey: 'key:a' })],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(decision(r, 'a').outcome, 'continue');
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'b').reasonCode, RC.DEFER_IDEMPOTENCY_ACTIVE);
});

test('a completed idempotency key suppresses a new job', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('x', { idempotencyKey: 'key:done' })],
    completed: [{ jobId: 'done', idempotencyKey: 'key:done' }],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'x').reasonCode, RC.DEFER_IDEMPOTENCY_COMPLETED);
});

test('two pending jobs with the same idempotency key start only the canonical one', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2')],
    jobs: [
      job('first', { idempotencyKey: 'shared', submittedAt: NOW - 2000 }),
      job('second', { idempotencyKey: 'shared', submittedAt: NOW - 1000 }),
    ],
    queue: queue({ slotsAllowed: 2 }),
  });
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].jobId, 'first');
  assert.equal(decision(r, 'second').reasonCode, RC.DEFER_IDEMPOTENCY_DUPLICATE);
});

test('duplicate job ids reject every claimant and start nothing', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2')],
    jobs: [job('a'), job('a')],
    queue: queue({ slotsAllowed: 2 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(r.validJobs, undefined);
  assert.equal(decision(r, 'a').outcome, 'reject');
  assert.equal(decision(r, 'a').reasonCode, RC.REJECT_DUPLICATE_JOB_ID);
  assert.equal(r.counts.validJobs, 0);
  assert.equal(r.counts.rejectedJobs, 2);
});

test('completed records are deduped by jobId and merged deterministically', () => {
  const r = plan({
    completed: [
      { jobId: 'x', idempotencyKey: 'kx', completedAt: NOW - 10, attempt: 1 },
      { jobId: 'x', idempotencyKey: 'kx', completedAt: NOW - 5, attempt: 2 },
      { jobId: 'y', idempotencyKey: 'ky' },
    ],
  });
  assert.equal(r.completed.length, 2);
  assert.deepEqual(r.completed.map((c) => c.jobId), ['x', 'y']);
  const x = r.completed.find((c) => c.jobId === 'x');
  assert.equal(x.completedAt, NOW - 5);
  assert.equal(x.attempt, 2);
});

test('a successful completion is accepted once; a duplicate event is rejected', () => {
  const event = { jobId: 'a', leaseId: 'L1', fencingToken: 1, attempt: 1, outcome: 'succeeded' };
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    events: { completions: [event, event] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.completions.accepted.length, 1);
  assert.equal(r.completions.rejected.length, 1);
  assert.equal(r.completions.rejected[0].reasonCode, RC.COMPLETION_REJECTED_DUPLICATE);
  assert.equal(r.completed.length, 1);
  assert.equal(r.completed[0].jobId, 'a');
  assert.equal(r.activeLeases.length, 0);
  assert.equal(decision(r, 'a').outcome, 'completed');
  assert.equal(decision(r, 'a').reasonCode, RC.COMPLETION_ACCEPTED);
});

test('a successful completion frees its slot for a waiting job in the same tick', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a'), job('b')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    events: { completions: [{ jobId: 'a', leaseId: 'L1', fencingToken: 1, attempt: 1, outcome: 'succeeded' }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].jobId, 'b');
  assert.equal(r.assignments[0].slotId, 's1');
  assert.equal(r.activeLeases.length, 1);
  assert.equal(r.completed[0].jobId, 'a');
});

test('a failed completion retries with the next attempt and a new fencing token', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { attempts: 1, maxAttempts: 3 })],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', fencingToken: 1, attempt: 1 })],
    events: { completions: [{ jobId: 'a', leaseId: 'L1', fencingToken: 1, attempt: 1, outcome: 'failed' }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.completions.accepted.length, 1);
  assert.equal(r.completions.accepted[0].outcome, 'failed');
  assert.equal(r.retries.length, 1);
  assert.deepEqual(
    { failedAttempt: r.retries[0].failedAttempt, nextAttempt: r.retries[0].nextAttempt, reasonCode: r.retries[0].reasonCode },
    { failedAttempt: 1, nextAttempt: 2, reasonCode: RC.RETRY_AFTER_FAILURE },
  );
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].attempt, 2);
  assert.equal(r.assignments[0].fencingToken, 2);
  assert.notEqual(r.assignments[0].leaseId, 'L1');
});

test('a failed completion at maxAttempts deadletters the job', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { attempts: 1, maxAttempts: 2 })],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', fencingToken: 2, attempt: 2 })],
    events: { completions: [{ jobId: 'a', leaseId: 'L1', fencingToken: 2, attempt: 2, outcome: 'failed' }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.deadletters.length, 1);
  assert.equal(r.deadletters[0].reasonCode, RC.DEADLETTER_MAX_ATTEMPTS);
  assert.equal(r.assignments.length, 0);
  assert.equal(r.activeLeases.length, 0);
  assert.equal(r.state.deadletteredJobIds.includes('a'), true);
  assert.equal(decision(r, 'a').outcome, 'deadletter');
});

test('an accepted renewal extends the lease deadline using the policy TTL', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', expiresAt: NOW + 1000 })],
    events: { heartbeats: [{ leaseId: 'L1', jobId: 'a', fencingToken: 1, attempt: 1 }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.renewals.length, 1);
  assert.equal(r.renewals[0].previousExpiresAt, NOW + 1000);
  assert.equal(r.renewals[0].expiresAt, NOW + 30000);
  assert.equal(r.activeLeases[0].expiresAt, NOW + 30000);
  assert.equal(decision(r, 'a').outcome, 'continue');
  assert.equal(decision(r, 'a').expiresAt, NOW + 30000);
});

test('a renewal can request an explicit ttlMs within the cap', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', expiresAt: NOW + 1000 })],
    events: { heartbeats: [{ leaseId: 'L1', jobId: 'a', fencingToken: 1, attempt: 1, ttlMs: 5000 }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.renewals.length, 1);
  assert.equal(r.renewals[0].expiresAt, NOW + 5000);
});

test('renewal with a wrong fencing token is rejected and the lease is untouched', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', expiresAt: NOW + 1000 })],
    events: { heartbeats: [{ leaseId: 'L1', jobId: 'a', fencingToken: 2, attempt: 1 }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.renewals.length, 0);
  assert.equal(r.rejectedRenewals.length, 1);
  assert.equal(r.rejectedRenewals[0].reasonCode, RC.RENEWAL_REJECTED_TOKEN);
  assert.equal(r.activeLeases[0].expiresAt, NOW + 1000);
});

test('renewal with a wrong attempt is rejected', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', expiresAt: NOW + 1000 })],
    events: { heartbeats: [{ leaseId: 'L1', jobId: 'a', fencingToken: 1, attempt: 2 }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.renewals.length, 0);
  assert.equal(r.rejectedRenewals[0].reasonCode, RC.RENEWAL_REJECTED_ATTEMPT);
});

test('a lease is stale at the exact expiry boundary and is reclaimed', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', expiresAt: NOW })],
    events: { heartbeats: [{ leaseId: 'L1', jobId: 'a', fencingToken: 1, attempt: 1 }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.reclaimedLeases.length, 1);
  assert.equal(r.reclaimedLeases[0].leaseId, 'L1');
  assert.equal(r.reclaimedLeases[0].reasonCode, RC.LEASE_EXPIRED_RECLAIMED);
  assert.equal(r.rejectedRenewals[0].reasonCode, RC.RENEWAL_REJECTED_EXPIRED);
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].attempt, 2);
  assert.equal(r.assignments[0].fencingToken, 2);
});

test('a lease one millisecond before expiry is still live', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', expiresAt: NOW + 1 })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.reclaimedLeases.length, 0);
  assert.equal(r.activeLeases.length, 1);
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').outcome, 'continue');
});

test('an expired lease with attempts left is retried with an incremented fencing token', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { attempts: 0, maxAttempts: 3 })],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', fencingToken: 1, attempt: 1, expiresAt: NOW - 1 })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.reclaimedLeases.length, 1);
  assert.equal(r.retries.length, 1);
  assert.equal(r.retries[0].reasonCode, RC.RETRY_AFTER_EXPIRY);
  assert.equal(r.retries[0].nextAttempt, 2);
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].attempt, 2);
  assert.equal(r.assignments[0].fencingToken, 2);
  assert.notEqual(r.assignments[0].leaseId, 'L1');
});

test('an expired lease at its attempt ceiling deadletters instead of retrying', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { attempts: 1, maxAttempts: 2 })],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', fencingToken: 2, attempt: 2, expiresAt: NOW })],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.reclaimedLeases.length, 1);
  assert.equal(r.retries.length, 0);
  assert.equal(r.deadletters.length, 1);
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').outcome, 'deadletter');
  assert.equal(r.state.deadletteredJobIds.includes('a'), true);
});

test('a stale worker completion after its lease expired is rejected and cannot double-write', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { attempts: 0, maxAttempts: 3 })],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', fencingToken: 1, attempt: 1, expiresAt: NOW })],
    events: { completions: [{ jobId: 'a', leaseId: 'L1', fencingToken: 1, attempt: 1, outcome: 'succeeded' }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.completions.accepted.length, 0);
  assert.equal(r.completions.rejected.length, 1);
  assert.equal(r.completions.rejected[0].reasonCode, RC.COMPLETION_REJECTED_STALE);
  assert.equal(r.completions.rejected[0].detail, 'lease_expired_before_completion');
  assert.equal(r.completed.length, 0);
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].attempt, 2);
  assert.equal(r.assignments[0].fencingToken, 2);
});

test('a stale completion with an old token while a newer lease is live is rejected', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { attempts: 1, maxAttempts: 3 })],
    leases: [lease({ leaseId: 'L2', jobId: 'a', slotId: 's1', fencingToken: 2, attempt: 2, expiresAt: NOW + 5000 })],
    events: {
      completions: [
        { jobId: 'a', leaseId: 'L2', fencingToken: 1, attempt: 2, outcome: 'succeeded' },
        { jobId: 'a', leaseId: 'L1', fencingToken: 1, attempt: 1, outcome: 'succeeded' },
      ],
    },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.completions.accepted.length, 0);
  assert.equal(r.completions.rejected.length, 2);
  assert.equal(r.completions.rejected.every((x) => x.reasonCode === RC.COMPLETION_REJECTED_STALE), true);
  assert.equal(r.completed.length, 0);
  assert.equal(r.activeLeases.length, 1);
  assert.equal(r.activeLeases[0].leaseId, 'L2');
});

test('a heartbeat for a lease completed earlier in the same tick is rejected as inactive', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    events: {
      completions: [{ jobId: 'a', leaseId: 'L1', fencingToken: 1, attempt: 1, outcome: 'succeeded' }],
      heartbeats: [{ leaseId: 'L1', jobId: 'a', fencingToken: 1, attempt: 1 }],
    },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.renewals.length, 0);
  assert.equal(r.rejectedRenewals.length, 1);
  assert.equal(r.rejectedRenewals[0].reasonCode, RC.RENEWAL_REJECTED_INACTIVE);
});

test('cancelling a job revokes its live lease and frees its slot', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a'), job('b')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    events: { cancellations: ['a'] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.cancellations.length, 1);
  assert.equal(r.cancellations[0].outcome, 'cancelled');
  assert.equal(r.cancellations[0].leaseId, 'L1');
  assert.equal(r.reclaimedLeases.length, 1);
  assert.equal(r.reclaimedLeases[0].cause, 'cancelled');
  assert.equal(r.reclaimedLeases[0].reasonCode, RC.LEASE_CANCELLED);
  assert.equal(decision(r, 'a').outcome, 'cancelled');
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].jobId, 'b');
  assert.equal(r.state.cancelledJobIds.includes('a'), true);
});

test('cancelling an already-cancelled job is idempotent and stays cancelled via state', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    state: { cancelledJobIds: ['a'] },
    events: { cancellations: ['a'] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.cancellations.length, 1);
  assert.equal(r.cancellations[0].outcome, 'already_cancelled');
  assert.equal(decision(r, 'a').outcome, 'cancelled');
  assert.equal(decision(r, 'a').reasonCode, RC.JOB_ALREADY_CANCELLED);
  assert.equal(r.assignments.length, 0);
});

test('cancelling an unknown job reports unknown_job without scheduling', () => {
  const r = plan({ events: { cancellations: ['ghost'] } });
  assert.equal(r.cancellations.length, 1);
  assert.equal(r.cancellations[0].outcome, 'unknown_job');
  assert.equal(r.cancellations[0].reasonCode, RC.CANCELLATION_UNKNOWN_JOB);
  assert.equal(r.assignments.length, 0);
});

test('cancellation wins over a same-tick completion for the same lease', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    events: {
      cancellations: ['a'],
      completions: [{ jobId: 'a', leaseId: 'L1', fencingToken: 1, attempt: 1, outcome: 'succeeded' }],
    },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.completions.accepted.length, 0);
  assert.equal(r.completions.rejected.length, 1);
  assert.equal(r.completions.rejected[0].reasonCode, RC.COMPLETION_REJECTED_CANCELLED);
  assert.equal(r.completed.length, 0);
  assert.equal(decision(r, 'a').outcome, 'cancelled');
  assert.equal(r.assignments.length, 0);
});

test('backpressure rejects eligible waiters beyond maxQueueDepth', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a'), job('b'), job('c'), job('d'), job('e'), job('f')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    queue: queue({ slotsAllowed: 1, maxQueueDepth: 2 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(r.backpressure.waiting, 5);
  assert.equal(r.backpressure.acceptedWaiting, 2);
  assert.equal(r.backpressure.rejected, 3);
  assert.equal(r.backpressure.maxQueueDepth, 2);
  assert.equal(r.backpressure.saturated, true);
  assert.notEqual(r.backpressure.oldestWaitMs, null);
  for (const id of ['b', 'c']) assert.equal(decision(r, id).reasonCode, RC.DEFER_CAPACITY_BUSY);
  for (const id of ['d', 'e', 'f']) assert.equal(decision(r, id).reasonCode, RC.DEFER_BACKPRESSURE);
});

test('maxQueueDepth zero turns every capacity waiter into backpressure', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a'), job('b')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    queue: queue({ slotsAllowed: 1, maxQueueDepth: 0 }),
  });
  assert.equal(r.backpressure.waiting, 1);
  assert.equal(r.backpressure.acceptedWaiting, 0);
  assert.equal(r.backpressure.rejected, 1);
  assert.equal(r.backpressure.saturated, true);
  assert.equal(decision(r, 'b').reasonCode, RC.DEFER_BACKPRESSURE);
});

test('fair share prefers the least-active owner at equal effective priority; FIFO remains the default', () => {
  const jobs = [
    job('a1', { owner: 'o1' }),
    job('a2', { owner: 'o1' }),
    job('b1', { owner: 'o2' }),
  ];
  const slots = [slot('s1'), slot('s2')];
  const leases = [lease({ leaseId: 'L1', jobId: 'a1', slotId: 's1', expiresAt: NOW + 50000 })];
  const base = { slots, jobs, leases, queue: queue({ slotsAllowed: 2 }) };

  const fifo = plan({ ...base, policy: { fairShareAcrossOwners: false } });
  assert.equal(fifo.assignments.length, 1);
  assert.equal(fifo.assignments[0].jobId, 'a2');
  assert.equal(fifo.fairness.enabled, false);

  const fair = plan({ ...base, policy: { fairShareAcrossOwners: true } });
  assert.equal(fair.assignments.length, 1);
  assert.equal(fair.assignments[0].jobId, 'b1');
  assert.equal(fair.fairness.enabled, true);
  const owners = Object.fromEntries(fair.fairness.owners.map((o) => [o.owner, o.activeLeaseCount]));
  assert.equal(owners.o1, 1);
  assert.equal(owners.o2, 1);
});

test('shuffling slots, jobs, leases, events and completed inputs yields identical JSON', () => {
  const slots = [slot('s1'), slot('s2', { qualityTier: 'standard' }), slot('s3', { qualityTier: 'low' })];
  const jobs = [
    job('a', { priority: 20, submittedAt: NOW - 5000 }),
    job('b', { priority: 10, submittedAt: NOW - 1000 }),
    job('c', { priority: 10, submittedAt: NOW - 4000 }),
    job('d', { priority: 30, submittedAt: NOW - 1000, idempotencyKey: 'shared' }),
    job('e', { priority: 30, submittedAt: NOW - 500, idempotencyKey: 'shared' }),
    null,
  ];
  const leases = [
    lease({ leaseId: 'L-a', jobId: 'a', slotId: 's1', fencingToken: 1, attempt: 1, expiresAt: NOW + 5000 }),
    lease({ leaseId: 'L-c', jobId: 'c', slotId: 's2', fencingToken: 2, attempt: 1, expiresAt: NOW + 5000 }),
  ];
  const events = {
    heartbeats: [{ leaseId: 'L-a', jobId: 'a', fencingToken: 1, attempt: 1, ttlMs: 10000 }],
    completions: [
      { jobId: 'c', leaseId: 'L-c', fencingToken: 2, attempt: 1, outcome: 'succeeded' },
      { jobId: 'a', leaseId: 'L-c', fencingToken: 1, attempt: 1, outcome: 'failed' },
    ],
    cancellations: ['b', 'ghost'],
  };
  const completed = [
    { jobId: 'old', idempotencyKey: 'key:old' },
    { jobId: 'old', idempotencyKey: 'key:old' },
  ];
  const base = { slots, jobs, leases, events, completed, queue: queue({ slotsAllowed: 2 }) };
  const forward = plan(base);
  const reversed = plan({
    slots: [...slots].reverse(),
    jobs: [...jobs].reverse(),
    leases: [...leases].reverse(),
    events: {
      heartbeats: [...events.heartbeats].reverse(),
      completions: [...events.completions].reverse(),
      cancellations: [...events.cancellations].reverse(),
    },
    completed: [...completed].reverse(),
    queue: queue({ slotsAllowed: 2 }),
  });
  assert.equal(JSON.stringify(forward), JSON.stringify(reversed));
  assert.ok(forward.decisions.length > 0);
  assert.equal(forward.invalidJobEntries.length, 1);
});

test('inputs are not mutated; report is deeply frozen at every level', () => {
  const slots = [slot('s1'), slot('s2')];
  const jobs = [job('a'), job('b', { dependencies: ['a'], owner: 'o2' })];
  const leases = [lease({ leaseId: 'L0', jobId: 'z', slotId: 's2', expiresAt: NOW })];
  const events = {
    heartbeats: [{ leaseId: 'L0', jobId: 'z', fencingToken: 1, attempt: 1 }],
    completions: [{ jobId: 'a', leaseId: 'L0', fencingToken: 1, attempt: 1, outcome: 'succeeded' }],
    cancellations: ['b'],
  };
  const state = { version: 1, fencingTokenByJob: { z: 1 }, completed: [], cancelledJobIds: [], deadletteredJobIds: [] };
  const input = { now: NOW, slots, jobs, leases, events, state, queue: queue({ slotsAllowed: 2 }) };
  const snapshot = JSON.stringify(input);
  const r = planLocalModelWorkerBroker(input);
  assert.equal(JSON.stringify(input), snapshot);
  assert.equal(Object.isFrozen(input), false);
  assert.equal(Object.isFrozen(r), true);
  assert.equal(Object.isFrozen(r.assignments), true);
  assert.equal(Object.isFrozen(r.assignments[0]), true);
  assert.equal(Object.isFrozen(r.decisions), true);
  assert.equal(Object.isFrozen(r.decisions[0]), true);
  assert.equal(Object.isFrozen(r.state), true);
  assert.equal(Object.isFrozen(r.state.fencingTokenByJob), true);
  assert.equal(Object.isFrozen(r.completions), true);
  assert.equal(Object.isFrozen(r.completions.accepted), true);
  assert.equal(Object.isFrozen(r.policy), true);
  assert.equal(Object.isFrozen(r.backpressure), true);
  assert.equal(Object.isFrozen(r.slots), true);
  assert.equal(Object.isFrozen(r.slots[0]), true);
});

test('deeply frozen inputs are accepted without throwing', () => {
  const slots = [slot('s1')];
  const jobs = [job('a')];
  const leases = [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', expiresAt: NOW })];
  const input = { now: NOW, slots, jobs, leases, queue: queue({ slotsAllowed: 1 }) };
  const freeze = (v) => {
    if (v && typeof v === 'object') {
      Object.freeze(v);
      for (const k of Object.keys(v)) freeze(v[k]);
    }
    return v;
  };
  freeze(input);
  const r = planLocalModelWorkerBroker(input);
  assert.equal(r.assignments.length, 1);
  assert.equal(r.assignments[0].attempt, 2);
});

test('policy resolution returns frozen defaults and validates every override', () => {
  assert.equal(Object.isFrozen(LOCAL_MODEL_WORKER_BROKER_POLICY), true);
  assert.equal(LOCAL_MODEL_WORKER_BROKER_POLICY.maxSlots, 4);
  assert.equal(LOCAL_MODEL_WORKER_BROKER_POLICY.fairShareAcrossOwners, false);
  const p = resolveLocalModelWorkerBrokerPolicy({ maxSlots: 2 });
  assert.equal(Object.isFrozen(p), true);
  assert.equal(p.maxSlots, 2);
  assert.equal(p.leaseTtlMs, 30000);
  assert.throws(() => resolveLocalModelWorkerBrokerPolicy({ unknownKey: 1 }), (e) => e.code === 'invalid_policy');
  assert.throws(() => resolveLocalModelWorkerBrokerPolicy({ maxSlots: 5 }), (e) => e.code === 'invalid_policy');
  assert.throws(() => resolveLocalModelWorkerBrokerPolicy({ maxSlots: -1 }), (e) => e.code === 'invalid_policy');
  assert.throws(() => resolveLocalModelWorkerBrokerPolicy({ leaseTtlMs: 0 }), (e) => e.code === 'invalid_policy');
  assert.throws(() => resolveLocalModelWorkerBrokerPolicy({ leaseTtlMs: 1000, maxLeaseTtlMs: 500 }), (e) => e.code === 'invalid_policy');
  assert.throws(() => resolveLocalModelWorkerBrokerPolicy({ fairShareAcrossOwners: 'yes' }), (e) => e.code === 'invalid_policy');
  assert.throws(() => resolveLocalModelWorkerBrokerPolicy('nope'), (e) => e.code === 'invalid_policy');
});

test('malformed job records fail closed without crashing', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [
      null,
      { id: 'bare' },
      job('p', { priority: 1.5 }),
      job('tier', { requiredTier: 'ultra' }),
      job('max', { maxAttempts: 0 }),
      job('deps', { dependencies: 'a' }),
      job('future', { submittedAt: NOW + 1 }),
      job('hash', { idempotencyKey: '' }),
      job('attempts', { attempts: 4, maxAttempts: 2 }),
    ],
    queue: queue({ slotsAllowed: 4 }),
  });
  assert.equal(r.assignments.length, 0);
  assert.equal(r.invalidJobEntries.length, 1);
  assert.equal(r.invalidJobEntries[0].count, 1);
  assert.equal(r.counts.validJobs, 0);
  for (const id of ['bare', 'p', 'tier', 'max', 'deps', 'future', 'hash', 'attempts']) {
    assert.equal(decision(r, id).outcome, 'reject');
    assert.equal(decision(r, id).reasonCode, RC.REJECT_INVALID_JOB);
  }
});

test('malformed leases fail closed and block their identifiable job from double-starting', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2')],
    jobs: [job('a'), job('b')],
    leases: [
      { leaseId: 'bad-token', jobId: 'a', slotId: 's1', fencingToken: 0, attempt: 1, expiresAt: NOW + 5000 },
      { leaseId: 'unknown-job', jobId: 'ghost', slotId: 's1', fencingToken: 1, attempt: 1, expiresAt: NOW + 5000 },
      { leaseId: 'no-expiry', jobId: 'b', slotId: 's2', fencingToken: 1, attempt: 1 },
    ],
    queue: queue({ slotsAllowed: 2 }),
  });
  assert.ok(r.rejectedLeases.length >= 3);
  assert.equal(r.assignments.length, 0);
  for (const id of ['a', 'b']) {
    assert.equal(decision(r, id).outcome, 'defer');
    assert.equal(decision(r, id).reasonCode, RC.DEFER_LEASE_CONFLICT);
  }
});

test('duplicate lease ids and conflicting live leases are rejected fail-closed', () => {
  const r = plan({
    slots: [slot('s1'), slot('s2')],
    jobs: [job('a'), job('b')],
    leases: [
      lease({ leaseId: 'same', jobId: 'a', slotId: 's1' }),
      lease({ leaseId: 'same', jobId: 'b', slotId: 's2' }),
    ],
    queue: queue({ slotsAllowed: 2 }),
  });
  assert.equal(r.activeLeases.length, 0);
  assert.equal(r.rejectedLeases.length, 1);
  assert.equal(r.assignments.length, 0);

  const conflict = plan({
    slots: [slot('s1'), slot('s2')],
    jobs: [job('a'), job('b')],
    leases: [
      lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' }),
      lease({ leaseId: 'L2', jobId: 'a', slotId: 's2' }),
    ],
    queue: queue({ slotsAllowed: 2 }),
  });
  assert.equal(conflict.activeLeases.length, 0);
  assert.equal(conflict.rejectedLeases.every((x) => x.reasonCode === RC.LEASE_CONFLICT), true);
  assert.equal(conflict.assignments.length, 0);
  assert.equal(decision(conflict, 'a').reasonCode, RC.DEFER_LEASE_CONFLICT);
});

test('malformed slots and unknown statuses are rejected fail-closed', () => {
  const r = plan({
    slots: [
      null,
      slot('s1', { status: 'teleporting' }),
      { ...slot('s2'), qualifiedTaskClasses: ['not_a_class'] },
      slot('s3'),
      slot('s3'),
    ],
    jobs: [job('a')],
    queue: queue({ slotsAllowed: 4 }),
  });
  assert.equal(r.slots.length, 0);
  assert.ok(r.rejectedSlots.length >= 4);
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').reasonCode, RC.DEFER_NO_VALID_SLOT);
});

test('malformed completion / heartbeat / cancellation entries are rejected explicitly', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1' })],
    events: {
      completions: [
        { jobId: 'a', leaseId: 'L1', fencingToken: 'one', attempt: 1, outcome: 'succeeded' },
        { jobId: 'a', leaseId: 'L1', fencingToken: 1, attempt: 1, outcome: 'maybe' },
        null,
      ],
      heartbeats: [{ leaseId: 'L1', jobId: 'a', fencingToken: 1, attempt: 1, ttlMs: 0 }, null],
      cancellations: [{}, 17, ''],
    },
  });
  assert.equal(r.completions.accepted.length, 0);
  assert.ok(r.completions.rejected.length >= 3);
  assert.equal(r.completions.rejected.every((x) => x.reasonCode === RC.COMPLETION_REJECTED_INVALID), true);
  assert.ok(r.rejectedRenewals.length >= 2);
  assert.equal(r.rejectedRenewals.every((x) => x.reasonCode === RC.RENEWAL_REJECTED_INVALID), true);
  assert.equal(r.counts.invalidCancellationEntries, 3);
  assert.equal(r.activeLeases.length, 1);
  assert.equal(decision(r, 'a').outcome, 'continue');
});

test('state round-trip keeps fencing tokens monotonic for the next attempt', () => {
  const first = plan({
    slots: [slot('s1')],
    jobs: [job('a')],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(first.assignments[0].fencingToken, 1);
  assert.equal(first.state.fencingTokenByJob.a, 1);

  const second = plan({
    slots: [slot('s1')],
    jobs: [job('a', { attempts: 1, maxAttempts: 3 })],
    state: first.state,
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(second.assignments.length, 1);
  assert.equal(second.assignments[0].attempt, 2);
  assert.equal(second.assignments[0].fencingToken, 2);
  assert.equal(second.state.fencingTokenByJob.a, 2);
});

test('state watermark rejects a lease with a stale fencing token and blocks that job', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [job('a', { attempts: 1, maxAttempts: 3 })],
    leases: [lease({ leaseId: 'L-old', jobId: 'a', slotId: 's1', fencingToken: 1, attempt: 1 })],
    state: { fencingTokenByJob: { a: 5 } },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(r.activeLeases.length, 0);
  assert.ok(r.rejectedLeases.some((x) => x.detail === 'lease_fencing_token_below_state_watermark'));
  assert.equal(r.assignments.length, 0);
  assert.equal(decision(r, 'a').reasonCode, RC.DEFER_LEASE_CONFLICT);
});

test('state round-trip preserves completed, cancelled and deadlettered terminal sets', () => {
  const r = plan({
    slots: [slot('s1')],
    jobs: [
      job('done', { idempotencyKey: 'k-done' }),
      job('cancel'),
      job('dead'),
      job('fresh'),
    ],
    state: {
      version: 1,
      fencingTokenByJob: {},
      completed: [{ jobId: 'done', idempotencyKey: 'k-done' }],
      cancelledJobIds: ['cancel'],
      deadletteredJobIds: ['dead'],
    },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(decision(r, 'done').outcome, 'completed');
  assert.equal(decision(r, 'cancel').outcome, 'cancelled');
  assert.equal(decision(r, 'dead').outcome, 'deadletter');
  assert.equal(decision(r, 'fresh').outcome, 'start');
  assert.equal(r.assignments.length, 1);

  const roundTrip = plan({
    slots: [slot('s1')],
    jobs: [job('done', { idempotencyKey: 'k-done' }), job('cancel'), job('dead')],
    state: r.state,
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(roundTrip.assignments.length, 0);
  assert.equal(roundTrip.state.cancelledJobIds.includes('cancel'), true);
  assert.equal(roundTrip.state.deadletteredJobIds.includes('dead'), true);
});

test('slots that are busy, draining or offline are not offered for new work', () => {
  const busy = plan({
    slots: [slot('s1', { status: 'busy' })],
    jobs: [job('a')],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(busy.assignments.length, 0);
  assert.equal(decision(busy, 'a').reasonCode, RC.DEFER_CAPACITY_BUSY);

  const offline = plan({
    slots: [slot('s1', { status: 'offline' })],
    jobs: [job('a')],
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(offline.assignments.length, 0);
  assert.equal(decision(offline, 'a').reasonCode, RC.DEFER_SLOT_UNAVAILABLE);
});

test('renewal is rejected when the slot is draining or capacity was reduced', () => {
  const draining = plan({
    slots: [slot('s1', { status: 'draining' })],
    jobs: [job('a')],
    leases: [lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', expiresAt: NOW + 1000 })],
    events: { heartbeats: [{ leaseId: 'L1', jobId: 'a', fencingToken: 1, attempt: 1 }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(draining.renewals.length, 0);
  assert.equal(draining.rejectedRenewals[0].reasonCode, RC.RENEWAL_REJECTED_UNAVAILABLE);
  assert.equal(draining.activeLeases[0].expiresAt, NOW + 1000);

  const reduced = plan({
    slots: [slot('s1'), slot('s2')],
    jobs: [job('a'), job('b')],
    leases: [
      lease({ leaseId: 'L1', jobId: 'a', slotId: 's1', expiresAt: NOW + 1000 }),
      lease({ leaseId: 'L2', jobId: 'b', slotId: 's2', expiresAt: NOW + 1000 }),
    ],
    events: { heartbeats: [{ leaseId: 'L1', jobId: 'a', fencingToken: 1, attempt: 1 }] },
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(reduced.renewals.length, 0);
  assert.equal(reduced.rejectedRenewals[0].reasonCode, RC.RENEWAL_REJECTED_CAPACITY);
  assert.equal(reduced.assignments.length, 0);
  assert.equal(reduced.admission.overCapacity, true);
});

test('task-class and tier vocabularies match the concurrency planner and stay frozen', () => {
  assert.deepEqual([...LOCAL_MODEL_WORKER_BROKER_TASK_CLASSES], [...LOCAL_MODEL_CONCURRENCY_TASK_CLASSES]);
  assert.deepEqual([...LOCAL_MODEL_WORKER_BROKER_QUALITY_TIERS], [...LOCAL_MODEL_CONCURRENCY_QUALITY_TIERS]);
  assert.equal(Object.isFrozen(LOCAL_MODEL_WORKER_BROKER_TASK_CLASSES), true);
  assert.equal(Object.isFrozen(LOCAL_MODEL_WORKER_BROKER_QUALITY_TIERS), true);
  assert.equal(LOCAL_MODEL_WORKER_BROKER_POLICY.maxSlots, DEVICE_B_TESTED_SAFE_MAX_SLOTS);
});

test('static purity: zero dependencies, no ambient clock/randomness/timers, explicit now', () => {
  const src = readFileSync(new URL('../src/localModelWorkerBroker.js', import.meta.url), 'utf8');
  assert.equal(/^\s*import\b/m.test(src), false);
  assert.equal(/^\s*export\s+[^;]*\sfrom\s+['"]/m.test(src), false);
  assert.equal(src.includes('require('), false);
  assert.equal(src.includes('import('), false);
  const forbidden = [
    'Date.now', 'new Date', 'Math.random', 'setTimeout', 'setInterval', 'setImmediate',
    'queueMicrotask', 'process.', 'performance.now', 'child_process', 'node:fs', 'node:net',
    'node:http', 'node:https', 'fetch(', 'XMLHttpRequest', 'WebSocket', 'crypto', 'localStorage',
  ];
  for (const token of forbidden) assert.equal(src.includes(token), false, `forbidden token: ${token}`);
  assert.ok(src.includes('export function planLocalModelWorkerBroker'));
  assert.ok(src.includes('const now = input.now'));
  assert.ok(src.includes('sideEffects: false'));
  assert.ok(src.includes('spawnsWorkers: false'));
  assert.ok(src.includes('performsActions: false'));
  assert.ok(src.includes('measuredSpeedup: null'));
});

test('decisions, assignments and active leases stay sorted for deterministic output', () => {
  const r = plan({
    slots: [slot('s3'), slot('s1'), slot('s2')],
    jobs: [job('c'), job('a'), job('b')],
    queue: queue({ slotsAllowed: 3 }),
  });
  assert.deepEqual(r.decisions.map((d) => d.jobId), ['a', 'b', 'c']);
  assert.deepEqual(r.assignments.map((a) => a.jobId), ['a', 'b', 'c']);
  assert.deepEqual(r.assignments.map((a) => a.slotId), ['s1', 's2', 's3']);
  assert.deepEqual(r.activeLeases.map((l) => l.jobId), ['a', 'b', 'c']);
});

test('report state is round-trippable and versioned', () => {
  const r = plan({ slots: [slot('s1')], jobs: [job('a')], queue: queue({ slotsAllowed: 1 }) });
  assert.equal(r.state.version, LOCAL_MODEL_WORKER_BROKER_STATE_VERSION);
  assert.equal(r.state.updatedAt, NOW);
  assert.equal(r.state.fencingTokenByJob.a, 1);
  const second = plan({
    slots: [slot('s1')],
    jobs: [job('a', { attempts: 1, maxAttempts: 3 })],
    state: r.state,
    queue: queue({ slotsAllowed: 1 }),
  });
  assert.equal(second.assignments[0].fencingToken, 2);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  STOP_CONTROL_SCHEMA,
  STOP_CONTROL_VERSION,
  STOP_CONTROL_CAPABILITIES,
  STOP_KINDS,
  STOP_DISPLAY_STATES,
  StopControlError,
  StopControlController,
  createStopController,
} from '../src/stopControl.js';

const T0 = Date.UTC(2026, 11, 23, 0, 0, 0); // fixed, injected

const projectScope = (projectId = 'proj-1', over = {}) => ({
  accountId: 'acct-1', workspaceId: 'ws-1', projectId, ...over,
});
const workspaceBarrier = (id = 'ws-1') => ({ type: 'workspace', id });
const projectBarrier = (id = 'proj-1') => ({ type: 'project', id });

function setup(overrides = {}) {
  let now = T0;
  const log = [];
  const delivered = [];
  const persisted = [];
  const persist = (snapshot) => {
    persisted.push(snapshot);
    log.push(`persist:${snapshot.revision}:${snapshot.barriers
      .map((b) => `${b.id}:${b.status}:${b.signaledAt ? 'signaled' : 'nosignal'}`).join(',')}:emitted=${snapshot.signals.filter((s) => s.emittedAt != null).length}`);
  };
  const deliverSignal = (signal) => {
    delivered.push(signal);
    log.push(`signal:${signal.id}:${signal.taskId}`);
  };
  const controller = createStopController({
    clock: () => now,
    persist,
    deliverSignal,
    ...overrides,
  });
  return {
    c: controller,
    log,
    delivered,
    persisted,
    now: () => now,
    advance(ms) { now += ms; },
    setNow(value) { now = value; },
    cleanLog() { log.length = 0; },
  };
}

function addTask(h, taskId = 'task-1', workerId = 'worker-1', scope = projectScope()) {
  return h.c.registerTask({ taskId, workerId, scope }).task;
}

function registerTwo(h) {
  addTask(h, 'task-1', 'worker-1', projectScope('proj-1'));
  addTask(h, 'task-2', 'worker-2', projectScope('proj-2'));
}

function freshAuth(h, preview, id = 'reauth-1', over = {}) {
  return { id, actor: 'owner-1', grantedAt: h.now(), digest: preview.resumeToken, ...over };
}

function assertError(fn, code) {
  assert.throws(fn, (error) => {
    assert.ok(error instanceof StopControlError, `expected StopControlError, got ${error}`);
    assert.equal(error.code, code);
    return true;
  });
}

// ---------------------------------------------------------------------------------------------
// pause — admission hold, NOT drain/cancel
// ---------------------------------------------------------------------------------------------

test('pause blocks new admission/retries but leaves active work and its effects untouched', () => {
  const h = setup();
  addTask(h, 'task-1', 'worker-1', projectScope('proj-1'));

  const stopped = h.c.requestStop({ kind: 'pause', scope: projectBarrier('proj-1'), actor: 'owner-1', reason: 'hold new work' });
  assert.equal(stopped.changed, true);
  assert.equal(stopped.idempotent, false);
  assert.equal(stopped.barrier.kind, 'pause');
  assert.deepEqual(stopped.signals, []);
  assert.equal(h.delivered.length, 0, 'pause must not send a cancellation signal');

  // in-scope admission AND retry are revoked
  for (const retry of [false, true]) {
    const claim = h.c.admitClaim({ scope: projectScope('proj-1'), retry });
    assert.equal(claim.admitted, false);
    assert.equal(claim.code, 'stop/claim-revoked');
    assert.equal(claim.retry, retry);
    assert.equal(claim.barrierId ?? claim.barrierIds[0], stopped.barrierId);
  }
  assert.equal(h.c.admitRetry({ scope: projectScope('proj-1') }).admitted, false);
  assert.equal(h.c.admitClaim({ scope: projectScope('proj-2') }).admitted, true, 'other scopes stay admissible');

  // active work keeps running: no signal, no ack is required
  let view = h.c.getView();
  assert.equal(view.display, 'paused');
  assert.equal(view.label, 'Paused');
  assert.equal(view.stopped, false);
  assert.equal(view.tasks.active, 1);
  assert.equal(view.acknowledgments.total, 0);

  // a pause preview is allowed even WHILE the task is still active
  const preview = h.c.previewResume();
  assert.equal(preview.allowed, true);
  assert.deepEqual(preview.blockers, []);
  assert.equal(h.c.resume({ confirm: true, reauthorization: freshAuth(h, preview) }).resumed, true);

  view = h.c.getView();
  assert.equal(view.display, 'active');
  assert.equal(view.stopped, false);
  assert.equal(h.c.admitClaim({ scope: projectScope('proj-1') }).admitted, true);
  // the task was never interrupted and can finish normally afterwards
  const outcome = h.c.reportTaskOutcome({ taskId: 'task-1', outcome: 'completed' });
  assert.equal(outcome.changed, true);
  assert.equal(h.c.getView().tasks.completed, 1);
});

test('duplicate pause is idempotent; a stronger cancel supersedes the pause and signals once', () => {
  const h = setup();
  addTask(h);
  const first = h.c.requestStop({ kind: 'pause', scope: projectBarrier(), actor: 'owner-1' });
  const second = h.c.requestStop({ kind: 'pause', scope: projectBarrier(), actor: 'owner-1' });
  assert.equal(second.changed, false);
  assert.equal(second.idempotent, true);
  assert.equal(second.barrierId, first.barrierId);
  assert.equal(h.c.snapshot().barriers.length, 1);
  assert.equal(h.c.snapshot().signals.length, 0);

  const escalated = h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  assert.equal(escalated.changed, true);
  assert.equal(escalated.barrier.kind, 'cancel');
  assert.equal(escalated.signals.length, 1);
  assert.equal(h.delivered.length, 1, 'one signal only — the pause never signalled');
  const barriers = h.c.snapshot().barriers;
  assert.equal(barriers[0].status, 'superseded');
  assert.equal(barriers[0].supersededBy, escalated.barrierId);
  assert.equal(barriers[1].status, 'active');
  assert.equal(h.c.getView().display, 'stopping');

  // duplicate cancel: no new barrier, no second signal
  const again = h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  assert.equal(again.changed, false);
  assert.equal(again.idempotent, true);
  assert.equal(h.delivered.length, 1);
  assert.equal(h.c.snapshot().signals.length, 1);
});

// ---------------------------------------------------------------------------------------------
// drain — wait for active work, no cancellation signal
// ---------------------------------------------------------------------------------------------

test('drain blocks admission, sends no signal, and becomes Stopped only after active work ends', () => {
  const h = setup();
  addTask(h, 'task-1', 'worker-1', projectScope('proj-1'));
  addTask(h, 'task-2', 'worker-2', projectScope('proj-1'));
  addTask(h, 'task-outside', 'worker-3', projectScope('proj-2'));

  const stopped = h.c.requestStop({ kind: 'drain', scope: projectBarrier('proj-1'), actor: 'owner-1' });
  assert.equal(stopped.barrier.kind, 'drain');
  assert.deepEqual(stopped.signals, []);
  assert.equal(h.delivered.length, 0, 'drain must not request cancellation');

  let view = h.c.getView();
  assert.equal(view.display, 'draining');
  assert.equal(view.stopped, false);
  assert.equal(view.unresolvedTaskIds.length, 2);
  assert.equal(view.tasks.active, 2);
  assert.equal(view.totals.activeTasks, 3, 'the unaffected task is still active globally');

  h.c.reportTaskOutcome({ taskId: 'task-1', outcome: 'completed' });
  view = h.c.getView();
  assert.equal(view.display, 'draining');
  assert.equal(view.stopped, false);

  h.c.reportTaskOutcome({ taskId: 'task-2', outcome: 'failed' });
  view = h.c.getView();
  assert.equal(view.display, 'stopped');
  assert.equal(view.label, 'Stopped');
  assert.equal(view.stopped, true, 'drained scope is stopped even though an out-of-scope task runs');
  assert.equal(view.totals.activeTasks, 1);

  const preview = h.c.previewResume();
  assert.equal(preview.allowed, true);
  h.c.resume({ confirm: true, reauthorization: freshAuth(h, preview) });
  assert.equal(h.c.getView().display, 'active');
  assert.equal(h.c.admitClaim({ scope: projectScope('proj-1') }).admitted, true);
  assert.equal(h.c.getView().totals.activeTasks, 1, 'resume never touches the out-of-scope task');
});

// ---------------------------------------------------------------------------------------------
// cancel — scoped cooperative cancellation + acknowledgements
// ---------------------------------------------------------------------------------------------

test('cancel signals only active tasks in its scope, rejected claims stay rejected', () => {
  const h = setup();
  addTask(h, 'task-a', 'worker-a', projectScope('proj-1', { workspaceId: 'ws-a' }));
  addTask(h, 'task-b', 'worker-b', projectScope('proj-2', { workspaceId: 'ws-b' }));

  const res = h.c.requestStop({ kind: 'cancel', scope: workspaceBarrier('ws-a'), actor: 'owner-1' });
  assert.equal(res.signals.length, 1);
  assert.equal(h.delivered.length, 1);
  assert.equal(h.delivered[0].taskId, 'task-a');
  assert.equal(h.delivered[0].workerId, 'worker-a');
  assert.equal(h.delivered[0].kind, 'cancel_requested');
  assert.equal(h.delivered[0].deadlineAtMs, T0 + 30_000);

  assert.equal(h.c.admitClaim({ scope: projectScope('proj-1', { workspaceId: 'ws-a' }) }).admitted, false);
  assert.equal(h.c.admitClaim({ scope: projectScope('proj-2', { workspaceId: 'ws-b' }) }).admitted, true);

  const view = h.c.getView();
  assert.equal(view.display, 'stopping');
  assert.equal(view.tasks.active, 1);
  assert.equal(view.acknowledgments.pending, 1);
  assert.deepEqual(view.unresolvedAckTaskIds, ['task-a']);
  assert.deepEqual(view.unresolvedWorkerIds, ['worker-a']);
  // out-of-scope task-b is not affected, not acked, not signalled
  assert.equal(h.c.snapshot().signals.some((signal) => signal.taskId === 'task-b'), false);
  assert.equal(view.totals.activeTasks, 2);
});

test('cancel only stops being "Stopped" after ack, outcome, and effect reconciliation', () => {
  const h = setup();
  addTask(h);
  const res = h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1', reason: 'stop' });
  const signalId = res.signals[0].id;
  assert.equal(res.signals[0].ackState, 'pending');

  let view = h.c.getView();
  assert.equal(view.display, 'stopping');
  assert.equal(view.stopped, false);

  // acknowledgement alone: worker said yes, task is still active -> NOT stopped
  h.c.recordAck({ taskId: 'task-1', workerId: 'worker-1', state: 'acknowledged' });
  view = h.c.getView();
  assert.equal(view.acknowledgments.acknowledged, 1);
  assert.equal(view.display, 'stopping');
  assert.equal(view.stopped, false);

  // an unknown write was issued before the task let go
  h.c.recordEffect({ effectId: 'effect-charge', taskId: 'task-1', classification: 'unknown', label: 'provider charge' });
  h.c.reportTaskOutcome({ taskId: 'task-1', outcome: 'cancelled' });
  view = h.c.getView();
  assert.equal(view.display, 'reconciling');
  assert.equal(view.stopped, false, 'Stopped must never be shown while an effect is unresolved');
  assert.deepEqual(view.unresolvedEffectIds, ['effect-charge']);
  assert.equal(view.effects.unknown, 1);

  const blocked = h.c.previewResume();
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.blockers[0].code, 'unresolved_effects');
  assert.deepEqual(blocked.blockingEffectIds, ['effect-charge']);
  assertError(() => h.c.resume({ confirm: true, reauthorization: freshAuth(h, blocked) }), 'stop/resume-blocked');

  const reconciled = h.c.reconcileEffect({
    effectId: 'effect-charge', outcome: 'not_applied', actor: 'owner-1', evidence: 'provider ledger lookup #1',
  });
  assert.equal(reconciled.effect.reconciliation.outcome, 'not_applied');

  view = h.c.getView();
  assert.equal(view.display, 'stopped');
  assert.equal(view.label, 'Stopped');
  assert.equal(view.stopped, true);
  assert.equal(view.effects.unresolved, 0);
  assert.equal(view.effects.reconciled, 1);

  // the blocked preview token is stale now (state revision changed): a fresh preview is required
  const fresh = h.c.previewResume();
  assert.equal(fresh.allowed, true);
  assert.notEqual(fresh.resumeToken, blocked.resumeToken);
  assertError(() => h.c.resume({ confirm: true, reauthorization: freshAuth(h, blocked) }), 'stop/reauthorization-stale');

  const resumed = h.c.resume({ confirm: true, reauthorization: freshAuth(h, fresh, 'reauth-after-reconcile') });
  assert.equal(resumed.resumed, true);
  assert.deepEqual(resumed.releasedBarrierIds, [res.barrierId]);
  assert.equal(resumed.restartsCancelledWork, false);
  assert.equal(h.c.getView().display, 'active');
  assert.equal(h.c.getView().stopped, false);
  assert.equal(h.c.snapshot().tasks[0].status, 'cancelled', 'resume does not restart cancelled work');
  assert.equal(signalId, res.barrier.signalIds[0]);
});

test('acknowledgement classification covers unsupported, still-running and unknown timeout', () => {
  const h = setup();
  addTask(h, 'task-u', 'worker-u');
  addTask(h, 'task-r', 'worker-r');
  addTask(h, 'task-t', 'worker-t');

  h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1', deadlineMs: 1_000 });
  assert.equal(h.delivered.length, 3);

  h.c.recordAck({ taskId: 'task-u', workerId: 'worker-u', state: 'unsupported', note: 'cannot interrupt' });
  h.c.recordAck({ taskId: 'task-r', workerId: 'worker-r', state: 'still_running' });

  let view = h.c.getView();
  assert.equal(view.acknowledgments.unsupported, 1);
  assert.equal(view.acknowledgments.stillRunning, 1);
  assert.equal(view.acknowledgments.pending, 1);
  assert.equal(view.display, 'stopping');
  assert.equal(view.stopped, false);
  assert.deepEqual(view.unresolvedAckTaskIds.sort(), ['task-r', 'task-t', 'task-u'].sort());

  // timeout the pending one
  h.advance(1_000);
  const swept = h.c.sweepTimeouts();
  assert.equal(swept.changed, true);
  assert.deepEqual(swept.timedOutSignalIds, ['signal-3']);
  view = h.c.getView();
  assert.equal(view.acknowledgments.pending, 0);
  assert.equal(view.acknowledgments.unknown, 1);
  assert.equal(view.display, 'stopping', 'timeout is not a stop');
  assert.equal(view.stopped, false);
  assert.equal(h.c.sweepTimeouts().changed, false, 'timeout sweep is idempotent');

  // late ack after timeout is accepted and flips unknown -> acknowledged
  h.advance(50);
  const late = h.c.recordAck({ taskId: 'task-t', workerId: 'worker-t', state: 'acknowledged' });
  assert.equal(late.late, true);
  assert.equal(late.signals[0].lateAck, true);
  view = h.c.getView();
  assert.equal(view.acknowledgments.acknowledged, 1);
  assert.equal(view.acknowledgments.unknown, 0);
  assert.equal(view.display, 'stopping');

  // an ack from a worker the signal was not addressed to is refused
  assertError(() => h.c.recordAck({ taskId: 'task-u', workerId: 'worker-r', state: 'acknowledged' }), 'stop/worker-mismatch');

  // unsupported/still-running tasks remain active -> never Stopped
  assert.equal(h.c.getView().stopped, false);
  assert.equal(h.c.previewResume().allowed, false);
  assert.equal(h.c.previewResume().blockers[0].code, 'unresolved_tasks');
});

// ---------------------------------------------------------------------------------------------
// emergency — global
// ---------------------------------------------------------------------------------------------

test('emergency is global: supersedes every barrier, signals every active task, blocks every scope', () => {
  const h = setup();
  addTask(h, 'task-a', 'worker-a', projectScope('proj-1', { workspaceId: 'ws-a', accountId: 'acct-a' }));
  addTask(h, 'task-b', 'worker-b', projectScope('proj-2', { workspaceId: 'ws-b', accountId: 'acct-b' }));

  h.c.requestStop({ kind: 'pause', scope: workspaceBarrier('ws-a'), actor: 'owner-1' });
  h.c.requestStop({ kind: 'cancel', scope: workspaceBarrier('ws-a'), actor: 'owner-1' });
  assert.equal(h.delivered.length, 1);

  const emergency = h.c.requestStop({ kind: 'emergency', scope: { type: 'workspace', id: 'ignored' }, actor: 'owner-1', reason: 'emergency' });
  assert.equal(emergency.changed, true);
  assert.deepEqual(emergency.barrier.scope, { type: 'global' });
  assert.equal(emergency.barrier.kind, 'emergency');
  // the emergency signals every active task (task-a gets a second, task-b its first)
  assert.equal(h.delivered.length, 3);
  assert.deepEqual(h.delivered.slice(-2).map((s) => s.taskId).sort(), ['task-a', 'task-b']);

  const snap = h.c.snapshot();
  assert.equal(snap.barriers.filter((b) => b.status === 'active').length, 1);
  assert.equal(snap.barriers.find((b) => b.status === 'active').kind, 'emergency');
  assert.equal(snap.barriers.filter((b) => b.status === 'superseded').length, 2);

  // every scope is refused admission, including scopes that were never named
  assert.equal(h.c.admitClaim({ scope: projectScope('proj-1', { workspaceId: 'ws-a', accountId: 'acct-a' }) }).admitted, false);
  assert.equal(h.c.admitClaim({ scope: projectScope('proj-999', { workspaceId: 'ws-999', accountId: 'acct-999' }) }).admitted, false);
  assert.equal(h.c.admitRetry({ scope: { taskId: 'task-a' } }).admitted, false);

  const view = h.c.getView();
  assert.deepEqual(view.barrierKinds, ['emergency']);
  assert.equal(view.display, 'stopping');
  assert.equal(view.stopped, false);

  // repeated emergency is idempotent — no new barrier, no new signal
  const again = h.c.requestStop({ kind: 'emergency', actor: 'owner-1' });
  assert.equal(again.changed, false);
  assert.equal(again.idempotent, true);
  assert.equal(h.delivered.length, 3);
  assert.equal(h.c.snapshot().barriers.length, 3);

  // finish both tasks (all signals for a task are acknowledged when no signalId is given)
  h.c.recordAck({ taskId: 'task-a', workerId: 'worker-a', state: 'acknowledged' });
  h.c.recordAck({ taskId: 'task-b', workerId: 'worker-b', state: 'acknowledged' });
  h.c.reportTaskOutcome({ taskId: 'task-a', outcome: 'cancelled' });
  h.c.reportTaskOutcome({ taskId: 'task-b', outcome: 'cancelled' });
  assert.equal(h.c.getView().display, 'stopped');
  assert.equal(h.c.getView().stopped, true);
});

// ---------------------------------------------------------------------------------------------
// persist-before-signal ordering
// ---------------------------------------------------------------------------------------------

test('the barrier is persisted BEFORE any signal; snapshot already has active barrier + pending signal', () => {
  const events = [];
  let now = T0;
  let persistedSnapshot = null;
  const c = createStopController({
    clock: () => now,
    persist(snapshot) {
      events.push({ type: 'persist', barrierStatus: snapshot.barriers.find((b) => b.kind === 'cancel')?.status, signaledAt: snapshot.barriers.find((b) => b.kind === 'cancel')?.signaledAt, emitted: snapshot.signals.filter((s) => s.emittedAt != null).length });
      persistedSnapshot = snapshot;
    },
    deliverSignal(signal) { events.push({ type: 'signal', signalId: signal.id }); },
  });
  c.registerTask({ taskId: 'task-1', workerId: 'worker-1', scope: projectScope() });
  events.length = 0;

  c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });

  assert.equal(events[0].type, 'persist');
  assert.equal(events[0].barrierStatus, 'active');
  assert.equal(events[0].signaledAt, null);
  assert.equal(events[0].emitted, 0, 'first persisted snapshot has the barrier but no emitted signal');
  assert.equal(events[1].type, 'signal');
  assert.equal(events[2].type, 'persist');
  assert.equal(events[2].emitted, 1);

  // persisted first snapshot was frozen and carries the durable barrier + pending signal
  assert.equal(persistedSnapshot.barriers[0].status, 'active');
  assert.equal(persistedSnapshot.signals[0].emittedAt != null, true);
  assert.equal(events.filter((e) => e.type === 'signal').length, 1);
});

test('a throwing persist aborts before any signal and leaves state unchanged; retry works', () => {
  const delivered = [];
  let fail = false;
  const h = setup({
    persist: (snapshot) => {
      if (fail) throw new Error('disk full');
    },
    deliverSignal: (signal) => delivered.push(signal),
  });
  addTask(h); // persists fine (fail=false)

  const before = h.c.snapshot();
  fail = true;
  assert.throws(
    () => h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' }),
    /disk full/,
  );
  assert.equal(delivered.length, 0, 'no signal may be sent when the barrier did not persist');
  assert.deepEqual(h.c.snapshot(), before);
  assert.equal(h.c.getView().display, 'active');

  fail = false;
  const retried = h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  assert.equal(retried.changed, true);
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].id, 'signal-1', 'retry reuses deterministic ids');
  assert.equal(h.c.getView().display, 'stopping');
});

test('a throwing signal transport keeps the signal pending and deliverPendingSignals retries the same id after persisting', () => {
  const log = [];
  let now = T0;
  let attempts = 0;
  const delivered = [];
  const c = createStopController({
    clock: () => now,
    persist: () => log.push('persist'),
    deliverSignal: (signal) => {
      attempts += 1;
      log.push(`signal:${signal.id}`);
      if (attempts === 1) throw new Error('worker offline');
      delivered.push(signal);
    },
  });
  c.registerTask({ taskId: 'task-1', workerId: 'worker-1', scope: projectScope() });
  log.length = 0;

  const res = c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  assert.equal(res.changed, true);
  assert.equal(delivered.length, 0);
  assert.equal(res.signals[0].emittedAt, null);
  assert.match(res.signals[0].deliveryError, /worker offline/);
  assert.equal(c.snapshot().barriers[0].signaledAt, null);

  log.length = 0;
  now += 10;
  const retried = c.deliverPendingSignals();
  assert.equal(retried.length, 1);
  assert.equal(retried[0].id, 'signal-1');
  assert.equal(retried[0].emittedAt != null, true);
  assert.deepEqual(log, ['persist', 'signal:signal-1', 'persist']);
  assert.equal(delivered.length, 1);
  assert.equal(c.snapshot().barriers[0].signaledAt != null, true);
  assert.equal(c.deliverPendingSignals().length, 0);
});

test('restart between barrier persist and signal delivery: state restores, only pending signal is delivered', () => {
  const h = setup();
  addTask(h, 'task-1', 'worker-1', projectScope());
  h.cleanLog();
  h.persisted.length = 0;
  h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  const barrierOnly = h.persisted[0]; // the snapshot persisted BEFORE any signal
  assert.equal(barrierOnly.signals[0].emittedAt, null);

  // simulate a restart from that persisted snapshot with a fresh transport
  const events = [];
  let now = T0;
  const delivered2 = [];
  const restored = createStopController({
    clock: () => now,
    state: JSON.parse(JSON.stringify(barrierOnly)),
    persist: () => events.push('persist'),
    deliverSignal: (signal) => { events.push(`signal:${signal.id}`); delivered2.push(signal); },
  });
  assert.equal(restored.getView().display, 'stopping');
  assert.equal(restored.admitClaim({ scope: projectScope() }).admitted, false);
  assert.equal(delivered2.length, 0, 'restore does not replay a signal by itself');

  const retried = restored.deliverPendingSignals();
  assert.equal(retried.length, 1);
  assert.equal(delivered2.length, 1);
  assert.deepEqual(events, ['persist', 'signal:signal-1', 'persist']);
  assert.equal(restored.getView().display, 'stopping');
});

// ---------------------------------------------------------------------------------------------
// unknown writes, completed effects, resume reauth
// ---------------------------------------------------------------------------------------------

test('completed (irreversible) effects are never reversed and do not block Stopped', () => {
  const h = setup();
  addTask(h);
  h.c.recordEffect({ effectId: 'effect-sent-email', taskId: 'task-1', classification: 'completed', label: 'email sent' });
  h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  h.c.recordAck({ taskId: 'task-1', workerId: 'worker-1', state: 'acknowledged' });
  h.c.reportTaskOutcome({ taskId: 'task-1', outcome: 'cancelled' });

  const view = h.c.getView();
  assert.equal(view.display, 'stopped');
  assert.equal(view.stopped, true, 'a completed effect is resolved (it is not unresolved)');
  assert.equal(view.effects.completed, 1);

  const preview = h.c.previewResume();
  assert.equal(preview.allowed, true);
  assert.deepEqual(preview.irreversibleEffectIds, ['effect-sent-email']);
  assert.equal(preview.reversesCompletedEffects, false);

  assertError(
    () => h.c.reconcileEffect({ effectId: 'effect-sent-email', outcome: 'compensated', actor: 'owner-1', evidence: 'x' }),
    'stop/effect-not-reconcilable',
  );

  h.c.resume({ confirm: true, reauthorization: freshAuth(h, preview) });
  const effect = h.c.snapshot().effects[0];
  assert.equal(effect.classification, 'completed');
  assert.equal(effect.reconciliation, null, 'resume never reverses or rewrites a completed effect');
});

test('resume requires confirm, a fresh reauthorization and the CURRENT preview digest', () => {
  const h = setup();
  addTask(h);
  h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  h.c.recordAck({ taskId: 'task-1', workerId: 'worker-1', state: 'acknowledged' });
  h.c.reportTaskOutcome({ taskId: 'task-1', outcome: 'cancelled' });

  const preview = h.c.previewResume();
  assert.equal(preview.allowed, true);
  const before = h.c.snapshot();

  assertError(() => h.c.resume({}), 'stop/confirmation-required');
  assertError(() => h.c.resume({ confirm: true }), 'stop/reauthorization-required');
  assertError(
    () => h.c.resume({ confirm: true, reauthorization: { ...freshAuth(h, preview), digest: 'f'.repeat(64) } }),
    'stop/reauthorization-stale',
  );
  assertError(
    () => h.c.resume({ confirm: true, reauthorization: freshAuth(h, preview, 'r-old', { grantedAt: T0 - 1 }) }),
    'stop/reauthorization-not-fresh',
  );
  const expiring = freshAuth(h, preview, 'r-expired', { expiresAt: h.now() + 100 });
  h.advance(100);
  assertError(
    () => h.c.resume({ confirm: true, reauthorization: expiring }),
    'stop/reauthorization-expired',
  );
  assert.deepEqual(h.c.snapshot(), before, 'failed resume attempts never mutate state');

  // any state change invalidates the old preview token
  h.c.recordEffect({ effectId: 'effect-note', taskId: 'task-1', classification: 'none' });
  assertError(
    () => h.c.resume({ confirm: true, reauthorization: freshAuth(h, preview) }),
    'stop/reauthorization-stale',
  );
  const fresh = h.c.previewResume();
  assert.notEqual(fresh.resumeToken, preview.resumeToken);
  assert.equal(h.c.resume({ confirm: true, reauthorization: freshAuth(h, fresh) }).resumed, true);
  assert.deepEqual(h.c.snapshot().barriers.map((b) => b.status), ['released']);
  assert.equal(h.c.getView().display, 'active');
  // a second resume has no active barrier
  assert.equal(h.c.previewResume().allowed, false);
  assert.equal(h.c.previewResume().blockers[0].code, 'no_active_barrier');
});

test('previewResume is side-effect free and deterministic', () => {
  const h = setup();
  addTask(h);
  h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  const before = h.c.snapshot();
  const first = h.c.previewResume();
  const second = h.c.previewResume();
  assert.deepEqual(first, second);
  assert.deepEqual(h.c.snapshot(), before);
  assert.equal(first.allowed, false);
  assert.equal(first.resumeToken.length, 64);

  // same inputs on a second controller => same token/snapshot (no randomness)
  const h2 = setup();
  addTask(h2);
  h2.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  assert.equal(h2.c.previewResume().resumeToken, first.resumeToken);
  assert.deepEqual(h2.c.snapshot(), before);
  assert.match(first.resumeToken, /^[0-9a-f]{64}$/);
});

// ---------------------------------------------------------------------------------------------
// restart while stopped
// ---------------------------------------------------------------------------------------------

test('restart while stopped restores the barrier, blocks admission and still needs fresh reauth', () => {
  const h = setup();
  addTask(h);
  h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: 'owner-1' });
  h.c.recordAck({ taskId: 'task-1', workerId: 'worker-1', state: 'acknowledged' });
  h.c.reportTaskOutcome({ taskId: 'task-1', outcome: 'cancelled' });
  assert.equal(h.c.getView().stopped, true);
  const stoppedSnapshot = h.c.snapshot();

  const calls = [];
  let now = T0 + 5_000;
  const restored = createStopController({
    clock: () => now,
    state: stoppedSnapshot,
    persist: () => calls.push('persist'),
    deliverSignal: () => calls.push('signal'),
  });

  const view = restored.getView();
  assert.equal(view.display, 'stopped');
  assert.equal(view.stopped, true);
  assert.equal(view.revision, stoppedSnapshot.revision);
  assert.equal(restored.admitClaim({ scope: projectScope() }).admitted, false);
  assert.equal(restored.admitRetry({ scope: projectScope() }).admitted, false);
  assert.deepEqual(restored.deliverPendingSignals(), []);
  assert.deepEqual(calls, [], 'restore itself neither persists nor signals');

  const preview = restored.previewResume();
  assert.equal(preview.allowed, true);
  const authAt = (grantedAt, id = 'reauth-after-restart') => ({
    id, actor: 'owner-1', grantedAt, digest: preview.resumeToken,
  });
  assertError(() => restored.resume({ confirm: true, reauthorization: authAt(T0 - 1) }), 'stop/reauthorization-not-fresh');
  const resumed = restored.resume({ confirm: true, reauthorization: authAt(now) });
  assert.equal(resumed.resumed, true);
  assert.equal(restored.getView().display, 'active');
  assert.equal(restored.admitClaim({ scope: projectScope() }).admitted, true);
  assert.equal(restored.snapshot().tasks[0].status, 'cancelled');
});

// ---------------------------------------------------------------------------------------------
// bounds, determinism, no OS kill
// ---------------------------------------------------------------------------------------------

test('no unrelated process is addressed: signals are worker-addressed only and have no pid', () => {
  assert.equal(STOP_CONTROL_CAPABILITIES.killsProcesses, false);
  assert.equal(STOP_CONTROL_CAPABILITIES.signalsOsProcesses, false);
  assert.equal(STOP_CONTROL_CAPABILITIES.requiresWorkerAck, true);

  const h = setup();
  addTask(h, 'task-a', 'worker-a', projectScope('proj-1'));
  addTask(h, 'task-b', 'worker-b', projectScope('proj-2'));
  const res = h.c.requestStop({ kind: 'cancel', scope: projectBarrier('proj-1'), actor: 'owner-1' });
  assert.equal(h.delivered.length, 1);
  for (const signal of [...h.delivered, ...res.signals]) {
    assert.equal(signal.workerId, 'worker-a');
    assert.equal(signal.taskId, 'task-a');
    assert.equal('pid' in signal, false);
    assert.equal('command' in signal, false);
    assert.equal(JSON.stringify(signal).includes('"pid"'), false);
  }
  assert.equal(h.c.getView().unresolvedWorkerIds.includes('worker-b'), false);
});

test('invalid input is rejected explicitly and an injected clock is mandatory', () => {
  assert.throws(() => createStopController(), (error) => error.code === 'stopControl/clock-required');
  assert.throws(() => createStopController({ clock: () => NaN }).getView(), (error) => error.code === 'stopControl/invalid-clock');

  const h = setup();
  assertError(() => h.c.requestStop({ kind: 'kill', scope: projectBarrier(), actor: 'o' }), 'stop/invalid-kind');
  assertError(() => h.c.requestStop({ kind: 'cancel', scope: { type: 'workspace' }, actor: 'o' }), 'stop/invalid-scope');
  assertError(() => h.c.requestStop({ kind: 'cancel', scope: projectBarrier(), actor: '' }), 'stop/invalid-input');
  assertError(() => h.c.admitClaim({ scope: {} }), 'stop/invalid-scope');
  assertError(() => h.c.registerTask({ taskId: 't', workerId: 'w', scope: { nonsense: 'x' } }), 'stop/invalid-scope');
  assertError(() => h.c.recordAck({ taskId: 'missing', workerId: 'w', state: 'acknowledged' }), 'stop/task-not-found');
});

test('state/constants are stable and view stays inside the declared display set', () => {
  assert.equal(STOP_CONTROL_SCHEMA, 'shall.stopControl.state.v1');
  assert.equal(STOP_CONTROL_VERSION, 1);
  assert.deepEqual([...STOP_KINDS], ['pause', 'drain', 'cancel', 'emergency']);
  assert.deepEqual([...STOP_DISPLAY_STATES], ['active', 'paused', 'draining', 'stopping', 'reconciling', 'stopped']);

  const h = setup();
  assert.equal(h.c.getView().display, 'active');
  addTask(h);
  h.c.requestStop({ kind: 'pause', scope: projectBarrier(), actor: 'o' });
  assert.ok(STOP_DISPLAY_STATES.includes(h.c.getView().display));
  const fresh = createStopController({ clock: () => T0, state: h.c.snapshot() });
  assert.ok(fresh instanceof StopControlController);
  assert.equal(fresh.getView().display, 'paused');
  assert.throws(() => createStopController({ clock: () => T0, state: { schema: 'bogus' } }),
    (error) => error.code === 'stop/invalid-state');
});

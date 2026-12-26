// V7.1 P0-09 — stop / pause / drain / cancel / emergency RUNTIME wiring.
//
// Every integration test uses a temp SQLite FILE through all 70 migrations, a
// temp dataDir, an injected fixed v7 clock and a deterministic gated prompt
// worker (no model/network/provider call). The auth test uses the gated
// loopback IdP. The stop-control ledger claims are real: the unmodified
// DurablePromptScheduler is blocked by DB triggers and cooperative cancel goes
// through scheduler.cancel() only (no OS process is ever killed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  V7_STOP_CONTROL_STATE_KEY, V7_STOP_CONTROL_STATE_SCHEMA,
  V7_STOP_CONTROL_WORKER_ID, V7_STOP_CONTROL_EMERGENCY_IDEMPOTENCY_PREFIX,
} from '../src/stopControlRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-12-22T12:00:00.000Z');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const iso = (ms) => new Date(ms).toISOString();

async function waitFor(fn, { tries = 600, delay = 10, label = 'condition' } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { last = await fn(); if (last) return last; } catch (error) { last = error; }
    await sleep(delay);
  }
  throw new Error(`timed out waiting for ${label}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

function createGatedWorker() {
  const calls = [];
  const pending = new Map();
  const worker = (run, ctx) => {
    calls.push({ id: run.id, attempts: run.attempts });
    return new Promise((resolve) => {
      const entry = { resolve };
      pending.set(run.id, entry);
      const onAbort = () => {
        const reason = String(ctx.signal?.reason ?? '');
        if (reason === 'shutdown' || reason === 'lease-lost') return;
        if (pending.get(run.id) === entry) pending.delete(run.id);
        resolve({ status: 'cancelled', error: reason || 'cancelled' });
      };
      if (ctx.signal?.aborted) onAbort();
      else ctx.signal?.addEventListener('abort', onAbort, { once: true });
    });
  };
  return {
    worker, calls, pending,
    resolve(runId, result = { status: 'completed', output: 'synthetic done' }) {
      const entry = pending.get(runId);
      if (!entry) throw new Error(`no pending synthetic worker for ${runId}`);
      pending.delete(runId);
      entry.resolve(result);
    },
  };
}

function makeRuntime({ dir, dbPath = null, clock, gated, authTestIdp = null, appOptions = {} }) {
  return createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: dbPath ?? join(dir, 'stop-control.db'),
    dataDir: dir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
    ...(authTestIdp ? { authTestIdp } : {}),
    ...appOptions,
    scheduler: {
      concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000, heartbeatMs: 100, monitorMs: 10,
      worker: gated.worker,
      ...(appOptions.scheduler ?? {}),
    },
  });
}

async function closeRuntime(runtime) {
  try { clearInterval(runtime.scheduleTickTimer); } catch { /* none */ }
  try { await runtime.scheduler?.stop?.({ timeoutMs: 150 }); } catch { /* already stopped */ }
  try { runtime.proactiveScheduler?.stop?.(); } catch { /* none */ }
  try { runtime.db?.close(); } catch { /* already closed */ }
}

function apiFor(app, cookie = null) {
  const call = async (method, path, body) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await app.request(`http://localhost${path}`, init);
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body: data };
  };
  return { get: (path) => call('GET', path), post: (path, body) => call('POST', path, body ?? {}) };
}

async function createProject(api, h, name = 'W312 stop-control project') {
  const res = await api.post('/api/v1/projects', { name, workspaceId: h.bootstrap.workspaceId });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

async function createPrompt(api, projectId, promptText) {
  const res = await api.post('/api/v1/prompts', { projectId, promptText, mode: 'ask' });
  assert.equal(res.status, 201, `prompt create failed: ${JSON.stringify(res.body)}`);
  return res.body.id;
}

function readState(db) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_STOP_CONTROL_STATE_KEY);
  return row ? JSON.parse(row.value_json) : null;
}

async function withApp(options = {}, run) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'shall-w312-stop-'));
  const clock = options.clock ?? { now: BASE };
  const gated = options.gated ?? createGatedWorker();
  const runtime = makeRuntime({ dir, dbPath: options.dbPath, clock, gated, authTestIdp: options.authTestIdp, appOptions: options.appOptions });
  const h = { runtime, app: runtime.app, db: runtime.db, bootstrap: runtime.bootstrap, dir, clock, gated };
  try {
    return await run(h);
  } finally {
    await closeRuntime(runtime);
    if (!options.keepDir) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

// ---------------------------------------------------------------------------
// 1. pause = admission hold only: active run continues, new claim is blocked.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 stop runtime: pause blocks new admission and claims while the active run keeps going; fresh digest-bound resume releases', async () => {
  await withApp({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h);
    const p1 = await createPrompt(api, projectId, 'pause: active run');
    const p2 = await createPrompt(api, projectId, 'pause: queued follow-up');
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'p1 claimed' });
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status, 'running');

    const pause = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'operator pause',
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    assert.equal(pause.body.changed, true);
    assert.equal(pause.body.barrier.kind, 'pause');
    assert.equal(pause.body.view.display, 'paused');
    assert.equal(pause.body.view.label, 'Paused');
    assert.equal(pause.body.view.stopped, false);
    assert.equal(pause.body.signals.length, 0, 'pause never signals active work');
    assert.equal(pause.body.view.tasks.active, 1);
    assert.equal(pause.body.view.unresolvedTaskIds.length, 1);

    // Active work is untouched — no cancel flag, worker still awaiting.
    const activeRow = h.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(p1);
    assert.equal(activeRow.status, 'running');
    assert.equal(activeRow.cancel_requested, 0);
    assert.ok(h.gated.pending.has(p1));

    // The pause is durable before anything else: the persisted barrier exists.
    const persisted = readState(h.db);
    assert.equal(persisted.schema, V7_STOP_CONTROL_STATE_SCHEMA);
    assert.ok(persisted.integrity.startsWith('sha256:'));
    assert.equal(persisted.state.barriers[0].status, 'active');

    // New prompt admission is rejected by the runtime wrapper.
    const denied = await api.post('/api/v1/prompts', { projectId, promptText: 'must not be admitted', mode: 'ask' });
    assert.equal(denied.status, 409, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'stop/claim-revoked');
    assert.equal(denied.body.barrierKind, 'pause');

    // A queued prompt cannot be claimed (the DB trigger blocks the scheduler).
    h.runtime.scheduler.tick();
    await sleep(80);
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status, 'queued');
    assert.equal(h.gated.calls.filter((call) => call.id === p2).length, 0);

    // Completing the active run does NOT turn a pause into Stopped.
    h.gated.resolve(p1, { status: 'completed', output: 'local done' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'completed', { label: 'p1 completed' });
    const pausedView = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(pausedView.status, 200);
    assert.equal(pausedView.body.display, 'paused');
    assert.equal(pausedView.body.stopped, false);
    assert.equal(pausedView.body.tasks.active, 0);

    h.runtime.scheduler.tick();
    await sleep(80);
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status, 'queued',
      'pause still blocks claims after the active run ended');
    assert.equal(h.gated.calls.filter((call) => call.id === p2).length, 0);

    // Safe resume: preview -> explicit confirm + fresh digest-bound reauth.
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    assert.match(preview.body.resumeToken, /^[0-9a-f]{64}$/);
    assert.equal(preview.body.reversesCompletedEffects, false);
    assert.equal(preview.body.restartsCancelledWork, false);

    const noConfirm = await api.post('/api/v1/v7/stop-control/resume', {
      reauthorization: { id: 'reauth-1', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(noConfirm.status, 400);
    assert.equal(noConfirm.body.code, 'stop/confirmation-required');

    const stale = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-stale', grantedAt: h.clock.now, digest: '0'.repeat(64) },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'stop/reauthorization-stale');

    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-1', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);
    assert.deepEqual(resumed.body.releasedBarrierIds, [pause.body.barrierId]);
    assert.equal(resumed.body.reauthorization.actor, h.bootstrap.owner.id);
    assert.equal(resumed.body.view.display, 'active');
    assert.equal(resumed.body.view.stopped, false);

    await waitFor(() => h.gated.pending.has(p2), { label: 'p2 claimed after resume' });
    h.gated.resolve(p2, { status: 'completed', output: 'after resume' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status === 'completed', { label: 'p2 completed' });
  });
});

// ---------------------------------------------------------------------------
// 2. emergency = global barrier + existing emergency freeze + task/ack/effect.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 stop runtime: emergency blocks admission and retry, cancels through the real scheduler, tracks acks, links ONE existing emergency stop, and never shows Stopped while an effect is unresolved', async () => {
  await withApp({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h);
    const p1 = await createPrompt(api, projectId, 'emergency: active run');
    const p2 = await createPrompt(api, projectId, 'emergency: queued run');
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'p1 claimed' });

    const emergency = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'emergency', reason: 'W312 synthetic emergency',
    });
    assert.equal(emergency.status, 201, JSON.stringify(emergency.body));
    assert.equal(emergency.body.changed, true);
    assert.equal(emergency.body.barrier.kind, 'emergency');
    assert.deepEqual(emergency.body.barrier.scope, { type: 'global' });
    assert.equal(emergency.body.view.display, 'stopping');
    assert.equal(emergency.body.view.label, 'Stopping');
    assert.equal(emergency.body.view.stopped, false);
    assert.equal(emergency.body.signals.length, 1);
    const signal = emergency.body.signals[0];
    assert.equal(signal.kind, 'cancel_requested');
    assert.equal(signal.taskId, h.runtime.v7StopControl.taskIdForRun({ id: p1, attempts: 1 }));
    assert.equal('pid' in signal, false, 'signals are worker-addressed, never pid-addressed');
    assert.equal(signal.emittedAt != null, true);
    assert.equal(signal.ackState, 'acknowledged', 'the live scheduler accepted the cooperative cancel for an active worker');
    assert.equal(emergency.body.view.acknowledgments.acknowledged, 1);
    assert.deepEqual(emergency.body.view.unresolvedAckTaskIds, []);
    assert.equal(emergency.body.view.capabilities.killsProcesses, false);
    assert.equal(emergency.body.view.capabilities.signalsOsProcesses, false);

    // The real prompt row carries the cooperative cancel flag (no kill).
    const running = h.db.prepare('SELECT status, cancel_requested, cancel_reason FROM prompt_runs WHERE id = ?').get(p1);
    // The live worker may already have observed the abort and finalized the
    // row cancelled by the time the route response is parsed; the cooperative
    // cancel flag is what the barrier persists before that.
    assert.ok(['running', 'cancelled'].includes(running.status), running.status);
    assert.equal(running.cancel_requested, 1);
    assert.match(running.cancel_reason, /^stop-control:/);

    // The linked existing emergency stop flag exists — ONE hold with a
    // deterministic idempotency key binding it to the ledger barrier.
    assert.ok(emergency.body.legacyEmergency?.stopId, JSON.stringify(emergency.body.legacyEmergency));
    const legacyStopId = emergency.body.legacyEmergency.stopId;
    const legacyRow = h.db.prepare('SELECT * FROM emergency_stops WHERE id = ?').get(legacyStopId);
    assert.equal(legacyRow.control, 'stop_all_managed_execution');
    assert.equal(legacyRow.idempotency_key, `${V7_STOP_CONTROL_EMERGENCY_IDEMPOTENCY_PREFIX}${emergency.body.barrierId}`);

    // Repeated clicks are idempotent: no new barrier and no new signal.
    const repeat = await api.post('/api/v1/v7/stop-control/request', { kind: 'emergency', reason: 'repeat click' });
    assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
    assert.equal(repeat.body.changed, false);
    assert.equal(repeat.body.idempotent, true);
    assert.equal(repeat.body.barrierId, emergency.body.barrierId);
    assert.equal(repeat.body.signals.length, 0);
    assert.equal(repeat.body.legacyEmergency.stopId, legacyStopId, 'the linked emergency stop is the same one');
    assert.equal(repeat.body.legacyEmergency.idempotent, true);

    // New prompt admission + retry are rejected while the barrier is active.
    const deniedCreate = await api.post('/api/v1/prompts', { projectId, promptText: 'blocked admission' });
    assert.equal(deniedCreate.status, 409, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'stop/claim-revoked');
    assert.equal(deniedCreate.body.barrierKind, 'emergency');

    // Queued prompts were cancelled by the existing emergency freeze -> the
    // retry path exists and is refused by the stop-control admission gate.
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status === 'cancelled', { label: 'p2 cancelled by legacy emergency freeze' });
    const deniedRetry = await api.post(`/api/v1/prompts/${p2}/retry`, { projectId });
    assert.equal(deniedRetry.status, 409, JSON.stringify(deniedRetry.body));
    assert.equal(deniedRetry.body.code, 'stop/claim-revoked');
    assert.equal(deniedRetry.body.barrierKind, 'emergency');

    // The abort listener in the synthetic worker returns cancelled; the outer
    // wrapper reports the REAL outcome (never a fake completion).
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled', { label: 'p1 cancelled' });
    const afterCancel = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(afterCancel.status, 200);
    assert.equal(afterCancel.body.tasks.active, 0);
    assert.equal(afterCancel.body.display, 'stopped');
    assert.equal(afterCancel.body.stopped, true);
    assert.equal(afterCancel.body.label, 'Stopped');

    // Declare an unresolved remote effect: Stopped must disappear and resume
    // must stay blocked until an explicit reconciliation.
    const taskId = signal.taskId;
    const effect = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'eff-remote-1', taskId, classification: 'pending', label: 'remote write receipt unknown',
    });
    assert.equal(effect.status, 200, JSON.stringify(effect.body));
    assert.equal(effect.body.view.display, 'reconciling');
    assert.equal(effect.body.view.stopped, false);
    assert.equal(effect.body.view.label, 'Reconciling');
    assert.deepEqual(effect.body.view.unresolvedEffectIds, ['eff-remote-1']);

    const blockedPreview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(blockedPreview.status, 200);
    assert.equal(blockedPreview.body.allowed, false);
    assert.ok(blockedPreview.body.blockers.some((blocker) => blocker.code === 'unresolved_effects'));
    assert.deepEqual(blockedPreview.body.blockingEffectIds, ['eff-remote-1']);
    assert.equal(blockedPreview.body.reversesCompletedEffects, false);

    const blockedResume = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-blocked', grantedAt: h.clock.now, digest: blockedPreview.body.resumeToken },
    });
    assert.equal(blockedResume.status, 409);
    assert.equal(blockedResume.body.code, 'stop/resume-blocked');

    const reconciled = await api.post('/api/v1/v7/stop-control/reconcile', {
      effectId: 'eff-remote-1', outcome: 'not_applied',
      evidence: 'synthetic provider receipt lookup: no matching write',
    });
    assert.equal(reconciled.status, 200, JSON.stringify(reconciled.body));
    assert.equal(reconciled.body.effect.reconciliation.actor, h.bootstrap.owner.id);
    assert.equal(reconciled.body.view.display, 'stopped');
    assert.equal(reconciled.body.view.stopped, true);
    assert.equal(reconciled.body.view.label, 'Stopped');

    // Final safe resume with a CURRENT preview digest.
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-emergency-1', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);
    assert.equal(resumed.body.view.display, 'active');
    assert.equal(resumed.body.view.stopped, false);
    assert.ok(resumed.body.legacyEmergency.resumed.includes(legacyStopId), JSON.stringify(resumed.body.legacyEmergency));
    assert.equal(h.db.prepare('SELECT status FROM emergency_stops WHERE id = ?').get(legacyStopId).status, 'resumed');
    assert.equal(h.runtime.emergencyControl.checkDispatch({ projectId }).allowed, true,
      'releasing the ledger barrier also lifted the one linked emergency freeze');

    // Admission works again.
    const admitted = await api.post('/api/v1/prompts', { projectId, promptText: 'admitted after resume' });
    assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
  });
});

// ---------------------------------------------------------------------------
// 3. Persist-before-signal ordering, observed at the real scheduler.cancel.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 stop runtime: the durable barrier is written BEFORE scheduler.cancel delivers any cooperative signal', async () => {
  await withApp({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h);
    const p1 = await createPrompt(api, projectId, 'ordering run');
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'p1 claimed' });

    let cancelCalls = 0;
    let observed = null;
    const originalCancel = h.runtime.scheduler.cancel.bind(h.runtime.scheduler);
    h.runtime.scheduler.cancel = (promptId, reason) => {
      cancelCalls += 1;
      const state = readState(h.db);
      assert.ok(state, 'a durable state row exists before the signal is delivered');
      observed = state;
      return originalCancel(promptId, reason);
    };

    const result = await api.post('/api/v1/v7/stop-control/request', { kind: 'cancel', scope: { type: 'global' }, reason: 'ordering' });
    assert.equal(result.status, 201, JSON.stringify(result.body));
    assert.equal(result.body.changed, true);
    assert.equal(cancelCalls, 1, 'one cooperative scheduler.cancel call');
    assert.ok(observed, 'scheduler.cancel observed the persisted state');
    assert.equal(observed.schema, V7_STOP_CONTROL_STATE_SCHEMA);
    assert.ok(observed.integrity.startsWith('sha256:'));

    const activeBarrier = observed.state.barriers.find((barrier) => barrier.status === 'active');
    assert.equal(activeBarrier.kind, 'cancel');
    const persistedSignal = observed.state.signals.find((s) => s.taskId === result.body.signals[0].taskId);
    assert.ok(persistedSignal, 'the signal row is part of the pre-delivery snapshot');
    assert.equal(persistedSignal.emittedAt, null, 'signal row persisted before it was emitted');
    assert.equal(persistedSignal.emittedAtMs, null);
    assert.equal(persistedSignal.ackState, 'pending');

    // After the response the same row records the emission + real runtime ack.
    const after = readState(h.db);
    const afterSignal = after.state.signals.find((s) => s.id === persistedSignal.id);
    assert.ok(afterSignal.emittedAt);
    assert.equal(afterSignal.deliveryAttempts, 1);
    assert.equal(afterSignal.ackState, 'acknowledged');
    assert.equal(after.state.signals.length, observed.state.signals.length, 'no duplicate signal for the same task/barrier');
  });
});

// ---------------------------------------------------------------------------
// 4. Explicit owner ack + timeout classification stays honest (never Stopped).
// ---------------------------------------------------------------------------
test('V7.1 P0-09 stop runtime: an undelivered-to-live-worker signal stays pending; timeout is unknown and owner ack is explicit', async () => {
  await withApp({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h);
    const p1 = await createPrompt(api, projectId, 'ack tracking run');
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'p1 claimed' });

    // Simulate a claimed row whose in-process scheduler entry is gone: the
    // row-level cancel flag is written, but no live worker receives the abort.
    h.runtime.scheduler.active.delete(p1);

    const cancel = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'cancel', scope: { type: 'global' }, deadlineMs: 1000,
    });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    assert.equal(cancel.body.signals.length, 1);
    assert.deepEqual(cancel.body.acknowledged, [], 'no ack without a live worker observing the signal');
    assert.equal(cancel.body.view.acknowledgments.pending, 1);
    assert.equal(cancel.body.view.display, 'stopping');
    assert.equal(cancel.body.view.stopped, false);
    assert.ok(cancel.body.view.unresolvedAckTaskIds.includes(cancel.body.signals[0].taskId));
    assert.equal(h.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(p1).cancel_requested, 1);

    // The signal deadline passes: sweep classifies it unknown (never Stopped).
    h.clock.now += 2000;
    const sweep = await api.post('/api/v1/v7/stop-control/sweep', {});
    assert.equal(sweep.status, 200, JSON.stringify(sweep.body));
    assert.equal(sweep.body.changed, true);
    assert.deepEqual(sweep.body.timedOutSignalIds, [cancel.body.signals[0].id]);
    assert.equal(sweep.body.view.acknowledgments.unknown, 1);
    assert.equal(sweep.body.view.display, 'stopping');
    assert.equal(sweep.body.view.stopped, false);

    // A late owner ack is accepted and classified.
    const lateAck = await api.post('/api/v1/v7/stop-control/ack', {
      taskId: cancel.body.signals[0].taskId, state: 'unsupported', note: 'owner observed the worker ignore cancel',
    });
    assert.equal(lateAck.status, 200, JSON.stringify(lateAck.body));
    assert.equal(lateAck.body.late, true);
    assert.equal(lateAck.body.state, 'unsupported');
    assert.equal(lateAck.body.view.acknowledgments.unsupported, 1);
    assert.equal(lateAck.body.view.display, 'stopping', 'a non-acknowledged classification keeps the task active');
    assert.equal(lateAck.body.view.stopped, false);

    // Preview is blocked by the still-active task.
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, false);
    assert.ok(preview.body.blockers.some((blocker) => blocker.code === 'unresolved_tasks'));

    // Explicit owner outcome terminalizes the task (the real worker still
    // resolves cancelled -> the wrapper reports the same idempotent outcome).
    const outcome = await api.post('/api/v1/v7/stop-control/outcome', {
      taskId: cancel.body.signals[0].taskId, outcome: 'cancelled',
    });
    assert.equal(outcome.status, 200, JSON.stringify(outcome.body));
    assert.equal(outcome.body.view.tasks.active, 0);
    assert.equal(outcome.body.view.display, 'stopped');
    assert.equal(outcome.body.view.stopped, true);

    h.gated.resolve(p1, { status: 'cancelled', error: 'synthetic cancel after owner outcome' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled', { label: 'p1 finalized cancelled' });
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status, 'cancelled');
  });
});

// ---------------------------------------------------------------------------
// 5. Restart restore, stale preview, fresh reauth, tamper-evident row.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 stop runtime: restart restores the durable ledger; stale preview/resume is denied; fresh digest-bound reauth resumes and releases the linked emergency stop', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w312-restart-'));
  const clock = { now: BASE };
  const gated = createGatedWorker();
  let runtime = makeRuntime({ dir, clock, gated });
  try {
    let api = apiFor(runtime.app);
    const projectId = await (async () => {
      const res = await api.post('/api/v1/projects', { name: 'restart project', workspaceId: runtime.bootstrap.workspaceId });
      assert.equal(res.status, 201, JSON.stringify(res.body));
      return res.body.project.id;
    })();
    const p1 = await createPrompt(api, projectId, 'restart run');
    runtime.scheduler.start();
    await waitFor(() => gated.pending.has(p1), { label: 'p1 claimed before restart' });

    const emergency = await api.post('/api/v1/v7/stop-control/request', { kind: 'emergency', reason: 'restart emergency' });
    assert.equal(emergency.status, 201, JSON.stringify(emergency.body));
    const barrierId = emergency.body.barrierId;
    const taskId = emergency.body.signals[0].taskId;
    const legacyStopId = emergency.body.legacyEmergency.stopId;

    const effect = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'eff-restart', taskId, classification: 'pending', label: 'remote effect survives restart',
    });
    assert.equal(effect.status, 200, JSON.stringify(effect.body));
    await waitFor(() => runtime.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled', { label: 'p1 cancelled before restart' });
    const beforeClose = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(beforeClose.body.display, 'reconciling');

    await closeRuntime(runtime);
    runtime = makeRuntime({ dir, clock, gated });
    api = apiFor(runtime.app);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);

    // Restart restores the barrier, tasks, acks and unresolved effect.
    const restored = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(restored.status, 200, JSON.stringify(restored.body));
    assert.equal(restored.body.display, 'reconciling');
    assert.equal(restored.body.stopped, false);
    assert.equal(restored.body.label, 'Reconciling');
    assert.deepEqual(restored.body.activeBarrierIds, [barrierId]);
    assert.deepEqual(restored.body.unresolvedEffectIds, ['eff-restart']);
    assert.equal(restored.body.tasks.active, 0);
    assert.equal(restored.body.acknowledgments.acknowledged, 1);

    // Admission is still blocked after restart (the gate table was rebuilt).
    const denied = await api.post('/api/v1/prompts', { projectId, promptText: 'must stay blocked after restart' });
    assert.equal(denied.status, 409, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'stop/claim-revoked');

    const blockedPreview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(blockedPreview.body.allowed, false);
    assert.ok(blockedPreview.body.blockers.some((blocker) => blocker.code === 'unresolved_effects'));

    const reconciled = await api.post('/api/v1/v7/stop-control/reconcile', {
      effectId: 'eff-restart', outcome: 'applied', evidence: 'synthetic provider audit row confirms the write',
    });
    assert.equal(reconciled.status, 200, JSON.stringify(reconciled.body));
    assert.equal(reconciled.body.view.display, 'stopped');
    assert.equal(reconciled.body.view.stopped, true);

    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.status, 200);
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));

    // Any state change bumps the revision and invalidates the old digest.
    const extra = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'eff-restart-resolved', taskId, classification: 'none', label: 'no side effect (resolved)',
    });
    assert.equal(extra.status, 200, JSON.stringify(extra.body));
    const stale = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-stale', grantedAt: clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'stop/reauthorization-stale');

    const current = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(current.body.allowed, true, JSON.stringify(current.body.blockers));
    assert.notEqual(current.body.resumeToken, preview.body.resumeToken);

    // Reauthorization granted BEFORE the stop request is rejected as not fresh.
    const requestedAtMs = Date.parse(restored.body.activeBarriers[0].requestedAt);
    const notFresh = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-old', grantedAt: requestedAtMs - 1, digest: current.body.resumeToken },
    });
    assert.equal(notFresh.status, 409);
    assert.equal(notFresh.body.code, 'stop/reauthorization-not-fresh');

    // An expired reauthorization is rejected (advance the injected clock past
    // its expiry while the digest still matches the current preview).
    const expiringGrantedAt = clock.now;
    const expiringAt = clock.now + 1000;
    clock.now += 2000;
    const expired = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: {
        id: 'reauth-expired', grantedAt: expiringGrantedAt, expiresAt: expiringAt, digest: current.body.resumeToken,
      },
    });
    assert.equal(expired.status, 409);
    assert.equal(expired.body.code, 'stop/reauthorization-expired');

    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-restart-1', grantedAt: clock.now, digest: current.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);
    assert.equal(resumed.body.view.display, 'active');
    assert.ok(resumed.body.legacyEmergency.resumed.includes(legacyStopId), JSON.stringify(resumed.body.legacyEmergency));
    assert.equal(runtime.db.prepare('SELECT status FROM emergency_stops WHERE id = ?').get(legacyStopId).status, 'resumed');

    const admitted = await api.post('/api/v1/prompts', { projectId, promptText: 'admitted after restart resume' });
    assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
  } finally {
    await closeRuntime(runtime);
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 6. Tamper-evident state fails closed (503) and admission denies.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 stop runtime: a tampered durable state answers 503 on every route and fails prompt admission closed', async () => {
  await withApp({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h);
    const p1 = await createPrompt(api, projectId, 'tamper gated queued run');
    const pause = await api.post('/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' } });
    assert.equal(pause.status, 201);
    assert.equal((await api.get('/api/v1/v7/stop-control/status')).body.display, 'paused');

    // Flip the persisted barrier to released WITHOUT recomputing the SHA-256.
    const row = h.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_STOP_CONTROL_STATE_KEY);
    const doc = JSON.parse(row.value_json);
    doc.state.barriers[0].status = 'released';
    h.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run(JSON.stringify(doc), V7_STOP_CONTROL_STATE_KEY);

    const status = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(status.status, 503, JSON.stringify(status.body));
    assert.equal(status.body.code, 'stop_control/state_corrupt');
    assert.equal(status.body.corrupt, true);

    const request = await api.post('/api/v1/v7/stop-control/request', { kind: 'cancel', scope: { type: 'global' } });
    assert.equal(request.status, 503);
    assert.equal(request.body.code, 'stop_control/state_corrupt');

    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.status, 503);

    // Admission fails closed with 503 (not a silent admit).
    const admission = await api.post('/api/v1/prompts', { projectId, promptText: 'must fail closed' });
    assert.equal(admission.status, 503, JSON.stringify(admission.body));
    assert.equal(admission.body.code, 'stop_control/state_corrupt');

    // The DB claim gate is still fail-closed (state tamper does not open it).
    h.runtime.scheduler.start();
    await sleep(120);
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status, 'queued');
    assert.equal(h.gated.calls.filter((call) => call.id === p1).length, 0);

    // Malformed JSON is equally corrupt.
    h.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run('{not-json', V7_STOP_CONTROL_STATE_KEY);
    const malformed = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(malformed.status, 503);
    assert.equal(malformed.body.code, 'stop_control/state_corrupt');
  });
});

// ---------------------------------------------------------------------------
// 7. Existing EmergencyControlService freeze still blocks admission/retry.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 stop runtime: admission consults the existing EmergencyControlService freeze (no second hold) and a legacy emergency stop blocks admission + retry', async () => {
  await withApp({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h);
    const p1 = await createPrompt(api, projectId, 'legacy emergency queued one');
    const p2 = await createPrompt(api, projectId, 'legacy emergency queued two');

    const legacy = await api.post('/api/v1/emergency/stops', {
      control: 'stop_all_managed_execution', reason: 'W312 legacy emergency',
    });
    assert.equal(legacy.status, 201, JSON.stringify(legacy.body));
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status, 'cancelled');

    // No stop-control ledger barrier exists ...
    const view = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(view.body.activeBarrierIds.length, 0);
    assert.equal(view.body.stopped, false);

    // ... yet the EXISTING emergency stop flag denies new prompt admission.
    const denied = await api.post('/api/v1/prompts', { projectId, promptText: 'blocked by legacy emergency' });
    assert.equal(denied.status, 409, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'emergency/dispatch-frozen');
    assert.ok(Array.isArray(denied.body.emergencyBlockers) && denied.body.emergencyBlockers.length > 0);

    const deniedRetry = await api.post(`/api/v1/prompts/${p2}/retry`, { projectId });
    assert.equal(deniedRetry.status, 409, JSON.stringify(deniedRetry.body));
    assert.equal(deniedRetry.body.code, 'emergency/dispatch-frozen');

    // Limit: p1 was cancelled by the legacy freeze as well.
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status, 'cancelled');

    const resume = await api.post(`/api/v1/emergency/stops/${legacy.body.stopId}/resume`, { reason: 'legacy resume' });
    assert.equal(resume.status, 200, JSON.stringify(resume.body));
    const admitted = await api.post('/api/v1/prompts', { projectId, promptText: 'admitted after legacy emergency resume' });
    assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
  });
});

// ---------------------------------------------------------------------------
// 8. Owner authentication: 401 signed-out, 403 non-owner, owner succeeds.
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w312test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w312-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43168/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w312-owner', email: 'w312-owner@example.invalid', email_verified: true,
  name: 'W312 Owner', picture: 'https://example.invalid/w312-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w312-second', email: 'w312-second@example.invalid', email_verified: true,
  name: 'W312 Second', picture: 'https://example.invalid/w312-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
}

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim() };
  }
  return null;
}

function requestWithCookie(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w312-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w312-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w312-test-verified-identity' },
  });
}

test('V7.1 P0-09 stop runtime: stop-control routes are instance-owner-only (401 signed-out, 403 signed-in non-owner, owner 200/201)', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w312-auth-'));
      const clock = { now: BASE };
      const gated = createGatedWorker();
      const runtime = makeRuntime({ dir, clock, gated, authTestIdp: provider });
      try {
        assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);

        // Signed-out: 401 from the central auth gate on every stop-control route.
        assert.equal((await runtime.app.request('http://localhost/api/v1/v7/stop-control/status')).status, 401);
        const anonPost = await runtime.app.request('http://localhost/api/v1/v7/stop-control/request', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
        });
        assert.equal(anonPost.status, 401);

        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(runtime.app);
        const ownerApi = apiFor(runtime.app, owner.cookie);
        const ownerStatus = await ownerApi.get('/api/v1/v7/stop-control/status');
        assert.equal(ownerStatus.status, 200, JSON.stringify(ownerStatus.body));

        // A signed-in non-owner is denied on read AND write.
        const ownerRow = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
        runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w312_second', ?, 'W312 Second Org')").run(ownerRow.tenant_id);
        runtime.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w312_second', ?, 'w312-second@example.invalid', 'W312 Second', 'org_owner', 'active')").run(ownerRow.tenant_id);
        runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w312_second', 'u_w312_second', 'org_owner')").run();
        runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w312_second', 'o_w312_second', 'W312 Second Workspace')").run();
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w312_second' });
        const second = await signIn(runtime.app, { params: { test_user: '1' } });
        const secondApi = apiFor(runtime.app, second.cookie);

        const deniedRead = await secondApi.get('/api/v1/v7/stop-control/status');
        assert.equal(deniedRead.status, 403, JSON.stringify(deniedRead.body));
        assert.equal(deniedRead.body.code, 'authz/route-not-wired');
        const deniedWrite = await secondApi.post('/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' } });
        assert.equal(deniedWrite.status, 403);
        assert.equal((await ownerApi.get('/api/v1/v7/stop-control/status')).body.display, 'active', 'the denied non-owner changed nothing');

        // The authenticated owner can request a barrier; the actor is the
        // server-derived owner principal, never a body field.
        const res = await ownerApi.post('/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' }, actor: 'spoofed' });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        assert.equal(res.body.barrier.actor, runtime.bootstrap.owner.id);
        assert.equal(res.body.view.display, 'paused');
        assert.equal((await ownerApi.get('/api/v1/v7/stop-control/status')).body.display, 'paused');
      } finally {
        await closeRuntime(runtime);
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    });
  } finally {
    await provider.close();
  }
});

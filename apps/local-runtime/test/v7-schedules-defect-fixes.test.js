// W362-F1/F2/F4 schedule defect fixes — focused regression tests.
//
// Temp SQLite through all migrations + real createApp/ScheduleService/
// DurablePromptScheduler, deterministic injected clock and prompt worker (no
// model/provider/network call). Stop-control pause barriers use the real
// /api/v1/v7/stop-control request/preview-resume/resume routes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeRuntime({ clock = '2026-01-01T08:00:00Z', worker = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w369-schedules-'));
  const dbPath = join(dir, 'schedules-defect-fixes.db');
  const clockState = { now: T(clock) };
  const workerState = { calls: [] };
  const workerFn = async (run, ctx) => {
    workerState.calls.push({ id: run.id, promptText: run.prompt_text, title: run.title, promptRun: run });
    if (typeof worker === 'function') return worker(run, ctx, workerState.calls.length - 1);
    return { status: 'completed', output: 'W369 synthetic output' };
  };
  const runtime = createApp({
    localAIAdmissionMode: 'off', /* W887: this suite injects a deterministic stub prompt worker and makes no local-model call; local-AI admission is out of scope */
    dbPath, dataDir: dir,
    autoStartScheduler: false, autoRunSchedules: false,
    scheduleNow: () => clockState.now,
    v7Now: () => clockState.now,
    scheduleLateGraceMs: 60_000,
    scheduleTickMs: 60_000,
    proactiveScanIntervalMs: 0,
    v7WatchdogTickMs: 0,
    scheduler: {
      concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000,
      heartbeatMs: 100, monitorMs: 20, worker: workerFn,
    },
  });
  return {
    runtime, clock: clockState, dir, dbPath, workerState,
    actorId: runtime.bootstrap.owner.id,
    workspaceId: runtime.bootstrap.workspaceId,
    db: runtime.db,
  };
}

async function closeRuntime(ctx) {
  const runtime = ctx.runtime;
  try { clearInterval(runtime.scheduleTickTimer); } catch { /* already cleared */ }
  try { clearInterval(runtime.v7WatchdogTimer); } catch { /* already cleared */ }
  try { runtime.scheduleExecutor?.stop?.(); } catch { /* already stopped */ }
  try { await runtime.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* best effort */ }
  try { runtime.proactiveScheduler?.stop?.(); } catch { /* best effort */ }
  try { runtime.db?.close(); } catch { /* already closed */ }
  try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* best effort */ }
}

async function withRuntime(options, run) {
  const ctx = makeRuntime(options);
  try {
    return await run(ctx);
  } finally {
    await closeRuntime(ctx);
  }
}

async function api(ctx, path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await ctx.runtime.app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { parsed = text; }
  return { status: res.status, body: parsed };
}

function addProject(ctx, name = 'W369 schedule project') {
  const id = `p_w369_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function makeSchedule(ctx, projectId, extra = {}) {
  return ctx.runtime.schedules.create({
    actorId: ctx.actorId,
    projectId,
    title: 'W369 daily schedule',
    instructions: 'W369 scheduled instructions.',
    timezone: 'UTC',
    startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    ...extra,
  });
}

async function patchSchedule(ctx, schedule, body) {
  const res = await api(ctx, `/api/v1/schedules/${schedule.id}`, {
    method: 'PATCH', body: { ...body, expectedRevision: schedule.revision },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.schedule;
}

async function pauseEverything(ctx, reason = 'W369 operator hold') {
  const res = await api(ctx, '/api/v1/v7/stop-control/request', {
    method: 'POST', body: { kind: 'pause', scope: { type: 'global' }, reason },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.body.view.display, 'paused');
  return res.body.barrier;
}

async function resumeEverything(ctx, reauthId) {
  const preview = await api(ctx, '/api/v1/v7/stop-control/preview-resume', { method: 'POST', body: {} });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
  const resumed = await api(ctx, '/api/v1/v7/stop-control/resume', {
    method: 'POST',
    body: { confirm: true, reauthorization: { id: reauthId, grantedAt: ctx.clock.now, digest: preview.body.resumeToken } },
  });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.equal(resumed.body.resumed, true);
}

const promptRows = (ctx, projectId) => ctx.db.prepare(
  'SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY created_at ASC, rowid ASC',
).all(projectId);
const runRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY rowid ASC',
).all(scheduleId);
const occurrenceRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY nominal_at ASC, rowid ASC',
).all(scheduleId);
const eventTypes = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT type FROM schedule_events WHERE schedule_id = ? ORDER BY rowid ASC',
).all(scheduleId).map((row) => row.type);

async function waitFor(predicate, label, timeoutMs = 5000) {
  const started = Date.now();
  let lastError = null;
  while (Date.now() - started < timeoutMs) {
    try { if (await predicate()) return; } catch (error) { lastError = error; }
    await sleep(5);
  }
  throw new Error(`timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

// ---------------------------------------------------------------------------
// W362-F1 — repeated barrier-blocked ticks must not burn retries
// ---------------------------------------------------------------------------

test('W369 W362-F1: default retryMax=1 — repeated barrier ticks hold the run queued, then resume executes exactly once', async () => {
  await withRuntime({}, async (ctx) => {
    const projectId = addProject(ctx, 'W369 barrier default retry');
    const schedule = makeSchedule(ctx, projectId);
    assert.equal(schedule.failurePolicy, 'retry');
    assert.equal(schedule.failureMaxRetries, 1);

    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    const originalRun = runRows(ctx, schedule.id)[0];
    assert.equal(originalRun.status, 'queued');
    await pauseEverything(ctx, 'W369 default retry operator hold');

    // Three ticks while the operator pause is active (a production timer would
    // tick every ~30s). Each tick attempts the materializer once and is held.
    for (let i = 0; i < 3; i += 1) {
      const held = ctx.runtime.scheduleExecutor.tick();
      assert.equal(held.errors.length, 0, JSON.stringify(held.errors));
      assert.equal(held.claimed, 0, 'a rolled-back claim is not a claim');
      assert.equal(held.promptCreated, 0);
      assert.equal(held.failures, 0, 'operator hold is not a failed attempt');
      assert.equal(held.barrierDeferred, 1);
      assert.equal(promptRows(ctx, projectId).length, 0);
      assert.equal(ctx.workerState.calls.length, 0);
      const runs = runRows(ctx, schedule.id);
      assert.equal(runs.length, 1, `tick ${i}: no retry attempts created`);
      assert.equal(runs[0].id, originalRun.id);
      assert.equal(runs[0].status, 'queued');
      assert.equal(runs[0].attempt, 1);
      assert.equal(runs[0].error, null);
      assert.equal(occurrenceRows(ctx, schedule.id)[0].status, 'queued');
      const fresh = ctx.runtime.schedules.get({ scheduleId: schedule.id, actorId: ctx.actorId });
      assert.equal(fresh.state, 'active');
      assert.equal(fresh.revision, schedule.revision, 'operator hold never mutates the schedule');
    }
    const heldEvents = eventTypes(ctx, schedule.id);
    assert.equal(heldEvents.includes('run_started'), false, 'the rolled-back claim leaves no run_started event');
    assert.equal(heldEvents.includes('run_failed'), false);
    assert.equal(heldEvents.includes('retry_queued'), false);
    assert.equal(heldEvents.includes('retries_exhausted'), false);

    await resumeEverything(ctx, 'w369-reauth-default-retry');
    ctx.runtime.scheduler.start();
    const resumed = ctx.runtime.scheduleExecutor.tick();
    assert.equal(resumed.errors.length, 0, JSON.stringify(resumed.errors));
    assert.equal(resumed.claimed, 1);
    assert.equal(resumed.promptCreated, 1);
    assert.equal(resumed.barrierDeferred, 0);
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'held occurrence completed after resume');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.attempt, 1);

    // Later ticks never duplicate the resumed execution.
    for (let i = 0; i < 2; i += 1) {
      ctx.runtime.schedules.tick();
      const again = ctx.runtime.scheduleExecutor.tick();
      assert.equal(again.claimed, 0);
      assert.equal(again.promptCreated, 0);
    }
    await sleep(30);
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(runRows(ctx, schedule.id).length, 1);
  });
});

test('W369 W362-F1: failurePolicy=pause — an operator barrier does not pause the schedule or bump its revision', async () => {
  await withRuntime({}, async (ctx) => {
    const projectId = addProject(ctx, 'W369 barrier failure pause');
    const schedule = makeSchedule(ctx, projectId, { failurePolicy: 'pause', failureMaxRetries: 1 });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    await pauseEverything(ctx, 'W369 failure-pause operator hold');

    for (let i = 0; i < 2; i += 1) {
      const held = ctx.runtime.scheduleExecutor.tick();
      assert.equal(held.errors.length, 0, JSON.stringify(held.errors));
      assert.equal(held.claimed, 0);
      assert.equal(held.failures, 0);
      assert.equal(held.barrierDeferred, 1);
      const fresh = ctx.runtime.schedules.get({ scheduleId: schedule.id, actorId: ctx.actorId });
      assert.equal(fresh.state, 'active', 'failurePolicy=pause must not be applied to an operator hold');
      assert.equal(fresh.pauseReason, null);
      assert.equal(fresh.revision, schedule.revision, 'no failure-policy pause or revision bump');
      const runs = runRows(ctx, schedule.id);
      assert.equal(runs.length, 1);
      assert.equal(runs[0].status, 'queued');
      assert.equal(runs[0].attempt, 1);
      assert.equal(occurrenceRows(ctx, schedule.id)[0].status, 'queued');
      assert.equal(promptRows(ctx, projectId).length, 0);
      assert.equal(ctx.workerState.calls.length, 0);
    }
    const heldEvents = eventTypes(ctx, schedule.id);
    assert.equal(heldEvents.includes('paused'), false);
    assert.equal(heldEvents.includes('run_failed'), false);

    await resumeEverything(ctx, 'w369-reauth-failure-pause');
    ctx.runtime.scheduler.start();
    const resumed = ctx.runtime.scheduleExecutor.tick();
    assert.equal(resumed.errors.length, 0, JSON.stringify(resumed.errors));
    assert.equal(resumed.claimed, 1);
    assert.equal(resumed.promptCreated, 1);
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'failure-pause schedule ran after resume');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.runtime.schedules.get({ scheduleId: schedule.id, actorId: ctx.actorId }).state, 'active');
  });
});

// ---------------------------------------------------------------------------
// W362-F2 — a rule edit must not execute an already-queued old-grid occurrence
// ---------------------------------------------------------------------------

test('W369 W362-F2: edit 09:00→10:00 before claim — stale queued run is cancelled and the 10:00 occurrence runs instead', async () => {
  await withRuntime({}, async (ctx) => {
    const projectId = addProject(ctx, 'W369 rule edit before claim');
    const schedule = makeSchedule(ctx, projectId);
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    const oldOccurrence = occurrenceRows(ctx, schedule.id).find((row) => row.nominal_at === '2026-01-01T09:00:00.000Z');
    assert.equal(oldOccurrence.status, 'queued');
    const oldRun = runRows(ctx, schedule.id)[0];

    const edited = await patchSchedule(ctx, schedule, { recurrence: { freq: 'daily', hour: 10, minute: 0 } });
    assert.equal(edited.revision, 2);
    assert.equal(edited.recurrence.hour, 10);

    const reconcile = ctx.runtime.scheduleExecutor.tick();
    assert.equal(reconcile.errors.length, 0, JSON.stringify(reconcile.errors));
    assert.equal(reconcile.claimed, 0, 'the stale old-grid run must not be claimed');
    assert.equal(reconcile.promptCreated, 0);
    assert.equal(reconcile.ruleStaleCancelled, 1);
    const oldAfter = runRows(ctx, schedule.id)[0];
    assert.equal(oldAfter.id, oldRun.id);
    assert.equal(oldAfter.status, 'cancelled');
    assert.match(oldAfter.error, /rule changed/i, 'W362-F4: the supersession reason is persisted too');
    assert.equal(occurrenceRows(ctx, schedule.id).find((row) => row.id === oldOccurrence.id).status, 'cancelled');
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);

    ctx.clock.now = T('2026-01-01T10:00:00Z');
    const atTen = ctx.runtime.schedules.tick();
    assert.equal(atTen.runsQueued, 1);
    assert.equal(atTen.skippedOverlap, 0, 'new 10:00 occurrence is not skipped by the cancelled stale run');
    const newOccurrence = occurrenceRows(ctx, schedule.id).find((row) => row.nominal_at === '2026-01-01T10:00:00.000Z');
    assert.equal(newOccurrence.status, 'queued');

    const claimed = ctx.runtime.scheduleExecutor.tick();
    assert.equal(claimed.claimed, 1);
    assert.equal(claimed.promptCreated, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.occurrenceId, newOccurrence.id);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[1]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'new 10:00 occurrence completed');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(occurrenceRows(ctx, schedule.id).find((row) => row.id === oldOccurrence.id).status, 'cancelled');
    assert.equal(occurrenceRows(ctx, schedule.id).find((row) => row.id === newOccurrence.id).status, 'succeeded');
  });
});

test('W369 W362-F2: edit racing the 10:00 schedule tick — stale blocker cancelled and the skipped new occurrence is reinstated', async () => {
  await withRuntime({}, async (ctx) => {
    const projectId = addProject(ctx, 'W369 rule edit race');
    const schedule = makeSchedule(ctx, projectId);
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    await patchSchedule(ctx, schedule, { recurrence: { freq: 'daily', hour: 10, minute: 0 } });

    // No executor tick happens before the 10:00 schedule tick: the stale queue
    // entry still overlaps the new-grid occurrence and skips it under skip.
    ctx.clock.now = T('2026-01-01T10:00:00Z');
    const atTen = ctx.runtime.schedules.tick();
    assert.equal(atTen.skippedOverlap, 1, 'race is real: the schedules tick saw the stale queued occurrence');
    assert.equal(atTen.runsQueued, 0);
    const newOccurrence = occurrenceRows(ctx, schedule.id).find((row) => row.nominal_at === '2026-01-01T10:00:00.000Z');
    assert.equal(newOccurrence.status, 'skipped_overlap');

    // The executor then cancels the stale old-grid run AND reinstates the new
    // occurrence that was skipped only because of that stale blocker, queueing
    // and claiming it in the same tick through the normal service tick.
    const recovered = ctx.runtime.scheduleExecutor.tick();
    assert.equal(recovered.errors.length, 0, JSON.stringify(recovered.errors));
    assert.equal(recovered.ruleStaleCancelled, 1);
    assert.equal(recovered.overlapRequeued, 1);
    assert.equal(recovered.claimed, 1);
    assert.equal(recovered.promptCreated, 1);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'cancelled');
    assert.equal(runRows(ctx, schedule.id)[1].status, 'running');
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.occurrenceId, newOccurrence.id);
    const requeueEvent = ctx.db.prepare(
      "SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = 'rule_changed_requeued'",
    ).get(schedule.id);
    assert.ok(requeueEvent, 'rule-edit recovery is visible in the append-only schedule history');
    assert.equal(JSON.parse(requeueEvent.detail_json).occurrenceId, newOccurrence.id);

    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[1]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'reinstated 10:00 occurrence completed');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(occurrenceRows(ctx, schedule.id).find((row) => row.id === newOccurrence.id).status, 'succeeded');
  });
});

test('W369 W362-F2: skip / queue / replace — a pre-claim rule edit cancels the stale run and runs only the new-grid slot', async () => {
  for (const overlapPolicy of ['skip', 'queue', 'replace']) {
    await withRuntime({}, async (ctx) => {
      const projectId = addProject(ctx, `W369 rule edit ${overlapPolicy}`);
      const schedule = makeSchedule(ctx, projectId, { overlapPolicy });
      ctx.clock.now = T(DUE);
      assert.equal(ctx.runtime.schedules.tick().runsQueued, 1, `${overlapPolicy}: old occurrence queued`);
      const oldOccurrence = occurrenceRows(ctx, schedule.id).find((row) => row.nominal_at === '2026-01-01T09:00:00.000Z');
      await patchSchedule(ctx, schedule, { recurrence: { freq: 'daily', hour: 10, minute: 0 } });

      const reconcile = ctx.runtime.scheduleExecutor.tick();
      assert.equal(reconcile.errors.length, 0, `${overlapPolicy}: ${JSON.stringify(reconcile.errors)}`);
      assert.equal(reconcile.claimed, 0);
      assert.equal(reconcile.ruleStaleCancelled, 1, `${overlapPolicy}: stale queued run cancelled`);
      assert.equal(runRows(ctx, schedule.id)[0].status, 'cancelled');

      ctx.clock.now = T('2026-01-01T10:00:00Z');
      const atTen = ctx.runtime.schedules.tick();
      assert.equal(atTen.runsQueued, 1, `${overlapPolicy}: new occurrence queued`);
      assert.equal(atTen.skippedOverlap, 0, `${overlapPolicy}: new occurrence not skipped`);
      const newOccurrence = occurrenceRows(ctx, schedule.id).find((row) => row.nominal_at === '2026-01-01T10:00:00.000Z');
      assert.equal(newOccurrence.status, 'queued');

      const claimed = ctx.runtime.scheduleExecutor.tick();
      assert.equal(claimed.claimed, 1, `${overlapPolicy}: exactly the new occurrence is claimed`);
      assert.equal(claimed.promptCreated, 1);
      assert.equal(promptRows(ctx, projectId).length, 1);
      assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.occurrenceId, newOccurrence.id);
      ctx.runtime.scheduler.start();
      await waitFor(() => runRows(ctx, schedule.id)[1]?.status === 'succeeded'
        && promptRows(ctx, projectId)[0]?.status === 'completed', `${overlapPolicy}: new occurrence completed`);
      assert.equal(ctx.workerState.calls.length, 1, `${overlapPolicy}: stale occurrence never reached the worker`);
      assert.equal(occurrenceRows(ctx, schedule.id).find((row) => row.id === oldOccurrence.id).status, 'cancelled');
      assert.equal(occurrenceRows(ctx, schedule.id).find((row) => row.id === newOccurrence.id).status, 'succeeded');
    });
  }
});

test('W369 W362-F2: a materialized/running old-grid run is committed work — the edit does not cancel it', async () => {
  await withRuntime({}, async (ctx) => {
    const projectId = addProject(ctx, 'W369 rule edit running run');
    const schedule = makeSchedule(ctx, projectId);
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    // Materialize the prompt and leave it queued (scheduler not started): the
    // old run is now running/committed work.
    assert.equal(ctx.runtime.scheduleExecutor.tick().promptCreated, 1);
    const originalPrompt = promptRows(ctx, projectId)[0];
    assert.equal(runRows(ctx, schedule.id)[0].status, 'running');
    assert.equal(originalPrompt.status, 'queued');

    const edited = await patchSchedule(ctx, schedule, { recurrence: { freq: 'daily', hour: 10, minute: 0 } });
    assert.equal(edited.revision, 2);

    const reconcile = ctx.runtime.scheduleExecutor.tick();
    assert.equal(reconcile.errors.length, 0, JSON.stringify(reconcile.errors));
    assert.equal(reconcile.ruleStaleCancelled, 0, 'running work is never revalidated/cancelled');
    assert.equal(reconcile.promptsCancelled, 0);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'running');
    assert.equal(promptRows(ctx, projectId)[0].id, originalPrompt.id);
    assert.equal(promptRows(ctx, projectId)[0].status, 'queued');

    // Under the default overlapPolicy=skip the committed running occurrence
    // still blocks the same-tick new-grid occurrence (documented behaviour).
    ctx.clock.now = T('2026-01-01T10:00:00Z');
    const atTen = ctx.runtime.schedules.tick();
    assert.equal(atTen.skippedOverlap, 1, 'committed running work keeps its overlap-policy precedence');
    const newOccurrence = occurrenceRows(ctx, schedule.id).find((row) => row.nominal_at === '2026-01-01T10:00:00.000Z');
    assert.equal(newOccurrence.status, 'skipped_overlap');

    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[0]?.status === 'succeeded'
      && promptRows(ctx, projectId)[0]?.status === 'completed', 'committed pre-edit prompt finished');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);

    // The next day follows the edited 10:00 rule and runs once.
    ctx.clock.now = T('2026-01-02T10:00:00Z');
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => promptRows(ctx, projectId)[1]?.status === 'completed'
      && runRows(ctx, schedule.id)[1]?.status === 'succeeded', 'next-day edited-rule occurrence completed');
    assert.equal(ctx.workerState.calls.length, 2);
  });
});

// ---------------------------------------------------------------------------
// W362-F4 — cancellation reason on an expiry-cancelled run
// ---------------------------------------------------------------------------

test('W369 W362-F4: expiry-cancelled queued run persists "schedule expired" in history', async () => {
  await withRuntime({}, async (ctx) => {
    const projectId = addProject(ctx, 'W369 expiry reason');
    const schedule = makeSchedule(ctx, projectId, {
      startsAt: DUE,
      expiresAt: '2026-01-01T09:30:00Z',
    });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');

    ctx.clock.now = T('2026-01-01T10:00:00Z');
    const expired = ctx.runtime.scheduleExecutor.tick();
    assert.equal(expired.errors.length, 0, JSON.stringify(expired.errors));
    assert.equal(expired.claimed, 0);
    assert.ok(expired.expiredCancelled >= 1);
    const run = runRows(ctx, schedule.id)[0];
    assert.equal(run.status, 'cancelled');
    assert.equal(run.error, 'schedule expired');
    assert.equal(occurrenceRows(ctx, schedule.id)[0].status, 'cancelled');
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);

    const history = ctx.runtime.schedules.history({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(history.runs[0].status, 'cancelled');
    assert.equal(history.runs[0].error, 'schedule expired', 'history exposes the persisted cancellation reason');
    assert.ok(history.events.some((event) => event.type === 'run_cancelled'));
  });
});

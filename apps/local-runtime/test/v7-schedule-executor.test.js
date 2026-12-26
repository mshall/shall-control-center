// V7 schedule executor — durable schedule_runs -> real prompt_runs execution.
//
// Temp SQLite through all 70 migrations + real createApp/ScheduleService/
// DurablePromptScheduler. The worker is a deterministic injected prompt worker
// (no model/provider/network call). Auth cases use the loopback test IdP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  ScheduleExecutor, scheduleRunCommandId,
} from '../src/scheduleExecutor.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const NEXT_DUE = '2026-01-02T09:00:00Z';

function makeRuntime({
  clock = '2026-01-01T08:00:00Z', dir = null, dbPath = null,
  autoRunSchedules = false, autoStartScheduler = false, worker = null,
  scheduleLateGraceMs = 60_000, extraOptions = {}, schedulerOptions = {},
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-w232-schedule-exec-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'schedule-executor.db');
  const clockState = { now: T(clock) };
  const workerState = { calls: [] };
  const workerFn = async (run, ctx) => {
    workerState.calls.push({ id: run.id, promptText: run.prompt_text, title: run.title, promptRun: run });
    if (typeof worker === 'function') return worker(run, ctx, workerState.calls.length - 1);
    return { status: 'completed', output: 'scheduled fixture output' };
  };
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: effectiveDbPath,
    dataDir: effectiveDir,
    autoStartScheduler,
    autoRunSchedules,
    scheduleNow: () => clockState.now,
    scheduleLateGraceMs,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 1, pollMs: 10, leaseMs: 2000,
      heartbeatMs: 100, monitorMs: 20, worker: workerFn, ...schedulerOptions,
    },
    ...extraOptions,
  });
  return {
    runtime, clock: clockState, dir: effectiveDir, dbPath: effectiveDbPath, workerState,
    actorId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId,
    orgId: runtime.bootstrap.orgId, tenantId: runtime.bootstrap.tenantId, db: runtime.db,
  };
}

async function closeRuntime(ctx, { keepDir = false } = {}) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx.runtime?.scheduleExecutor?.stop?.(); } catch { /* ignore */ }
  try { await ctx.runtime?.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  try { ctx.runtime?.proactiveScheduler?.stop?.(); } catch { /* ignore */ }
  if (!keepDir) rmSync(ctx.dir, { recursive: true, force: true });
}

function addProject(ctx, name = 'W232 schedule project') {
  const id = `p_w232_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function makeSchedule(ctx, projectId, extra = {}) {
  return ctx.runtime.schedules.create({
    actorId: ctx.actorId,
    ...(projectId ? { projectId } : { workspaceId: ctx.workspaceId }),
    title: 'Daily scheduled digest',
    instructions: 'Summarize the open work for today.',
    timezone: 'UTC',
    startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    ...extra,
  });
}

const promptRows = (ctx, projectId) => ctx.db.prepare('SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY created_at ASC, rowid ASC').all(projectId);
const runRows = (ctx, scheduleId) => ctx.db.prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY attempt ASC, rowid ASC').all(scheduleId);
const occurrenceRows = (ctx, scheduleId) => ctx.db.prepare('SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY nominal_at ASC, rowid ASC').all(scheduleId);

async function waitFor(predicate, label, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function waitForTerminal(ctx, promptId, scheduleRunId, scheduleId, timeoutMs = 3000) {
  await waitFor(() => {
    const prompt = ctx.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId);
    const run = ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(scheduleRunId);
    const occurrence = ctx.db.prepare('SELECT status FROM schedule_occurrences WHERE schedule_id = ? ORDER BY nominal_at ASC, rowid ASC').get(scheduleId);
    return prompt && ['completed', 'failed', 'blocked', 'cancelled'].includes(prompt.status)
      && run && ['succeeded', 'failed', 'cancelled'].includes(run.status);
  }, `prompt ${promptId} / schedule run ${scheduleRunId} terminal`, timeoutMs);
}

// ---------------------------------------------------------------------------
// 1. One queued run -> exactly one real prompt, worker executes once, idempotent
// ---------------------------------------------------------------------------

test('V7 schedule executor: a due safe run creates one real prompt and runs the worker once (idempotent)', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      title: 'Daily owner digest',
      instructions: '  Summarize the open work for today.  ',
    });
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);

    ctx.clock.now = T(DUE);
    const tick = ctx.runtime.schedules.tick();
    assert.equal(tick.runsQueued, 1);
    const run = runRows(ctx, schedule.id)[0];
    assert.equal(run.status, 'queued');
    assert.equal(run.requires_approval, 0);
    assert.equal(promptRows(ctx, projectId).length, 0, 'occurrence tick alone never creates a prompt');

    ctx.runtime.scheduler.start();
    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.errors.length, 0, JSON.stringify(summary.errors));
    assert.equal(summary.claimed, 1);
    assert.equal(summary.promptCreated, 1);

    let prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1, 'one schedule run creates exactly one prompt');
    const prompt = prompts[0];
    assert.equal(prompt.prompt_text, 'Summarize the open work for today.');
    assert.equal(prompt.title, 'Daily owner digest');
    assert.equal(prompt.status, 'queued');
    assert.equal(prompt.mode, 'ask');
    assert.equal(prompt.permission_mode, 'auto');
    assert.equal(prompt.backlog_id, 'bl_general');
    const meta = JSON.parse(prompt.metadata_json);
    assert.equal(meta.commandId, scheduleRunCommandId(run));
    assert.equal(meta.schedule.runId, run.id);
    assert.equal(meta.schedule.scheduleId, schedule.id);
    assert.equal(meta.schedule.occurrenceId, run.occurrence_id);
    assert.equal(meta.schedule.attempt, 1);
    assert.equal(meta.schedule.catchUp, false);
    const contextRow = ctx.db.prepare('SELECT * FROM execution_contexts WHERE prompt_run_id = ?').get(prompt.id);
    assert.ok(contextRow, 'execution context is persisted');
    assert.equal(JSON.parse(prompt.context_json).initiatingUserId, ctx.actorId);
    assert.equal(contextRow.workspace_id, ctx.workspaceId);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE project_id = ?').get(projectId).c, 1);
    assert.ok(JSON.parse(prompt.steps_json).some((step) => step.label === 'Scheduled run'));

    // A second executor racing on the same store sees the run already claimed
    // and never creates a second prompt.
    const raced = new ScheduleExecutor({
      db: ctx.db, schedules: ctx.runtime.schedules, scheduler: ctx.runtime.scheduler,
      materializePrompt: ctx.runtime.scheduleExecutor.materializePrompt,
      clock: () => ctx.clock.now,
    });
    const racedSummary = raced.tick();
    assert.equal(racedSummary.claimed, 0, 'already-claimed run is skipped safely');
    assert.equal(racedSummary.promptCreated, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);

    await waitForTerminal(ctx, prompt.id, run.id, schedule.id);
    assert.equal(ctx.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id).status, 'completed');
    assert.equal(ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id).status, 'succeeded');
    assert.equal(ctx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(run.occurrence_id).status, 'succeeded');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(ctx.workerState.calls[0].promptRun.id, prompt.id);
    assert.equal(ctx.workerState.calls[0].promptText, prompt.prompt_text);

    // Re-tick the schedule and executor several times: no duplicate occurrence,
    // run, prompt or worker execution.
    for (let i = 0; i < 3; i += 1) {
      ctx.runtime.schedules.tick();
      const again = ctx.runtime.scheduleExecutor.tick();
      assert.equal(again.claimed, 0);
      assert.equal(again.promptCreated, 0);
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE project_id = ?').get(projectId).c, 1);
    const events = ctx.db.prepare('SELECT type FROM schedule_events WHERE schedule_id = ? ORDER BY rowid ASC').all(schedule.id).map((row) => row.type);
    assert.ok(events.includes('run_started'));
    assert.ok(events.includes('run_succeeded'));
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. Paused / resumed schedules
// ---------------------------------------------------------------------------

test('V7 schedule executor: a paused schedule is skipped and its queued run resumes only after resume', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    ctx.clock.now = T(DUE);
    ctx.runtime.schedules.tick();
    const run = runRows(ctx, schedule.id)[0];

    ctx.runtime.schedules.pause({ scheduleId: schedule.id, actorId: ctx.actorId, reason: 'owner paused' });
    const paused = ctx.runtime.scheduleExecutor.tick();
    assert.equal(paused.claimed, 0);
    assert.equal(paused.promptCreated, 0);
    assert.ok(paused.skippedPaused >= 1);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued', 'paused queued run stays queued');
    assert.equal(runRows(ctx, schedule.id)[0].id, run.id);

    // beginRun itself also refuses a paused schedule (defense in depth).
    assert.throws(() => ctx.runtime.schedules.beginRun({ runId: run.id, now: ctx.clock.now }),
      (error) => error.code === 'schedules/schedule-not-active');

    ctx.runtime.scheduler.start();
    ctx.runtime.schedules.resume({ scheduleId: schedule.id, actorId: ctx.actorId });
    const resumed = ctx.runtime.scheduleExecutor.tick();
    assert.equal(resumed.claimed, 1);
    assert.equal(resumed.promptCreated, 1);
    const prompt = promptRows(ctx, projectId)[0];
    await waitForTerminal(ctx, prompt.id, run.id, schedule.id);
    assert.equal(ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id).status, 'succeeded');
    assert.equal(ctx.workerState.calls.length, 1);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 3. Soft-deleted and expired schedules never dispatch
// ---------------------------------------------------------------------------

test('V7 schedule executor: soft-deleted and expired schedules never materialize a prompt', async () => {
  // Deleted: ScheduleService.delete cancels the queued run; executor does nothing.
  const deletedCtx = makeRuntime();
  try {
    const projectId = addProject(deletedCtx);
    const schedule = makeSchedule(deletedCtx, projectId);
    deletedCtx.clock.now = T(DUE);
    deletedCtx.runtime.schedules.tick();
    const run = runRows(deletedCtx, schedule.id)[0];
    assert.equal(run.status, 'queued');
    deletedCtx.runtime.schedules.delete({ scheduleId: schedule.id, actorId: deletedCtx.actorId, reason: 'owner deleted' });
    assert.equal(runRows(deletedCtx, schedule.id)[0].status, 'cancelled');
    const summary = deletedCtx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0);
    assert.equal(summary.promptCreated, 0);
    assert.equal(promptRows(deletedCtx, projectId).length, 0);
    assert.equal(deletedCtx.workerState.calls.length, 0);
  } finally {
    await closeRuntime(deletedCtx);
  }

  // Expired after the run was queued but before the executor consumed it:
  // the executor cancels the queued run (no prompt, no dispatch).
  const expiredCtx = makeRuntime();
  try {
    const projectId = addProject(expiredCtx);
    const schedule = makeSchedule(expiredCtx, projectId, { expiresAt: '2026-01-01T09:00:30Z' });
    expiredCtx.clock.now = T(DUE);
    expiredCtx.runtime.schedules.tick();
    const run = runRows(expiredCtx, schedule.id)[0];
    assert.equal(run.status, 'queued');
    expiredCtx.clock.now = T('2026-01-01T09:01:00Z');
    assert.equal(expiredCtx.runtime.schedules.get({ scheduleId: schedule.id, actorId: expiredCtx.actorId }).status, 'expired');
    const summary = expiredCtx.runtime.scheduleExecutor.tick();
    assert.equal(summary.expiredCancelled, 1);
    assert.equal(summary.claimed, 0);
    assert.equal(summary.promptCreated, 0);
    const after = runRows(expiredCtx, schedule.id)[0];
    assert.equal(after.status, 'cancelled');
    assert.equal(promptRows(expiredCtx, projectId).length, 0);
    // A queued run that expiry-cancelled stays cancelled on re-tick.
    assert.equal(expiredCtx.runtime.scheduleExecutor.tick().claimed, 0);
  } finally {
    await closeRuntime(expiredCtx);
  }
});

// ---------------------------------------------------------------------------
// 4. external_write stays queued pending approval — never auto-dispatch
// ---------------------------------------------------------------------------

test('V7 schedule executor: external_write runs stay queued pending approval and never dispatch', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      title: 'Send external email', instructions: 'Send an external email to the customer.',
      actionSafety: 'external_write',
    });
    ctx.clock.now = T(DUE);
    const tick = ctx.runtime.schedules.tick();
    assert.equal(tick.runsQueued, 1);
    const run = runRows(ctx, schedule.id)[0];
    assert.equal(run.requires_approval, 1);
    assert.equal(run.status, 'queued');

    ctx.runtime.scheduler.start();
    for (let i = 0; i < 3; i += 1) {
      const summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 0);
      assert.equal(summary.promptCreated, 0);
      assert.equal(summary.skippedApproval, 1);
    }
    const after = runRows(ctx, schedule.id)[0];
    assert.equal(after.id, run.id);
    assert.equal(after.status, 'queued', 'external_write run stays queued pending approval');
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
    const events = ctx.db.prepare('SELECT type FROM schedule_events WHERE schedule_id = ?').all(schedule.id).map((row) => row.type);
    assert.ok(!events.includes('run_started'));
    assert.ok(!events.includes('run_succeeded'));

    // A safe run on the same executor still works — the gate is per action.
    const safe = makeSchedule(ctx, projectId, { title: 'Safe local digest', instructions: 'Local safe summary.' });
    // A new one-off schedule starts in the future; move the clock to its slot.
    ctx.clock.now = T(DUE);
    ctx.runtime.schedules.tick();
    const safeRun = runRows(ctx, safe.id)[0];
    assert.ok(safeRun, 'safe occurrence queued');
    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.skippedApproval, 1, 'external_write still pending');
    assert.ok(summary.claimed >= 1, 'safe run was claimed');
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(safeRun.id).status === 'succeeded', 'safe run completed');
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued', 'external_write remains queued');
    assert.equal(promptRows(ctx, projectId).filter((row) => row.prompt_text.includes('external email')).length, 0);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 5. Bounded retry: worker error -> finishRun failed -> one retry then exhausted
// ---------------------------------------------------------------------------

test('V7 schedule executor: a thrown worker error is caught and retried once (failureMaxRetries=1)', async () => {
  const ctx = makeRuntime({ worker: async () => { throw new Error('worker exploded'); } });
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      title: 'Retry bounded schedule', instructions: 'Run the retry test.',
      failurePolicy: 'retry', failureMaxRetries: 1,
    });
    ctx.clock.now = T(DUE);
    ctx.runtime.schedules.tick();
    ctx.runtime.scheduler.start();
    const first = ctx.runtime.scheduleExecutor.tick();
    assert.equal(first.claimed, 1);
    assert.equal(first.promptCreated, 1);

    await waitFor(() => runRows(ctx, schedule.id).length === 2, 'retry attempt queued');
    let runs = runRows(ctx, schedule.id);
    assert.deepEqual(runs.map((row) => row.status), ['failed', 'queued']);
    assert.match(runs[0].error, /worker exploded/);
    let prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].status, 'failed');
    assert.match(prompts[0].error, /worker exploded/);
    assert.equal(prompts[0].metadata_json.includes('attempt'), true);

    // S-03: the retry is gated by the persisted nextRetryAt. A tick before that
    // instant claims nothing; the tick at/after it consumes attempt 2.
    const gate = JSON.parse(ctx.db.prepare("SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = 'retry_scheduled' ORDER BY rowid DESC LIMIT 1").get(schedule.id).detail_json);
    assert.ok(Date.parse(gate.nextRetryAt) > ctx.clock.now, 'retry backoff is in the future');
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0, 'no immediate retry claim before nextRetryAt');
    ctx.clock.now = Date.parse(gate.nextRetryAt);
    const second = ctx.runtime.scheduleExecutor.tick();
    assert.equal(second.claimed, 1);
    assert.equal(second.promptCreated, 1);
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(runs[0].occurrence_id).status === 'failed', 'occurrence failed after retry');
    runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 2, 'no third attempt after failureMaxRetries=1');
    assert.deepEqual(runs.map((row) => row.status), ['failed', 'failed']);
    assert.equal(ctx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(runs[0].occurrence_id).status, 'failed');
    prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 2);
    assert.ok(prompts.every((row) => row.status === 'failed'));
    assert.equal(JSON.parse(prompts[1].metadata_json).schedule.attempt, 2);
    assert.equal(ctx.workerState.calls.length, 2);
    const events = ctx.db.prepare('SELECT type FROM schedule_events WHERE schedule_id = ?').all(schedule.id).map((row) => row.type);
    assert.equal(events.filter((type) => type === 'retry_queued').length, 1);
    assert.equal(events.filter((type) => type === 'retries_exhausted').length, 1);

    await new Promise((resolve) => setTimeout(resolve, 30));
    const settled = ctx.runtime.scheduleExecutor.tick();
    assert.equal(settled.claimed, 0);
    assert.equal(settled.promptCreated, 0);
    assert.equal(promptRows(ctx, projectId).length, 2);
    assert.equal(ctx.workerState.calls.length, 2);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 6. Failure policies pause and skip
// ---------------------------------------------------------------------------

test('V7 schedule executor: failure policy pause freezes the schedule; skip continues with the next occurrence', async () => {
  // pause
  const pauseCtx = makeRuntime({ worker: async () => ({ status: 'failed', error: 'model call failed' }) });
  try {
    const projectId = addProject(pauseCtx);
    const schedule = makeSchedule(pauseCtx, projectId, { failurePolicy: 'pause' });
    pauseCtx.clock.now = T(DUE);
    pauseCtx.runtime.schedules.tick();
    pauseCtx.runtime.scheduler.start();
    assert.equal(pauseCtx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => pauseCtx.db.prepare('SELECT status FROM schedule_runs WHERE schedule_id = ?').get(schedule.id)?.status === 'failed', 'pause-policy failure');
    const paused = pauseCtx.runtime.schedules.get({ scheduleId: schedule.id, actorId: pauseCtx.actorId });
    assert.equal(paused.state, 'paused');
    assert.equal(paused.pauseReason, 'failure_policy');
    assert.equal(paused.revision, 2);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(runRows(pauseCtx, schedule.id).length, 1, 'pause policy creates no retry');
    assert.equal(promptRows(pauseCtx, projectId).length, 1);
    assert.equal(pauseCtx.runtime.scheduleExecutor.tick().promptCreated, 0);
    assert.equal(pauseCtx.workerState.calls.length, 1);
  } finally {
    await closeRuntime(pauseCtx);
  }

  // skip
  const skipCtx = makeRuntime({
    worker: async (run, ctx, index) => (index === 0
      ? { status: 'failed', error: 'first attempt failed' }
      : { status: 'completed', output: 'second occurrence output' }),
  });
  try {
    const projectId = addProject(skipCtx);
    const schedule = makeSchedule(skipCtx, projectId, { failurePolicy: 'skip' });
    skipCtx.clock.now = T(DUE);
    skipCtx.runtime.schedules.tick();
    skipCtx.runtime.scheduler.start();
    assert.equal(skipCtx.runtime.scheduleExecutor.tick().claimed, 1);
    await waitFor(() => skipCtx.db.prepare('SELECT status FROM schedule_runs WHERE schedule_id = ?').get(schedule.id)?.status === 'failed', 'skip-policy first failure');
    const active = skipCtx.runtime.schedules.get({ scheduleId: schedule.id, actorId: skipCtx.actorId });
    assert.equal(active.state, 'active', 'skip policy keeps the schedule active');
    assert.equal(active.pauseReason, null);
    assert.equal(runRows(skipCtx, schedule.id).length, 1);
    let occurrences = occurrenceRows(skipCtx, schedule.id);
    assert.equal(occurrences.find((row) => row.nominal_at === '2026-01-01T09:00:00.000Z').status, 'failed');

    skipCtx.clock.now = T(NEXT_DUE);
    const nextTick = skipCtx.runtime.schedules.tick();
    assert.equal(nextTick.runsQueued, 1);
    const next = skipCtx.runtime.scheduleExecutor.tick();
    assert.equal(next.claimed, 1);
    assert.equal(next.promptCreated, 1);
    await waitFor(() => {
      const rows = runRows(skipCtx, schedule.id);
      return rows.length === 2 && rows[1].status === 'succeeded';
    }, 'next occurrence succeeded after skip policy failure');
    const rows = runRows(skipCtx, schedule.id);
    assert.deepEqual(rows.map((row) => row.status), ['failed', 'succeeded']);
    occurrences = occurrenceRows(skipCtx, schedule.id);
    const day2 = occurrences.find((row) => row.nominal_at === '2026-01-02T09:00:00.000Z');
    assert.equal(day2.status, 'succeeded');
    assert.equal(skipCtx.workerState.calls.length, 2);
    assert.equal(promptRows(skipCtx, projectId).length, 2);
  } finally {
    await closeRuntime(skipCtx);
  }
});

// ---------------------------------------------------------------------------
// 7. Overlap replace cancels the linked queued prompt; only replacement runs
// ---------------------------------------------------------------------------

test('V7 schedule executor: overlap replace cancels the stale linked prompt and runs only the replacement', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      title: 'Replace overlap', instructions: 'Replace overlap prompt.', overlapPolicy: 'replace',
    });
    ctx.clock.now = T(DUE);
    ctx.runtime.schedules.tick();
    const firstRun = runRows(ctx, schedule.id)[0];
    const firstTick = ctx.runtime.scheduleExecutor.tick();
    assert.equal(firstTick.claimed, 1);
    assert.equal(firstTick.promptCreated, 1);
    const firstPrompt = promptRows(ctx, projectId)[0];
    assert.equal(firstPrompt.status, 'queued'); // scheduler not started yet
    assert.equal(runRows(ctx, schedule.id)[0].status, 'running');

    // The next occurrence replaces the open one: the service marks run 1
    // cancelled / occurrence superseded and queues run 2.
    ctx.clock.now = T(NEXT_DUE);
    ctx.runtime.schedules.tick();
    let runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 2);
    assert.equal(runs[0].id, firstRun.id);
    assert.equal(runs[0].status, 'cancelled');
    assert.equal(runs[1].status, 'queued');
    assert.equal(occurrenceRows(ctx, schedule.id).find((row) => row.id === firstRun.occurrence_id).status, 'superseded');

    // The executor cancels the prompt linked to the cancelled run, then claims
    // and materializes the replacement run.
    const secondTick = ctx.runtime.scheduleExecutor.tick();
    assert.equal(secondTick.promptsCancelled, 1);
    assert.equal(secondTick.claimed, 1);
    assert.equal(secondTick.promptCreated, 1);
    let prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 2);
    assert.equal(prompts[0].id, firstPrompt.id);
    assert.equal(prompts[0].status, 'cancelled');
    assert.equal(prompts[1].status, 'queued');
    assert.equal(JSON.parse(prompts[1].metadata_json).schedule.attempt, 1);
    assert.equal(JSON.parse(prompts[1].metadata_json).schedule.occurrenceId, runs[1].occurrence_id);

    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[1].status === 'succeeded', 'replacement run succeeded');
    assert.equal(ctx.workerState.calls.length, 1, 'only the replacement prompt reached the worker');
    assert.equal(ctx.workerState.calls[0].promptRun.id, prompts[1].id);
    prompts = promptRows(ctx, projectId);
    assert.equal(prompts[0].status, 'cancelled');
    assert.equal(prompts[1].status, 'completed');
    assert.equal(runRows(ctx, schedule.id).length, 2);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 8. Restart recovery: prepared prompt survives restart and executes once
// ---------------------------------------------------------------------------

test('V7 schedule executor: a queued run with a prepared prompt recovers after restart and executes once', async () => {
  let ctx = makeRuntime();
  const projectId = addProject(ctx);
  const schedule = makeSchedule(ctx, projectId, { title: 'Restart recovery', instructions: 'Recover after restart.' });
  ctx.clock.now = T(DUE);
  ctx.runtime.schedules.tick();
  let summary = ctx.runtime.scheduleExecutor.tick();
  assert.equal(summary.claimed, 1);
  assert.equal(summary.promptCreated, 1);
  const prompt = promptRows(ctx, projectId)[0];
  const run = runRows(ctx, schedule.id)[0];
  assert.equal(prompt.status, 'queued');
  assert.equal(run.status, 'running');
  const { dir, dbPath } = ctx;
  await closeRuntime(ctx, { keepDir: true });

  ctx = makeRuntime({ dir, dbPath, clock: DUE });
  try {
    // Recovery before the prompt scheduler starts: prompt is still queued, so
    // the schedule claim stays running (not stale) and no second prompt appears.
    summary = ctx.runtime.scheduleExecutor.recover();
    assert.equal(summary.errors.length, 0, JSON.stringify(summary.errors));
    assert.equal(summary.staleClaimsFailed, 0);
    assert.equal(summary.promptCreated, 0);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'running');
    assert.equal(promptRows(ctx, projectId).length, 1);

    ctx.runtime.scheduler.start();
    await waitForTerminal(ctx, prompt.id, run.id, schedule.id);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'succeeded');
    assert.equal(promptRows(ctx, projectId).length, 1, 'restart reuses the existing prompt');
    assert.equal(promptRows(ctx, projectId)[0].id, prompt.id);
    assert.equal(ctx.workerState.calls.length, 1, 'exactly one worker execution after restart');
    assert.equal(ctx.workerState.calls[0].promptRun.id, prompt.id);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 9. Restart reconciliation: terminal prompt -> succeeded; stale claim -> retry
// ---------------------------------------------------------------------------

test('V7 schedule executor: restart reconciles a terminal prompt and fails a stale claim into bounded retry', async () => {
  // (a) prompt reached completed while schedule run was still "running"
  let terminalCtx = makeRuntime();
  const terminalProject = addProject(terminalCtx);
  const terminalSchedule = makeSchedule(terminalCtx, terminalProject, { title: 'Terminal recovery', instructions: 'Terminal recovery prompt.' });
  terminalCtx.clock.now = T(DUE);
  terminalCtx.runtime.schedules.tick();
  assert.equal(terminalCtx.runtime.scheduleExecutor.tick().promptCreated, 1);
  const terminalPrompt = promptRows(terminalCtx, terminalProject)[0];
  const terminalRun = runRows(terminalCtx, terminalSchedule.id)[0];
  terminalCtx.db.prepare(`UPDATE prompt_runs SET status = 'completed', output_text = 'completed before crash', completed_at = ? WHERE id = ?`)
    .run(new Date(terminalCtx.clock.now).toISOString(), terminalPrompt.id);
  const terminalDir = terminalCtx.dir;
  const terminalDbPath = terminalCtx.dbPath;
  await closeRuntime(terminalCtx, { keepDir: true });

  terminalCtx = makeRuntime({ dir: terminalDir, dbPath: terminalDbPath, clock: DUE });
  try {
    const summary = terminalCtx.runtime.scheduleExecutor.tick();
    assert.equal(summary.staleClaimsFailed, 0);
    assert.ok(summary.reconciled >= 1);
    assert.equal(terminalCtx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(terminalRun.id).status, 'succeeded');
    assert.equal(terminalCtx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(terminalRun.occurrence_id).status, 'succeeded');
    assert.equal(promptRows(terminalCtx, terminalProject).length, 1);
    assert.equal(terminalCtx.workerState.calls.length, 0, 'a terminal prompt is never re-executed');
  } finally {
    await closeRuntime(terminalCtx);
  }

  // (b) schedule run claimed (running) but no prompt row exists -> stale claim
  // fails through the service; the default retry policy queues attempt 2, which
  // is consumed and executed once.
  let staleCtx = makeRuntime();
  try {
    const projectId = addProject(staleCtx);
    const schedule = makeSchedule(staleCtx, projectId, { title: 'Stale claim', instructions: 'Stale claim retry prompt.' });
    staleCtx.clock.now = T(DUE);
    staleCtx.runtime.schedules.tick();
    const staleRun = runRows(staleCtx, schedule.id)[0];
    staleCtx.runtime.schedules.beginRun({ runId: staleRun.id, now: staleCtx.clock.now });
    assert.equal(runRows(staleCtx, schedule.id)[0].status, 'running');
    assert.equal(promptRows(staleCtx, projectId).length, 0);

    const summary = staleCtx.runtime.scheduleExecutor.tick();
    assert.equal(summary.staleClaimsFailed, 1);
    assert.equal(summary.errors.length, 0, JSON.stringify(summary.errors));
    let rows = runRows(staleCtx, schedule.id);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].status, 'failed');
    assert.match(rows[0].error, /stale schedule run claim/);
    assert.equal(rows[1].status, 'queued', 'S-03: the retry is queued behind its persisted nextRetryAt gate');
    assert.equal(rows[1].attempt, 2);
    const gate = JSON.parse(staleCtx.db.prepare("SELECT detail_json FROM schedule_events WHERE run_id = ? AND type = 'retry_scheduled'").get(rows[1].id).detail_json);
    assert.ok(Date.parse(gate.nextRetryAt) > staleCtx.clock.now, 'stale-claim retry is not immediate');
    assert.equal(staleCtx.runtime.scheduleExecutor.tick().claimed, 0, 'no retry claim before nextRetryAt');
    staleCtx.clock.now = Date.parse(gate.nextRetryAt);
    assert.equal(staleCtx.runtime.scheduleExecutor.tick().claimed, 1, 'retry becomes claimable only at nextRetryAt');
    rows = runRows(staleCtx, schedule.id);
    assert.equal(rows[1].status, 'running', 'the retry attempt was claimed after the backoff elapsed');
    let prompts = promptRows(staleCtx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(JSON.parse(prompts[0].metadata_json).schedule.attempt, 2);

    staleCtx.runtime.scheduler.start();
    await waitFor(() => runRows(staleCtx, schedule.id)[1].status === 'succeeded', 'stale-claim retry succeeded');
    rows = runRows(staleCtx, schedule.id);
    assert.deepEqual(rows.map((row) => row.status), ['failed', 'succeeded']);
    prompts = promptRows(staleCtx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].status, 'completed');
    assert.equal(staleCtx.workerState.calls.length, 1);
    assert.equal(staleCtx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(rows[0].occurrence_id).status, 'succeeded');
  } finally {
    await closeRuntime(staleCtx);
  }
});

// ---------------------------------------------------------------------------
// 10. Restart recovery of an in-progress prompt with an expired lease
// ---------------------------------------------------------------------------

test('V7 schedule executor: an expired-lease running prompt is requeued on restart and finishes the same schedule run', async () => {
  let ctx = makeRuntime();
  const projectId = addProject(ctx);
  const schedule = makeSchedule(ctx, projectId, { title: 'Lost lease', instructions: 'Continue after a lost lease.' });
  ctx.clock.now = T(DUE);
  ctx.runtime.schedules.tick();
  assert.equal(ctx.runtime.scheduleExecutor.tick().promptCreated, 1);
  const prompt = promptRows(ctx, projectId)[0];
  const run = runRows(ctx, schedule.id)[0];
  // Simulate a crashed worker: prompt is running with an expired lease while
  // the schedule run is still running and linked to this prompt.
  ctx.db.prepare(`UPDATE prompt_runs SET status = 'running', lease_owner = 'crashed-worker',
      lease_expires_at = '2000-01-01T00:00:00.000Z', heartbeat_at = ?, started_at = ?, attempts = 1
      WHERE id = ?`).run(new Date(ctx.clock.now).toISOString(), new Date(ctx.clock.now).toISOString(), prompt.id);
  const { dir, dbPath } = ctx;
  await closeRuntime(ctx, { keepDir: true });

  ctx = makeRuntime({ dir, dbPath, clock: DUE });
  try {
    ctx.runtime.scheduler.start(); // recoverExpired requeues the stale running prompt
    // Prompt recovery does not create a second channel: still one prompt/run.
    ctx.runtime.scheduleExecutor.recover();
    await waitForTerminal(ctx, prompt.id, run.id, schedule.id);
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'succeeded');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(promptRows(ctx, projectId)[0].id, prompt.id);
    assert.equal(promptRows(ctx, projectId)[0].status, 'completed');
    assert.equal(ctx.workerState.calls.length, 1);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 11. Workspace-only schedule (no project target) fails closed as a non-retryable validation dead letter
// ---------------------------------------------------------------------------

test('V7 schedule executor: a schedule without a project target fails closed as a non-retryable validation dead letter', async () => {
  const ctx = makeRuntime();
  try {
    const schedule = makeSchedule(ctx, null, {
      title: 'Workspace only schedule', instructions: 'No project target is configured.',
      failurePolicy: 'retry', failureMaxRetries: 1,
    });
    assert.equal(schedule.projectId, null);
    ctx.clock.now = T(DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);

    const first = ctx.runtime.scheduleExecutor.tick();
    assert.equal(first.claimed, 1);
    assert.equal(first.promptCreated, 0);
    assert.equal(first.failures, 1);
    let rows = runRows(ctx, schedule.id);
    assert.equal(rows.length, 1, 'S-03: missing project target is a permanent validation failure — no auto retry');
    assert.equal(rows[0].status, 'failed');
    assert.match(rows[0].error, /no project target/i);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, 0);
    assert.ok(rows.every((row) => row.status === 'failed'));
    assert.equal(ctx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(rows[0].occurrence_id).status, 'failed');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, 0);
    const dead = ctx.db.prepare("SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = 'retry_dead_lettered' ORDER BY rowid DESC LIMIT 1").get(schedule.id);
    assert.equal(JSON.parse(dead.detail_json).reason, 'non_retryable_validation');
    assert.equal(ctx.runtime.schedules.get({ scheduleId: schedule.id, actorId: ctx.actorId }).state, 'active');
    // Next scheduled occurrence may still attempt once (normal grid); the
    // failed occurrence itself is never retried automatically.
    ctx.clock.now = T(NEXT_DUE);
    assert.equal(ctx.runtime.schedules.tick().runsQueued, 1);
    const next = ctx.runtime.scheduleExecutor.tick();
    assert.equal(next.claimed, 1);
    assert.equal(next.promptCreated, 0);
    assert.equal(runRows(ctx, schedule.id).length, 2);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 12. Opt-in wiring: autoRunSchedules default OFF, explicit opt-in runs
// ---------------------------------------------------------------------------

test('V7 schedule executor: autoRunSchedules is opt-in; default off, explicit true runs from the schedule tick', async () => {
  let seeded = makeRuntime();
  const { dir, dbPath } = seeded;
  const projectId = addProject(seeded);
  const schedule = makeSchedule(seeded, projectId, {
    title: 'Opt-in schedule', instructions: 'Run me automatically from the schedule tick.',
  });
  seeded.clock.now = T(DUE);
  seeded.runtime.schedules.tick();
  assert.equal(runRows(seeded, schedule.id)[0].status, 'queued');
  await closeRuntime(seeded, { keepDir: true });

  const savedEnv = process.env.SHALL_SCHEDULE_EXECUTOR;
  try {
    delete process.env.SHALL_SCHEDULE_EXECUTOR;
    // Default: autoStartScheduler ticks occurrences, but the executor is not
    // wired into the timer and the queued run stays queued (no prompt).
    const defaultWorker = { calls: 0 };
    let raw = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
      dbPath, dataDir: dir, autoStartScheduler: true, scheduleNow: () => T(DUE),
      scheduleLateGraceMs: 60_000, scheduleTickMs: 60_000,
      proactiveScanIntervalMs: 0, v7WatchdogTickMs: 0,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 2000,
        heartbeatMs: 100, monitorMs: 20,
        worker: async () => { defaultWorker.calls += 1; return { status: 'completed' }; },
      },
    });
    try {
      assert.equal(raw.scheduleExecutor.started, false);
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(defaultWorker.calls, 0);
      assert.equal(raw.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c, 0);
      assert.equal(raw.db.prepare('SELECT status FROM schedule_runs WHERE schedule_id = ?').get(schedule.id).status, 'queued');
    } finally {
      clearInterval(raw.scheduleTickTimer);
      await raw.scheduler.stop({ timeoutMs: 1000 });
      raw.db.close();
    }

    // Explicit opt-in: the existing schedule tick now also runs the executor.
    const optInWorker = { calls: 0 };
    raw = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
      dbPath, dataDir: dir, autoStartScheduler: true, autoRunSchedules: true,
      scheduleNow: () => T(DUE), scheduleLateGraceMs: 60_000, scheduleTickMs: 60_000,
      proactiveScanIntervalMs: 0, v7WatchdogTickMs: 0,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 2000,
        heartbeatMs: 100, monitorMs: 20,
        worker: async () => { optInWorker.calls += 1; return { status: 'completed' }; },
      },
    });
    try {
      await waitFor(() => raw.db.prepare('SELECT status FROM schedule_runs WHERE schedule_id = ?').get(schedule.id).status === 'succeeded', 'opt-in auto tick execution');
      assert.equal(optInWorker.calls, 1);
      assert.equal(raw.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c, 1);
      assert.equal(raw.scheduleExecutor.started, false, 'app reuses the single schedule tick timer');
    } finally {
      clearInterval(raw.scheduleTickTimer);
      await raw.scheduler.stop({ timeoutMs: 1000 });
      raw.db.close();
    }
  } finally {
    if (savedEnv === undefined) delete process.env.SHALL_SCHEDULE_EXECUTOR;
    else process.env.SHALL_SCHEDULE_EXECUTOR = savedEnv;
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 13. Injectable clock + timer seam
// ---------------------------------------------------------------------------

test('V7 schedule executor: clock and timer are injectable', async () => {
  const ctx = makeRuntime();
  try {
    let interval = null;
    let cleared = 0;
    let ticks = 0;
    const executor = new ScheduleExecutor({
      db: ctx.db, schedules: ctx.runtime.schedules, scheduler: ctx.runtime.scheduler,
      materializePrompt: () => { throw new Error('materializer must not be called without a queued run'); },
      clock: () => T('2026-03-01T00:00:00Z'),
      setInterval: (fn, ms) => { interval = { fn, ms }; return { unref() {} }; },
      clearInterval: () => { cleared += 1; },
    });
    const originalTick = executor.tick.bind(executor);
    executor.tick = (input) => { ticks += 1; return originalTick(input); };
    executor.start({ intervalMs: 5000 });
    assert.equal(executor.started, true);
    assert.equal(interval.ms, 5000);
    assert.equal(ticks, 1, 'start runs one immediate tick');
    interval.fn();
    assert.equal(ticks, 2);
    const summary = executor.tick({ now: '2026-03-01T01:00:00Z' });
    assert.equal(summary.now, '2026-03-01T01:00:00.000Z', 'tick accepts an explicit clock value');
    assert.equal(summary.errors.length, 0);
    executor.stop();
    assert.equal(cleared, 1);
    assert.equal(executor.started, false);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 13b. A failed materializer rolls back partial prompt/conversation writes
// ---------------------------------------------------------------------------

test('V7 schedule executor: a failed materializer rolls back partial prompt/conversation writes', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      title: 'Materializer fails after partial write', failurePolicy: 'skip',
    });
    ctx.clock.now = T(DUE);
    ctx.runtime.schedules.tick();
    ctx.runtime.scheduleExecutor.materializePrompt = () => {
      ctx.db.prepare('INSERT INTO conversations (id, project_id, title) VALUES (?,?,?)')
        .run('conv_w232_partial', projectId, 'partial conversation');
      throw new Error('materializer exploded after a partial write');
    };
    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 1);
    assert.equal(summary.promptCreated, 0);
    assert.equal(summary.failures, 1);
    assert.equal(promptRows(ctx, projectId).length, 0, 'no orphan prompt row');
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM conversations WHERE id = 'conv_w232_partial'").get().c, 0, 'no orphan conversation row');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM execution_contexts WHERE project_id = ?').get(projectId).c, 0);
    const rows = runRows(ctx, schedule.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].status, 'failed');
    assert.match(rows[0].error, /materializer exploded/);
    assert.equal(ctx.runtime.schedules.get({ scheduleId: schedule.id, actorId: ctx.actorId }).state, 'active');
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0, 'skip failure policy leaves no retry or prompt');
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 14. Loopback IdP auth: schedule/prompt owner routes stay gated, scheduled
//     prompt is attributed to the schedule owner
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w232test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w232-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2321', email: 'w232-owner@example.invalid', email_verified: true,
  name: 'W232 Owner', picture: 'https://example.invalid/w232-owner.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined,
  SHALL_GOOGLE_REDIRECT_URI: undefined, SHALL_AUTH_TEST_IDP: undefined,
  SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  SHALL_TEST_ONLY_IDP: undefined, NODE_ENV: undefined, SHALL_RELEASE: undefined,
  SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined, SHALL_SCHEDULE_EXECUTOR: undefined,
});
async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
}
async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER], issuer: ISSUER,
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
async function signIn(app) {
  const startRes = await app.request('http://localhost/api/v1/auth/google/start', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ returnTo: '/v3' }),
  });
  assert.equal(startRes.status, 200, await startRes.clone().text());
  const startBody = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(startBody.authorizationUrl);
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `loopback test IdP status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}
async function linkIdentity(runtime, { subject }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async () => ({
      verified: true, issuer: ISSUER, subject, verifiedAt: new Date().toISOString(), method: 'w232-test-verified-identity',
    }),
  });
  const ownerUserId = runtime.bootstrap.owner.id;
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w232-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w232-test-verified-identity' } });
}
function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}
async function api(runtime, path, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const res = await runtime.app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}

test('V7 schedule executor: loopback IdP keeps owner schedule/prompt routes gated and attributes the prompt to the owner', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = makeRuntime({ extraOptions: { authTestIdp: provider } });
      try {
        assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
        let r = await api(ctx.runtime, '/api/v1/schedules');
        assert.equal(r.status, 401);
        assert.equal(r.body.code, 'auth/not-signed-in');

        await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(ctx.runtime.app);

        const proj = await api(ctx.runtime, '/api/v1/projects', {
          method: 'POST', cookie: owner.cookie,
          body: { name: 'W232 auth schedule project', workspaceId: ctx.workspaceId },
        });
        assert.equal(proj.status, 201, JSON.stringify(proj.body));
        const projectId = proj.body.project.id;
        const created = await api(ctx.runtime, '/api/v1/schedules', {
          method: 'POST', cookie: owner.cookie,
          body: {
            projectId, title: 'Auth schedule', instructions: 'Auth-attributed scheduled prompt',
            timezone: 'UTC', startsAt: DUE, recurrence: { freq: 'daily', hour: 9, minute: 0 },
            actorId: 'u_spoofed_owner', ownerUserId: 'u_spoofed_owner',
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const schedule = created.body.schedule;
        assert.equal(schedule.ownerUserId, ctx.actorId, 'body identity is ignored');
        assert.equal(schedule.projectId, projectId);
        assert.equal((await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`)).status, 401);
        assert.equal((await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/pause`, { method: 'POST', body: {} })).status, 401);

        // Same-org observer: read allowed, mutation denied.
        const observerId = 'u_w232_observer';
        ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)`)
          .run(observerId, ctx.tenantId, 'w232-observer@example.invalid', 'W232 Observer', 'engineer', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(ctx.orgId, observerId, 'observer');
        const observerCookie = sessionCookie(ctx.runtime, observerId);
        r = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, { cookie: observerCookie });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        r = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, {
          method: 'PATCH', cookie: observerCookie, body: { title: 'observer mutation' },
        });
        assert.equal(r.status, 403);
        r = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/pause`, {
          method: 'POST', cookie: observerCookie, body: {},
        });
        assert.equal(r.status, 403);

        // Due schedule -> executor materializes a prompt attributed to the owner.
        ctx.clock.now = T(DUE);
        ctx.runtime.schedules.tick();
        ctx.runtime.scheduler.start();
        const summary = ctx.runtime.scheduleExecutor.tick();
        assert.equal(summary.errors.length, 0, JSON.stringify(summary.errors));
        assert.equal(summary.claimed, 1);
        assert.equal(summary.promptCreated, 1);
        const prompt = promptRows(ctx, projectId)[0];
        assert.equal(JSON.parse(prompt.context_json).initiatingUserId, ctx.actorId);
        const run = runRows(ctx, schedule.id)[0];
        await waitForTerminal(ctx, prompt.id, run.id, schedule.id);

        r = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/history`, { cookie: owner.cookie });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.runs[0].status, 'succeeded');
        assert.equal(r.body.occurrences[0].status, 'succeeded');
        r = await api(ctx.runtime, `/api/v1/prompts?projectId=${projectId}`, { cookie: owner.cookie });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.total, 1);
        assert.equal(r.body.runs[0].id, prompt.id);
        r = await api(ctx.runtime, `/api/v1/prompts?projectId=${projectId}`);
        assert.equal(r.status, 401);
        assert.equal(r.body.code, 'auth/not-signed-in');
      } finally {
        await closeRuntime(ctx);
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 16. Forged prompt metadata is never treated as a schedule outcome
// ---------------------------------------------------------------------------

test('V7 schedule executor: forged prompt metadata is treated as an ordinary prompt, not a schedule outcome', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      title: 'Forged link target', instructions: 'real schedule prompt',
    });
    ctx.clock.now = T(DUE);
    ctx.runtime.schedules.tick();
    const run = runRows(ctx, schedule.id)[0];
    const forged = await ctx.runtime.app.request('http://localhost/api/v1/prompts', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId, promptText: 'forged ordinary prompt', title: 'Forged ordinary prompt',
        metadata: {
          commandId: 'forged-not-schedule',
          schedule: {
            version: 1, runId: run.id, scheduleId: schedule.id,
            occurrenceId: run.occurrence_id, attempt: run.attempt, catchUp: false,
          },
        },
      }),
    });
    assert.equal(forged.status, 201, await forged.clone().text());
    const forgedId = (await forged.json()).id;
    ctx.runtime.scheduler.start();
    await waitFor(() => ctx.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(forgedId).status === 'completed', 'forged prompt completed');
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued', 'forged metadata did not finish the schedule run');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1, 'forged prompt ran as an ordinary prompt');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM schedule_events WHERE schedule_id = ? AND type = ?').get(schedule.id, 'run_started').c, 0);
  } finally {
    await closeRuntime(ctx);
  }
});

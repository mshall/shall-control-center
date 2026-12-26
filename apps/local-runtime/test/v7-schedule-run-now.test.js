// V7 B1 — explicit owner manual run-now admission.
//
// Temp SQLite through all migrations + real createApp/ScheduleService/
// DurablePromptScheduler. Auth cases use the loopback test IdP. The executor
// worker is deterministic and injected: no model/provider/network call is made.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  isRunNowOccurrenceId, runNowOccurrenceIdFor, SCHEDULE_RUN_NOW_WINDOW_MS,
} from '../../../packages/shall-product/src/schedules.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const SENTINEL = 'RUN-NOW-SENTINEL-PROMPT-CONTENT-DO-NOT-RETURN';

function makeRuntime({
  clock = '2026-01-01T08:00:00Z', autoRunSchedules = false,
  autoStartScheduler = false, extraOptions = {}, schedulerOptions = {},
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w738-run-now-'));
  const clockState = { now: T(clock) };
  const workerState = { calls: [] };
  const workerFn = async (run) => {
    workerState.calls.push({ id: run.id, promptText: run.prompt_text, title: run.title });
    return { status: 'completed', output: 'synthetic fixture output' };
  };
  const runtime = createApp({
    localAIAdmissionMode: 'off', /* W887: this suite injects a deterministic stub prompt worker and makes no local-model call; local-AI admission is out of scope */
    dbPath: join(dir, 'run-now.db'), dataDir: dir,
    autoStartScheduler, autoRunSchedules,
    scheduleNow: () => clockState.now, scheduleLateGraceMs: 60_000,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 1, pollMs: 10, leaseMs: 2000,
      heartbeatMs: 100, monitorMs: 20, worker: workerFn, ...schedulerOptions,
    },
    ...extraOptions,
  });
  return {
    runtime, clock: clockState, dir, workerState,
    actorId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId,
    orgId: runtime.bootstrap.orgId, tenantId: runtime.bootstrap.tenantId,
    db: runtime.db, svc: runtime.schedules,
  };
}

async function closeRuntime(ctx) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx.runtime?.scheduleExecutor?.stop?.(); } catch { /* ignore */ }
  try { await ctx.runtime?.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.runtime?.proactiveScheduler?.stop?.(); } catch { /* ignore */ }
  try { ctx.db?.close(); } catch { /* already closed */ }
  rmSync(ctx.dir, { recursive: true, force: true });
}

function addProject(ctx, name = 'W738 run-now project') {
  const id = `p_w738_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function makeSchedule(ctx, projectId, extra = {}) {
  return ctx.svc.create({
    actorId: ctx.actorId,
    ...(projectId ? { projectId } : { workspaceId: ctx.workspaceId }),
    title: 'W738 manual run-now schedule',
    instructions: `Synthetic scheduled instructions ${SENTINEL}`,
    timezone: 'UTC', startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    ...extra,
  });
}

const occurrenceRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY nominal_at ASC, rowid ASC').all(scheduleId);
const runRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY attempt ASC, rowid ASC').all(scheduleId);
const promptRows = (ctx, projectId) => ctx.db.prepare(
  'SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY rowid ASC').all(projectId);
const manualOccurrences = (ctx, scheduleId) => occurrenceRows(ctx, scheduleId).filter((row) => isRunNowOccurrenceId(row.id));

async function api(runtime, path, { method = 'GET', body, raw, cookie, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders ?? {}) };
  if (body !== undefined && !('content-type' in headers)) headers['content-type'] = 'application/json';
  if (cookie) headers.cookie = cookie;
  const init = { method, headers };
  if (raw !== undefined) init.body = raw;
  else if (body !== undefined) init.body = JSON.stringify(body);
  const res = await runtime.app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, body: json };
}

async function waitFor(predicate, label, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

// ---------------------------------------------------------------------------
// 1. Service admission: exactly one manual occurrence + queued run, idempotent
//    across an explicit key, no prompt and no execution while executor disabled
// ---------------------------------------------------------------------------

test('V7 run-now: owner admission queues one manual occurrence/run, dedupes by explicit key, never executes while the executor is disabled', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    const before = occurrenceRows(ctx, schedule.id);
    assert.equal(before.length, 3, 'create pre-materializes only the 3 grid occurrences');
    assert.equal(runRows(ctx, schedule.id).length, 0);
    assert.equal(ctx.runtime.scheduleExecutor.started, false);
    assert.equal(ctx.db.prepare(
      "SELECT COUNT(*) AS c FROM schedule_occurrences WHERE id GLOB 'occ_now_*'").get().c, 0);

    const first = ctx.svc.runNow({
      actorId: ctx.actorId, scheduleId: schedule.id,
      idempotencyKey: 'w738-service-key-1', reason: 'owner manual smoke',
    });
    assert.equal(first.idempotent, false);
    assert.equal(first.status, 'queued');
    assert.equal(first.attempt, 1);
    assert.equal(first.requiresApproval, false);
    assert.equal(first.executorInvoked, false);
    assert.equal(isRunNowOccurrenceId(first.occurrenceId), true);
    assert.equal(first.runId.startsWith('srun_'), true);
    assert.equal(first.idempotencyKey, undefined);
    assert.equal(first.run.requiresApproval, false);
    assert.equal(JSON.stringify(first).includes(SENTINEL), false, 'response never contains prompt content');
    assert.equal(JSON.stringify(first).includes('SUPER-SECRET'), false);

    let manual = manualOccurrences(ctx, schedule.id);
    assert.equal(manual.length, 1);
    assert.equal(manual[0].status, 'queued');
    assert.equal(manual[0].catch_up, 0);
    assert.equal(manual[0].id, first.occurrenceId);
    let runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].status, 'queued');
    assert.equal(runs[0].requires_approval, 0);
    assert.equal(runs[0].idempotency_key, `${first.occurrenceId}:attempt:1`);
    assert.equal(occurrenceRows(ctx, schedule.id).length, before.length + 1,
      'exactly one extra synthetic occurrence is added to the three grid rows');
    assert.equal(promptRows(ctx, projectId).length, 0, 'admission alone creates no prompt_runs row');
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM schedule_events WHERE schedule_id = ? AND type = 'run_now_queued'").get(schedule.id).c, 1);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'schedule.run_now_queued'").get().c, 1);
    const queuedEvent = ctx.db.prepare("SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = 'run_now_queued'").get(schedule.id);
    const detail = JSON.parse(queuedEvent.detail_json);
    assert.equal(detail.manual, true);
    assert.equal(detail.reason, 'owner manual smoke');
    assert.equal(detail.runId, first.runId);

    const second = ctx.svc.runNow({ actorId: ctx.actorId, scheduleId: schedule.id, idempotencyKey: 'w738-service-key-1' });
    assert.equal(second.idempotent, true);
    assert.equal(second.runId, first.runId);
    assert.equal(second.occurrenceId, first.occurrenceId);
    assert.equal(second.status, 'queued');
    assert.equal(manualOccurrences(ctx, schedule.id).length, 1, 'repeated explicit key creates no second occurrence');
    assert.equal(runRows(ctx, schedule.id).length, 1, 'repeated explicit key creates no second run');
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM schedule_events WHERE schedule_id = ? AND type = 'run_now_queued'").get(schedule.id).c, 1);

    // Default overlapPolicy=skip: a distinct key while the first manual run is
    // still open is refused instead of silently overlapping/superseding it.
    assert.throws(
      () => ctx.svc.runNow({ actorId: ctx.actorId, scheduleId: schedule.id, idempotencyKey: 'w738-service-key-2' }),
      (error) => error.name === 'ScheduleError' && error.code === 'schedules/overlap-active' && error.status === 409,
    );
    assert.equal(manualOccurrences(ctx, schedule.id).length, 1);
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(promptRows(ctx, projectId).length, 0);
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(ctx.workerState.calls.length, 0, 'no worker/model call while executor is disabled');
    assert.equal(promptRows(ctx, projectId).length, 0);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 2. Deterministic no-key admission key: one per schedule per 60s UTC window
// ---------------------------------------------------------------------------

test('V7 run-now: without an explicit key the deterministic 60s admission window dedupes retries and permits the next window for overlapPolicy=queue', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { overlapPolicy: 'queue' });
    ctx.clock.now = T('2026-01-01T08:00:00Z');

    const first = ctx.svc.runNow({ actorId: ctx.actorId, scheduleId: schedule.id });
    assert.equal(first.idempotent, false);
    assert.equal(first.occurrenceId, runNowOccurrenceIdFor(schedule.id, `window:${Math.floor(ctx.clock.now / SCHEDULE_RUN_NOW_WINDOW_MS)}`));
    assert.equal(ctx.svc.runNow({ actorId: ctx.actorId, scheduleId: schedule.id }).idempotent, true);

    ctx.clock.now += 30_000; // same 60s window => still the existing run
    const sameWindow = ctx.svc.runNow({ actorId: ctx.actorId, scheduleId: schedule.id });
    assert.equal(sameWindow.idempotent, true);
    assert.equal(sameWindow.runId, first.runId);

    ctx.clock.now += SCHEDULE_RUN_NOW_WINDOW_MS; // next window => a distinct manual admission
    const nextWindow = ctx.svc.runNow({ actorId: ctx.actorId, scheduleId: schedule.id });
    assert.equal(nextWindow.idempotent, false);
    assert.notEqual(nextWindow.occurrenceId, first.occurrenceId);
    assert.notEqual(nextWindow.runId, first.runId);
    assert.equal(manualOccurrences(ctx, schedule.id).length, 2);
    assert.equal(runRows(ctx, schedule.id).length, 2);
    assert.equal(promptRows(ctx, projectId).length, 0);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 3. HTTP success + strict JSON validation + no GET route
// ---------------------------------------------------------------------------

test('V7 run-now HTTP: strict JSON body/header handling, 202 new / 200 idempotent, no GET route', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    const base = `/api/v1/schedules/${schedule.id}/run-now`;
    const before = occurrenceRows(ctx, schedule.id).length;

    // Invalid bodies/headers never write an occurrence/run and return fixed codes.
    let r = await api(ctx.runtime, base, { method: 'POST', raw: '{bad', headers: { 'content-type': 'application/json' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'schedules/invalid-json');
    r = await api(ctx.runtime, base, { method: 'POST', body: [] });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'schedules/invalid-body');
    r = await api(ctx.runtime, base, { method: 'POST', body: 'text' });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'schedules/invalid-body');
    r = await api(ctx.runtime, base, { method: 'POST', body: { idempotencyKey: 7 } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'schedules/invalid-input');
    r = await api(ctx.runtime, base, { method: 'POST', body: { reason: 7 } });
    assert.equal(r.status, 400);
    r = await api(ctx.runtime, base, { method: 'POST', body: { ownerId: 'u_spoof' } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'schedules/invalid-input');
    r = await api(ctx.runtime, base, { method: 'POST', body: { actorId: 'u_spoof' } });
    assert.equal(r.status, 400);
    r = await api(ctx.runtime, base, { method: 'POST', raw: 'idempotencyKey=x', headers: { 'content-type': 'text/plain' } });
    assert.equal(r.status, 415);
    assert.equal(r.body.code, 'schedules/invalid-content-type');
    r = await api(ctx.runtime, base, { method: 'POST', raw: JSON.stringify({ reason: 'x'.repeat(5000) }), headers: { 'content-type': 'application/json' } });
    assert.equal(r.status, 413);
    assert.equal(r.body.code, 'schedules/body-too-large');
    r = await api(ctx.runtime, base, { method: 'POST', body: { idempotencyKey: 'k'.repeat(161) } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'schedules/invalid-input');
    r = await api(ctx.runtime, base, { method: 'POST', body: { reason: 'r'.repeat(501) } });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'schedules/invalid-input');
    r = await api(ctx.runtime, base, {
      method: 'POST', body: { idempotencyKey: 'body-key' }, headers: { 'idempotency-key': 'header-key' },
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'schedules/idempotency-key-conflict');
    assert.equal(occurrenceRows(ctx, schedule.id).length, before, 'no invalid request wrote the ledger');
    assert.equal(runRows(ctx, schedule.id).length, 0);
    assert.equal(promptRows(ctx, projectId).length, 0);

    // New admission via JSON body.
    const created = await api(ctx.runtime, base, {
      method: 'POST', body: { idempotencyKey: 'w738-http-key-1', reason: 'manual http test' },
    });
    assert.equal(created.status, 202, JSON.stringify(created.body));
    assert.equal(created.body.idempotent, false);
    assert.equal(created.body.status, 'queued');
    assert.equal(created.body.executorInvoked, false);
    assert.equal(created.body.requiresApproval, false);
    assert.equal(isRunNowOccurrenceId(created.body.occurrenceId), true);
    assert.equal(JSON.stringify(created.body).includes(SENTINEL), false);
    assert.equal(JSON.stringify(created.body).includes('manual http test'), false, 'caller reason is not echoed');
    assert.equal(Object.keys(created.body).includes('instructions'), false);
    assert.equal(Object.keys(created.body).includes('promptText'), false);

    // Same key via the Idempotency-Key header + empty JSON object => idempotent replay.
    const replay = await api(ctx.runtime, base, {
      method: 'POST', body: {}, headers: { 'idempotency-key': 'w738-http-key-1' },
    });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.runId, created.body.runId);
    assert.equal(replay.body.occurrenceId, created.body.occurrenceId);
    assert.equal(manualOccurrences(ctx, schedule.id).length, 1);
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(promptRows(ctx, projectId).length, 0, 'HTTP admission does not dispatch even with the executor option object present');

    // No GET route was added (the authenticated/legacy owner simply gets 404).
    const getAttempt = await api(ctx.runtime, base);
    assert.equal(getAttempt.status, 404);
    const postMissing = await api(ctx.runtime, '/api/v1/schedules/sched_missing/run-now', { method: 'POST', body: {} });
    assert.equal(postMissing.status, 404);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 4. Refusal matrix: paused/deleted/expired/no-project/archived/stop/approval
//    and overlap. Every refusal leaves the ledger unchanged.
// ---------------------------------------------------------------------------

test('V7 run-now refusals: paused, deleted, expired, no target, archived, stop barrier, approval-required and overlap all fail closed', async () => {
  const ctx = makeRuntime();
  try {
    const assertRefused = async (schedule, code, { expectedOccurrences = 0, label = code } = {}) => {
      const base = `/api/v1/schedules/${schedule.id}/run-now`;
      const occBefore = occurrenceRows(ctx, schedule.id).length;
      const runsBefore = runRows(ctx, schedule.id).length;
      const res = await api(ctx.runtime, base, { method: 'POST', body: { idempotencyKey: `refuse-${label}` } });
      assert.equal(res.status, 409, `${label}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, code, `${label}: ${JSON.stringify(res.body)}`);
      assert.equal(occurrenceRows(ctx, schedule.id).length, occBefore, `${label}: no occurrence added`);
      assert.equal(manualOccurrences(ctx, schedule.id).length, expectedOccurrences, `${label}: no manual occurrence`);
      assert.equal(runRows(ctx, schedule.id).length, runsBefore, `${label}: no run added`);
    };

    const projectId = addProject(ctx);
    const paused = makeSchedule(ctx, projectId);
    ctx.svc.pause({ actorId: ctx.actorId, scheduleId: paused.id, reason: 'w738' });
    await assertRefused(paused, 'schedules/paused', { label: 'paused' });

    const deleted = makeSchedule(ctx, projectId);
    ctx.svc.delete({ actorId: ctx.actorId, scheduleId: deleted.id });
    await assertRefused(deleted, 'schedules/deleted', { label: 'deleted' });

    const expiryCtx = makeRuntime({ clock: '2026-01-01T08:00:00Z' });
    try {
      const p2 = addProject(expiryCtx);
      const expired = makeSchedule(expiryCtx, p2, { expiresAt: '2026-01-01T09:30:00Z' });
      expiryCtx.clock.now = T('2026-01-01T10:00:00Z');
      const res = await api(expiryCtx.runtime, `/api/v1/schedules/${expired.id}/run-now`, {
        method: 'POST', body: { idempotencyKey: 'refuse-expired' },
      });
      assert.equal(res.status, 409);
      assert.equal(res.body.code, 'schedules/expired');
      assert.equal(manualOccurrences(expiryCtx, expired.id).length, 0);
      assert.equal(runRows(expiryCtx, expired.id).length, 0);
    } finally { await closeRuntime(expiryCtx); }

    const noTarget = makeSchedule(ctx, null);
    await assertRefused(noTarget, 'schedules/no-project-target', { label: 'no-project' });

    const archived = makeSchedule(ctx, projectId);
    ctx.db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(projectId);
    await assertRefused(archived, 'schedules/destination-archived', { label: 'archived' });
    ctx.db.prepare("UPDATE projects SET status = 'active' WHERE id = ?").run(projectId);

    const stopBarrier = makeSchedule(ctx, projectId);
    ctx.db.prepare('INSERT OR REPLACE INTO stop_control_gates (barrier_id, kind, scope_type, scope_id) VALUES (?,?,?,?)')
      .run('barrier_w738_global', 'stop', 'global', '');
    await assertRefused(stopBarrier, 'schedules/stop-control-barrier', { label: 'stop-global' });
    ctx.db.prepare('DELETE FROM stop_control_gates WHERE barrier_id = ?').run('barrier_w738_global');

    const projectStop = makeSchedule(ctx, projectId);
    ctx.db.prepare('INSERT OR REPLACE INTO stop_control_gates (barrier_id, kind, scope_type, scope_id) VALUES (?,?,?,?)')
      .run('barrier_w738_project', 'stop', 'project', projectId);
    await assertRefused(projectStop, 'schedules/stop-control-barrier', { label: 'stop-project' });
    ctx.db.prepare('DELETE FROM stop_control_gates WHERE barrier_id = ?').run('barrier_w738_project');

    const approval = makeSchedule(ctx, projectId, { actionSafety: 'external_write' });
    await assertRefused(approval, 'schedules/approval-required', { label: 'approval-required' });
    assert.equal(runRows(ctx, approval.id).length, 0, 'no requires_approval run row was created');

    // Default overlapPolicy=skip: an open queued grid occurrence blocks a manual
    // admission; the existing queued run is untouched.
    const overlapCtx = makeRuntime();
    try {
      const p3 = addProject(overlapCtx);
      const overlap = makeSchedule(overlapCtx, p3);
      overlapCtx.clock.now = T(DUE);
      overlapCtx.svc.tick();
      const gridRunsBefore = runRows(overlapCtx, overlap.id);
      assert.equal(gridRunsBefore.length, 1);
      assert.equal(gridRunsBefore[0].status, 'queued');
      const res = await api(overlapCtx.runtime, `/api/v1/schedules/${overlap.id}/run-now`, {
        method: 'POST', body: { idempotencyKey: 'refuse-overlap' },
      });
      assert.equal(res.status, 409);
      assert.equal(res.body.code, 'schedules/overlap-active');
      assert.equal(manualOccurrences(overlapCtx, overlap.id).length, 0);
      const gridRunsAfter = runRows(overlapCtx, overlap.id);
      assert.equal(gridRunsAfter.length, 1);
      assert.equal(gridRunsAfter[0].id, gridRunsBefore[0].id);
      assert.equal(gridRunsAfter[0].status, 'queued', 'manual admission never cancels/supersedes open work');
      assert.equal(promptRows(overlapCtx, p3).length, 0);
    } finally { await closeRuntime(overlapCtx); }
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 5. Concurrent dedupe (Promise.all) for explicit key and the implicit window
// ---------------------------------------------------------------------------

test('V7 run-now: Promise.all concurrent identical admissions create exactly one occurrence/run and never a prompt', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const explicit = makeSchedule(ctx, projectId);
    const explicitPath = `/api/v1/schedules/${explicit.id}/run-now`;
    const explicitResults = await Promise.all(Array.from({ length: 6 }, () => api(ctx.runtime, explicitPath, {
      method: 'POST', body: { idempotencyKey: 'w738-race-explicit-key' },
    })));
    assert.deepEqual(explicitResults.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 202]);
    assert.equal(explicitResults.filter((r) => r.body.idempotent === false).length, 1);
    assert.equal(new Set(explicitResults.map((r) => r.body.runId)).size, 1);
    assert.equal(manualOccurrences(ctx, explicit.id).length, 1);
    assert.equal(runRows(ctx, explicit.id).length, 1);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM schedule_events WHERE schedule_id = ? AND type = 'run_now_queued'").get(explicit.id).c, 1);
    assert.equal(promptRows(ctx, projectId).length, 0);

    // No explicit key: all six concurrent requests share the same 60s window.
    const implicit = makeSchedule(ctx, projectId);
    ctx.clock.now = T('2026-01-01T08:00:15Z');
    const implicitPath = `/api/v1/schedules/${implicit.id}/run-now`;
    const implicitResults = await Promise.all(Array.from({ length: 6 }, () => api(ctx.runtime, implicitPath, {
      method: 'POST', body: {},
    })));
    assert.deepEqual(implicitResults.map((r) => r.status).sort(), [200, 200, 200, 200, 200, 202]);
    assert.equal(implicitResults.filter((r) => r.body.idempotent === false).length, 1);
    assert.equal(new Set(implicitResults.map((r) => r.body.runId)).size, 1);
    assert.equal(manualOccurrences(ctx, implicit.id).length, 1);
    assert.equal(runRows(ctx, implicit.id).length, 1);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 6. Opt-in executor consumes the manual queued run once, even after a rule
//    edit (the manual occurrence is not recurrence-grid stale work)
// ---------------------------------------------------------------------------

test('V7 run-now + opt-in executor: a manual run is claimed once into one real prompt, survives a grid rule edit and is never recreated', async () => {
  const ctx = makeRuntime({ autoRunSchedules: true });
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    const admitted = ctx.svc.runNow({ actorId: ctx.actorId, scheduleId: schedule.id, idempotencyKey: 'w738-exec-key' });
    assert.equal(admitted.executorInvoked, false);
    assert.equal(promptRows(ctx, projectId).length, 0, 'POST/runNow only queues; it does not materialize a prompt');

    // Change the recurrence grid after admission: the manual occurrence must not
    // be cancelled by ScheduleExecutor.#reconcileStaleQueued as stale grid work.
    ctx.svc.update({
      actorId: ctx.actorId, scheduleId: schedule.id, expectedRevision: schedule.revision,
      recurrence: { freq: 'daily', hour: 10, minute: 0 },
    });
    assert.equal(runRows(ctx, schedule.id).find((r) => r.id === admitted.runId).status, 'queued');

    ctx.runtime.scheduler.start();
    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.errors.length, 0, JSON.stringify(summary.errors));
    assert.equal(summary.ruleStaleCancelled, 0, 'manual admission is not stale recurrence-grid work');
    assert.equal(summary.claimed, 1);
    assert.equal(summary.promptCreated, 1);

    const prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    const prompt = prompts[0];
    assert.equal(prompt.prompt_text, `Synthetic scheduled instructions ${SENTINEL}`);
    const meta = JSON.parse(prompt.metadata_json);
    assert.equal(meta.schedule.runId, admitted.runId);
    assert.equal(meta.schedule.scheduleId, schedule.id);
    assert.equal(meta.schedule.occurrenceId, admitted.occurrenceId);
    assert.equal(meta.schedule.attempt, 1);
    assert.equal(meta.schedule.catchUp, false);
    assert.equal(meta.commandId, `schedule-executor:${admitted.occurrenceId}:attempt:1`);

    const runId = admitted.runId;
    await waitFor(() => {
      const run = ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(runId);
      const occurrence = ctx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(admitted.occurrenceId);
      const promptRow = ctx.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(prompt.id);
      return run?.status === 'succeeded' && occurrence?.status === 'succeeded' && promptRow?.status === 'completed';
    }, 'manual run-now prompt completion');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(ctx.workerState.calls[0].id, prompt.id);
    assert.equal(ctx.workerState.calls[0].promptText, prompt.prompt_text);

    // Repeated executor ticks and a replay of the same admission create nothing.
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    const replay = ctx.svc.runNow({ actorId: ctx.actorId, scheduleId: schedule.id, idempotencyKey: 'w738-exec-key' });
    assert.equal(replay.idempotent, true);
    assert.equal(replay.runId, runId);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(runRows(ctx, schedule.id).filter((r) => isRunNowOccurrenceId(r.occurrence_id)).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 7. Loopback IdP auth matrix: 401 / owner-only 403 / observer 403 / 404
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w738test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w738-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-7381', email: 'w738-owner@example.invalid', email_verified: true,
  name: 'W738 Owner', picture: 'https://example.invalid/w738-owner.png',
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
      verified: true, issuer: ISSUER, subject, verifiedAt: new Date().toISOString(), method: 'w738-test-verified-identity',
    }),
  });
  const ownerUserId = runtime.bootstrap.owner.id;
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w738-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w738-test-verified-identity' } });
}
function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}

test('V7 run-now auth: signed-out 401, same-org observer 403, non-owner writer 403 owner-only, cross-tenant/missing 404', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = makeRuntime({ extraOptions: { authTestIdp: provider } });
      try {
        const missingPath = '/api/v1/schedules/sched_missing/run-now';
        let r = await api(ctx.runtime, missingPath, { method: 'POST', body: { idempotencyKey: 'auth-x' } });
        assert.equal(r.status, 401);
        assert.equal(r.body.code, 'auth/not-signed-in');

        await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(ctx.runtime.app);

        const proj = await api(ctx.runtime, '/api/v1/projects', {
          method: 'POST', cookie: owner.cookie,
          body: { name: 'W738 auth run-now project', workspaceId: ctx.workspaceId },
        });
        assert.equal(proj.status, 201, JSON.stringify(proj.body));
        const projectId = proj.body.project.id;
        const created = await api(ctx.runtime, '/api/v1/schedules', {
          method: 'POST', cookie: owner.cookie,
          body: {
            projectId, title: 'W738 auth schedule', instructions: 'Auth run-now synthetic prompt',
            timezone: 'UTC', startsAt: DUE, recurrence: { freq: 'daily', hour: 9, minute: 0 },
            actorId: 'u_spoofed', ownerUserId: 'u_spoofed',
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const schedule = created.body.schedule;
        const base = `/api/v1/schedules/${schedule.id}/run-now`;

        // Signed-out write on an existing schedule is 401.
        r = await api(ctx.runtime, base, { method: 'POST', body: { idempotencyKey: 'auth-anon' } });
        assert.equal(r.status, 401);
        assert.equal(r.body.code, 'auth/not-signed-in');

        // Same-org observer: read is allowed but this write is 403.
        const observerId = 'u_w738_observer';
        ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run(observerId, ctx.tenantId, 'w738-observer@example.invalid', 'W738 Observer', 'engineer', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
          .run(ctx.orgId, observerId, 'observer');
        const observerCookie = sessionCookie(ctx.runtime, observerId);
        r = await api(ctx.runtime, base, { method: 'POST', cookie: observerCookie, body: { idempotencyKey: 'auth-observer' } });
        assert.equal(r.status, 403, JSON.stringify(r.body));

        // Non-owner same-org WRITER (role engineer has write/execute) passes the
        // w58 write gate but is refused by the explicit owner-only admission.
        const writerId = 'u_w738_writer';
        ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run(writerId, ctx.tenantId, 'w738-writer@example.invalid', 'W738 Writer', 'engineer', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
          .run(ctx.orgId, writerId, 'engineer');
        const writerCookie = sessionCookie(ctx.runtime, writerId);
        r = await api(ctx.runtime, base, { method: 'POST', cookie: writerCookie, body: { idempotencyKey: 'auth-writer' } });
        assert.equal(r.status, 403, JSON.stringify(r.body));
        assert.equal(r.body.code, 'schedules/owner-only');

        // Cross-tenant principal gets an indistinguishable 404.
        const otherTenant = 't_w738_other';
        const otherOrg = 'o_w738_other';
        const otherUser = 'u_w738_other_owner';
        const otherWorkspace = 'w_w738_other';
        ctx.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(otherTenant, 'w738-other-tenant', 'W738 Other Tenant');
        ctx.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(otherOrg, otherTenant, 'W738 Other Org');
        ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run(otherUser, otherTenant, 'w738-other@example.invalid', 'W738 Other Owner', 'org_owner', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(otherOrg, otherUser, 'org_owner');
        ctx.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(otherWorkspace, otherOrg, 'W738 Other Workspace');
        const otherCookie = sessionCookie(ctx.runtime, otherUser);
        r = await api(ctx.runtime, base, { method: 'POST', cookie: otherCookie, body: { idempotencyKey: 'auth-other' } });
        assert.equal(r.status, 404, JSON.stringify(r.body));

        // Missing schedule for the owner is 404 too.
        r = await api(ctx.runtime, missingPath, { method: 'POST', cookie: owner.cookie, body: { idempotencyKey: 'auth-missing' } });
        assert.equal(r.status, 404);

        assert.equal(manualOccurrences(ctx, schedule.id).length, 0, 'no denied call wrote the ledger');
        assert.equal(runRows(ctx, schedule.id).length, 0);
        assert.equal(promptRows(ctx, projectId).length, 0);

        // Owner admission succeeds once and the ledger holds exactly one manual run.
        r = await api(ctx.runtime, base, {
          method: 'POST', cookie: owner.cookie, body: { idempotencyKey: 'auth-owner-ok', reason: 'owner ok' },
        });
        assert.equal(r.status, 202, JSON.stringify(r.body));
        assert.equal(r.body.idempotent, false);
        assert.equal(r.body.scheduleId, schedule.id);
        const replay = await api(ctx.runtime, base, {
          method: 'POST', cookie: owner.cookie, body: { idempotencyKey: 'auth-owner-ok' },
        });
        assert.equal(replay.status, 200);
        assert.equal(replay.body.idempotent, true);
        assert.equal(replay.body.runId, r.body.runId);
        assert.equal(manualOccurrences(ctx, schedule.id).length, 1);
        assert.equal(runRows(ctx, schedule.id).length, 1);
        assert.equal(promptRows(ctx, projectId).length, 0);

        // GET /run-now was not added; an authenticated owner gets 404 from Hono.
        const getAttempt = await api(ctx.runtime, base, { cookie: owner.cookie });
        assert.equal(getAttempt.status, 404);
      } finally {
        await closeRuntime(ctx);
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 8. A manual nominal instant newer than the pre-materialized grid must not move
//    the tick recurrence-scan watermark (late occurrences still materialize)
// ---------------------------------------------------------------------------

test('V7 run-now: a manual occurrence nominal past the pre-materialized grid does not hide missed recurrence slots from tick', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { overlapPolicy: 'queue' });
    ctx.clock.now = T('2026-01-05T08:00:00Z'); // past the 3 pending grid occurrences
    const admitted = ctx.svc.runNow({ actorId: ctx.actorId, scheduleId: schedule.id, idempotencyKey: 'w738-watermark' });
    assert.equal(admitted.occurrence.nominalAt, '2026-01-05T08:00:00.000Z');
    // The manual row now has MAX(nominal_at) newer than the grid; tick must still
    // scan from the newest GRID recurrence (Jan 3 09:00) and materialize Jan 4.
    assert.equal(ctx.svc.tick().missed, 3, 'three older missed grid occurrences are recorded');
    const grid = occurrenceRows(ctx, schedule.id).filter((row) => !isRunNowOccurrenceId(row.id));
    const jan4 = grid.find((row) => row.nominal_at === '2026-01-04T09:00:00.000Z');
    assert.ok(jan4, 'Jan 4 grid occurrence was materialized despite the manual nominal being newer');
    assert.equal(jan4.status, 'queued', 'catch_up_once queued the latest missed grid occurrence (overlapPolicy=queue)');
    assert.equal(manualOccurrences(ctx, schedule.id).length, 1);
    assert.equal(runRows(ctx, schedule.id).filter((row) => isRunNowOccurrenceId(row.occurrence_id)).length, 1);
    assert.equal(promptRows(ctx, projectId).length, 0);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 9. Static wiring: one additive POST route in app.js, exact line budget,
//    no GET route, no tick/kick/provider call inside the admission method.
// ---------------------------------------------------------------------------

test('V7 run-now wiring: one additive POST route, unchanged 14979-line app.js budget, no GET route and no dispatch inside runNow', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal((appSource.match(/app\.post\('\/api\/v1\/schedules\/:id\/run-now'/g) ?? []).length, 1);
  assert.equal((appSource.match(/app\.get\('\/api\/v1\/schedules\/:id\/run-now'/g) ?? []).length, 0);
  assert.equal((appSource.match(/from '\.\/scheduleRunNowHttp\.js'/g) ?? []).length, 1);
  const lines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.equal(lines, 14979, 'same-line additive app.js wiring keeps the exact recorded line budget');

  const source = readFileSync(new URL('../../../packages/shall-product/src/schedules.js', import.meta.url), 'utf8');
  const start = source.indexOf('  runNow(input = {}) {');
  assert.ok(start > 0, 'ScheduleService.runNow exists');
  const method = source.slice(start);
  for (const forbidden of [/\.tick\s*\(/, /\.kick\s*\(/, /fetch\s*\(/, /from ['"]node:http/, /\.run\s*\(\s*['"]SELECT/i]) {
    assert.equal(forbidden.test(method), false, `runNow admission must never dispatch: ${String(forbidden)}`);
  }
  assert.ok(method.includes("'run_now_queued'"));
  assert.equal(/this\.db\.exec\s*\(/.test(method), false, 'transaction goes through the existing #transaction helper');
  assert.ok(method.includes('this.#transaction('));
  assert.ok(source.includes('runNowOccurrenceIdFor') && source.includes('isRunNowOccurrenceId'));
});

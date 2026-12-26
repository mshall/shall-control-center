// V7 S-03 — schedule retry backoff integration.
//
// Temp SQLite through all migrations + real createApp / ScheduleService /
// ScheduleExecutor / DurablePromptScheduler with a deterministic clock and an
// injected synthetic prompt worker (no model/provider/network/live call).
//
// Covers: gated retry (no immediate claim), exponential growth, max delay, max
// attempts, retry budget exhaustion to dead letter, classification, Retry-After,
// circuit breaker open/cooldown/half-open/close, approval suppression, pause/
// delete cancellation, restart persistence, concurrent idempotency, audit and
// read-only observability, manual recovery (safe + approval-suspended).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { normalizeScheduleRetryPolicy } from '../../../packages/shall-product/src/scheduleRetry.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const NEXT_DUE = '2026-01-02T09:00:00Z';
// Deterministic fast backoff for service-level timing assertions.
const FAST_RETRY = Object.freeze({ baseDelayMs: 1000, multiplier: 2, maxDelayMs: 60_000, jitterRatio: 0, circuitBreakerThreshold: 100 });

function makeRuntime({ clock = '2026-01-01T08:00:00Z', dir = null, dbPath = null, worker = null } = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-s03-schedule-retry-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'retry.db');
  const clockState = { now: T(clock) };
  const workerState = { calls: [] };
  const workerFn = async (run, ctx) => {
    workerState.calls.push({ id: run.id });
    if (typeof worker === 'function') return worker(run, ctx, workerState.calls.length - 1);
    return { status: 'completed', output: 's03 synthetic retry output' };
  };
  const runtime = createApp({
    localAIAdmissionMode: 'off', /* W887: this suite injects a deterministic stub prompt worker and makes no local-model call; local-AI admission is out of scope */
    dbPath: effectiveDbPath, dataDir: effectiveDir, autoStartScheduler: false, autoRunSchedules: false,
    scheduleNow: () => clockState.now, scheduleLateGraceMs: 60_000,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 1, pollMs: 10, leaseMs: 2000,
      heartbeatMs: 100, monitorMs: 20, worker: workerFn,
    },
  });
  return {
    runtime, clock: clockState, dir: effectiveDir, dbPath: effectiveDbPath, workerState,
    actorId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId,
    db: runtime.db, svc: runtime.schedules,
  };
}

async function closeRuntime(ctx, { keepDir = false } = {}) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx.runtime?.scheduleExecutor?.stop?.(); } catch { /* ignore */ }
  try { await ctx.runtime?.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.db?.close?.(); } catch { /* already closed */ }
  if (!keepDir) rmSync(ctx.dir, { recursive: true, force: true });
}

function addProject(ctx, name = 'S-03 retry project') {
  const id = `p_s03_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function makeSchedule(ctx, projectId, extra = {}) {
  return ctx.svc.create({
    actorId: ctx.actorId,
    ...(projectId ? { projectId } : { workspaceId: ctx.workspaceId }),
    title: extra.title ?? 'S-03 retry schedule',
    instructions: 'S-03 synthetic retry instructions.',
    timezone: 'UTC', startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    ...extra,
  });
}

const runRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY attempt ASC, rowid ASC').all(scheduleId);
const occurrenceRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY nominal_at ASC, rowid ASC').all(scheduleId);
const promptRows = (ctx, projectId) => ctx.db.prepare(
  'SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY created_at ASC, rowid ASC').all(projectId);
const eventTypes = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT type FROM schedule_events WHERE schedule_id = ? ORDER BY rowid ASC').all(scheduleId).map((row) => row.type);

function retryScheduled(ctx, scheduleId) {
  return ctx.db.prepare(`SELECT * FROM schedule_events WHERE schedule_id = ? AND type = 'retry_scheduled'
    ORDER BY rowid ASC`).all(scheduleId).map((row) => ({ ...row, detail: JSON.parse(row.detail_json) }));
}

function latestEventDetail(ctx, scheduleId, type) {
  const row = ctx.db.prepare(`SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = ?
    ORDER BY rowid DESC LIMIT 1`).get(scheduleId, type);
  return row ? JSON.parse(row.detail_json) : null;
}

function latestDeadLetter(ctx, scheduleId) {
  return latestEventDetail(ctx, scheduleId, 'retry_dead_lettered');
}

function expectScheduleError(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, 'ScheduleError');
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

async function api(runtime, path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await runtime.app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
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

/** Fail the single queued attempt by calling the service ledger directly. */
function failQueuedAttempt(ctx, scheduleId, error = 'transient upstream hiccup') {
  const queued = runRows(ctx, scheduleId).filter((row) => row.status === 'queued');
  assert.equal(queued.length, 1, 'expected exactly one queued attempt');
  ctx.svc.beginRun({ runId: queued[0].id, now: ctx.clock.now });
  return ctx.svc.finishRun({ runId: queued[0].id, status: 'failed', error, now: ctx.clock.now });
}

// ---------------------------------------------------------------------------
// 1. Gate: failure -> persisted nextRetryAt; nobody claims/starts early
// ---------------------------------------------------------------------------

test('S-03: failure queues a gated retry that executor, delivery and beginRun refuse until nextRetryAt', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: FAST_RETRY,
    });
    ctx.clock.now = T(DUE);
    assert.equal(ctx.svc.tick().runsQueued, 1);
    const first = runRows(ctx, schedule.id)[0];
    ctx.svc.beginRun({ runId: first.id, now: ctx.clock.now });
    const failed = ctx.svc.finishRun({
      runId: first.id, status: 'failed',
      error: 'ETIMEDOUT: transient network timeout', now: ctx.clock.now,
    });
    assert.equal(failed.run.status, 'failed');
    assert.equal(failed.occurrence.status, 'queued');

    const rows = runRows(ctx, schedule.id);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].status, 'queued');
    assert.equal(rows[1].attempt, 2);
    assert.equal(rows[1].requires_approval, 0);
    const scheduled = retryScheduled(ctx, schedule.id);
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].detail.delayMs, 1000);
    assert.equal(scheduled[0].detail.nextRetryAt, '2026-01-01T09:00:01.000Z');
    assert.equal(scheduled[0].detail.classification, 'transient');
    assert.equal(scheduled[0].detail.retryRunId, rows[1].id);

    // The retry cannot be started directly before nextRetryAt...
    expectScheduleError(() => ctx.svc.beginRun({ runId: rows[1].id, now: T(DUE) }),
      'schedules/retry-not-due', 409);
    // ...and the executor candidate query does not select it either.
    const early = ctx.runtime.scheduleExecutor.tick();
    assert.equal(early.claimed, 0);
    assert.equal(early.promptCreated, 0);
    assert.equal(early.retryDeferred, 1);
    assert.equal(promptRows(ctx, projectId).length, 0);

    // Delivery projection shows the persisted gate and the retry_backoff blocker.
    const delivery = ctx.svc.delivery({
      scheduleId: schedule.id, actorId: ctx.actorId, executorEnabled: true, executorTimerActive: true,
    });
    const item = delivery.queuedRuns.items[0];
    assert.ok(item.blockerCodes.includes('retry_backoff'), JSON.stringify(item.blockerCodes));
    assert.equal(item.nextRetryAt, '2026-01-01T09:00:01.000Z');
    assert.equal(delivery.blockerCounts.retry_backoff, 1);

    // At nextRetryAt the executor claims exactly once.
    ctx.clock.now = T('2026-01-01T09:00:01Z');
    const due = ctx.runtime.scheduleExecutor.tick();
    assert.equal(due.claimed, 1);
    assert.equal(due.promptCreated, 1);
    assert.equal(due.retryDeferred, 0);
    assert.equal(runRows(ctx, schedule.id)[1].status, 'running');
    const prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(JSON.parse(prompts[0].metadata_json).schedule.attempt, 2);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 2. Exponential growth, max delay, max attempts -> dead letter
// ---------------------------------------------------------------------------

test('S-03: exponential backoff grows, maxDelay caps it, and attempts end in a dead letter', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      failurePolicy: 'retry', failureMaxRetries: 5,
      retryPolicy: { baseDelayMs: 1000, multiplier: 2, maxDelayMs: 10_000, jitterRatio: 0, circuitBreakerThreshold: 100 },
    });
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    const expectedDelays = [1000, 2000, 4000, 8000, 10_000];
    for (let i = 0; i < 5; i += 1) {
      const queued = runRows(ctx, schedule.id).find((row) => row.status === 'queued');
      assert.equal(queued.attempt, i + 1);
      ctx.svc.beginRun({ runId: queued.id, now: ctx.clock.now });
      ctx.svc.finishRun({ runId: queued.id, status: 'failed', error: 'temporary upstream failure', now: ctx.clock.now });
      const events = retryScheduled(ctx, schedule.id);
      assert.equal(events.length, i + 1);
      assert.equal(events[i].detail.delayMs, expectedDelays[i], `retry ${i + 1} delay`);
      ctx.clock.now = Date.parse(events[i].detail.nextRetryAt);
      assert.equal(runRows(ctx, schedule.id).filter((row) => row.status === 'queued').length, 1);
    }
    // Attempt 6 fails: no more retries -> attempts_exhausted dead letter.
    const last = runRows(ctx, schedule.id).find((row) => row.status === 'queued');
    assert.equal(last.attempt, 6);
    ctx.svc.beginRun({ runId: last.id, now: ctx.clock.now });
    const finished = ctx.svc.finishRun({ runId: last.id, status: 'failed', error: 'temporary upstream failure', now: ctx.clock.now });
    assert.equal(finished.occurrence.status, 'failed');
    const rows = runRows(ctx, schedule.id);
    assert.equal(rows.length, 6);
    assert.equal(rows.filter((row) => row.status === 'queued').length, 0);
    assert.ok(eventTypes(ctx, schedule.id).includes('retries_exhausted'));
    const dead = latestDeadLetter(ctx, schedule.id);
    assert.equal(dead.reason, 'attempts_exhausted');
    assert.equal(dead.maxAttempts, 6);
    const status = ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(status.pendingRetries.length, 0);
    assert.equal(status.deadLetters.total, 1);
    assert.equal(status.deadLetters.items[0].reason, 'attempts_exhausted');
    assert.equal(status.counters.retry_scheduled, 5);
    assert.equal(status.counters.retries_exhausted, 1);
    assert.equal(status.counters.retry_dead_lettered, 1);
    ctx.clock.now += 10 * 60_000;
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0, 'dead letter never auto-retries later');
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 3. Injectable deterministic RNG through ScheduleService options
// ---------------------------------------------------------------------------

test('S-03: service-level injected RNG makes jitter deterministic and bounded', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const makeSvc = (rng) => new (ctx.svc.constructor)(ctx.db, {
      clock: () => ctx.clock.now,
      retryPolicy: { baseDelayMs: 1000, multiplier: 2, maxDelayMs: 10_000, jitterRatio: 0.2, circuitBreakerThreshold: 100 },
      retryRandom: rng,
    });
    const runWith = (rng, title) => {
      const svc = makeSvc(rng);
      const created = svc.create({
        actorId: ctx.actorId, projectId, title, instructions: 'jitter probe', timezone: 'UTC',
        startsAt: DUE, recurrence: { freq: 'daily', hour: 9, minute: 0 },
        failurePolicy: 'retry', failureMaxRetries: 1,
      });
      ctx.clock.now = T(DUE);
      svc.tick();
      const run = ctx.db.prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY rowid ASC').all(created.id)[0];
      svc.beginRun({ runId: run.id, now: ctx.clock.now });
      svc.finishRun({ runId: run.id, status: 'failed', error: 'transient hiccup', now: ctx.clock.now });
      return JSON.parse(ctx.db.prepare(`SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = 'retry_scheduled'
        ORDER BY rowid DESC LIMIT 1`).get(created.id).detail_json);
    };
    const a = runWith(() => 0.5, 'jitter deterministic a');
    assert.equal(a.delayMs, 900);
    assert.equal(a.jitterRatio, 0.2);
    const b = runWith(() => 0.5, 'jitter deterministic b');
    assert.equal(b.delayMs, 900, 'same injected RNG value -> same delay');
    assert.equal(runWith(() => 0, 'jitter low').delayMs, 800, 'lower jitter bound');
    assert.equal(runWith(() => 1, 'jitter high').delayMs, 1000, 'upper jitter bound');
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 4. Retry budget exhaustion (per schedule / rolling window) -> dead letter
// ---------------------------------------------------------------------------

test('S-03: per-schedule window retry budget exhaustion dead-letters, and the window frees budget', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const policy = {
      baseDelayMs: 1000, multiplier: 1, maxDelayMs: 10_000, jitterRatio: 0,
      windowMs: 60_000, maxRetriesPerWindow: 2, circuitBreakerThreshold: 100,
    };
    const schedule = makeSchedule(ctx, projectId, { failurePolicy: 'retry', failureMaxRetries: 5, retryPolicy: policy });
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    for (let i = 0; i < 3; i += 1) {
      const queued = runRows(ctx, schedule.id).find((row) => row.status === 'queued');
      assert.equal(queued.attempt, i + 1);
      ctx.svc.beginRun({ runId: queued.id, now: ctx.clock.now });
      ctx.svc.finishRun({ runId: queued.id, status: 'failed', error: 'transient hiccup', now: ctx.clock.now });
      if (i < 2) ctx.clock.now = Date.parse(retryScheduled(ctx, schedule.id)[i].detail.nextRetryAt);
    }
    assert.equal(retryScheduled(ctx, schedule.id).length, 2, 'budget allowed exactly two retries');
    const dead = latestDeadLetter(ctx, schedule.id);
    assert.equal(dead.reason, 'retry_budget_exhausted');
    assert.equal(dead.retriesInWindow, 2);
    assert.equal(dead.maxRetriesPerWindow, 2);
    assert.equal(dead.windowMs, 60_000);
    assert.equal(runRows(ctx, schedule.id).length, 3);
    assert.equal(runRows(ctx, schedule.id).filter((row) => row.status === 'queued').length, 0);
    let status = ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(status.budget.usedInWindow, 2);
    assert.equal(status.budget.remainingInWindow, 0);
    assert.equal(status.deadLetters.items[0].reason, 'retry_budget_exhausted');

    // After the rolling window the budget is available again: owner recovery
    // queues attempt 4 and its failure is allowed one fresh retry.
    ctx.clock.now = T(DUE) + 2 * 60_000;
    const recovered = ctx.svc.recoverOccurrence({
      actorId: ctx.actorId, scheduleId: schedule.id,
      occurrenceId: occurrenceRows(ctx, schedule.id)[0].id, reason: 'owner retry after window',
    });
    assert.equal(recovered.attempt, 4);
    ctx.svc.beginRun({ runId: recovered.runId, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: recovered.runId, status: 'failed', error: 'transient hiccup', now: ctx.clock.now });
    const events = retryScheduled(ctx, schedule.id);
    assert.equal(events.length, 3, 'window rollover freed budget for one fresh retry');
    assert.equal(events[2].detail.attempt, 5);
    status = ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(status.budget.usedInWindow, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 5. Classification: auth / approval / validation / permanent are NOT retried
// ---------------------------------------------------------------------------

test('S-03: auth / approval / validation / permanent failures are dead-lettered, never auto-retried', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const cases = [
      ['auth', '401 Unauthorized: invalid api key'],
      ['approval', 'approval revoked by owner'],
      ['validation', 'validation failed: field prompt is required'],
      ['permanent', '404 not found'],
    ];
    const schedules = cases.map(([label]) => makeSchedule(ctx, projectId, {
      title: `S-03 non-retryable ${label}`, failurePolicy: 'retry', failureMaxRetries: 3, retryPolicy: FAST_RETRY,
    }));
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    for (const schedule of schedules) assert.equal(runRows(ctx, schedule.id).length, 1);
    for (let i = 0; i < cases.length; i += 1) {
      const [label, error] = cases[i];
      const schedule = schedules[i];
      failQueuedAttempt(ctx, schedule.id, error);
      assert.equal(runRows(ctx, schedule.id).length, 1, `${label} must not create a retry run`);
      assert.equal(retryScheduled(ctx, schedule.id).length, 0, `${label} must not schedule a retry`);
      assert.equal(occurrenceRows(ctx, schedule.id)[0].status, 'failed');
      const dead = latestDeadLetter(ctx, schedule.id);
      assert.equal(dead.reason, `non_retryable_${label}`);
      assert.equal(dead.retryable, false);
      assert.equal(dead.classification, label);
      const suppressed = latestEventDetail(ctx, schedule.id, 'retry_suppressed');
      assert.equal(suppressed.reason, `non_retryable_${label}`);
    }
    // No queued work is left anywhere; a later executor tick claims nothing.
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    for (const schedule of schedules) {
      assert.equal(runRows(ctx, schedule.id)[0].status, 'failed');
    }
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 6. Retry-After: honoured above the backoff, bounded by maxDelayMs
// ---------------------------------------------------------------------------

test('S-03: 429 Retry-After (seconds and HTTP-date) is honoured and bounded by maxDelayMs', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const policy = { baseDelayMs: 1000, multiplier: 2, maxDelayMs: 60_000, jitterRatio: 0, circuitBreakerThreshold: 100 };
    const seconds = makeSchedule(ctx, projectId, { title: 'S-03 rate limit seconds', failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: policy });
    const capped = makeSchedule(ctx, projectId, { title: 'S-03 rate limit capped', failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: policy });
    const date = makeSchedule(ctx, projectId, { title: 'S-03 rate limit date', failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: policy });
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    const cases = [
      [seconds, 'HTTP 429 Too Many Requests; Retry-After: 30', 30_000, false],
      [capped, '429 rate limit exceeded; Retry-After: 3600', 60_000, true],
      [date, `429 too many requests; Retry-After: ${new Date(T(DUE) + 20_000).toUTCString()}`, 20_000, false],
    ];
    for (const [schedule, error, expectedDelay, isCapped] of cases) {
      failQueuedAttempt(ctx, schedule.id, error);
      const event = retryScheduled(ctx, schedule.id)[0];
      assert.equal(event.detail.classification, 'rate_limit');
      assert.equal(event.detail.delayMs, expectedDelay);
      assert.equal(event.detail.nextRetryAt, new Date(T(DUE) + expectedDelay).toISOString());
      assert.equal(event.detail.cappedByMaxDelay, isCapped);
      assert.equal(event.detail.retryAfterMs, expectedDelay);
    }
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 7. Circuit breaker: open, cooldown, half-open probe, reopen, close
// ---------------------------------------------------------------------------

test('S-03: circuit breaker opens on consecutive failures, denies retries during cooldown, probes once after cooldown and closes on success', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const hour = (h) => T(`2026-01-01T${String(h).padStart(2, '0')}:00:00Z`);
    const policy = {
      baseDelayMs: 1000, multiplier: 2, maxDelayMs: 60_000, jitterRatio: 0,
      windowMs: 24 * 60 * 60_000, maxRetriesPerWindow: 1000,
      circuitBreakerThreshold: 2, circuitBreakerCooldownMs: 2 * 60 * 60_000,
    };
    const schedule = makeSchedule(ctx, projectId, {
      title: 'S-03 breaker schedule', startsAt: DUE, recurrence: { freq: 'hourly', interval: 1 },
      failurePolicy: 'retry', failureMaxRetries: 2, retryPolicy: policy,
    });
    const failQueued = (error = 'transient hiccup') => {
      const queued = runRows(ctx, schedule.id).filter((row) => row.status === 'queued');
      assert.equal(queued.length, 1, 'expected exactly one queued attempt');
      ctx.svc.beginRun({ runId: queued[0].id, now: ctx.clock.now });
      return ctx.svc.finishRun({ runId: queued[0].id, status: 'failed', error, now: ctx.clock.now });
    };
    const breakerOpened = () => ctx.db.prepare(`SELECT detail_json FROM schedule_events WHERE schedule_id = ?
      AND type = 'circuit_breaker_opened' ORDER BY rowid ASC`).all(schedule.id).map((row) => JSON.parse(row.detail_json));

    // 09:00 attempt 1 fails -> retry #1 scheduled at 09:00:01
    ctx.clock.now = hour(9);
    ctx.svc.tick();
    failQueued();
    assert.equal(retryScheduled(ctx, schedule.id).length, 1);
    // 09:00:01 attempt 2 fails: consecutive failures hit the threshold (2) -> breaker opens.
    ctx.clock.now = T('2026-01-01T09:00:01Z');
    failQueued();
    let opened = breakerOpened();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].openedUntil, '2026-01-01T11:00:01.000Z');
    assert.equal(opened[0].consecutiveFailures, 2);
    assert.equal(latestDeadLetter(ctx, schedule.id).reason, 'circuit_breaker_open');
    assert.equal(retryScheduled(ctx, schedule.id).length, 1, 'no new retry while breaker is open');

    // 10:00 and 11:00 occurrences fail during cooldown -> no retry is scheduled.
    for (const h of [10, 11]) {
      ctx.clock.now = hour(h);
      ctx.svc.tick();
      failQueued();
      assert.equal(latestDeadLetter(ctx, schedule.id).reason, 'circuit_breaker_open');
      assert.equal(retryScheduled(ctx, schedule.id).length, 1, `hour ${h}: breaker open denies retry`);
      assert.equal(breakerOpened().length, 1, 'open state is not re-emitted while still open');
    }
    assert.equal(ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId }).circuit.state, 'open');

    // 12:00: cooldown elapsed -> half_open. The failed attempt schedules ONE probe retry.
    ctx.clock.now = hour(12);
    ctx.svc.tick();
    failQueued();
    assert.equal(retryScheduled(ctx, schedule.id).length, 2, 'half-open probe retry scheduled');
    const halfOpenEvents = ctx.db.prepare(`SELECT detail_json FROM schedule_events WHERE schedule_id = ?
      AND type = 'circuit_breaker_half_open' ORDER BY rowid ASC`).all(schedule.id).map((row) => JSON.parse(row.detail_json));
    assert.equal(halfOpenEvents.length, 1);
    assert.equal(halfOpenEvents[0].probeRunId, retryScheduled(ctx, schedule.id)[1].detail.retryRunId);
    assert.equal(ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId }).circuit.state, 'half_open');

    // 12:00:01 the probe fails -> breaker re-opens for another cooldown + dead letter.
    ctx.clock.now = T('2026-01-01T12:00:01Z');
    failQueued();
    opened = breakerOpened();
    assert.equal(opened.length, 2);
    assert.equal(opened[1].reopened, true);
    assert.equal(opened[1].openedUntil, '2026-01-01T14:00:01.000Z');
    assert.equal(latestDeadLetter(ctx, schedule.id).reason, 'circuit_breaker_open');
    assert.equal(retryScheduled(ctx, schedule.id).length, 2, 'failed probe schedules no further retry');

    // 13:00 and 14:00 (still < 14:00:01) are denied.
    for (const h of [13, 14]) {
      ctx.clock.now = hour(h);
      ctx.svc.tick();
      failQueued();
      assert.equal(retryScheduled(ctx, schedule.id).length, 2, `hour ${h}: reopened breaker denies retry`);
    }

    // 15:00 half_open again -> probe retry scheduled; this probe SUCCEEDS -> breaker closes.
    ctx.clock.now = hour(15);
    ctx.svc.tick();
    failQueued();
    assert.equal(retryScheduled(ctx, schedule.id).length, 3);
    ctx.clock.now = T('2026-01-01T15:00:01Z');
    const probe = runRows(ctx, schedule.id).filter((row) => row.status === 'queued');
    assert.equal(probe.length, 1);
    ctx.svc.beginRun({ runId: probe[0].id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: probe[0].id, status: 'succeeded', now: ctx.clock.now });
    const closedEvents = ctx.db.prepare(`SELECT detail_json FROM schedule_events WHERE schedule_id = ?
      AND type = 'circuit_breaker_closed' ORDER BY rowid ASC`).all(schedule.id).map((row) => JSON.parse(row.detail_json));
    assert.equal(closedEvents.length, 1);
    assert.equal(closedEvents[0].previousState, 'half_open');
    assert.equal(ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId }).circuit.state, 'closed');

    // 16:00 another failure under a closed breaker -> normal bounded retry resumes.
    ctx.clock.now = hour(16);
    ctx.svc.tick();
    failQueued();
    assert.equal(retryScheduled(ctx, schedule.id).length, 4, 'closed breaker allows a normal retry');
    assert.equal(breakerOpened().length, 2, 'no new breaker open after close');
    assert.equal(ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId }).circuit.opens, 2);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 8. approval-required / external_write never auto-retry; rejected, revoked,
//    expired approvals never authorize a retry
// ---------------------------------------------------------------------------

test('S-03: external_write / approval-required runs never auto-retry; rejected, revoked or expired approvals never authorize one', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const mk = (title, extra = {}) => makeSchedule(ctx, projectId, {
      title, actionSafety: 'external_write', failurePolicy: 'retry', failureMaxRetries: 2, retryPolicy: FAST_RETRY, ...extra,
    });
    const ext = mk('S-03 ext failure');
    const edited = mk('S-03 ext edited safe');
    const rejected = mk('S-03 approval rejected');
    const revoked = mk('S-03 approval revoked');
    const expired = mk('S-03 approval expired');
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    for (const schedule of [ext, edited, rejected, revoked, expired]) {
      const rows = runRows(ctx, schedule.id);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].requires_approval, 1);
      assert.equal(rows[0].status, 'queued');
    }

    // (1) external_write run fails -> retry_suppressed + retry_dead_lettered, no retry run.
    const extRun = runRows(ctx, ext.id)[0];
    ctx.svc.beginRun({ runId: extRun.id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: extRun.id, status: 'failed', error: 'synthetic external failure', now: ctx.clock.now });
    assert.equal(runRows(ctx, ext.id).length, 1);
    assert.equal(retryScheduled(ctx, ext.id).length, 0);
    assert.equal(latestEventDetail(ctx, ext.id, 'retry_suppressed').reason, 'external_write');
    assert.equal(latestDeadLetter(ctx, ext.id).reason, 'external_write');

    // (2) approved run fails after the schedule is edited to safe -> still suppressed
    //     because the run itself required approval (w742 F4 semantics preserved).
    const editedRun = runRows(ctx, edited.id)[0];
    const editedSchedule = ctx.svc.update({ actorId: ctx.actorId, scheduleId: edited.id, actionSafety: 'safe' });
    assert.equal(editedSchedule.actionSafety, 'safe');
    ctx.svc.beginRun({ runId: editedRun.id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: editedRun.id, status: 'failed', error: 'synthetic approved run failure', now: ctx.clock.now });
    assert.equal(runRows(ctx, edited.id).length, 1);
    assert.equal(retryScheduled(ctx, edited.id).length, 0);
    assert.equal(latestEventDetail(ctx, edited.id, 'retry_suppressed').reason, 'approval_required');
    assert.equal(latestDeadLetter(ctx, edited.id).reason, 'approval_required');

    // (3) rejected approval: queued run stays queued, never executes, no retry is created.
    const rejRun = runRows(ctx, rejected.id)[0];
    let made = await api(ctx.runtime, `/api/v1/schedules/${rejected.id}/approval-request`, { method: 'POST', body: { runId: rejRun.id } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    let decided = await api(ctx.runtime, `/api/v1/approvals/${made.body.approvalId}/decide`, { method: 'POST', body: { decision: 'rejected' } });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(runRows(ctx, rejected.id).length, 1);
    assert.equal(retryScheduled(ctx, rejected.id).length, 0);

    // (4) approved then revoked before consumption: inert; no retry is created.
    const revRun = runRows(ctx, revoked.id)[0];
    made = await api(ctx.runtime, `/api/v1/schedules/${revoked.id}/approval-request`, { method: 'POST', body: { runId: revRun.id } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    decided = await api(ctx.runtime, `/api/v1/approvals/${made.body.approvalId}/decide`, { method: 'POST', body: { decision: 'approved' } });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    const revokedRes = await api(ctx.runtime, `/api/v1/schedules/${revoked.id}/approval-revoke`, {
      method: 'POST', body: { runId: revRun.id, approvalId: made.body.approvalId },
    });
    assert.equal(revokedRes.status, 200, JSON.stringify(revokedRes.body));
    assert.equal(revokedRes.body.revoked, true);
    assert.equal(runRows(ctx, revoked.id).length, 1);
    assert.equal(retryScheduled(ctx, revoked.id).length, 0);

    // (5) approved then expired before consumption: suspended, no retry.
    const expRun = runRows(ctx, expired.id)[0];
    made = await api(ctx.runtime, `/api/v1/schedules/${expired.id}/approval-request`, { method: 'POST', body: { runId: expRun.id } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    decided = await api(ctx.runtime, `/api/v1/approvals/${made.body.approvalId}/decide`, { method: 'POST', body: { decision: 'approved' } });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    ctx.db.prepare('UPDATE approvals SET expires_at = ? WHERE id = ?')
      .run('2025-12-31T00:00:00.000Z', made.body.approvalId);

    // No approval is live now -> executor claims nothing; approval-held runs stay
    // queued (S-01 withholding) and no retry attempt is created.
    const tick = ctx.runtime.scheduleExecutor.tick();
    assert.equal(tick.claimed, 0);
    assert.equal(tick.promptCreated, 0);
    for (const schedule of [rejected, revoked, expired]) {
      assert.equal(runRows(ctx, schedule.id).length, 1, 'approval-held run did not spawn a retry');
      assert.equal(runRows(ctx, schedule.id)[0].status, 'queued', 'approval-held run stays suspended until a valid approval');
      assert.equal(retryScheduled(ctx, schedule.id).length, 0);
      assert.equal(eventTypes(ctx, schedule.id).includes('retry_queued'), false);
    }
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 9. Cancellation: pause / delete cancel a waiting retry (resume never resurrects)
// ---------------------------------------------------------------------------

test('S-03: pause and delete cancel a waiting retry; resume never resurrects it', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const long = { baseDelayMs: 60_000, multiplier: 2, maxDelayMs: 300_000, jitterRatio: 0, circuitBreakerThreshold: 100 };
    const paused = makeSchedule(ctx, projectId, { title: 'S-03 pause cancels retry', failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: long });
    const deleted = makeSchedule(ctx, projectId, { title: 'S-03 delete cancels retry', failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: long });
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    for (const schedule of [paused, deleted]) {
      failQueuedAttempt(ctx, schedule.id, 'transient hiccup');
      assert.equal(runRows(ctx, schedule.id)[1].status, 'queued');
      assert.equal(runRows(ctx, schedule.id)[1].attempt, 2);
    }

    ctx.svc.pause({ actorId: ctx.actorId, scheduleId: paused.id, reason: 'owner pause' });
    let rows = runRows(ctx, paused.id);
    assert.equal(rows[1].status, 'cancelled');
    assert.match(rows[1].error, /retry cancelled: paused/);
    assert.equal(occurrenceRows(ctx, paused.id)[0].status, 'failed');
    assert.ok(occurrenceRows(ctx, paused.id)[0].completed_at);
    assert.equal(latestEventDetail(ctx, paused.id, 'retry_cancelled').reason, 'paused');
    assert.equal(latestEventDetail(ctx, paused.id, 'retry_cancelled').runId, rows[1].id);

    ctx.svc.resume({ actorId: ctx.actorId, scheduleId: paused.id });
    assert.equal(runRows(ctx, paused.id).length, 2, 'resume does not resurrect the cancelled retry');
    assert.equal(runRows(ctx, paused.id)[1].status, 'cancelled');

    ctx.svc.delete({ actorId: ctx.actorId, scheduleId: deleted.id, reason: 'owner delete' });
    rows = runRows(ctx, deleted.id);
    assert.equal(rows[1].status, 'cancelled');
    assert.equal(rows[1].error, 'schedule deleted');
    assert.equal(latestEventDetail(ctx, deleted.id, 'retry_cancelled').reason, 'schedule_deleted');

    ctx.clock.now = T(DUE) + 120_000;
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0, 'cancelled retries are never claimed later');
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
  } finally { await closeRuntime(ctx); }
});

test('S-03: skipping the occurrence and a rule/policy-changing update cancel a waiting retry', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const long = { baseDelayMs: 60_000, multiplier: 2, maxDelayMs: 300_000, jitterRatio: 0, circuitBreakerThreshold: 100 };
    const skipped = makeSchedule(ctx, projectId, { title: 'S-03 skip cancels retry', failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: long });
    const updated = makeSchedule(ctx, projectId, { title: 'S-03 update cancels retry', failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: long });
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    for (const schedule of [skipped, updated]) failQueuedAttempt(ctx, schedule.id, 'transient hiccup');
    assert.equal(runRows(ctx, skipped.id)[1].status, 'queued');
    assert.equal(runRows(ctx, updated.id)[1].status, 'queued');

    ctx.svc.skip({ actorId: ctx.actorId, scheduleId: skipped.id, occurrenceId: occurrenceRows(ctx, skipped.id)[0].id });
    assert.equal(runRows(ctx, skipped.id)[1].status, 'cancelled');
    assert.equal(occurrenceRows(ctx, skipped.id)[0].status, 'skipped');
    assert.equal(latestEventDetail(ctx, skipped.id, 'retry_cancelled').reason, 'occurrence_skipped_by_owner');

    const changed = ctx.svc.update({ actorId: ctx.actorId, scheduleId: updated.id, failurePolicy: 'skip' });
    assert.equal(changed.failurePolicy, 'skip');
    assert.equal(runRows(ctx, updated.id)[1].status, 'cancelled');
    assert.equal(occurrenceRows(ctx, updated.id)[0].status, 'failed');
    assert.equal(latestEventDetail(ctx, updated.id, 'retry_cancelled').reason, 'schedule_changed');

    ctx.clock.now = T(DUE) + 120_000;
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0, 'cancelled retries are never claimed later');
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 10. Restart persistence + idempotent concurrent finish/claim
// ---------------------------------------------------------------------------

test('S-03: retry gate persists across restart; concurrent finish and ticks create exactly one retry run/prompt', async () => {
  let ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: FAST_RETRY });
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    const first = runRows(ctx, schedule.id)[0];
    ctx.svc.beginRun({ runId: first.id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: first.id, status: 'failed', error: 'transient hiccup', now: ctx.clock.now });
    const nextRetryAt = Date.parse(retryScheduled(ctx, schedule.id)[0].detail.nextRetryAt);

    // Many concurrent "finish failed" calls (same terminal status) are idempotent:
    // one retry run, one retry_scheduled event.
    await Promise.all(Array.from({ length: 8 }, () => Promise.resolve().then(() =>
      ctx.svc.finishRun({ runId: first.id, status: 'failed', error: 'transient hiccup', now: T(DUE) }))));
    assert.equal(runRows(ctx, schedule.id).length, 2);
    assert.equal(retryScheduled(ctx, schedule.id).length, 1);

    // Restart BEFORE nextRetryAt: the gate is persisted, so nothing is claimed.
    const { dir, dbPath } = ctx;
    await closeRuntime(ctx, { keepDir: true });
    ctx = makeRuntime({ dir, dbPath, clock: DUE });
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    assert.equal(ctx.runtime.scheduleExecutor.tick().retryDeferred, 1);
    assert.equal(promptRows(ctx, projectId).length, 0);

    // At/after nextRetryAt race several executor ticks: exactly one claim/prompt.
    ctx.clock.now = nextRetryAt;
    const results = await Promise.all(Array.from({ length: 5 }, () => Promise.resolve().then(() =>
      ctx.runtime.scheduleExecutor.tick())));
    assert.equal(results.reduce((sum, entry) => sum + entry.claimed, 0), 1, 'exactly one concurrent tick claims the due retry');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(runRows(ctx, schedule.id).length, 2);
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.attempt, 2);

    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[1].status === 'succeeded'
      && promptRows(ctx, projectId)[0].status === 'completed', 'due retry succeeded after restart');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);

    // Restart after success: repeated ticks create no extra run or prompt.
    await closeRuntime(ctx, { keepDir: true });
    ctx = makeRuntime({ dir, dbPath, clock: '2026-01-01T09:00:01Z' });
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    assert.equal(runRows(ctx, schedule.id).length, 2);
    assert.equal(promptRows(ctx, projectId).length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 11. Observability: audit mirror + read-only retryStatus counters
// ---------------------------------------------------------------------------

test('S-03 observability: audit mirror, retryStatus counters, pending retry, dead letter and zero mutation', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: FAST_RETRY });
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    failQueuedAttempt(ctx, schedule.id, 'temporary upstream blip');
    const audit = (action) => ctx.db.prepare('SELECT COUNT(*) AS n FROM audit_events WHERE action = ?').get(action).n;
    assert.equal(audit('schedule.retry_scheduled'), 1);
    assert.equal(audit('schedule.retry_queued'), 1);
    let status = ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(status.readOnly, true);
    assert.deepEqual(status.policy, normalizeScheduleRetryPolicy(FAST_RETRY));
    assert.equal(status.pendingRetries.length, 1);
    assert.equal(status.pendingRetries[0].nextRetryAt, '2026-01-01T09:00:01.000Z');
    assert.equal(status.pendingRetries[0].due, false);
    assert.equal(status.counters.retry_scheduled, 1);
    assert.equal(status.counters.retry_queued, 1);
    assert.equal(status.counters.retry_dead_lettered, 0);
    assert.equal(status.circuit.state, 'closed');
    assert.equal(status.budget.usedInWindow, 1);

    ctx.clock.now = T('2026-01-01T09:00:01Z');
    status = ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(status.pendingRetries[0].due, true);

    failQueuedAttempt(ctx, schedule.id, 'temporary upstream blip');
    status = ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(status.pendingRetries.length, 0);
    assert.equal(status.deadLetters.total, 1);
    assert.equal(status.deadLetters.items[0].reason, 'attempts_exhausted');
    assert.equal(status.counters.retry_dead_lettered, 1);
    assert.equal(audit('schedule.retries_exhausted'), 1);
    assert.equal(audit('schedule.retry_dead_lettered'), 1);

    // retryStatus is strictly read-only.
    const before = ctx.db.prepare('SELECT COUNT(*) AS n FROM schedule_events').get().n;
    ctx.svc.retryStatus({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM schedule_events').get().n, before);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 12. Config: retryPolicy validated, persisted, visible, updatable, resettable
// ---------------------------------------------------------------------------

test('S-03 config: retryPolicy is validated, persisted, visible on the view and updatable/resettable', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    assert.throws(() => makeSchedule(ctx, projectId, { retryPolicy: { baseDelayMs: 0 } }), (error) => {
      assert.equal(error.code, 'schedules/invalid-input');
      assert.equal(error.status, 400);
      assert.equal(error.details.field, 'retryPolicy');
      return true;
    });
    assert.throws(() => makeSchedule(ctx, projectId, { retryPolicy: { bogus: 1 } }), (error) => {
      assert.equal(error.code, 'schedules/invalid-input');
      return true;
    });
    const schedule = makeSchedule(ctx, projectId, { retryPolicy: { baseDelayMs: 1000, jitterRatio: 0 } });
    assert.equal(schedule.retryPolicy.baseDelayMs, 1000);
    assert.equal(schedule.retryPolicy.jitterRatio, 0);
    assert.equal(schedule.retryPolicy.multiplier, 2, 'unspecified fields keep the conservative default');
    assert.equal(schedule.retryPolicy.maxDelayMs, 900_000);
    assert.equal(eventTypes(ctx, schedule.id).includes('retry_policy_set'), true);

    const updated = ctx.svc.update({
      actorId: ctx.actorId, scheduleId: schedule.id,
      retryPolicy: { baseDelayMs: 2000, jitterRatio: 0.1 },
    });
    assert.equal(updated.retryPolicy.baseDelayMs, 2000);
    assert.equal(updated.retryPolicy.jitterRatio, 0.1);
    assert.equal(updated.retryPolicy.maxDelayMs, 900_000);
    assert.ok(updated.revision > schedule.revision);

    const reset = ctx.svc.update({ actorId: ctx.actorId, scheduleId: schedule.id, retryPolicy: null });
    assert.equal(reset.retryPolicy.baseDelayMs, 30_000, 'null resets to the service default');
    assert.equal(reset.retryPolicy.windowMs, 60 * 60_000);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 13. Manual recovery (safe) via the strict HTTP route
// ---------------------------------------------------------------------------

test('S-03 manual recovery: a dead-lettered occurrence is re-queued once by owner action over the strict HTTP route', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: FAST_RETRY });
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    failQueuedAttempt(ctx, schedule.id, 'transient hiccup');
    ctx.clock.now = T('2026-01-01T09:00:01Z');
    failQueuedAttempt(ctx, schedule.id, 'transient hiccup');
    const occurrence = occurrenceRows(ctx, schedule.id)[0];
    assert.equal(occurrence.status, 'failed');
    assert.equal(runRows(ctx, schedule.id).length, 2);

    let res = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/retry`, { method: 'POST' });
    assert.equal(res.status, 400);
    res = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/retry`, {
      method: 'POST', body: { occurrenceId: occurrence.id, unexpected: true },
    });
    assert.equal(res.status, 400);

    res = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/retry`, {
      method: 'POST', body: { occurrenceId: occurrence.id, reason: 'owner retry after checking upstream' },
    });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.recovered, true);
    assert.equal(res.body.attempt, 3);
    assert.equal(res.body.requiresApproval, false);
    const recoveredRunId = res.body.runId;
    assert.equal(runRows(ctx, schedule.id).length, 3);
    assert.equal(occurrenceRows(ctx, schedule.id)[0].status, 'queued');
    const recovered = latestEventDetail(ctx, schedule.id, 'retry_recovered');
    assert.equal(recovered.runId, recoveredRunId);
    assert.equal(recovered.previousRunId, runRows(ctx, schedule.id)[1].id);
    assert.equal(recovered.reason, 'owner retry after checking upstream');

    res = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/retry`, {
      method: 'POST', body: { occurrenceId: occurrence.id },
    });
    assert.equal(res.status, 409, 'a second recovery of the now-queued occurrence is refused');
    assert.equal(res.body.code, 'schedules/occurrence-not-failed');

    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 1);
    ctx.runtime.scheduler.start();
    await waitFor(() => runRows(ctx, schedule.id)[2].status === 'succeeded', 'manual recovery succeeded');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.attempt, 3);
    assert.equal(ctx.workerState.calls.length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 14. Manual recovery of an approval-required dead letter stays suspended
// ---------------------------------------------------------------------------

test('S-03 manual recovery: an approval-required dead letter is re-queued with requires_approval=1 and stays suspended until the S-01 approval is consumed', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      title: 'S-03 approval-required recovery', actionSafety: 'external_write',
      failurePolicy: 'retry', failureMaxRetries: 1, retryPolicy: FAST_RETRY,
    });
    ctx.clock.now = T(DUE);
    ctx.svc.tick();
    const firstRun = runRows(ctx, schedule.id)[0];
    assert.equal(firstRun.requires_approval, 1);
    ctx.svc.beginRun({ runId: firstRun.id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: firstRun.id, status: 'failed', error: 'synthetic external failure', now: ctx.clock.now });
    const occurrence = occurrenceRows(ctx, schedule.id)[0];
    assert.equal(occurrence.status, 'failed');

    const recovered = ctx.svc.recoverOccurrence({
      actorId: ctx.actorId, scheduleId: schedule.id, occurrenceId: occurrence.id, reason: 'owner wants to retry after approval',
    });
    assert.equal(recovered.requiresApproval, true);
    assert.equal(recovered.attempt, 2);
    assert.equal(recovered.status, 'queued');
    assert.equal(runRows(ctx, schedule.id).length, 2);
    const recoveredRun = runRows(ctx, schedule.id)[1];
    assert.equal(recoveredRun.requires_approval, 1);

    // Suspended: no approval yet -> executor claims nothing.
    let tick = ctx.runtime.scheduleExecutor.tick();
    assert.equal(tick.claimed, 0);
    assert.equal(tick.promptCreated, 0);
    assert.equal(runRows(ctx, schedule.id)[1].status, 'queued');
    assert.equal(promptRows(ctx, projectId).length, 0);

    // The owner requests + approves the S-01 per-run approval for the recovered run.
    let made = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/approval-request`, { method: 'POST', body: { runId: recoveredRun.id } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.attempt, 2);
    let decided = await api(ctx.runtime, `/api/v1/approvals/${made.body.approvalId}/decide`, { method: 'POST', body: { decision: 'approved' } });
    assert.equal(decided.status, 200, JSON.stringify(decided.body));

    tick = ctx.runtime.scheduleExecutor.tick();
    assert.equal(tick.claimed, 1);
    assert.equal(tick.promptCreated, 1);
    assert.equal(runRows(ctx, schedule.id)[1].status, 'running');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(JSON.parse(promptRows(ctx, projectId)[0].metadata_json).schedule.attempt, 2);
    const consumed = ctx.db.prepare(`SELECT COUNT(*) AS n FROM schedule_events WHERE schedule_id = ?
      AND type = 'run_now_approval_consumed'`).get(schedule.id).n;
    assert.equal(consumed, 1, 'the S-01 approval marker was consumed exactly once for the recovered run');
  } finally { await closeRuntime(ctx); }
});

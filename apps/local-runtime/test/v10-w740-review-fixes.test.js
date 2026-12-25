// W740 independent-review fixes — regression tests for three real issues:
//   1. A manual run-now nominal on an un-materialized recurrence boundary could
//      collide with the shared UNIQUE(schedule_id, nominal_at) and wedge every
//      later ScheduleService.tick() for all schedules.
//   2. Cache-Control: no-store was missing on the new routing explain/update
//      plan, schedule history/delivery and run-now admission responses.
//   3. GET /api/v1/v7/governance/diagnostics could write stop_control_gates
//      through stopControlRuntime.status() when the persisted state row was
//      missing or diverged.
// Also covers the trivially safe INFO fixes: generic unknown-field errors and
// the legacy same-nominal-occurrence adoption safety net.
//
// Synthetic only: temp SQLite + temp dataDir + injected clocks. No network,
// provider, credential, Keychain, live data or full L4.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  isRunNowOccurrenceId, occurrenceIdFor, runNowOccurrenceIdFor,
} from '../../../packages/shall-product/src/schedules.js';
import { V7_STOP_CONTROL_STATE_KEY } from '../src/stopControlRuntime.js';
import { GOVERNANCE_DIAGNOSTICS_PATH } from '../src/governanceDiagnostics.js';

const T = (value) => Date.parse(value);
const GRID_DUE = '2026-01-01T09:00:00.000Z';

function makeRuntime({ clock = '2026-01-01T08:00:00.000Z' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w740-review-'));
  const clockState = { now: T(clock) };
  const runtime = createApp({
    dbPath: join(dir, 'w740-review.db'),
    dataDir: dir,
    autoStartScheduler: false,
    autoRunSchedules: false,
    scheduleNow: () => clockState.now,
    scheduleLateGraceMs: 60_000,
    v7Now: () => clockState.now,
    v7HostResourceFacts: () => ({}),
    v7WatchdogTickMs: 0,
    pluginConnectionVaultFactory: () => { throw new Error('W740 keychain-free fixture: plugin credential vault must never be created'); },
  });
  return {
    runtime, dir, clock: clockState, db: runtime.db, svc: runtime.schedules,
    actorId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId,
  };
}

async function closeRuntime(ctx) {
  try { clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* none */ }
  try { ctx.runtime.scheduleExecutor?.stop?.(); } catch { /* not started */ }
  try { await ctx.runtime.scheduler?.stop?.({ timeoutMs: 200 }); } catch { /* not started */ }
  try { ctx.runtime.proactiveScheduler?.stop?.(); } catch { /* none */ }
  try { ctx.db?.close(); } catch { /* already closed */ }
  rmSync(ctx.dir, { recursive: true, force: true });
}

async function api(runtime, method, path, { body, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders ?? {}) };
  const init = { method, headers };
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await runtime.app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = text; }
  return { status: res.status, body: json, text, headers: res.headers };
}

function addProject(ctx, name = 'W740 review project') {
  const id = `p_w740_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function makeSchedule(ctx, projectId, extra = {}) {
  return ctx.svc.create({
    actorId: ctx.actorId,
    projectId,
    title: 'W740 review schedule',
    instructions: 'Synthetic W740 instructions',
    timezone: 'UTC',
    startsAt: GRID_DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    ...extra,
  });
}

const occurrenceRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY nominal_at ASC, rowid ASC').all(scheduleId);
const manualRows = (ctx, scheduleId) => occurrenceRows(ctx, scheduleId).filter((row) => isRunNowOccurrenceId(row.id));
const gridRows = (ctx, scheduleId) => occurrenceRows(ctx, scheduleId).filter((row) => !isRunNowOccurrenceId(row.id));
const runRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY rowid ASC').all(scheduleId);

// ---------------------------------------------------------------------------
// 1. Exact boundary collision — run-now at an un-materialized grid instant
// ---------------------------------------------------------------------------

test('W740 review fix: run-now at an un-materialized grid boundary stays off the recurrence grid; tick twice succeeds, the next grid slot materializes, manual run stays queued/deduped', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId); // defaults: overlapPolicy skip, missed catch_up_once
    assert.deepEqual(gridRows(ctx, schedule.id).map((row) => row.nominal_at), [
      '2026-01-01T09:00:00.000Z', '2026-01-02T09:00:00.000Z', '2026-01-03T09:00:00.000Z',
    ], 'create pre-materializes only the 3 upcoming grid occurrences');

    // Jump to the next un-materialized recurrence grid boundary (Jan 4 09:00).
    ctx.clock.now = T('2026-01-04T09:00:00.000Z');
    const base = `/api/v1/schedules/${schedule.id}/run-now`;
    const admitted = await api(ctx.runtime, 'POST', base, { body: { idempotencyKey: 'probe-key-1' } });
    assert.equal(admitted.status, 202, admitted.text);
    assert.equal(admitted.body.idempotent, false);

    const manual = manualRows(ctx, schedule.id);
    assert.equal(manual.length, 1);
    assert.equal(manual[0].id, admitted.body.occurrenceId);
    assert.equal(manual[0].status, 'queued');
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');

    // Pre-fix this tick threw UNIQUE constraint failed schedule_occurrences.schedule_id, nominal_at
    // and kept throwing forever because the whole tick transaction rolled back.
    let firstTick;
    assert.doesNotThrow(() => { firstTick = ctx.svc.tick(); });
    assert.equal(firstTick.failed, 0, JSON.stringify(firstTick.failures));
    assert.equal(manual[0].nominal_at, '2026-01-04T09:00:00.001Z',
      'a manual nominal on a grid instant is moved 1ms off the infinite grid set');
    assert.notEqual(manual[0].nominal_at, '2026-01-04T09:00:00.000Z', 'pre-fix boundary collision input');
    assert.equal(firstTick.missed, 2);
    const jan4Grid = gridRows(ctx, schedule.id).find((row) => row.nominal_at === '2026-01-04T09:00:00.000Z');
    assert.ok(jan4Grid, 'the boundary grid slot materializes as its own deterministic grid occurrence');
    assert.equal(jan4Grid.id, occurrenceIdFor(schedule.id, '2026-01-04T09:00:00.000Z'));
    assert.notEqual(jan4Grid.id, manual[0].id);
    assert.equal(jan4Grid.status, 'skipped_overlap', 'default overlapPolicy skip honours the queued manual run');
    assert.ok(gridRows(ctx, schedule.id).some((row) => row.nominal_at === '2026-01-05T09:00:00.000Z' && row.status === 'pending'),
      'the next recurrence grid slot is pre-materialized pending');
    assert.ok(manual[0].nominal_at > jan4Grid.nominal_at, 'manual nominal stays ordered after the boundary grid slot');
    assert.equal(manualRows(ctx, schedule.id)[0].status, 'queued', 'manual run is still queued after tick');
    assert.equal(runRows(ctx, schedule.id).filter((run) => run.occurrence_id === manual[0].id).length, 1);

    // A second tick at the same instant must also be safe and idempotent.
    let secondTick;
    assert.doesNotThrow(() => { secondTick = ctx.svc.tick(); });
    assert.equal(secondTick.failed, 0, JSON.stringify(secondTick.failures));
    assert.equal(secondTick.runsQueued, 0);
    assert.equal(manualRows(ctx, schedule.id).length, 1);
    assert.equal(runRows(ctx, schedule.id).filter((run) => run.occurrence_id === manual[0].id).length, 1);

    // Idempotent replay is still 200 with the same occurrence/run and writes nothing.
    const beforeReplay = JSON.stringify(occurrenceRows(ctx, schedule.id));
    const replay = await api(ctx.runtime, 'POST', base, { body: { idempotencyKey: 'probe-key-1' } });
    assert.equal(replay.status, 200, replay.text);
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.occurrenceId, admitted.body.occurrenceId);
    assert.equal(replay.body.runId, admitted.body.runId);
    assert.equal(JSON.stringify(occurrenceRows(ctx, schedule.id)), beforeReplay, 'replay writes no occurrence');
    assert.equal(runRows(ctx, schedule.id).length, 1, 'replay writes no run');
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. Legacy collision safety net — adopt an existing same-nominal row
// ---------------------------------------------------------------------------

test('W740 review fix: a pre-existing manual row that already owns a grid nominal is adopted by tick instead of throwing (legacy-data safety net)', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    const manualId = runNowOccurrenceIdFor(schedule.id, 'idempotency:w740-legacy-collision');
    const at = '2026-01-04T09:00:00.000Z';
    ctx.db.prepare(`INSERT INTO schedule_occurrences
        (id, schedule_id, nominal_at, scheduled_for, status, catch_up, created_at, updated_at, completed_at)
        VALUES (?, ?, ?, ?, 'queued', 0, ?, ?, NULL)`)
      .run(manualId, schedule.id, at, at, at, at);
    ctx.db.prepare(`INSERT INTO schedule_runs
        (id, schedule_id, occurrence_id, attempt, status, idempotency_key, catch_up, requires_approval, queued_at)
        VALUES (?, ?, ?, 1, 'queued', ?, 0, 0, ?)`)
      .run('srun_w740_legacy', schedule.id, manualId, `${manualId}:attempt:1`, at);

    ctx.clock.now = T(at);
    let tick;
    assert.doesNotThrow(() => { tick = ctx.svc.tick(); });
    assert.equal(tick.failed, 0, JSON.stringify(tick.failures));
    assert.equal(tick.missed, 2);
    const atBoundary = occurrenceRows(ctx, schedule.id).filter((row) => row.nominal_at === at);
    assert.equal(atBoundary.length, 1, 'UNIQUE(schedule_id, nominal_at) is not violated');
    assert.equal(atBoundary[0].id, manualId, 'the existing row is adopted for the grid instant');
    assert.equal(atBoundary[0].status, 'queued');
    assert.equal(runRows(ctx, schedule.id).filter((run) => run.occurrence_id === manualId).length, 1);
    assert.ok(gridRows(ctx, schedule.id).some((row) => row.nominal_at === '2026-01-05T09:00:00.000Z' && row.status === 'pending'));
    assert.doesNotThrow(() => ctx.svc.tick());
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 3. Per-schedule tick isolation — one bad schedule must not wedge the rest
// ---------------------------------------------------------------------------

test('W740 review fix: a schedule that throws mid-tick is rolled back to its savepoint while later schedules are still ticked', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const bad = makeSchedule(ctx, projectId, { title: 'W740 bad schedule' });
    const good = makeSchedule(ctx, projectId, { title: 'W740 good schedule' });
    // Make the bad schedule tick first (updated_at ASC).
    ctx.db.prepare('UPDATE schedules SET updated_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', bad.id);
    // Fail its queue transaction after it has already written occurrence status
    // updates and a missed event: those writes must be rolled back with it.
    ctx.db.exec(`CREATE TRIGGER w740_fail_bad_tick BEFORE INSERT ON schedule_runs
      WHEN NEW.schedule_id = '${bad.id}' BEGIN SELECT RAISE(ABORT, 'w740 synthetic tick failure'); END;`);
    const badBefore = JSON.stringify({
      occurrences: occurrenceRows(ctx, bad.id),
      events: ctx.db.prepare('SELECT * FROM schedule_events WHERE schedule_id = ? ORDER BY rowid').all(bad.id),
    });

    ctx.clock.now = T('2026-01-02T09:00:00.000Z');
    let tick;
    assert.doesNotThrow(() => { tick = ctx.svc.tick(); });
    assert.equal(tick.schedules, 2);
    assert.equal(tick.failed, 1, JSON.stringify(tick.failures));
    assert.equal(tick.failures.length, 1);
    assert.equal(tick.failures[0].scheduleId, bad.id);
    assert.equal(typeof tick.failures[0].code, 'string');

    assert.equal(JSON.stringify({
      occurrences: occurrenceRows(ctx, bad.id),
      events: ctx.db.prepare('SELECT * FROM schedule_events WHERE schedule_id = ? ORDER BY rowid').all(bad.id),
    }), badBefore, 'the failed schedule keeps no partial writes');
    assert.equal(runRows(ctx, bad.id).length, 0);
    assert.ok(runRows(ctx, good.id).length >= 1, 'the good schedule was still ticked');
    assert.ok(occurrenceRows(ctx, good.id).some((row) => row.status === 'queued'));

    // Second tick also survives and does not duplicate the good schedule's run.
    const goodRuns = runRows(ctx, good.id).length;
    let again;
    assert.doesNotThrow(() => { again = ctx.svc.tick(); });
    assert.equal(again.failed, 1);
    assert.equal(runRows(ctx, good.id).length, goodRuns);

    // Removing the cause lets the same tick recover the bad schedule.
    ctx.db.exec('DROP TRIGGER w740_fail_bad_tick');
    let recovered;
    assert.doesNotThrow(() => { recovered = ctx.svc.tick(); });
    assert.equal(recovered.failed, 0, JSON.stringify(recovered.failures));
    assert.ok(runRows(ctx, bad.id).length >= 1, 'the previously failing schedule recovers once healthy');
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 4. Cache-Control: no-store on the new read routes and run-now admission
// ---------------------------------------------------------------------------

test('W740 review fix: routing explain/updates plan, schedule history (plain + paged), schedule delivery and run-now 202/200 responses all set Cache-Control: no-store', async () => {
  const ctx = makeRuntime();
  try {
    for (const path of [
      '/api/v1/v7/routing/explain',
      '/api/v1/v7/routing/updates/plan',
    ]) {
      const r = await api(ctx.runtime, 'GET', path);
      assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 400)}`);
      assert.equal(r.headers.get('cache-control'), 'no-store', path);
    }
    const unknown = await api(ctx.runtime, 'GET', '/api/v1/v7/routing/explain?w740_unknown_probe=1');
    assert.equal(unknown.status, 400);
    assert.equal(unknown.body.code, 'routing_explain/unknown_query_field');
    assert.equal(unknown.headers.get('cache-control'), 'no-store');
    assert.equal(unknown.text.includes('w740_unknown_probe'), false,
      'unknown query field is not reflected into the 400 body');

    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    for (const path of [
      `/api/v1/schedules/${schedule.id}/history`,
      `/api/v1/schedules/${schedule.id}/history?limit=1`,
      `/api/v1/schedules/${schedule.id}/delivery`,
    ]) {
      const r = await api(ctx.runtime, 'GET', path);
      assert.equal(r.status, 200, `${path}: ${r.text.slice(0, 400)}`);
      assert.equal(r.headers.get('cache-control'), 'no-store', path);
    }

    const runNow = `/api/v1/schedules/${schedule.id}/run-now`;
    const admitted = await api(ctx.runtime, 'POST', runNow, { body: { idempotencyKey: 'w740-no-store' } });
    assert.equal(admitted.status, 202, admitted.text);
    assert.equal(admitted.headers.get('cache-control'), 'no-store');
    const replay = await api(ctx.runtime, 'POST', runNow, { body: { idempotencyKey: 'w740-no-store' } });
    assert.equal(replay.status, 200, replay.text);
    assert.equal(replay.headers.get('cache-control'), 'no-store');

    const unknownBody = await api(ctx.runtime, 'POST', runNow, {
      body: { idempotencyKey: 'w740-no-store-other', w740UnknownBodyKey: 'sentinel' },
    });
    assert.equal(unknownBody.status, 400);
    assert.equal(unknownBody.body.code, 'schedules/invalid-input');
    assert.equal(unknownBody.headers.get('cache-control'), 'no-store');
    assert.equal(unknownBody.text.includes('w740UnknownBodyKey'), false,
      'unknown body key is not reflected into the 400 body');
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 5. Governance diagnostics GET must never write stop_control_gates
// ---------------------------------------------------------------------------

function governanceFootprint(db) {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((row) => row.name);
  const counts = {};
  for (const name of names) {
    const safe = String(name).replace(/"/g, '""');
    counts[name] = db.prepare(`SELECT COUNT(*) AS c FROM "${safe}"`).get().c;
  }
  const safeAll = (name) => (names.includes(name)
    ? db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()
    : []);
  return JSON.stringify({
    counts,
    gates: safeAll('stop_control_gates'),
    stopSettings: db.prepare("SELECT key, value_json, updated_at FROM workforce_settings WHERE key LIKE 'v7.stopControl.%' ORDER BY key").all(),
    workforceSettings: db.prepare('SELECT key, value_json, updated_at FROM workforce_settings ORDER BY key').all(),
    auditCount: names.includes('audit_events') ? db.prepare('SELECT COUNT(*) AS c FROM audit_events').get().c : null,
  });
}

test('W740 review fix: governance diagnostics GET stays read-only with a missing stop-control state row (fail-closed response, unchanged stop_control_gates)', async () => {
  const ctx = makeRuntime();
  try {
    const pause = await api(ctx.runtime, 'POST', '/api/v1/v7/stop-control/request', {
      body: { kind: 'pause', scope: { type: 'global' }, reason: 'W740 synthetic diagnostics pause' },
    });
    assert.equal(pause.status, 201, pause.text.slice(0, 400));
    const gatesBeforeDelete = ctx.db.prepare('SELECT * FROM stop_control_gates ORDER BY rowid').all();
    assert.ok(gatesBeforeDelete.length > 0, 'the pause installed a gate row');

    ctx.db.prepare('DELETE FROM workforce_settings WHERE key = ?').run(V7_STOP_CONTROL_STATE_KEY);
    const before = governanceFootprint(ctx.db);
    const gatesAtLoss = ctx.db.prepare('SELECT * FROM stop_control_gates ORDER BY rowid').all();

    const res = await api(ctx.runtime, 'GET', GOVERNANCE_DIAGNOSTICS_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 400));
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.body.stopControl.available, false);
    assert.equal(res.body.stopControl.code, 'stop_control/state_corrupt');
    assert.equal(res.body.summary.status, 'degraded');
    assert.equal(res.body.summary.sectionAvailability.stopControl, false);
    assert.equal(res.body.summary.stopControlDisplay, null);
    assert.ok(res.body.findings.some((finding) => finding.code === 'section_unavailable' && finding.section === 'stopControl'));

    const gatesAfter = ctx.db.prepare('SELECT * FROM stop_control_gates ORDER BY rowid').all();
    assert.deepEqual(gatesAfter, gatesAtLoss, 'the diagnostics GET did not install the fail-closed __state_corrupt__ gate');
    assert.equal(gatesAfter.some((row) => row.barrier_id === '__state_corrupt__'), false);
    assert.equal(governanceFootprint(ctx.db), before, 'the diagnostics GET changed no DB row');

    const second = await api(ctx.runtime, 'GET', GOVERNANCE_DIAGNOSTICS_PATH);
    assert.equal(second.status, 200);
    assert.equal(second.body.stopControl.available, false);
    assert.equal(second.body.stopControl.code, 'stop_control/state_corrupt');
    assert.equal(governanceFootprint(ctx.db), before, 'repeated diagnostics GETs still write nothing');
  } finally {
    await closeRuntime(ctx);
  }
});

test('W740 review fix: governance diagnostics GET with a valid but diverged stop-control state row fails closed read-only (no __state_corrupt__ gate write)', async () => {
  const ctx = makeRuntime();
  try {
    const pause = await api(ctx.runtime, 'POST', '/api/v1/v7/stop-control/request', {
      body: { kind: 'pause', scope: { type: 'global' }, reason: 'W740 synthetic divergence pause' },
    });
    assert.equal(pause.status, 201, pause.text.slice(0, 400));
    const revisionOne = ctx.db.prepare('SELECT value_json, updated_at FROM workforce_settings WHERE key = ?')
      .get(V7_STOP_CONTROL_STATE_KEY);
    assert.ok(revisionOne && JSON.parse(revisionOne.value_json).state.revision === 1);

    // Advance the live ledger, then restore the still-valid revision-1 doc. The
    // persisted doc is tamper-valid but diverged from the in-memory snapshot.
    const secondPause = await api(ctx.runtime, 'POST', '/api/v1/v7/stop-control/request', {
      body: { kind: 'cancel', scope: { type: 'global' }, reason: 'W740 synthetic divergence pause two' },
    });
    assert.equal(secondPause.status, 201, secondPause.text.slice(0, 400));
    const live = ctx.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_STOP_CONTROL_STATE_KEY);
    assert.notEqual(live.value_json, revisionOne.value_json);
    ctx.db.prepare('UPDATE workforce_settings SET value_json = ?, updated_at = ? WHERE key = ?')
      .run(revisionOne.value_json, revisionOne.updated_at, V7_STOP_CONTROL_STATE_KEY);

    const before = governanceFootprint(ctx.db);
    const gatesAtDivergence = ctx.db.prepare('SELECT * FROM stop_control_gates ORDER BY rowid').all();

    const res = await api(ctx.runtime, 'GET', GOVERNANCE_DIAGNOSTICS_PATH);
    assert.equal(res.status, 200, res.text.slice(0, 400));
    assert.equal(res.body.stopControl.available, false);
    assert.equal(res.body.stopControl.code, 'stop_control/state_corrupt');
    assert.equal(res.body.summary.status, 'degraded');

    const gatesAfter = ctx.db.prepare('SELECT * FROM stop_control_gates ORDER BY rowid').all();
    assert.deepEqual(gatesAfter, gatesAtDivergence, 'a diverged ledger must not trigger a fail-closed gate write from the GET');
    assert.equal(gatesAfter.some((row) => row.barrier_id === '__state_corrupt__'), false);
    assert.equal(governanceFootprint(ctx.db), before, 'the diagnostics GET changed no DB row');
  } finally {
    await closeRuntime(ctx);
  }
});

// V6.6 B1 — persistent schedules, occurrence ledger, run ledger and HTTP slice.
//
// Every test uses a TEMP SQLite file with all migrations (including
// 0067_v66_schedules) and the real createApp/ScheduleService. No provider,
// network, external write or owner data is used. A deterministic clock is
// injected through createApp({ scheduleNow }) and ScheduleService({ clock }).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { migrate } from '@shall/shall-store';
import {
  occurrenceIdFor, isValidIanaTimeZone, SCHEDULE_TABLES,
} from '../../../packages/shall-product/src/schedules.js';

const T = (value) => Date.parse(value);

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_TEST_ONLY_IDP', 'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
];

function makeRuntime({ clock = '2026-01-01T08:00:00Z', lateGraceMs = 0, ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v66-schedules-'));
  const clockState = { now: T(clock) };
  const options = {
    dbPath: join(dir, 'schedules.db'), dataDir: dir, autoStartScheduler: false,
    scheduleNow: () => clockState.now, ...extra,
  };
  if (lateGraceMs !== undefined) options.scheduleLateGraceMs = lateGraceMs;
  const runtime = createApp(options);
  return {
    runtime, clock: clockState, dir,
    actorId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId,
    orgId: runtime.bootstrap.orgId, tenantId: runtime.bootstrap.tenantId,
    db: runtime.db, svc: runtime.schedules,
  };
}

function closeRuntime(ctx) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx.db.close(); } catch { /* already closed */ }
  rmSync(ctx.dir, { recursive: true, force: true });
}

function baseInput(ctx, extra = {}) {
  return {
    actorId: ctx.actorId, workspaceId: ctx.workspaceId, title: 'Daily synthetic schedule',
    timezone: 'UTC', startsAt: '2026-01-01T09:00:00Z',
    recurrence: { freq: 'daily', hour: 9, minute: 0 }, ...extra,
  };
}

function expectScheduleError(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, 'ScheduleError');
    assert.equal(error.code, code);
    if (status !== undefined) assert.equal(error.status, status);
    return true;
  });
}

async function api(runtime, path, { method = 'GET', body, cookie, headers: extraHeaders } = {}) {
  const headers = { ...(extraHeaders ?? {}) };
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

async function withAuthEnv(overrides, fn) {
  const saved = {};
  for (const key of AUTH_ENV_KEYS) saved[key] = process.env[key];
  try {
    for (const key of AUTH_ENV_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(overrides)) {
      if (value !== undefined) process.env[key] = value;
    }
    return await fn();
  } finally {
    for (const key of AUTH_ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function authEnv() {
  return {
    SHALL_GOOGLE_CLIENT_ID: '1234567890-w207test.apps.googleusercontent.com',
    SHALL_GOOGLE_CLIENT_SECRET: 'w207-test-only-client-secret',
    SHALL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:43167/api/v1/auth/google/callback',
  };
}

function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}

function projectRow(ctx, name = 'Schedules project') {
  const id = `p_w207_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

// ---------------------------------------------------------------------------
// 1. Migration + schema safeguards
// ---------------------------------------------------------------------------

test('V6.6 schedules: 0067 applies on top of all 70 migrations; schema, ledger triggers and ownership are durable', () => {
  const ctx = makeRuntime();
  try {
    const versions = ctx.db.prepare('SELECT version FROM schema_migrations ORDER BY version').all().map((r) => r.version);
    assert.equal(versions.length, 70);
    assert.equal(versions[66], '0067_v66_schedules');
    assert.equal(versions.at(-1), '0071_v8_marketplace_favorites_collections');
    for (const table of SCHEDULE_TABLES) {
      assert.ok(ctx.db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(table), `missing table ${table}`);
    }
    const triggers = ctx.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE '%schedule%'").all().map((r) => r.name);
    for (const name of [
      'trg_schedules_identity_immutable', 'trg_schedules_no_delete',
      'trg_schedule_occurrences_no_delete', 'trg_schedule_runs_no_delete',
      'trg_schedule_events_no_update', 'trg_schedule_events_no_delete',
    ]) assert.ok(triggers.includes(name), `missing trigger ${name}`);
    assert.deepEqual(migrate(ctx.db), [], 're-running migrate is a no-op');

    const created = ctx.svc.create(baseInput(ctx));
    assert.equal(created.status, 'active');
    assert.equal(created.revision, 1);
    assert.equal(created.ownerUserId, ctx.actorId);
    assert.equal(created.workspaceId, ctx.workspaceId);
    assert.equal(created.projectId, null);
    assert.equal(created.timezone, 'UTC');
    assert.equal(created.recurrence.freq, 'daily');
    assert.equal(created.nextOccurrences.length, 3);
    const ids = created.nextOccurrences.map((slot) => slot.occurrenceId);
    assert.equal(new Set(ids).size, 3, 'occurrence ids are unique');
    assert.equal(ids[0], occurrenceIdFor(created.id, created.nextOccurrences[0].nominalAt));
    assert.equal(created.nextOccurrences[0].nominalAt, '2026-01-01T09:00:00.000Z');
    assert.equal(created.nextOccurrences[1].nominalAt, '2026-01-02T09:00:00.000Z');
    assert.equal(created.nextOccurrences[2].nominalAt, '2026-01-03T09:00:00.000Z');
    const occRows = ctx.db.prepare('SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY nominal_at').all(created.id);
    assert.equal(occRows.length, 3);
    assert.ok(occRows.every((row) => row.status === 'pending' && row.catch_up === 0));
    assert.equal(ctx.db.prepare('SELECT COUNT(DISTINCT id) AS n FROM schedule_occurrences').get().n, 3);

    // Soft delete + append-only ledger triggers are enforced even for direct SQL.
    assert.throws(() => ctx.db.exec(`DELETE FROM schedules WHERE id = '${created.id}'`), /soft-delete only/);
    assert.throws(() => ctx.db.exec(`UPDATE schedules SET owner_user_id = 'u_someone_else' WHERE id = '${created.id}'`), /immutable/);
    assert.throws(() => ctx.db.exec(`DELETE FROM schedule_occurrences WHERE schedule_id = '${created.id}'`), /append-only/);
    assert.throws(() => ctx.db.exec(`UPDATE schedule_events SET type = 'tampered' WHERE schedule_id = '${created.id}'`), /append-only/);

    // audit_events mirror: action prefix schedule.<type>, tenant/owner supplied by the service.
    const audit = ctx.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action = 'schedule.created'").get().n;
    assert.equal(audit, 1);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 2. Create/list/update, validation, idempotency
// ---------------------------------------------------------------------------

test('V6.6 schedules: create/list/update validation, deterministic ids, idempotent create and stale-revision rejection', () => {
  const ctx = makeRuntime();
  try {
    const projectId = projectRow(ctx);
    const created = ctx.svc.create(baseInput(ctx));
    assert.equal(created.nextOccurrences[0].occurrenceId, occurrenceIdFor(created.id, '2026-01-01T09:00:00Z'));

    const listed = ctx.svc.list({ actorId: ctx.actorId });
    assert.equal(listed.total, 1);
    assert.equal(listed.items[0].id, created.id);
    const projectBound = ctx.svc.create(baseInput(ctx, { projectId, title: 'Project bound', startsAt: '2026-01-01T10:00:00Z', recurrence: { freq: 'daily', hour: 10, minute: 0 } }));
    assert.equal(projectBound.projectId, projectId);
    assert.equal(projectBound.workspaceId, ctx.workspaceId);
    assert.equal(ctx.svc.list({ actorId: ctx.actorId, projectId }).total, 1);
    assert.equal(ctx.svc.list({ actorId: ctx.actorId, workspaceId: ctx.workspaceId }).total, 2);
    assert.equal(ctx.svc.list({ actorId: ctx.actorId, workspaceId: ctx.workspaceId, state: 'paused' }).total, 0);

    // Idempotent create by (owner, idempotencyKey) returns the same durable row.
    const first = ctx.svc.create(baseInput(ctx, { title: 'Keyed', idempotencyKey: 'w207-key-1', startsAt: '2026-01-02T09:00:00Z' }));
    const second = ctx.svc.create(baseInput(ctx, { title: 'Keyed', idempotencyKey: 'w207-key-1', startsAt: '2026-01-02T09:00:00Z' }));
    assert.equal(second.id, first.id);
    assert.equal(first.deduplicated, false);
    assert.equal(second.deduplicated, true);
    assert.equal(ctx.svc.list({ actorId: ctx.actorId }).total, 3);

    // Update with an expectedRevision optimistic check; timezone change moves the
    // future occurrences to the new zone's 09:00 wall time (EST in January).
    assert.equal(created.revision, 1);
    expectScheduleError(() => ctx.svc.update({
      actorId: ctx.actorId, scheduleId: created.id, expectedRevision: 99, title: 'stale',
    }), 'schedules/stale-revision', 409);
    const updated = ctx.svc.update({
      actorId: ctx.actorId, scheduleId: created.id, expectedRevision: 1,
      title: 'New York daily', timezone: 'America/New_York',
    });
    assert.equal(updated.revision, 2);
    assert.equal(updated.title, 'New York daily');
    assert.equal(updated.timezone, 'America/New_York');
    assert.equal(updated.recurrence.hour, 9, 'wall-clock hour stays explicit across a timezone edit');
    assert.equal(updated.nextOccurrences[0].localNominal, '2026-01-01T09:00:00');
    assert.equal(updated.nextOccurrences[0].nominalAt, '2026-01-01T14:00:00.000Z');
    assert.ok(!updated.nextOccurrences.some((slot) => slot.nominalAt === '2026-01-01T09:00:00.000Z'), 'old rule pending rows are reconciled out');
    const oldRulePending = ctx.db.prepare("SELECT COUNT(*) AS n FROM schedule_occurrences WHERE schedule_id = ? AND nominal_at = '2026-01-01T09:00:00.000Z' AND status = 'pending'").get(created.id).n;
    assert.equal(oldRulePending, 0);

    // Validation errors are structured 400s with a field hint.
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { timezone: 'Mars/Olympus' })), 'schedules/invalid-timezone', 400);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { timezone: '+04:00' })), 'schedules/invalid-timezone', 400);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { recurrence: { freq: 'yearly' } })), 'schedules/invalid-recurrence', 400);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { recurrence: { freq: 'daily', interval: 0 } })), 'schedules/invalid-recurrence', 400);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { recurrence: { freq: 'weekly', daysOfWeek: [] } })), 'schedules/invalid-recurrence', 400);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { quietHours: { start: '25:00', end: '07:00' } })), 'schedules/invalid-quiet-hours', 400);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { expiresAt: '2026-01-01T08:00:00Z' })), 'schedules/invalid-input', 400);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { overlapPolicy: 'replace', actionSafety: 'external_write' })), 'schedules/unsafe-policy', 400);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { overlapPolicy: 'overwrite' })), 'schedules/invalid-input', 400);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { failureMaxRetries: 11 })), 'schedules/invalid-input', 400);
    assert.equal(isValidIanaTimeZone('Asia/Dubai'), true);
    assert.equal(isValidIanaTimeZone('+04:00'), false);
    assert.equal(isValidIanaTimeZone('Not/AZone'), false);
    expectScheduleError(() => ctx.svc.get({ actorId: ctx.actorId, scheduleId: 'sched_missing' }), 'schedules/not-found', 404);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { projectId: 'p_missing' })), 'schedules/project-not-found', 404);
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, { projectId, workspaceId: 'w_wrong' })), 'schedules/workspace-project-mismatch', 409);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 3. Preview: recurrence rules, DST gap/fold, timezone changes, 3 dates
// ---------------------------------------------------------------------------

test('V6.6 schedules: preview computes next three dates with DST gap/fold, monthly clamping, weekly days and hourly intervals', () => {
  const ctx = makeRuntime();
  try {
    const preview = (extra) => ctx.svc.preview({ actorId: ctx.actorId, workspaceId: ctx.workspaceId, ...extra });

    const dstStart = preview({
      timezone: 'America/New_York', recurrence: { freq: 'daily', hour: 9, minute: 0 },
      startsAt: '2026-03-06T14:00:00Z', from: '2026-03-06T14:00:00Z', count: 4,
    });
    assert.deepEqual(dstStart.occurrences.map((slot) => slot.nominalAt), [
      '2026-03-06T14:00:00.000Z', '2026-03-07T14:00:00.000Z',
      '2026-03-08T13:00:00.000Z', '2026-03-09T13:00:00.000Z',
    ]);
    assert.ok(dstStart.occurrences.every((slot) => slot.localNominal.slice(11) === '09:00:00'));

    // Spring-forward gap: 02:30 does not exist on 2026-03-08 in New York and moves
    // forward by the DST gap to 03:30 local (07:30Z).
    const gap = preview({
      timezone: 'America/New_York', recurrence: { freq: 'daily', hour: 2, minute: 30 },
      startsAt: '2026-03-07T07:30:00Z', from: '2026-03-07T07:30:00Z', count: 3,
    });
    assert.deepEqual(gap.occurrences.map((slot) => slot.nominalAt), [
      '2026-03-07T07:30:00.000Z', '2026-03-08T07:30:00.000Z', '2026-03-09T06:30:00.000Z',
    ]);
    assert.deepEqual(gap.occurrences.map((slot) => slot.localNominal.slice(11)), ['02:30:00', '03:30:00', '02:30:00']);
    assert.deepEqual(gap.occurrences.map((slot) => slot.utcOffsetMinutes), [-300, -240, -240]);

    // Fall-back fold: 01:30 happens twice on 2026-11-01; the earlier instant wins.
    const fold = preview({
      timezone: 'America/New_York', recurrence: { freq: 'daily', hour: 1, minute: 30 },
      startsAt: '2026-10-31T05:30:00Z', from: '2026-10-31T05:30:00Z', count: 3,
    });
    assert.deepEqual(fold.occurrences.map((slot) => slot.nominalAt), [
      '2026-10-31T05:30:00.000Z', '2026-11-01T05:30:00.000Z', '2026-11-02T06:30:00.000Z',
    ]);
    assert.deepEqual(fold.occurrences.map((slot) => slot.utcOffsetMinutes), [-240, -240, -300]);
    assert.ok(fold.occurrences.every((slot) => slot.localNominal.slice(11) === '01:30:00'));

    // Weekly: Sunday 2026-01-04; Monday(1) + Wednesday(3) at 09:00.
    const weekly = preview({
      timezone: 'UTC', recurrence: { freq: 'weekly', interval: 1, hour: 9, minute: 0, daysOfWeek: [3, 1] },
      startsAt: '2026-01-04T09:00:00Z', from: '2026-01-04T09:00:00Z', count: 4,
    });
    assert.deepEqual(weekly.occurrences.map((slot) => slot.nominalAt), [
      '2026-01-05T09:00:00.000Z', '2026-01-07T09:00:00.000Z',
      '2026-01-12T09:00:00.000Z', '2026-01-14T09:00:00.000Z',
    ]);
    const biweekly = preview({
      timezone: 'UTC', recurrence: { freq: 'weekly', interval: 2, hour: 9, minute: 0, daysOfWeek: [1] },
      startsAt: '2026-01-04T09:00:00Z', from: '2026-01-04T09:00:00Z', count: 2,
    });
    assert.deepEqual(biweekly.occurrences.map((slot) => slot.nominalAt), ['2026-01-05T09:00:00.000Z', '2026-01-19T09:00:00.000Z']);

    // Monthly on the 31st clamps to the last day of shorter months.
    const monthly = preview({
      timezone: 'UTC', recurrence: { freq: 'monthly', hour: 9, minute: 0, dayOfMonth: 31 },
      startsAt: '2026-01-31T09:00:00Z', from: '2026-01-31T09:00:00Z', count: 4,
    });
    assert.deepEqual(monthly.occurrences.map((slot) => slot.nominalAt), [
      '2026-01-31T09:00:00.000Z', '2026-02-28T09:00:00.000Z',
      '2026-03-31T09:00:00.000Z', '2026-04-30T09:00:00.000Z',
    ]);

    // Hourly is a fixed interval anchored at startsAt.
    const hourly = preview({
      timezone: 'UTC', recurrence: { freq: 'hourly', interval: 6 },
      startsAt: '2026-01-01T10:15:00Z', from: '2026-01-01T10:15:00Z', count: 3,
    });
    assert.deepEqual(hourly.occurrences.map((slot) => slot.nominalAt), [
      '2026-01-01T10:15:00.000Z', '2026-01-01T16:15:00.000Z', '2026-01-01T22:15:00.000Z',
    ]);

    assert.equal(dstStart.count, 4);
    expectScheduleError(() => preview({
      timezone: 'UTC', recurrence: { freq: 'daily', hour: 9 }, startsAt: '2026-01-01T09:00:00Z', count: 11,
    }), 'schedules/invalid-input', 400);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 4. Quiet hours + expiry
// ---------------------------------------------------------------------------

test('V6.6 schedules: quiet hours defer to the window end; expiry drops occurrences and never catches up after expiry', () => {
  const ctx = makeRuntime();
  try {
    const wrapped = ctx.svc.preview({
      actorId: ctx.actorId, workspaceId: ctx.workspaceId, timezone: 'UTC',
      recurrence: { freq: 'daily', hour: 23, minute: 0 }, startsAt: '2026-01-01T23:00:00Z',
      quietHours: { start: '22:00', end: '07:00' }, from: '2026-01-01T00:00:00Z', count: 3,
    });
    assert.deepEqual(wrapped.occurrences.map((slot) => slot.nominalAt), [
      '2026-01-01T23:00:00.000Z', '2026-01-02T23:00:00.000Z', '2026-01-03T23:00:00.000Z',
    ]);
    assert.deepEqual(wrapped.occurrences.map((slot) => slot.scheduledFor), [
      '2026-01-02T07:00:00.000Z', '2026-01-03T07:00:00.000Z', '2026-01-04T07:00:00.000Z',
    ]);
    assert.ok(wrapped.occurrences.every((slot) => slot.quietDeferred === true));

    const daytime = ctx.svc.preview({
      actorId: ctx.actorId, workspaceId: ctx.workspaceId, timezone: 'UTC',
      recurrence: { freq: 'daily', hour: 9, minute: 0 }, startsAt: '2026-01-01T09:00:00Z',
      quietHours: { start: '08:00', end: '10:00' }, from: '2026-01-01T00:00:00Z', count: 2,
    });
    assert.deepEqual(daytime.occurrences.map((slot) => slot.scheduledFor), [
      '2026-01-01T10:00:00.000Z', '2026-01-02T10:00:00.000Z',
    ]);

    // Quiet deferral can push an occurrence past expiry: it must be dropped.
    const quietExpiry = ctx.svc.preview({
      actorId: ctx.actorId, workspaceId: ctx.workspaceId, timezone: 'UTC',
      recurrence: { freq: 'daily', hour: 23, minute: 0 }, startsAt: '2026-01-01T23:00:00Z',
      quietHours: { start: '22:00', end: '07:00' }, expiresAt: '2026-01-03T05:00:00Z',
      from: '2026-01-01T00:00:00Z', count: 3,
    });
    assert.deepEqual(quietExpiry.occurrences.map((slot) => slot.scheduledFor), ['2026-01-02T07:00:00.000Z']);

    // Expiry excludes nominal >= expiresAt from nextOccurrences and drops past-due
    // occurrences as 'expired' when the tick runs after expiry (no catch-up).
    ctx.clock.now = T('2026-01-01T08:00:00Z');
    const expiring = ctx.svc.create(baseInput(ctx, {
      title: 'Expiring', startsAt: '2026-01-01T09:00:00Z', expiresAt: '2026-01-03T09:00:00Z',
    }));
    assert.deepEqual(expiring.nextOccurrences.map((slot) => slot.nominalAt), [
      '2026-01-01T09:00:00.000Z', '2026-01-02T09:00:00.000Z',
    ]);
    ctx.clock.now = T('2026-01-04T10:00:00Z');
    const summary = ctx.svc.tick();
    assert.equal(summary.queued, 0);
    assert.equal(summary.catchUps, 0);
    assert.equal(summary.expired, 2);
    const history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: expiring.id });
    assert.equal(history.runs.length, 0);
    assert.ok(history.occurrences.every((occurrence) => occurrence.status === 'expired'));
    const viewed = ctx.svc.get({ actorId: ctx.actorId, scheduleId: expiring.id });
    assert.equal(viewed.status, 'expired');
    assert.deepEqual(viewed.nextOccurrences, []);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 5. Pause/resume + skip one occurrence
// ---------------------------------------------------------------------------

test('V6.6 schedules: pause freezes dispatch, resume never backfills paused occurrences, skip removes exactly one occurrence', () => {
  const ctx = makeRuntime();
  try {
    const created = ctx.svc.create(baseInput(ctx));
    ctx.clock.now = T('2026-01-01T09:00:00Z');
    let summary = ctx.svc.tick();
    assert.equal(summary.queued, 1);
    let history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    let queuedRun = history.runs.find((run) => run.status === 'queued');
    assert.ok(queuedRun);
    ctx.svc.beginRun({ runId: queuedRun.id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: queuedRun.id, status: 'succeeded', now: ctx.clock.now });
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(history.runs.length, 1);
    assert.equal(history.runs[0].status, 'succeeded');

    ctx.clock.now = T('2026-01-01T10:00:00Z');
    const paused = ctx.svc.pause({ actorId: ctx.actorId, scheduleId: created.id, reason: 'synthetic pause' });
    assert.equal(paused.state, 'paused');
    assert.equal(paused.status, 'paused');
    assert.equal(paused.pauseReason, 'synthetic pause');
    assert.equal(paused.revision, 2);
    // Idempotent pause does not bump the revision again.
    assert.equal(ctx.svc.pause({ actorId: ctx.actorId, scheduleId: created.id }).revision, 2);

    ctx.clock.now = T('2026-01-02T09:00:00Z');
    summary = ctx.svc.tick();
    assert.equal(summary.schedules, 0, 'paused schedules are not ticked');
    assert.equal(summary.queued, 0);
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(history.runs.length, 1, 'no run was created while paused');

    ctx.clock.now = T('2026-01-02T10:00:00Z');
    const resumed = ctx.svc.resume({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(resumed.state, 'active');
    assert.equal(resumed.status, 'active');
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    const pausedOccurrence = history.occurrences.find((occurrence) => occurrence.nominalAt === '2026-01-02T09:00:00.000Z');
    assert.equal(pausedOccurrence.status, 'missed');
    assert.ok(history.events.some((event) => event.type === 'missed' && event.detail.reason === 'paused' && event.occurrenceId === pausedOccurrence.id));
    assert.equal(history.runs.length, 1, 'resume did not catch up the paused occurrence');
    assert.ok(resumed.nextOccurrences.every((slot) => slot.nominalAt > '2026-01-02T10:00:00.000Z'));

    // Tick at the resume instant and at the original paused time: nothing new.
    summary = ctx.svc.tick();
    assert.equal(summary.queued, 0);
    assert.equal(summary.runsQueued, 0);
    assert.equal(ctx.svc.get({ actorId: ctx.actorId, scheduleId: created.id }).nextOccurrences[0].nominalAt, '2026-01-03T09:00:00.000Z');

    ctx.clock.now = T('2026-01-03T09:00:00Z');
    summary = ctx.svc.tick();
    assert.equal(summary.queued, 1);
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(history.runs.length, 2);
    assert.equal(history.runs.filter((run) => run.status === 'queued').length, 1);

    // Skip a future occurrence: it disappears from nextOccurrences and is replaced
    // by the following grid slot; skipping it again is idempotent.
    const viewed = ctx.svc.get({ actorId: ctx.actorId, scheduleId: created.id });
    const toSkip = viewed.nextOccurrences.find((slot) => slot.nominalAt > '2026-01-03T09:00:00.000Z');
    assert.ok(toSkip);
    const skipped = ctx.svc.skip({ actorId: ctx.actorId, scheduleId: created.id, occurrenceId: toSkip.occurrenceId });
    assert.equal(skipped.occurrence.status, 'skipped');
    assert.ok(!skipped.schedule.nextOccurrences.some((slot) => slot.occurrenceId === toSkip.occurrenceId));
    assert.equal(skipped.schedule.nextOccurrences.length, 3);
    const skippedAgain = ctx.svc.skip({ actorId: ctx.actorId, scheduleId: created.id, occurrenceId: toSkip.occurrenceId });
    assert.equal(skippedAgain.occurrence.status, 'skipped');
    assert.equal(skippedAgain.occurrence.completedAt, skipped.occurrence.completedAt);

    // Tick at the skipped occurrence's instant creates no run for it.
    ctx.clock.now = T(toSkip.scheduledFor);
    const beforeSkipTick = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id }).runs.length;
    summary = ctx.svc.tick();
    const afterSkipTick = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(afterSkipTick.runs.filter((run) => run.occurrenceId === toSkip.occurrenceId).length, 0);
    assert.equal(afterSkipTick.runs.length, beforeSkipTick, 'the skipped occurrence produced no run');

    // A running occurrence cannot be skipped; its error names the active state.
    const queuedNow = afterSkipTick.runs.find((run) => run.status === 'queued');
    assert.ok(queuedNow);
    ctx.svc.beginRun({ runId: queuedNow.id, now: ctx.clock.now });
    expectScheduleError(() => ctx.svc.skip({
      actorId: ctx.actorId, scheduleId: created.id, occurrenceId: queuedNow.occurrenceId,
    }), 'schedules/occurrence-not-skippable', 409);
    expectScheduleError(() => ctx.svc.skip({
      actorId: ctx.actorId, scheduleId: created.id, occurrenceId: 'occ_missing',
    }), 'schedules/occurrence-not-found', 404);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 6. Missed-run: at most one safe catch-up, idempotent tick, default grace
// ---------------------------------------------------------------------------

test('V6.6 schedules: after sleep only the latest missed safe occurrence catches up once; re-tick is idempotent', () => {
  const ctx = makeRuntime();
  const graceCtx = makeRuntime({ lateGraceMs: null });
  try {
    const created = ctx.svc.create(baseInput(ctx));
    ctx.clock.now = T('2026-01-01T09:00:00Z');
    let summary = ctx.svc.tick();
    assert.equal(summary.queued, 1);
    let history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    const day1 = history.runs.find((run) => run.status === 'queued');
    ctx.svc.beginRun({ runId: day1.id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: day1.id, status: 'succeeded', now: ctx.clock.now });

    // Simulate sleeping from Jan 1 09:00 to Jan 5 12:00: Jan 2-5 are all overdue.
    ctx.clock.now = T('2026-01-05T12:00:00Z');
    summary = ctx.svc.tick();
    assert.equal(summary.queued, 1, 'at most one catch-up task');
    assert.equal(summary.catchUps, 1);
    assert.equal(summary.missed, 3, 'older missed occurrences are recorded as missed');
    assert.equal(summary.runsQueued, 1);
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    const byNominal = new Map(history.occurrences.map((occurrence) => [occurrence.nominalAt, occurrence]));
    assert.equal(byNominal.get('2026-01-02T09:00:00.000Z').status, 'missed');
    assert.equal(byNominal.get('2026-01-03T09:00:00.000Z').status, 'missed');
    assert.equal(byNominal.get('2026-01-04T09:00:00.000Z').status, 'missed');
    const caughtUp = byNominal.get('2026-01-05T09:00:00.000Z');
    assert.equal(caughtUp.status, 'queued');
    assert.equal(caughtUp.catchUp, true);
    assert.equal(history.runs.length, 2);
    const catchUpRun = history.runs.find((run) => run.status === 'queued');
    assert.equal(catchUpRun.occurrenceId, caughtUp.id);
    assert.equal(catchUpRun.catchUp, true);
    assert.equal(catchUpRun.attempt, 1);
    assert.equal(catchUpRun.idempotencyKey, `${caughtUp.id}:attempt:1`);
    assert.equal(new Set(history.occurrences.map((occurrence) => occurrence.id)).size, history.occurrences.length);
    assert.equal(new Set(history.runs.map((run) => run.idempotencyKey)).size, history.runs.length);

    // The same tick twice: no extra occurrence or run appears.
    const again = ctx.svc.tick();
    assert.equal(again.queued, 0);
    assert.equal(again.runsQueued, 0);
    assert.equal(again.missed, 0);
    const after = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(after.runs.length, history.runs.length);
    assert.equal(after.occurrences.length, history.occurrences.length);
    assert.equal(after.events.filter((event) => event.type === 'queued').length, history.events.filter((event) => event.type === 'queued').length);

    // Default lateGraceMs = 60s: a 30s-late occurrence is normal, not a missed catch-up.
    graceCtx.svc.create(baseInput(graceCtx));
    graceCtx.clock.now = T('2026-01-01T09:00:30Z');
    const graceSummary = graceCtx.svc.tick();
    assert.equal(graceSummary.queued, 1);
    assert.equal(graceSummary.missed, 0);
    assert.equal(graceSummary.catchUps, 0);
    const graceHistory = graceCtx.svc.history({ actorId: graceCtx.actorId, scheduleId: graceCtx.svc.list({ actorId: graceCtx.actorId }).items[0].id });
    assert.equal(graceHistory.runs[0].catchUp, false);
  } finally { closeRuntime(ctx); closeRuntime(graceCtx); }
});

// ---------------------------------------------------------------------------
// 7. External writes: no backlog replay, no automatic retry, no replace
// ---------------------------------------------------------------------------

test('V6.6 schedules: external_write occurrences are never caught up from a sleep backlog, never auto-retried, and cannot use replace overlap', () => {
  const ctx = makeRuntime();
  try {
    expectScheduleError(() => ctx.svc.create(baseInput(ctx, {
      actionSafety: 'external_write', overlapPolicy: 'replace',
    })), 'schedules/unsafe-policy', 400);

    const external = ctx.svc.create(baseInput(ctx, {
      title: 'External write', actionSafety: 'external_write', missedRunPolicy: 'catch_up_once',
      overlapPolicy: 'skip', failurePolicy: 'retry', failureMaxRetries: 1,
    }));
    ctx.clock.now = T('2026-01-01T09:00:00Z');
    let summary = ctx.svc.tick();
    assert.equal(summary.queued, 1);
    assert.equal(summary.catchUps, 0);
    let history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: external.id });
    let run = history.runs.find((entry) => entry.status === 'queued');
    assert.equal(run.requiresApproval, true, 'external write runs carry an explicit approval requirement');
    assert.equal(run.catchUp, false);
    ctx.svc.beginRun({ runId: run.id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: run.id, status: 'succeeded', now: ctx.clock.now });

    // Sleep across three occurrences: all are missed, none is queued.
    ctx.clock.now = T('2026-01-04T12:00:00Z');
    summary = ctx.svc.tick();
    assert.equal(summary.missed, 3);
    assert.equal(summary.queued, 0);
    assert.equal(summary.catchUps, 0);
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: external.id });
    assert.equal(history.runs.length, 1, 'no external write run was created for the backlog');
    for (const nominal of ['2026-01-02T09:00:00.000Z', '2026-01-03T09:00:00.000Z', '2026-01-04T09:00:00.000Z']) {
      assert.equal(history.occurrences.find((occurrence) => occurrence.nominalAt === nominal).status, 'missed');
    }
    assert.equal(ctx.svc.tick().queued, 0, 're-tick does not replay the external write backlog');

    // An on-time external write can be queued; when its run fails, retry policy
    // is suppressed (never auto-replay an external side effect).
    ctx.clock.now = T('2026-01-05T09:00:00Z');
    summary = ctx.svc.tick();
    assert.equal(summary.queued, 1);
    assert.equal(summary.catchUps, 0);
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: external.id });
    run = history.runs.find((entry) => entry.status === 'queued');
    assert.ok(run);
    ctx.svc.beginRun({ runId: run.id, now: ctx.clock.now });
    const failed = ctx.svc.finishRun({ runId: run.id, status: 'failed', error: 'synthetic external failure', now: ctx.clock.now });
    assert.equal(failed.run.status, 'failed');
    assert.equal(failed.occurrence.status, 'failed');
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: external.id });
    assert.equal(history.runs.length, 2, 'initial success + failed on-time run; no automatic retry run');
    assert.ok(history.events.some((event) => event.type === 'retry_suppressed' && event.detail.reason === 'external_write'));
    assert.equal(ctx.svc.get({ actorId: ctx.actorId, scheduleId: external.id }).state, 'active');
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 8. Overlap policies: skip / queue / replace
// ---------------------------------------------------------------------------

test('V6.6 schedules: overlap policies skip, queue and safe replace behave as declared', () => {
  const ctx = makeRuntime({ clock: '2026-01-01T09:00:00Z' });
  try {
    const common = {
      startsAt: '2026-01-01T09:00:00Z', recurrence: { freq: 'hourly', interval: 1 },
    };
    const skip = ctx.svc.create(baseInput(ctx, { ...common, title: 'overlap skip', overlapPolicy: 'skip' }));
    const queue = ctx.svc.create(baseInput(ctx, { ...common, title: 'overlap queue', overlapPolicy: 'queue' }));
    const replace = ctx.svc.create(baseInput(ctx, { ...common, title: 'overlap replace', overlapPolicy: 'replace' }));
    let summary = ctx.svc.tick();
    assert.equal(summary.queued, 3);
    ctx.clock.now = T('2026-01-01T10:00:00Z');
    summary = ctx.svc.tick();
    assert.equal(summary.skippedOverlap, 1);
    assert.equal(summary.superseded, 1);
    assert.equal(summary.queued, 2, 'queue and replace both queue the new occurrence');

    const skipHistory = ctx.svc.history({ actorId: ctx.actorId, scheduleId: skip.id });
    assert.equal(skipHistory.runs.length, 1);
    assert.equal(skipHistory.occurrences.find((occurrence) => occurrence.nominalAt === '2026-01-01T10:00:00.000Z').status, 'skipped_overlap');

    const queueHistory = ctx.svc.history({ actorId: ctx.actorId, scheduleId: queue.id });
    assert.equal(queueHistory.runs.length, 2);
    assert.ok(queueHistory.occurrences.filter((occurrence) => occurrence.nominalAt <= '2026-01-01T10:00:00.000Z').every((occurrence) => occurrence.status === 'queued'));

    const replaceHistory = ctx.svc.history({ actorId: ctx.actorId, scheduleId: replace.id });
    const first = replaceHistory.occurrences.find((occurrence) => occurrence.nominalAt === '2026-01-01T09:00:00.000Z');
    const second = replaceHistory.occurrences.find((occurrence) => occurrence.nominalAt === '2026-01-01T10:00:00.000Z');
    assert.equal(first.status, 'superseded');
    assert.equal(second.status, 'queued');
    assert.equal(replaceHistory.runs.length, 2);
    assert.equal(replaceHistory.runs.find((run) => run.occurrenceId === first.id).status, 'cancelled');
    assert.equal(replaceHistory.runs.find((run) => run.occurrenceId === second.id).status, 'queued');
    assert.ok(replaceHistory.events.some((event) => event.type === 'superseded' && event.detail.policy === 'replace'));
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 9. Failure policies: retry (bounded), pause, skip
// ---------------------------------------------------------------------------

test('V6.6 schedules: failure policies — bounded retry, pause on failure, skip and keep running', () => {
  const ctx = makeRuntime({ clock: '2026-01-01T09:00:00Z' });
  try {
    const common = { startsAt: '2026-01-01T09:00:00Z', recurrence: { freq: 'daily', hour: 9, minute: 0 } };
    const retry = ctx.svc.create(baseInput(ctx, { ...common, title: 'fail retry', failurePolicy: 'retry', failureMaxRetries: 1 }));
    const pause = ctx.svc.create(baseInput(ctx, { ...common, title: 'fail pause', failurePolicy: 'pause' }));
    const skip = ctx.svc.create(baseInput(ctx, { ...common, title: 'fail skip', failurePolicy: 'skip' }));
    const summary = ctx.svc.tick();
    assert.equal(summary.queued, 3);

    const findQueued = (scheduleId) => ctx.svc.history({ actorId: ctx.actorId, scheduleId })
      .runs.find((run) => run.status === 'queued');

    // retry: attempt 1 fails -> attempt 2 queued; attempt 2 fails -> exhausted.
    let run = findQueued(retry.id);
    ctx.svc.beginRun({ runId: run.id, now: ctx.clock.now });
    let finished = ctx.svc.finishRun({ runId: run.id, status: 'failed', error: 'synthetic failure', now: ctx.clock.now });
    assert.equal(finished.occurrence.status, 'queued');
    let history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: retry.id });
    assert.equal(history.runs.filter((entry) => entry.status === 'failed').length, 1);
    const retryRun = history.runs.find((entry) => entry.status === 'queued');
    assert.equal(retryRun.attempt, 2);
    assert.ok(history.events.some((event) => event.type === 'retry_queued' && event.detail.attempt === 2));
    // S-03: the retry carries a persisted nextRetryAt gate and cannot start before it.
    const scheduled = history.events.find((event) => event.type === 'retry_scheduled' && event.detail.retryRunId === retryRun.id);
    assert.ok(scheduled, 'retry_scheduled records the backoff gate');
    assert.ok(Date.parse(scheduled.detail.nextRetryAt) > ctx.clock.now, 'the retry is not immediate');
    expectScheduleError(() => ctx.svc.beginRun({ runId: retryRun.id, now: ctx.clock.now }),
      'schedules/retry-not-due', 409);
    ctx.clock.now = Date.parse(scheduled.detail.nextRetryAt);
    ctx.svc.beginRun({ runId: retryRun.id, now: ctx.clock.now });
    finished = ctx.svc.finishRun({ runId: retryRun.id, status: 'failed', error: 'second synthetic failure', now: ctx.clock.now });
    assert.equal(finished.occurrence.status, 'failed');
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: retry.id });
    assert.equal(history.runs.filter((entry) => entry.attempt === 1 || entry.attempt === 2).length, 2);
    assert.equal(history.runs.filter((entry) => entry.status === 'queued').length, 0, 'no third attempt past failureMaxRetries');
    assert.ok(history.events.some((event) => event.type === 'retries_exhausted'));
    const eventCount = history.events.length;
    const repeated = ctx.svc.finishRun({ runId: retryRun.id, status: 'failed', now: ctx.clock.now });
    assert.equal(repeated.occurrence.status, 'failed');
    assert.equal(ctx.svc.history({ actorId: ctx.actorId, scheduleId: retry.id }).events.length, eventCount, 'terminal finish is idempotent');

    // pause: a failed run pauses the schedule with an explicit pause reason.
    run = findQueued(pause.id);
    ctx.svc.beginRun({ runId: run.id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: run.id, status: 'failed', error: 'synthetic failure', now: ctx.clock.now });
    const paused = ctx.svc.get({ actorId: ctx.actorId, scheduleId: pause.id });
    assert.equal(paused.state, 'paused');
    assert.equal(paused.status, 'paused');
    assert.equal(paused.pauseReason, 'failure_policy');
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: pause.id });
    assert.ok(history.events.some((event) => event.type === 'paused' && event.detail.reason === 'failure_policy'));

    // skip: the failed occurrence stays visible but the schedule keeps running.
    run = findQueued(skip.id);
    ctx.svc.beginRun({ runId: run.id, now: ctx.clock.now });
    ctx.svc.finishRun({ runId: run.id, status: 'failed', error: 'synthetic failure', now: ctx.clock.now });
    const skippedFailure = ctx.svc.get({ actorId: ctx.actorId, scheduleId: skip.id });
    assert.equal(skippedFailure.state, 'active');
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: skip.id });
    assert.equal(history.occurrences.find((occurrence) => occurrence.nominalAt === '2026-01-01T09:00:00.000Z').status, 'failed');

    // Next day: the paused schedule is ignored, the skip schedule queues its next occurrence.
    ctx.clock.now = T('2026-01-02T09:00:00Z');
    const nextDay = ctx.svc.tick();
    assert.equal(nextDay.schedules, 2, 'the retry-policy and skip-policy schedules stay active; the pause-policy one is paused');
    assert.equal(nextDay.queued, 2);
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: skip.id });
    assert.equal(history.runs.find((entry) => entry.occurrenceId !== run.occurrenceId).status, 'queued');
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 9b. Pause freezes started queued runs and retries
// ---------------------------------------------------------------------------

test('V6.6 schedules: pause blocks starting a queued run and suppresses retry creation after a running failure', () => {
  const ctx = makeRuntime({ clock: '2026-01-01T09:00:00Z' });
  try {
    const created = ctx.svc.create(baseInput(ctx, {
      failurePolicy: 'retry', failureMaxRetries: 2, title: 'Paused queue interaction',
    }));
    assert.equal(ctx.svc.tick().queued, 1);
    let history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    const run = history.runs.find((entry) => entry.status === 'queued');
    assert.ok(run);
    ctx.clock.now = T('2026-01-01T09:05:00Z');
    ctx.svc.pause({ actorId: ctx.actorId, scheduleId: created.id });
    expectScheduleError(() => ctx.svc.beginRun({ runId: run.id, now: ctx.clock.now }),
      'schedules/schedule-not-active', 409);

    ctx.svc.resume({ actorId: ctx.actorId, scheduleId: created.id });
    ctx.svc.beginRun({ runId: run.id, now: ctx.clock.now });
    ctx.clock.now = T('2026-01-01T09:06:00Z');
    ctx.svc.pause({ actorId: ctx.actorId, scheduleId: created.id, reason: 'pause while failed run is in flight' });
    const failed = ctx.svc.finishRun({
      runId: run.id, status: 'failed', error: 'synthetic paused failure', now: ctx.clock.now,
    });
    assert.equal(failed.occurrence.status, 'failed');
    history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(history.runs.length, 1, 'no retry run is created while paused');
    assert.ok(history.events.some((event) => event.type === 'retry_suppressed' && event.detail.reason === 'paused'));
    ctx.svc.resume({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id }).runs.length, 1,
      'resume does not resurrect a suppressed retry');
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 10. Soft delete + append-only history
// ---------------------------------------------------------------------------

test('V6.6 schedules: delete is soft, cancels open work, stops future ticks, and history remains readable', () => {
  const ctx = makeRuntime();
  try {
    const created = ctx.svc.create(baseInput(ctx));
    ctx.clock.now = T('2026-01-01T09:00:00Z');
    const firstTick = ctx.svc.tick();
    assert.equal(firstTick.queued, 1);
    ctx.clock.now = T('2026-01-01T10:00:00Z');
    const deleted = ctx.svc.delete({ actorId: ctx.actorId, scheduleId: created.id, reason: 'synthetic delete' });
    assert.equal(deleted.status, 'deleted');
    assert.equal(deleted.state, 'active');
    assert.equal(deleted.deletedAt, '2026-01-01T10:00:00.000Z');
    assert.equal(deleted.deletedBy, ctx.actorId);
    assert.deepEqual(deleted.nextOccurrences, []);
    assert.equal(deleted.revision, 2);

    assert.equal(ctx.svc.list({ actorId: ctx.actorId }).total, 0);
    assert.equal(ctx.svc.list({ actorId: ctx.actorId, includeDeleted: true }).total, 1);
    assert.equal(ctx.svc.list({ actorId: ctx.actorId, state: 'deleted' }).total, 1);
    assert.equal(ctx.svc.get({ actorId: ctx.actorId, scheduleId: created.id }).status, 'deleted');

    let history = ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(history.runs.length, 1);
    assert.equal(history.runs[0].status, 'cancelled');
    assert.ok(history.occurrences.every((occurrence) => ['cancelled', 'pending'].includes(occurrence.status)));
    assert.ok(history.occurrences.some((occurrence) => occurrence.nominalAt === '2026-01-01T09:00:00.000Z' && occurrence.status === 'cancelled'));
    assert.ok(history.events.some((event) => event.type === 'deleted'));
    assert.ok(history.events.some((event) => event.type === 'cancelled' && event.detail.reason === 'schedule_deleted'));

    ctx.clock.now = T('2026-01-02T09:00:00Z');
    const summary = ctx.svc.tick();
    assert.equal(summary.schedules, 0);
    assert.equal(summary.queued, 0);
    assert.equal(ctx.svc.history({ actorId: ctx.actorId, scheduleId: created.id }).runs.length, 1, 'deleted schedule produced no new run');

    const deletedAgain = ctx.svc.delete({ actorId: ctx.actorId, scheduleId: created.id });
    assert.equal(deletedAgain.status, 'deleted');
    assert.equal(deletedAgain.revision, 2, 'idempotent delete does not bump the revision');
    expectScheduleError(() => ctx.svc.update({ actorId: ctx.actorId, scheduleId: created.id, title: 'x' }), 'schedules/deleted', 409);
    expectScheduleError(() => ctx.svc.pause({ actorId: ctx.actorId, scheduleId: created.id }), 'schedules/deleted', 409);
    expectScheduleError(() => ctx.svc.resume({ actorId: ctx.actorId, scheduleId: created.id }), 'schedules/deleted', 409);
    expectScheduleError(() => ctx.svc.skip({ actorId: ctx.actorId, scheduleId: created.id, occurrenceId: 'occ_whatever' }), 'schedules/deleted', 409);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 11. API auth gate, w58 scope, observer denial, cross-tenant isolation
// ---------------------------------------------------------------------------

test('V6.6 schedules API: signed-out 401, owner w58 scopes, observer read-only, cross-tenant 404 and no body identity bypass', async () => {
  await withAuthEnv(authEnv(), async () => {
    const ctx = makeRuntime();
    try {
      const endpoints = [
        ['GET', '/api/v1/schedules'],
        ['POST', '/api/v1/schedules', {}],
        ['POST', '/api/v1/schedules/preview', {}],
        ['GET', '/api/v1/schedules/sched_missing'],
        ['PATCH', '/api/v1/schedules/sched_missing', {}],
        ['POST', '/api/v1/schedules/sched_missing/pause', {}],
        ['POST', '/api/v1/schedules/sched_missing/resume', {}],
        ['POST', '/api/v1/schedules/sched_missing/skip', {}],
        ['DELETE', '/api/v1/schedules/sched_missing'],
        ['GET', '/api/v1/schedules/sched_missing/history'],
      ];
      for (const [method, path, body] of endpoints) {
        const res = await api(ctx.runtime, path, { method, body });
        assert.equal(res.status, 401, `${method} ${path}`);
        assert.equal(res.body.code, 'auth/not-signed-in');
      }

      const ownerCookie = sessionCookie(ctx.runtime, ctx.actorId);
      const project = await api(ctx.runtime, '/api/v1/projects', {
        method: 'POST', cookie: ownerCookie,
        body: { name: 'Schedules project w207', workspaceId: ctx.workspaceId },
      });
      assert.equal(project.status, 201, JSON.stringify(project.body));
      const projectId = project.body.project.id;

      // Preview is a read-only calculation over an authorized project scope.
      const preview = await api(ctx.runtime, '/api/v1/schedules/preview', {
        method: 'POST', cookie: ownerCookie,
        body: {
          projectId, timezone: 'America/New_York',
          recurrence: { freq: 'daily', hour: 9, minute: 0 }, startsAt: '2026-03-06T14:00:00Z',
          from: '2026-03-06T14:00:00Z',
        },
      });
      assert.equal(preview.status, 200, JSON.stringify(preview.body));
      assert.deepEqual(preview.body.preview.occurrences.map((slot) => slot.nominalAt), [
        '2026-03-06T14:00:00.000Z', '2026-03-07T14:00:00.000Z', '2026-03-08T13:00:00.000Z',
      ]);
      const previewBadTz = await api(ctx.runtime, '/api/v1/schedules/preview', {
        method: 'POST', cookie: ownerCookie,
        body: { projectId, timezone: '+04:00', recurrence: { freq: 'daily' }, startsAt: '2026-03-06T14:00:00Z' },
      });
      assert.equal(previewBadTz.status, 400);
      assert.equal(previewBadTz.body.code, 'schedules/invalid-timezone');

      // Project-bound create with projectId only. Caller-supplied identity fields
      // are ignored: owner/workspace/project come from the verified session + DB.
      const created = await api(ctx.runtime, '/api/v1/schedules', {
        method: 'POST', cookie: ownerCookie,
        body: {
          projectId, title: 'API project schedule', timezone: 'UTC',
          recurrence: { freq: 'daily', hour: 9, minute: 0 }, startsAt: '2026-01-01T09:00:00Z',
          actorId: 'u_attacker_supplied', ownerUserId: 'u_attacker_supplied', tenantId: 't_attacker_supplied',
        },
      });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const schedule = created.body.schedule;
      assert.equal(schedule.projectId, projectId);
      assert.equal(schedule.workspaceId, ctx.workspaceId);
      assert.equal(schedule.ownerUserId, ctx.actorId);
      assert.equal(schedule.tenantId, ctx.tenantId);
      assert.equal(schedule.nextOccurrences.length, 3);
      assert.equal(schedule.nextOccurrences[0].occurrenceId, occurrenceIdFor(schedule.id, schedule.nextOccurrences[0].nominalAt));

      const workspaceSchedule = await api(ctx.runtime, '/api/v1/schedules', {
        method: 'POST', cookie: ownerCookie,
        body: {
          workspaceId: ctx.workspaceId, title: 'API workspace schedule', timezone: 'UTC',
          recurrence: { freq: 'daily', hour: 10, minute: 0 }, startsAt: '2026-01-01T10:00:00Z',
        },
      });
      assert.equal(workspaceSchedule.status, 201, JSON.stringify(workspaceSchedule.body));
      assert.equal(workspaceSchedule.body.schedule.projectId, null);

      const listedProject = await api(ctx.runtime, `/api/v1/schedules?projectId=${projectId}`, { cookie: ownerCookie });
      assert.equal(listedProject.status, 200);
      assert.equal(listedProject.body.total, 1);
      assert.equal(listedProject.body.items[0].id, schedule.id);
      const listedWorkspace = await api(ctx.runtime, `/api/v1/schedules?workspaceId=${ctx.workspaceId}`, { cookie: ownerCookie });
      assert.equal(listedWorkspace.status, 200);
      assert.equal(listedWorkspace.body.total, 2);
      assert.equal((await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, { cookie: ownerCookie })).status, 200);
      const historyBefore = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/history`, { cookie: ownerCookie });
      assert.equal(historyBefore.status, 200);
      assert.equal(historyBefore.body.scheduleId, schedule.id);
      assert.ok(Array.isArray(historyBefore.body.occurrences));
      assert.ok(Array.isArray(historyBefore.body.runs));

      const updated = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, {
        method: 'PATCH', cookie: ownerCookie,
        body: { title: 'API updated title', expectedRevision: schedule.revision },
      });
      assert.equal(updated.status, 200, JSON.stringify(updated.body));
      assert.equal(updated.body.schedule.revision, schedule.revision + 1);
      assert.equal(updated.body.schedule.title, 'API updated title');
      const stale = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, {
        method: 'PATCH', cookie: ownerCookie,
        body: { title: 'stale title', expectedRevision: schedule.revision },
      });
      assert.equal(stale.status, 409);
      assert.equal(stale.body.code, 'schedules/stale-revision');

      const paused = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/pause`, {
        method: 'POST', cookie: ownerCookie, body: { reason: 'api test' },
      });
      assert.equal(paused.status, 200);
      assert.equal(paused.body.schedule.state, 'paused');
      const resumed = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/resume`, {
        method: 'POST', cookie: ownerCookie, body: {},
      });
      assert.equal(resumed.status, 200);
      assert.equal(resumed.body.schedule.state, 'active');

      const skipTarget = updated.body.schedule.nextOccurrences[1] || resumed.body.schedule.nextOccurrences[1];
      const skipped = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/skip`, {
        method: 'POST', cookie: ownerCookie, body: { occurrenceId: skipTarget.occurrenceId },
      });
      assert.equal(skipped.status, 200, JSON.stringify(skipped.body));
      assert.equal(skipped.body.occurrence.status, 'skipped');
      const missingSkip = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/skip`, {
        method: 'POST', cookie: ownerCookie, body: { occurrenceId: 'occ_missing' },
      });
      assert.equal(missingSkip.status, 404);
      assert.equal(missingSkip.body.code, 'schedules/occurrence-not-found');

      // Observer: active member of the same org with role observer => read yes, every write no.
      ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run('u_w207_observer', ctx.tenantId, 'w207-observer@example.invalid', 'W207 Observer', 'engineer', 'active');
      ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(ctx.orgId, 'u_w207_observer', 'observer');
      const observerCookie = sessionCookie(ctx.runtime, 'u_w207_observer');

      const observerList = await api(ctx.runtime, `/api/v1/schedules?workspaceId=${ctx.workspaceId}`, { cookie: observerCookie });
      assert.equal(observerList.status, 200);
      assert.equal(observerList.body.total, 2, 'observer sees schedules in its org workspace');
      assert.equal((await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, { cookie: observerCookie })).status, 200);
      assert.equal((await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/history`, { cookie: observerCookie })).status, 200);
      const observerPreview = await api(ctx.runtime, '/api/v1/schedules/preview', {
        method: 'POST', cookie: observerCookie,
        body: { projectId, timezone: 'UTC', recurrence: { freq: 'daily', hour: 9 }, startsAt: '2026-01-01T09:00:00Z' },
      });
      assert.equal(observerPreview.status, 200);
      for (const [method, path, body] of [
        ['POST', '/api/v1/schedules', { projectId, title: 'nope', timezone: 'UTC', recurrence: { freq: 'daily' } }],
        ['PATCH', `/api/v1/schedules/${schedule.id}`, { title: 'nope' }],
        ['POST', `/api/v1/schedules/${schedule.id}/pause`, {}],
        ['POST', `/api/v1/schedules/${schedule.id}/resume`, {}],
        ['POST', `/api/v1/schedules/${schedule.id}/skip`, { occurrenceId: 'occ_x' }],
        ['DELETE', `/api/v1/schedules/${schedule.id}`],
      ]) {
        const res = await api(ctx.runtime, path, { method, cookie: observerCookie, body });
        assert.equal(res.status, 403, `observer ${method} ${path}: ${JSON.stringify(res.body)}`);
        if (path.startsWith(`/api/v1/schedules/${schedule.id}`)) {
          assert.equal(res.body.code, 'schedules/owner-only', `observer ${method} ${path} owner-only code`);
        }
      }

      // Cross-tenant principal: list is empty; every direct id guess is 404 and
      // the owner row is unchanged. No existence oracle is returned.
      const otherTenant = 't_w207_other';
      const otherOrg = 'o_w207_other';
      const otherUser = 'u_w207_other_owner';
      const otherWorkspace = 'w_w207_other';
      ctx.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(otherTenant, 'w207-other-tenant', 'W207 Other Tenant');
      ctx.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(otherOrg, otherTenant, 'W207 Other Org');
      ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run(otherUser, otherTenant, 'w207-other@example.invalid', 'W207 Other Owner', 'org_owner', 'active');
      ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(otherOrg, otherUser, 'org_owner');
      ctx.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(otherWorkspace, otherOrg, 'W207 Other Workspace');
      const otherCookie = sessionCookie(ctx.runtime, otherUser);

      const crossList = await api(ctx.runtime, '/api/v1/schedules', { cookie: otherCookie });
      assert.equal(crossList.status, 200);
      assert.equal(crossList.body.total, 0);
      const crossByWorkspace = await api(ctx.runtime, `/api/v1/schedules?workspaceId=${ctx.workspaceId}`, { cookie: otherCookie });
      assert.equal(crossByWorkspace.status, 404);
      for (const [method, path, body] of [
        ['GET', `/api/v1/schedules/${schedule.id}`],
        ['GET', `/api/v1/schedules/${schedule.id}/history`],
        ['PATCH', `/api/v1/schedules/${schedule.id}`, { title: 'cross-tenant' }],
        ['POST', `/api/v1/schedules/${schedule.id}/pause`, {}],
        ['POST', `/api/v1/schedules/${schedule.id}/resume`, {}],
        ['POST', `/api/v1/schedules/${schedule.id}/skip`, { occurrenceId: 'occ_x' }],
        ['DELETE', `/api/v1/schedules/${schedule.id}`],
      ]) {
        const res = await api(ctx.runtime, path, { method, cookie: otherCookie, body });
        assert.equal(res.status, 404, `cross-tenant ${method} ${path}: ${JSON.stringify(res.body)}`);
      }
      const crossCreate = await api(ctx.runtime, '/api/v1/schedules', {
        method: 'POST', cookie: otherCookie,
        body: { workspaceId: ctx.workspaceId, title: 'cross tenant create', timezone: 'UTC', recurrence: { freq: 'daily' } },
      });
      assert.equal(crossCreate.status, 404);
      const afterAttempts = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, { cookie: ownerCookie });
      assert.equal(afterAttempts.status, 200);
      assert.equal(afterAttempts.body.schedule.revision, skipped.body.schedule.revision, 'no unauthorized mutation changed the owner schedule');
      assert.equal(afterAttempts.body.schedule.state, 'active');

      // Owner delete through the HTTP route is a soft delete; the response is explicit.
      const deleted = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, { method: 'DELETE', cookie: ownerCookie });
      assert.equal(deleted.status, 200);
      assert.equal(deleted.body.deleted, true);
      assert.equal(deleted.body.schedule.status, 'deleted');
      assert.equal((await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, { cookie: ownerCookie })).status, 200);
      const listAfterDelete = await api(ctx.runtime, `/api/v1/schedules?workspaceId=${ctx.workspaceId}`, { cookie: ownerCookie });
      assert.equal(listAfterDelete.body.total, 1);

      // Idempotency-Key header is honoured for a retried POST /schedules.
      const keyBody = {
        workspaceId: ctx.workspaceId, title: 'Header idempotency schedule', timezone: 'UTC',
        recurrence: { freq: 'daily', hour: 11, minute: 0 }, startsAt: '2026-01-01T11:00:00Z',
      };
      const keyedFirst = await api(ctx.runtime, '/api/v1/schedules', {
        method: 'POST', cookie: ownerCookie, body: keyBody, headers: { 'idempotency-key': 'w207-http-key-1' },
      });
      assert.equal(keyedFirst.status, 201);
      const keyedSecond = await api(ctx.runtime, '/api/v1/schedules', {
        method: 'POST', cookie: ownerCookie, body: keyBody, headers: { 'idempotency-key': 'w207-http-key-1' },
      });
      assert.equal(keyedSecond.status, 200);
      assert.equal(keyedSecond.body.schedule.id, keyedFirst.body.schedule.id);
      assert.equal(keyedSecond.body.schedule.deduplicated, true);
    } finally { closeRuntime(ctx); }
  });
});

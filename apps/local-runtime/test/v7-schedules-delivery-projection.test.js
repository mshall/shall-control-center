// V7 B1 — read-only schedule delivery projection.
//
// GET /api/v1/schedules/:id/delivery reports, for one authorized schedule,
// which queued schedule_runs exist and which known server-derived conditions
// currently keep the opt-in ScheduleExecutor from claiming them. It is
// strictly read-only: no tick, no claim, no approval, no prompt, no network.
//
// Every test uses a TEMP SQLite file and the real createApp/ScheduleService.
// No provider, network, external write or owner data is used.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  SCHEDULE_DELIVERY_BLOCKER_CODES, SCHEDULE_DELIVERY_DEFAULT_LIMIT, SCHEDULE_DELIVERY_MAX_LIMIT,
} from '../../../packages/shall-product/src/schedules.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';

const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_TEST_ONLY_IDP', 'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
];

function makeRuntime({ clock = '2026-01-01T08:00:00Z', lateGraceMs = 0, ...extra } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-schedule-delivery-'));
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

async function closeRuntime(ctx) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { await ctx.runtime?.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.db.close(); } catch { /* already closed */ }
  rmSync(ctx.dir, { recursive: true, force: true });
}

function projectRow(ctx, name = 'Delivery projection project') {
  const id = `p_w295_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function createSchedule(ctx, extra = {}) {
  const { projectId, ...rest } = extra;
  return ctx.svc.create({
    actorId: ctx.actorId,
    workspaceId: ctx.workspaceId,
    ...(projectId ? { projectId } : {}),
    title: 'Delivery synthetic schedule',
    timezone: 'UTC',
    startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    ...rest,
  });
}

function zeroBlockers() {
  return Object.fromEntries(SCHEDULE_DELIVERY_BLOCKER_CODES.map((code) => [code, 0]));
}

function deliveryFor(ctx, scheduleId, extra = {}) {
  return ctx.svc.delivery({
    scheduleId, actorId: ctx.actorId, executorEnabled: true, executorTimerActive: true, ...extra,
  });
}

function dbSnapshot(db) {
  const tables = ['schedules', 'schedule_occurrences', 'schedule_runs', 'schedule_events', 'audit_events', 'prompt_runs'];
  const out = {};
  for (const table of tables) out[table] = db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
  return JSON.stringify(out);
}

function expectInvalid(fn, field) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, 'ScheduleError');
    assert.equal(error.code, 'schedules/invalid-input');
    assert.equal(error.status, 400);
    if (field) assert.equal(error.details?.field, field);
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
    SHALL_GOOGLE_CLIENT_ID: '1234567890-w295test.apps.googleusercontent.com',
    SHALL_GOOGLE_CLIENT_SECRET: 'w295-test-only-client-secret',
    SHALL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:43169/api/v1/auth/google/callback',
  };
}

function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}

/** Create project + schedule through the real HTTP API as the authenticated owner. */
async function httpSetup(ctx, { startsAt = DUE } = {}) {
  const ownerCookie = sessionCookie(ctx.runtime, ctx.actorId);
  const projectRes = await api(ctx.runtime, '/api/v1/projects', {
    method: 'POST', cookie: ownerCookie,
    body: { name: 'Delivery API project', workspaceId: ctx.workspaceId },
  });
  assert.equal(projectRes.status, 201, JSON.stringify(projectRes.body));
  const projectId = projectRes.body.project.id;
  const scheduleRes = await api(ctx.runtime, '/api/v1/schedules', {
    method: 'POST', cookie: ownerCookie,
    body: {
      projectId, title: 'Delivery API schedule', timezone: 'UTC',
      recurrence: { freq: 'daily', hour: 9, minute: 0 }, startsAt,
    },
  });
  assert.equal(scheduleRes.status, 201, JSON.stringify(scheduleRes.body));
  const scheduleId = scheduleRes.body.schedule.id;
  return { ownerCookie, projectId, scheduleId, path: `/api/v1/schedules/${scheduleId}/delivery` };
}

// ---------------------------------------------------------------------------
// 1. The default projection: queue facts + executor_disabled, no writes
// ---------------------------------------------------------------------------

test('V7 B1 schedule delivery: queued safe run is executor_disabled by default and every read is side-effect free', () => {
  const ctx = makeRuntime();
  try {
    const projectId = projectRow(ctx);
    const schedule = createSchedule(ctx, { projectId });
    ctx.clock.now = T(DUE);
    const ticked = ctx.svc.tick();
    assert.equal(ticked.runsQueued, 1);

    const snapshotBefore = dbSnapshot(ctx.db);
    const off = ctx.svc.delivery({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(off.readOnly, true);
    assert.equal(off.scheduleId, schedule.id);
    assert.equal(off.status, 'active');
    assert.equal(off.revision, 1);
    assert.equal(off.generatedAt, '2026-01-01T09:00:00.000Z');
    assert.deepEqual(off.executor, { enabled: false, timerActive: false, optInEnv: 'SHALL_SCHEDULE_EXECUTOR' });
    assert.deepEqual(off.counts, { queued: 1, running: 0, succeeded: 0, failed: 0, cancelled: 0 });
    assert.equal(off.queuedRuns.total, 1);
    assert.equal(off.queuedRuns.limit, SCHEDULE_DELIVERY_DEFAULT_LIMIT);
    assert.equal(off.queuedRuns.returned, 1);
    assert.equal(off.queuedRuns.truncated, false);
    const item = off.queuedRuns.items[0];
    assert.equal(item.attempt, 1);
    assert.equal(item.requiresApproval, false);
    assert.equal(item.catchUp, false);
    assert.equal(item.blocked, true);
    assert.deepEqual(item.blockerCodes, ['executor_disabled']);
    assert.equal(item.queuedAt, '2026-01-01T09:00:00.000Z');
    assert.deepEqual(off.blockerCounts, { ...zeroBlockers(), executor_disabled: 1 });

    const enabled = deliveryFor(ctx, schedule.id);
    assert.deepEqual(enabled.executor, { enabled: true, timerActive: true, optInEnv: 'SHALL_SCHEDULE_EXECUTOR' });
    assert.deepEqual(enabled.queuedRuns.items[0].blockerCodes, []);
    assert.equal(enabled.queuedRuns.items[0].blocked, false);
    assert.deepEqual(enabled.blockerCounts, zeroBlockers());

    const noTimer = deliveryFor(ctx, schedule.id, { executorTimerActive: false });
    assert.deepEqual(noTimer.queuedRuns.items[0].blockerCodes, ['executor_timer_inactive']);
    assert.equal(noTimer.queuedRuns.items[0].blocked, true);

    assert.deepEqual(ctx.svc.delivery({ scheduleId: schedule.id, actorId: ctx.actorId }), off,
      'repeated reads are deterministic');
    assert.equal(dbSnapshot(ctx.db), snapshotBefore, 'delivery writes nothing');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs').get().n, 0,
      'no prompt is materialized');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM schedule_runs WHERE status = ?').get('running').n, 0,
      'no run is claimed');

    // No access for a non-member: same not-found answer as a missing schedule.
    assert.throws(
      () => ctx.svc.delivery({ scheduleId: schedule.id, actorId: 'u_w295_stranger' }),
      (error) => error.name === 'ScheduleError' && error.code === 'schedules/not-found' && error.status === 404,
    );
    assert.throws(
      () => ctx.svc.delivery({ scheduleId: 'sched_missing', actorId: ctx.actorId }),
      (error) => error.name === 'ScheduleError' && error.code === 'schedules/not-found' && error.status === 404,
    );
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 2. Blocker vocabulary
// ---------------------------------------------------------------------------

test('V7 B1 schedule delivery: blocker codes reflect approval, pause, expiry, missing target, archive, stop-control and soft delete', () => {
  const ctx = makeRuntime();
  try {
    ctx.clock.now = T(DUE);

    // external_write => requires_approval and approval_required; no approval route exists.
    const pExt = projectRow(ctx, 'delivery approval');
    const ext = createSchedule(ctx, { projectId: pExt, actionSafety: 'external_write', title: 'External write' });
    ctx.svc.tick();
    let d = deliveryFor(ctx, ext.id);
    assert.deepEqual(d.queuedRuns.items[0].blockerCodes, ['approval_required']);
    assert.equal(d.queuedRuns.items[0].requiresApproval, true);
    assert.deepEqual(d.blockerCounts, { ...zeroBlockers(), approval_required: 1 });

    // pause freezes executive claim of a queued run.
    const pPause = projectRow(ctx, 'delivery pause');
    const paused = createSchedule(ctx, { projectId: pPause, title: 'Paused schedule' });
    ctx.svc.tick();
    ctx.svc.pause({ scheduleId: paused.id, actorId: ctx.actorId, reason: 'delivery projection test' });
    d = deliveryFor(ctx, paused.id);
    assert.deepEqual(d.queuedRuns.items[0].blockerCodes, ['schedule_paused']);
    assert.equal(d.status, 'paused');

    // expiry after the run was queued.
    const pExp = projectRow(ctx, 'delivery expiry');
    const expiring = createSchedule(ctx, {
      projectId: pExp, title: 'Expiring schedule', expiresAt: '2026-01-02T00:00:00Z',
    });
    ctx.svc.tick();
    ctx.clock.now = T('2026-01-02T00:00:00Z');
    d = deliveryFor(ctx, expiring.id);
    assert.deepEqual(d.queuedRuns.items[0].blockerCodes, ['schedule_expired']);
    assert.equal(d.status, 'expired');
    ctx.clock.now = T(DUE);

    // workspace-only schedules have no project target; the executor would fail them closed.
    const workspaceOnly = createSchedule(ctx, { title: 'Workspace-only schedule' });
    ctx.svc.tick();
    d = deliveryFor(ctx, workspaceOnly.id);
    assert.deepEqual(d.queuedRuns.items[0].blockerCodes, ['no_project_target']);

    // archived destination project (canonical projects.status).
    const pArchived = projectRow(ctx, 'delivery archived');
    const archived = createSchedule(ctx, { projectId: pArchived, title: 'Archived destination' });
    ctx.svc.tick();
    ctx.db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(pArchived);
    d = deliveryFor(ctx, archived.id);
    assert.deepEqual(d.queuedRuns.items[0].blockerCodes, ['destination_archived']);

    // a global/workspace/project stop-control gate is a claim barrier.
    const pGate = projectRow(ctx, 'delivery stop gate');
    const gated = createSchedule(ctx, { projectId: pGate, title: 'Stop-gated schedule' });
    ctx.svc.tick();
    ctx.db.prepare('INSERT OR REPLACE INTO stop_control_gates (barrier_id, kind, scope_type, scope_id) VALUES (?,?,?,?)')
      .run('barrier_w295_test', 'stop', 'project', pGate);
    d = deliveryFor(ctx, gated.id);
    assert.deepEqual(d.queuedRuns.items[0].blockerCodes, ['stop_control_barrier']);
    ctx.db.prepare('DELETE FROM stop_control_gates WHERE barrier_id = ?').run('barrier_w295_test');

    // defensive: a soft-deleted schedule still holding a queued run is reported as such.
    const pDeleted = projectRow(ctx, 'delivery deleted');
    const deleted = createSchedule(ctx, { projectId: pDeleted, title: 'Soft-deleted schedule' });
    ctx.svc.tick();
    ctx.db.prepare('UPDATE schedules SET deleted_at = ?, deleted_by = ? WHERE id = ?')
      .run('2026-01-01T09:00:00.000Z', ctx.actorId, deleted.id);
    d = deliveryFor(ctx, deleted.id);
    assert.deepEqual(d.queuedRuns.items[0].blockerCodes, ['schedule_deleted']);
    assert.equal(d.status, 'deleted');

    // Global executor off + run-specific blocker are both reported, in vocabulary order.
    d = ctx.svc.delivery({ scheduleId: ext.id, actorId: ctx.actorId });
    assert.deepEqual(d.queuedRuns.items[0].blockerCodes, ['executor_disabled', 'approval_required']);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 3. Bounded limit: default, max, deterministic oldest-first, truncation
// ---------------------------------------------------------------------------

test('V7 B1 schedule delivery: limit is strict and bounded; oldest queued runs first; truncation is explicit', () => {
  const ctx = makeRuntime();
  try {
    const projectId = projectRow(ctx);
    const schedule = createSchedule(ctx, {
      projectId, title: 'Hourly queued', recurrence: { freq: 'hourly', interval: 1 },
      overlapPolicy: 'queue',
    });
    for (const hour of ['09:00:00', '10:00:00', '11:00:00']) {
      ctx.clock.now = T(`2026-01-01T${hour}Z`);
      ctx.svc.tick();
    }
    const history = ctx.svc.history({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(history.runs.filter((run) => run.status === 'queued').length, 3);

    const all = ctx.svc.delivery({ scheduleId: schedule.id, actorId: ctx.actorId });
    assert.equal(all.queuedRuns.limit, SCHEDULE_DELIVERY_DEFAULT_LIMIT);
    assert.equal(all.queuedRuns.total, 3);
    assert.equal(all.queuedRuns.returned, 3);
    assert.equal(all.queuedRuns.truncated, false);
    assert.deepEqual(all.counts, { queued: 3, running: 0, succeeded: 0, failed: 0, cancelled: 0 });
    assert.deepEqual(all.queuedRuns.items.map((item) => item.queuedAt), [
      '2026-01-01T09:00:00.000Z', '2026-01-01T10:00:00.000Z', '2026-01-01T11:00:00.000Z',
    ]);

    const one = ctx.svc.delivery({ scheduleId: schedule.id, actorId: ctx.actorId, query: 'limit=1' });
    assert.equal(one.queuedRuns.limit, 1);
    assert.equal(one.queuedRuns.total, 3);
    assert.equal(one.queuedRuns.returned, 1);
    assert.equal(one.queuedRuns.truncated, true);
    assert.equal(one.queuedRuns.items[0].queuedAt, '2026-01-01T09:00:00.000Z', 'oldest queued run is first');
    assert.deepEqual(one.blockerCounts, { ...zeroBlockers(), executor_disabled: 1 },
      'blockerCounts cover only the returned window');

    const two = ctx.svc.delivery({ scheduleId: schedule.id, actorId: ctx.actorId, query: '?limit=2' });
    assert.equal(two.queuedRuns.returned, 2);
    assert.equal(two.queuedRuns.truncated, true);
    assert.deepEqual(two.queuedRuns.items.map((item) => item.queuedAt), [
      '2026-01-01T09:00:00.000Z', '2026-01-01T10:00:00.000Z',
    ]);

    const max = ctx.svc.delivery({
      scheduleId: schedule.id, actorId: ctx.actorId, query: new URLSearchParams(`limit=${SCHEDULE_DELIVERY_MAX_LIMIT}`),
    });
    assert.equal(max.queuedRuns.limit, SCHEDULE_DELIVERY_MAX_LIMIT);
    assert.equal(max.queuedRuns.returned, 3);

    for (const query of [
      'limit=0', 'limit=51', 'limit=abc', 'limit=1.5', 'limit=-1', 'limit=', 'limit=01',
      'limit=1&limit=2', 'foo=1', 'limit=1&executorEnabled=true', 'actorId=u_attacker',
    ]) {
      expectInvalid(() => ctx.svc.delivery({ scheduleId: schedule.id, actorId: ctx.actorId, query }),
        ['foo=1', 'limit=1&executorEnabled=true', 'actorId=u_attacker'].includes(query) ? 'query' : 'limit');
    }
    expectInvalid(() => ctx.svc.delivery({
      scheduleId: schedule.id, actorId: ctx.actorId, query: 'a=1&b=2&c=3&d=4&e=5',
    }), 'query');
    expectInvalid(() => ctx.svc.delivery({
      scheduleId: schedule.id, actorId: ctx.actorId, query: `limit=${'9'.repeat(600)}`,
    }), 'query');
    expectInvalid(() => ctx.svc.delivery({
      scheduleId: schedule.id, actorId: ctx.actorId, query: { limit: '1' },
    }), 'query');

    // executorEnabled is a server-derived boolean, never a truthy string: the
    // string below does not turn the executor on (it stays disabled -> blocker).
    const stringFlag = ctx.svc.delivery({
      scheduleId: schedule.id, actorId: ctx.actorId, query: 'limit=1', executorEnabled: 'yes',
    });
    assert.equal(stringFlag.executor.enabled, false);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 4. HTTP API: auth through the central gate, strict query, non-GET 404
// ---------------------------------------------------------------------------

test('V7 B1 schedule delivery API: auth 401/200/403/404, non-GET 404, strict query 400, zero mutation', async () => {
  await withAuthEnv(authEnv(), async () => {
    const ctx = makeRuntime();
    try {
      const { ownerCookie, scheduleId, path } = await httpSetup(ctx);

      // Signed-out is 401 before any schedule lookup.
      let r = await api(ctx.runtime, path);
      assert.equal(r.status, 401);
      assert.equal(r.body.code, 'auth/not-signed-in');

      // The handler never ticks: before tick the due pending occurrence is
      // still pending, there is no run/prompt, and the DB snapshot is unchanged.
      ctx.clock.now = T(DUE);
      const beforeAnyTick = dbSnapshot(ctx.db);
      r = await api(ctx.runtime, path, { cookie: ownerCookie });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.readOnly, true);
      assert.deepEqual(r.body.executor, { enabled: false, timerActive: false, optInEnv: 'SHALL_SCHEDULE_EXECUTOR' });
      assert.deepEqual(r.body.queuedRuns, {
        total: 0, limit: SCHEDULE_DELIVERY_DEFAULT_LIMIT, returned: 0, truncated: false, items: [],
      });
      assert.deepEqual(r.body.counts, { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0 });
      assert.deepEqual(r.body.blockerCounts, zeroBlockers());
      assert.equal(dbSnapshot(ctx.db), beforeAnyTick, 'delivery did not tick or write');
      assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs').get().n, 0);

      // Queue one safe run through the normal schedule tick.
      const ticked = ctx.runtime.schedules.tick();
      assert.equal(ticked.runsQueued, 1);
      const snapshot = dbSnapshot(ctx.db);
      const first = await api(ctx.runtime, path, { cookie: ownerCookie });
      assert.equal(first.status, 200);
      assert.equal(first.body.queuedRuns.total, 1);
      assert.deepEqual(first.body.queuedRuns.items[0].blockerCodes, ['executor_disabled']);
      assert.equal(first.body.queuedRuns.items[0].blocked, true);
      const second = await api(ctx.runtime, path, { cookie: ownerCookie });
      assert.deepEqual(second.body, first.body, 'repeated reads are identical');
      assert.equal(dbSnapshot(ctx.db), snapshot, 'delivery wrote nothing');

      // Non-GET is not an endpoint: the owner gets 404 for every other method.
      for (const method of ['POST', 'PATCH', 'PUT', 'DELETE']) {
        r = await api(ctx.runtime, path, {
          method, cookie: ownerCookie, ...(method === 'DELETE' ? {} : { body: {} }),
        });
        assert.equal(r.status, 404, `${method} ${path}: ${JSON.stringify(r.body)}`);
      }

      // Strict query validation: only one bounded integer `limit` is accepted.
      for (const qs of [
        '?limit=0', '?limit=51', '?limit=abc', '?limit=1.5', '?limit=-1', '?limit=',
        '?limit=1&limit=2', '?foo=1', '?actorId=u_attacker', '?executorEnabled=true',
      ]) {
        r = await api(ctx.runtime, `${path}${qs}`, { cookie: ownerCookie });
        assert.equal(r.status, 400, `${qs}: ${JSON.stringify(r.body)}`);
        assert.equal(r.body.code, 'schedules/invalid-input');
      }
      r = await api(ctx.runtime, `${path}?limit=1`, { cookie: ownerCookie });
      assert.equal(r.status, 200);
      assert.equal(r.body.queuedRuns.limit, 1);
      r = await api(ctx.runtime, `${path}?limit=50`, { cookie: ownerCookie });
      assert.equal(r.status, 200);
      assert.equal(r.body.queuedRuns.limit, 50);
      assert.equal(dbSnapshot(ctx.db), snapshot, 'rejected and valid reads wrote nothing');

      // Missing schedule id: 404 from the central gate, no existence oracle.
      r = await api(ctx.runtime, '/api/v1/schedules/sched_missing/delivery', { cookie: ownerCookie });
      assert.equal(r.status, 404);

      // Observer (active org member, read-only role): read 200, writes still 403.
      ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run('u_w295_observer', ctx.tenantId, 'w295-observer@example.invalid',
        'W295 Observer', 'engineer', 'active');
      ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(ctx.orgId, 'u_w295_observer', 'observer');
      const observerCookie = sessionCookie(ctx.runtime, 'u_w295_observer');
      const principalsSnapshot = dbSnapshot(ctx.db);
      r = await api(ctx.runtime, path, { cookie: observerCookie });
      assert.equal(r.status, 200);
      assert.equal(r.body.queuedRuns.total, 1);
      r = await api(ctx.runtime, path, { method: 'POST', cookie: observerCookie, body: {} });
      assert.equal(r.status, 403);

      // Cross-tenant signed-in account: 404 without an existence oracle.
      const otherTenant = 't_w295_other';
      const otherOrg = 'o_w295_other';
      const otherUser = 'u_w295_other_owner';
      const otherWorkspace = 'w_w295_other';
      ctx.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
        .run(otherTenant, 'w295-other-tenant', 'W295 Other Tenant');
      ctx.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
        .run(otherOrg, otherTenant, 'W295 Other Org');
      ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run(otherUser, otherTenant, 'w295-other@example.invalid',
        'W295 Other Owner', 'org_owner', 'active');
      ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
        .run(otherOrg, otherUser, 'org_owner');
      ctx.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
        .run(otherWorkspace, otherOrg, 'W295 Other Workspace');
      const otherCookie = sessionCookie(ctx.runtime, otherUser);
      r = await api(ctx.runtime, path, { cookie: otherCookie });
      assert.equal(r.status, 404);

      assert.equal(dbSnapshot(ctx.db), principalsSnapshot, 'reads and denied attempts wrote nothing');
      const after = ctx.db.prepare('SELECT revision, state, deleted_at FROM schedules WHERE id = ?').get(scheduleId);
      assert.deepEqual({ ...after }, { revision: 1, state: 'active', deleted_at: null });
    } finally { await closeRuntime(ctx); }
  });
});

// ---------------------------------------------------------------------------
// 5. createApp wiring: server-derived executor enabled / timer state
// ---------------------------------------------------------------------------

test('V7 B1 schedule delivery API: reports server-derived executor enabled/timer state from createApp', async () => {
  await withAuthEnv(authEnv(), async () => {
    // autoRunSchedules on, but no schedule tick timer (autoStartScheduler off).
    const off = makeRuntime({ autoRunSchedules: true });
    try {
      const { ownerCookie, path } = await httpSetup(off);
      off.clock.now = T(DUE);
      off.runtime.schedules.tick();
      const r = await api(off.runtime, path, { cookie: ownerCookie });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.executor, { enabled: true, timerActive: false, optInEnv: 'SHALL_SCHEDULE_EXECUTOR' });
      assert.deepEqual(r.body.queuedRuns.items[0].blockerCodes, ['executor_timer_inactive']);
    } finally { await closeRuntime(off); }

    // The real wiring: autoRunSchedules on and the schedule tick timer armed.
    // The schedule starts in the future, so this run only observes the flags.
    const on = makeRuntime({
      autoRunSchedules: true, autoStartScheduler: true, scheduleTickMs: 60_000,
      proactiveScanIntervalMs: 0, v7WatchdogTickMs: 0,
    });
    try {
      const { ownerCookie, path } = await httpSetup(on, { startsAt: '2026-01-02T09:00:00Z' });
      assert.ok(on.runtime.scheduleTickTimer, 'schedule tick timer is armed');
      const r = await api(on.runtime, path, { cookie: ownerCookie });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.executor, { enabled: true, timerActive: true, optInEnv: 'SHALL_SCHEDULE_EXECUTOR' });
      assert.equal(r.body.queuedRuns.total, 0);
      assert.deepEqual(r.body.blockerCounts, zeroBlockers());
      assert.equal(on.db.prepare('SELECT COUNT(*) AS n FROM prompt_runs').get().n, 0);
    } finally { await closeRuntime(on); }
  });
});

// ---------------------------------------------------------------------------
// 6. Static wiring contract
// ---------------------------------------------------------------------------

test('V7 B1 schedule delivery wiring: exactly one additive GET route, server-derived flags, SELECT-only projection', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal((appSource.match(/app\.get\('\/api\/v1\/schedules\/:id\/delivery'/g) ?? []).length, 1,
    'the delivery route is registered exactly once');
  const line = appSource.split('\n').find((entry) => entry.includes("app.get('/api/v1/schedules/:id/delivery'"));
  assert.ok(line.includes('schedules.delivery({'));
  assert.ok(line.includes('autoRunSchedules === true'));
  assert.ok(line.includes('Boolean(scheduleTickTimer)'));
  assert.ok(line.includes('new URL(c.req.url).searchParams'));
  assert.ok(!line.includes('c.req.json'), 'the route has no request body');
  assert.ok(!line.includes('c.req.query('), 'query values are not read individually into flags');

  const source = readFileSync(new URL('../../../packages/shall-product/src/schedules.js', import.meta.url), 'utf8');
  const start = source.indexOf('  delivery(input = {}) {');
  assert.ok(start > 0, 'ScheduleService.delivery exists');
  const end = source.indexOf('\n  // ----- deterministic tick', start);
  const method = source.slice(start, end);
  assert.ok(method.length > 1000);
  for (const forbidden of [
    /\bINSERT\b/, /\bUPDATE\b/, /\bDELETE\b/, /\bfetch\s*\(/, /\bDate\.now\b/,
    /\bMath\.random\b/, /node:http/, /writeFileSync/, /\.run\s*\(/,
  ]) assert.ok(!forbidden.test(method), `delivery must stay read-only: ${String(forbidden)}`);
  assert.ok(method.includes("FROM schedule_runs WHERE schedule_id = ? AND status = 'queued'"));
  assert.ok(method.includes('readOnly: true'));
  assert.ok(method.includes("executorEnabled === true"));
  assert.ok(method.includes("executorTimerActive === undefined"));
});

// W745 F6-SCHEDULE-AUTHZ — schedule mutations are owner-only.
//
// Regression: `/api/v1/schedules/:id` mutations were authorized only by the
// project/workspace write action, so an engineer project writer could PATCH
// actionSafety/instructions, bump the schedule revision, invalidate owner
// approvals and let recurrence ticks / the executor run with
// requires_approval=0. ScheduleService now requires owner_user_id === actorId
// for update/pause/resume/skip/delete (the same identity rule as
// runNow/requestRunNowApproval). Reads stay membership-scoped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const SENTINEL = 'W745-OWNER-AUTHZ-SENTINEL-DO-NOT-RETURN';
const AUTH_ENV_KEYS = [
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'SHALL_TEST_ONLY_IDP', 'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN',
];

function makeRuntime({ clock = '2026-01-01T08:00:00Z' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w745-owner-authz-'));
  const clockState = { now: T(clock) };
  const runtime = createApp({
    dbPath: join(dir, 'owner-authz.db'), dataDir: dir, autoStartScheduler: false,
    scheduleNow: () => clockState.now, scheduleLateGraceMs: 60_000,
  });
  return {
    runtime, clock: clockState, dir,
    actorId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId,
    orgId: runtime.bootstrap.orgId, tenantId: runtime.bootstrap.tenantId,
    db: runtime.db, svc: runtime.schedules,
  };
}

function closeRuntime(ctx) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx.runtime?.scheduleExecutor?.stop?.(); } catch { /* ignore */ }
  try { ctx.runtime?.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.db?.close(); } catch { /* already closed */ }
  rmSync(ctx.dir, { recursive: true, force: true });
}

function addProject(ctx, name = 'W745 owner authz project') {
  const id = `p_w745_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function addMember(ctx, id, orgRole) {
  ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`).run(id, ctx.tenantId, `${id}@example.invalid`, id, 'engineer', 'active');
  ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(ctx.orgId, id, orgRole);
}

function expectScheduleError(fn, code, status) {
  assert.throws(fn, (error) => {
    assert.equal(error.name, 'ScheduleError');
    assert.equal(error.code, code);
    assert.equal(error.status, status);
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
    SHALL_GOOGLE_CLIENT_ID: '1234567890-w745test.apps.googleusercontent.com',
    SHALL_GOOGLE_CLIENT_SECRET: 'w745-test-only-client-secret',
    SHALL_GOOGLE_REDIRECT_URI: 'http://127.0.0.1:43167/api/v1/auth/google/callback',
  };
}

function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}

const scheduleRow = (ctx, id) => ctx.db.prepare('SELECT * FROM schedules WHERE id = ?').get(id);
const scheduleEventsCount = (ctx, id) => Number(ctx.db.prepare(
  'SELECT COUNT(*) AS n FROM schedule_events WHERE schedule_id = ?').get(id).n);
const occurrenceRows = (ctx, id) => JSON.stringify(ctx.db.prepare(
  'SELECT * FROM schedule_occurrences WHERE schedule_id = ? ORDER BY id').all(id));

// ---------------------------------------------------------------------------
// 1. Service-level: every by-id mutation is owner-only; reads are unchanged.
// ---------------------------------------------------------------------------
test('W745 service owner-only: non-owner update/pause/resume/skip/delete are 403 schedules/owner-only and change nothing; reads and owner updates still work', () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const created = ctx.svc.create({
      actorId: ctx.actorId, projectId, title: 'W745 owner external schedule',
      instructions: `Owner instructions ${SENTINEL}`, timezone: 'UTC', startsAt: DUE,
      recurrence: { freq: 'daily', hour: 9, minute: 0 }, actionSafety: 'external_write',
    });
    addMember(ctx, 'u_w745_service_writer', 'engineer');
    addMember(ctx, 'u_w745_service_observer', 'observer');
    const occurrenceId = created.nextOccurrences[0].occurrenceId;

    // Reads stay membership-scoped for every role (existing observer behaviour).
    for (const reader of ['u_w745_service_writer', 'u_w745_service_observer']) {
      assert.equal(ctx.svc.get({ actorId: reader, scheduleId: created.id }).id, created.id);
      assert.equal(ctx.svc.history({ actorId: reader, scheduleId: created.id }).scheduleId, created.id);
      assert.ok(ctx.svc.list({ actorId: reader, projectId }).items.some((item) => item.id === created.id));
      assert.equal(ctx.svc.delivery({ actorId: reader, scheduleId: created.id }).scheduleId, created.id);
    }

    const before = scheduleRow(ctx, created.id);
    const eventsBefore = scheduleEventsCount(ctx, created.id);
    const occurrencesBefore = occurrenceRows(ctx, created.id);
    const attempts = (actorId) => [
      ['update actionSafety', () => ctx.svc.update({ actorId, scheduleId: created.id, actionSafety: 'safe', expectedRevision: before.revision })],
      ['update title', () => ctx.svc.update({ actorId, scheduleId: created.id, title: 'W745 non-owner edit', expectedRevision: before.revision })],
      ['update instructions', () => ctx.svc.update({ actorId, scheduleId: created.id, instructions: 'W745 NON-OWNER INSTRUCTIONS', expectedRevision: before.revision })],
      ['pause', () => ctx.svc.pause({ actorId, scheduleId: created.id, expectedRevision: before.revision })],
      ['resume', () => ctx.svc.resume({ actorId, scheduleId: created.id, expectedRevision: before.revision })],
      ['skip', () => ctx.svc.skip({ actorId, scheduleId: created.id, occurrenceId, expectedRevision: before.revision })],
      ['delete', () => ctx.svc.delete({ actorId, scheduleId: created.id, expectedRevision: before.revision })],
    ];
    for (const actorId of ['u_w745_service_writer', 'u_w745_service_observer']) {
      for (const [label, attempt] of attempts(actorId)) {
        expectScheduleError(attempt, 'schedules/owner-only', 403);
        assert.equal(scheduleRow(ctx, created.id).revision, before.revision, `${label} by ${actorId} must not bump the revision`);
      }
    }
    const after = scheduleRow(ctx, created.id);
    assert.deepEqual(after, before, 'refused non-owner mutations left every schedule column unchanged');
    assert.equal(after.action_safety, 'external_write');
    assert.equal(after.revision, 1);
    assert.equal(after.deleted_at, null);
    assert.equal(scheduleEventsCount(ctx, created.id), eventsBefore, 'no refused mutation appended a schedule event');
    assert.equal(occurrenceRows(ctx, created.id), occurrencesBefore, 'no refused mutation cancelled/changed an occurrence');

    // Non-members keep the indistinct 404 (no existence oracle).
    expectScheduleError(() => ctx.svc.update({ actorId: 'u_w745_not_a_member', scheduleId: created.id, title: 'x' }), 'schedules/not-found', 404);
    expectScheduleError(() => ctx.svc.delete({ actorId: 'u_w745_not_a_member', scheduleId: created.id }), 'schedules/not-found', 404);

    // The owner can still update; the revision increments exactly once.
    const updated = ctx.svc.update({
      actorId: ctx.actorId, scheduleId: created.id, title: 'W745 owner edited',
      expectedRevision: before.revision,
    });
    assert.equal(updated.revision, before.revision + 1);
    assert.equal(updated.title, 'W745 owner edited');
    assert.equal(updated.actionSafety, 'external_write');
    assert.equal(updated.instructions, `Owner instructions ${SENTINEL}`);
  } finally { closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 2. HTTP loopback auth: writer + observer 403 fixed code, owner-only edits,
//    owner-approved plan is invalidated only by the owner's own update.
// ---------------------------------------------------------------------------
test('W745 HTTP owner-only: engineer writer + observer read but every mutation is 403 schedules/owner-only; only the owner update bumps revision / invalidates an approved plan', async () => {
  await withAuthEnv(authEnv(), async () => {
    const ctx = makeRuntime();
    try {
      const ownerCookie = sessionCookie(ctx.runtime, ctx.actorId);
      const proj = await api(ctx.runtime, '/api/v1/projects', {
        method: 'POST', cookie: ownerCookie,
        body: { name: 'W745 owner authz project', workspaceId: ctx.workspaceId },
      });
      assert.equal(proj.status, 201, JSON.stringify(proj.body));
      const projectId = proj.body.project.id;

      const createdRes = await api(ctx.runtime, '/api/v1/schedules', {
        method: 'POST', cookie: ownerCookie,
        body: {
          projectId, title: 'W745 owner external schedule',
          instructions: `Synthetic ${SENTINEL}`, timezone: 'UTC', startsAt: DUE,
          recurrence: { freq: 'daily', hour: 9, minute: 0 }, actionSafety: 'external_write',
        },
      });
      assert.equal(createdRes.status, 201, JSON.stringify(createdRes.body));
      const schedule = createdRes.body.schedule;
      assert.equal(schedule.actionSafety, 'external_write');
      assert.equal(schedule.revision, 1);

      addMember(ctx, 'u_w745_http_writer', 'engineer');
      addMember(ctx, 'u_w745_http_observer', 'observer');
      const writerCookie = sessionCookie(ctx.runtime, 'u_w745_http_writer');
      const observerCookie = sessionCookie(ctx.runtime, 'u_w745_http_observer');

      // Existing read access is unchanged for writer and observer members.
      for (const cookie of [writerCookie, observerCookie]) {
        const got = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, { cookie });
        assert.equal(got.status, 200, JSON.stringify(got.body));
        const history = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/history`, { cookie });
        assert.equal(history.status, 200, JSON.stringify(history.body));
        const listed = await api(ctx.runtime, `/api/v1/schedules?projectId=${projectId}`, { cookie });
        assert.equal(listed.status, 200);
        assert.ok(listed.body.items.some((item) => item.id === schedule.id));
      }

      const rowBefore = scheduleRow(ctx, schedule.id);
      const eventsBefore = scheduleEventsCount(ctx, schedule.id);
      const occurrencesBefore = occurrenceRows(ctx, schedule.id);
      const skipTarget = schedule.nextOccurrences[0].occurrenceId;
      const mutations = [
        ['PATCH actionSafety safe', 'PATCH', `/api/v1/schedules/${schedule.id}`, { actionSafety: 'safe', expectedRevision: schedule.revision }],
        ['PATCH title', 'PATCH', `/api/v1/schedules/${schedule.id}`, { title: 'W745 non-owner edit', expectedRevision: schedule.revision }],
        ['PATCH instructions', 'PATCH', `/api/v1/schedules/${schedule.id}`, { instructions: 'W745 NON-OWNER INSTRUCTIONS', expectedRevision: schedule.revision }],
        ['POST update alias', 'POST', `/api/v1/schedules/${schedule.id}/update`, { title: 'W745 alias edit', expectedRevision: schedule.revision }],
        ['POST pause', 'POST', `/api/v1/schedules/${schedule.id}/pause`, { reason: 'non-owner pause' }],
        ['POST resume', 'POST', `/api/v1/schedules/${schedule.id}/resume`, {}],
        ['POST skip', 'POST', `/api/v1/schedules/${schedule.id}/skip`, { occurrenceId: skipTarget }],
        ['DELETE', 'DELETE', `/api/v1/schedules/${schedule.id}`, undefined],
      ];
      for (const [who, cookie] of [['writer', writerCookie], ['observer', observerCookie]]) {
        for (const [label, method, path, body] of mutations) {
          const res = await api(ctx.runtime, path, { method, cookie, body });
          assert.equal(res.status, 403, `${who} ${label}: ${JSON.stringify(res.body)}`);
          assert.equal(res.body.code, 'schedules/owner-only', `${who} ${label}: ${JSON.stringify(res.body)}`);
        }
      }
      const rowAfter = scheduleRow(ctx, schedule.id);
      assert.deepEqual(rowAfter, rowBefore, 'refused non-owner HTTP mutations left every schedule column unchanged');
      assert.equal(rowAfter.action_safety, 'external_write');
      assert.equal(rowAfter.revision, 1);
      assert.equal(rowAfter.title, 'W745 owner external schedule');
      assert.equal(rowAfter.instructions, `Synthetic ${SENTINEL}`);
      assert.equal(rowAfter.deleted_at, null);
      assert.equal(scheduleEventsCount(ctx, schedule.id), eventsBefore, 'no refused mutation appended a schedule event');
      assert.equal(occurrenceRows(ctx, schedule.id), occurrencesBefore, 'no refused mutation changed an occurrence');

      // A non-member keeps 404 (same as the central gate's indistinct not-found).
      ctx.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
        VALUES (?,?,?,?,?,?)`).run('u_w745_http_outsider', ctx.tenantId, 'w745-outside@example.invalid',
        'W745 Outsider', 'engineer', 'active');
      const outsiderCookie = sessionCookie(ctx.runtime, 'u_w745_http_outsider');
      const outsiderPatch = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, {
        method: 'PATCH', cookie: outsiderCookie, body: { title: 'W745 outsider edit' },
      });
      assert.equal(outsiderPatch.status, 404, JSON.stringify(outsiderPatch.body));
      assert.deepEqual(scheduleRow(ctx, schedule.id), rowBefore);

      // Only the owner's own edit may invalidate an approved plan. A writer's
      // refused PATCH leaves the approval and the schedule plan intact.
      const requested = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/approval-request`, {
        method: 'POST', cookie: ownerCookie, body: {},
      });
      assert.equal(requested.status, 201, JSON.stringify(requested.body));
      const approvalId = requested.body.approvalId;
      const decided = await api(ctx.runtime, `/api/v1/approvals/${approvalId}/decide`, {
        method: 'POST', cookie: ownerCookie, body: { decision: 'approved' },
      });
      assert.equal(decided.status, 200, JSON.stringify(decided.body));

      const writerAfterApproval = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, {
        method: 'PATCH', cookie: writerCookie,
        body: { actionSafety: 'safe', instructions: 'W745 post-approval non-owner edit' },
      });
      assert.equal(writerAfterApproval.status, 403, JSON.stringify(writerAfterApproval.body));
      assert.equal(writerAfterApproval.body.code, 'schedules/owner-only');
      assert.equal(scheduleRow(ctx, schedule.id).revision, 1, 'the writer did not bump the revision');
      const approvalRow = ctx.db.prepare('SELECT * FROM approvals WHERE id = ?').get(approvalId);
      assert.equal(approvalRow.status, 'approved');
      assert.equal(approvalRow.requested_by, ctx.actorId);
      assert.equal(approvalRow.decided_by, ctx.actorId);

      // The owner approval is still bound to the unchanged plan and is usable once.
      const runNow = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/run-now`, {
        method: 'POST', cookie: ownerCookie,
        body: { approvalId, idempotencyKey: 'w745-owner-approved' },
      });
      assert.equal(runNow.status, 202, JSON.stringify(runNow.body));
      assert.equal(runNow.body.requiresApproval, true);
      assert.equal(ctx.db.prepare(
        "SELECT COUNT(*) AS n FROM schedule_events WHERE schedule_id = ? AND type = 'run_now_approval_consumed'",
      ).get(schedule.id).n, 1);

      // Owner can still update after the refused non-owner attempts.
      const ownerUpdate = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}`, {
        method: 'PATCH', cookie: ownerCookie,
        body: { title: 'W745 owner edited', expectedRevision: 1 },
      });
      assert.equal(ownerUpdate.status, 200, JSON.stringify(ownerUpdate.body));
      assert.equal(ownerUpdate.body.schedule.revision, 2);
      assert.equal(ownerUpdate.body.schedule.title, 'W745 owner edited');

      // Owner-induced revision bump invalidates a fresh approval: the same
      // writer edit that would have done so is refused (403, no revision bump).
      const secondRes = await api(ctx.runtime, '/api/v1/schedules', {
        method: 'POST', cookie: ownerCookie,
        body: {
          projectId, title: 'W745 owner invalidation schedule',
          instructions: 'W745 second synthetic plan', timezone: 'UTC', startsAt: DUE,
          recurrence: { freq: 'daily', hour: 11, minute: 0 }, actionSafety: 'external_write',
        },
      });
      assert.equal(secondRes.status, 201, JSON.stringify(secondRes.body));
      const second = secondRes.body.schedule;
      const requested2 = await api(ctx.runtime, `/api/v1/schedules/${second.id}/approval-request`, {
        method: 'POST', cookie: ownerCookie, body: {},
      });
      assert.equal(requested2.status, 201, JSON.stringify(requested2.body));
      const approvalId2 = requested2.body.approvalId;
      const decided2 = await api(ctx.runtime, `/api/v1/approvals/${approvalId2}/decide`, {
        method: 'POST', cookie: ownerCookie, body: { decision: 'approved' },
      });
      assert.equal(decided2.status, 200, JSON.stringify(decided2.body));
      const writer2 = await api(ctx.runtime, `/api/v1/schedules/${second.id}`, {
        method: 'PATCH', cookie: writerCookie, body: { instructions: 'W745 non-owner invalidation attempt' },
      });
      assert.equal(writer2.status, 403, JSON.stringify(writer2.body));
      assert.equal(writer2.body.code, 'schedules/owner-only');
      assert.equal(scheduleRow(ctx, second.id).revision, 1);
      const ownerEdit2 = await api(ctx.runtime, `/api/v1/schedules/${second.id}`, {
        method: 'PATCH', cookie: ownerCookie, body: { instructions: 'W745 owner changed the plan' },
      });
      assert.equal(ownerEdit2.status, 200, JSON.stringify(ownerEdit2.body));
      assert.equal(ownerEdit2.body.schedule.revision, 2);
      const stale = await api(ctx.runtime, `/api/v1/schedules/${second.id}/run-now`, {
        method: 'POST', cookie: ownerCookie,
        body: { approvalId: approvalId2, idempotencyKey: 'w745-stale-after-owner-edit' },
      });
      assert.equal(stale.status, 409, JSON.stringify(stale.body));
      assert.equal(stale.body.code, 'schedules/approval-plan-mismatch');
      assert.equal(ctx.db.prepare(
        "SELECT COUNT(*) AS n FROM schedule_events WHERE schedule_id = ? AND type = 'run_now_approval_consumed'",
      ).get(second.id).n, 0, 'the invalidated approval was not consumed');

      // Create still works for a project writer: the creator owns that schedule.
      // The instance owner is not that schedule's owner, so owner-only applies
      // to the persisted ownerUserId, not to the instance-owner flag.
      const writerCreated = await api(ctx.runtime, '/api/v1/schedules', {
        method: 'POST', cookie: writerCookie,
        body: {
          projectId, title: 'W745 writer-owned schedule', timezone: 'UTC', startsAt: DUE,
          recurrence: { freq: 'daily', hour: 13, minute: 0 },
        },
      });
      assert.equal(writerCreated.status, 201, JSON.stringify(writerCreated.body));
      const writerSchedule = writerCreated.body.schedule;
      assert.equal(writerSchedule.ownerUserId, 'u_w745_http_writer');
      const writerOwnEdit = await api(ctx.runtime, `/api/v1/schedules/${writerSchedule.id}`, {
        method: 'PATCH', cookie: writerCookie, body: { title: 'W745 writer edited own schedule' },
      });
      assert.equal(writerOwnEdit.status, 200, JSON.stringify(writerOwnEdit.body));
      assert.equal(writerOwnEdit.body.schedule.revision, 2);
      const instanceOwnerEdit = await api(ctx.runtime, `/api/v1/schedules/${writerSchedule.id}`, {
        method: 'PATCH', cookie: ownerCookie, body: { title: 'W745 instance owner edit' },
      });
      assert.equal(instanceOwnerEdit.status, 403, JSON.stringify(instanceOwnerEdit.body));
      assert.equal(instanceOwnerEdit.body.code, 'schedules/owner-only');
      assert.equal(scheduleRow(ctx, writerSchedule.id).title, 'W745 writer edited own schedule');
      assert.equal(scheduleRow(ctx, writerSchedule.id).revision, 2);
    } finally { closeRuntime(ctx); }
  });
});

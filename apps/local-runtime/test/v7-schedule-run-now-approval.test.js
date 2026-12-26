// V7 B1 — owner approval workflow for the explicit schedule manual run-now
// (requires_approval / action_safety external_write).
//
// Temp SQLite through all migrations + real createApp / ScheduleService /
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
import { isRunNowOccurrenceId } from '../../../packages/shall-product/src/schedules.js';
import {
  scheduleRunApprovalPayload, scheduleRunApprovalPayloadHash,
} from '../../../packages/shall-product/src/scheduleApproval.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const SENTINEL = 'W741-APPROVAL-SENTINEL-PROMPT-CONTENT-DO-NOT-RETURN';
const APPROVAL_ID_RE = /^ap_[0-9a-f]{16}$/;

function makeRuntime({
  clock = '2026-01-01T08:00:00Z', autoRunSchedules = false,
  autoStartScheduler = false, extraOptions = {}, schedulerOptions = {},
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w741-approval-'));
  const clockState = { now: T(clock) };
  const workerState = { calls: [] };
  const workerFn = async (run) => {
    workerState.calls.push({ id: run.id, promptText: run.prompt_text, title: run.title });
    return { status: 'completed', output: 'synthetic fixture output' };
  };
  const runtime = createApp({
    localAIAdmissionMode: 'off', /* W887: this suite injects a deterministic stub prompt worker and makes no local-model call; local-AI admission is out of scope */
    dbPath: join(dir, 'approval.db'), dataDir: dir,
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

function addProject(ctx, name = 'W741 approval project') {
  const id = `p_w741_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function makeSchedule(ctx, projectId, extra = {}) {
  return ctx.svc.create({
    actorId: ctx.actorId,
    ...(projectId ? { projectId } : { workspaceId: ctx.workspaceId }),
    title: 'W741 approval schedule',
    instructions: `Synthetic approved instructions ${SENTINEL}`,
    timezone: 'UTC', startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    actionSafety: 'external_write',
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
const approvalRow = (ctx, id) => ctx.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
const markerIdFor = (approvalId) => `sevt_srac_${approvalId}`;
const markerRow = (ctx, approvalId) => ctx.db.prepare('SELECT * FROM schedule_events WHERE id = ?').get(markerIdFor(approvalId));
const markerCount = (ctx) => ctx.db.prepare("SELECT COUNT(*) AS c FROM schedule_events WHERE type = 'run_now_approval_consumed'").get().c;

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

const requestApproval = (ctx, scheduleId, body = {}) => api(ctx.runtime,
  `/api/v1/schedules/${scheduleId}/approval-request`, { method: 'POST', body });
const decideApproval = (ctx, approvalId, decision, cookie = null) => api(ctx.runtime,
  `/api/v1/approvals/${approvalId}/decide`, { method: 'POST', body: { decision }, cookie });
const runNowWith = (ctx, scheduleId, body = {}) => api(ctx.runtime,
  `/api/v1/schedules/${scheduleId}/run-now`, { method: 'POST', body });
const assertNoMarkers = (ctx, message = 'no approval consumption marker was written') => assert.equal(markerCount(ctx), 0, message);

// ---------------------------------------------------------------------------
// 1. Happy path: request → existing decide route → run-now consumes once
// ---------------------------------------------------------------------------
test('V7 approval run-now: request → owner approve → run-now consumes the approval once and queues one requires_approval run; approve alone queues nothing', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    const rowBefore = ctx.db.prepare('SELECT * FROM schedules WHERE id = ?').get(schedule.id);
    assert.equal(rowBefore.action_safety, 'external_write');
    assert.equal(rowBefore.revision, 1);
    assert.equal(runRows(ctx, schedule.id).length, 0);

    const created = await requestApproval(ctx, schedule.id, { ttlMs: 300_000 });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const approvalId = created.body.approvalId;
    assert.match(approvalId, APPROVAL_ID_RE);
    assert.equal(created.body.kind, 'schedule.run_now');
    assert.equal(created.body.scope, 'project');
    assert.equal(created.body.scopeId, projectId);
    assert.equal(created.body.status, 'pending');
    assert.equal(created.body.payloadHash, scheduleRunApprovalPayloadHash(rowBefore));
    assert.deepEqual(created.body.payload, scheduleRunApprovalPayload(rowBefore));
    assert.equal(JSON.stringify(created.body).includes(SENTINEL), false, 'response never echoes prompt content');
    const stored = approvalRow(ctx, approvalId);
    assert.equal(stored.status, 'pending');
    assert.equal(stored.requested_by, ctx.actorId);
    assert.equal(stored.scope, 'project');
    assert.equal(stored.scope_id, projectId);
    assert.equal(stored.payload_hash, created.body.payloadHash);
    assert.ok(Date.parse(stored.expires_at) > ctx.clock.now);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM schedule_events WHERE schedule_id = ? AND type = 'run_now_approval_requested'").get(schedule.id).c, 1);
    assert.equal(runRows(ctx, schedule.id).length, 0, 'request alone queues nothing');
    assert.equal(manualOccurrences(ctx, schedule.id).length, 0);
    assert.equal(promptRows(ctx, projectId).length, 0);

    // The existing approvals inbox read shows the pending request.
    const listed = await api(ctx.runtime, '/api/v1/approvals?status=pending');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.approvals.some((a) => a.id === approvalId), true);

    // No approvalId → the pre-existing fixed refusal.
    let res = await runNowWith(ctx, schedule.id, { idempotencyKey: 'w741-no-approval' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-required');
    assert.equal(runRows(ctx, schedule.id).length, 0);

    // Owner approves through the EXISTING approval decide route.
    const decided = await decideApproval(ctx, approvalId, 'approved');
    assert.equal(decided.status, 200, JSON.stringify(decided.body));
    assert.equal(decided.body.status, 'approved');
    assert.equal(approvalRow(ctx, approvalId).status, 'approved');
    assert.equal(approvalRow(ctx, approvalId).decided_by, ctx.actorId);
    // approve alone queues/executes nothing.
    assert.equal(runRows(ctx, schedule.id).length, 0, 'approve alone queues nothing');
    assert.equal(manualOccurrences(ctx, schedule.id).length, 0);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assertNoMarkers(ctx);

    const admitted = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-happy-1' });
    assert.equal(admitted.status, 202, JSON.stringify(admitted.body));
    assert.equal(admitted.body.status, 'queued');
    assert.equal(admitted.body.requiresApproval, true);
    assert.equal(admitted.body.executorInvoked, false);
    assert.equal(admitted.body.idempotent, false);
    assert.equal(JSON.stringify(admitted.body).includes(SENTINEL), false);

    const runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].id, admitted.body.runId);
    assert.equal(runs[0].requires_approval, 1);
    assert.equal(runs[0].status, 'queued');
    assert.equal(runs[0].idempotency_key, `${admitted.body.occurrenceId}:attempt:1`);
    assert.equal(manualOccurrences(ctx, schedule.id).length, 1);
    assert.equal(occurrenceRows(ctx, schedule.id).length, 4, '3 grid rows + exactly one manual occurrence');
    assert.equal(promptRows(ctx, projectId).length, 0, 'admission never materializes a prompt');
    assert.equal(markerCount(ctx), 1);
    const marker = markerRow(ctx, approvalId);
    assert.ok(marker, 'deterministic consumption marker exists');
    assert.equal(marker.schedule_id, schedule.id);
    assert.equal(marker.occurrence_id, admitted.body.occurrenceId);
    assert.equal(marker.run_id, admitted.body.runId);
    assert.equal(marker.type, 'run_now_approval_consumed');
    const detail = JSON.parse(marker.detail_json);
    assert.equal(detail.approvalId, approvalId);
    assert.equal(detail.approvalPayloadHash, created.body.payloadHash);
    assert.equal(detail.revision, 1);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE id = ? AND action = 'schedule.run_now_approval_consumed'").get(marker.id).c, 1);
    assert.equal(approvalRow(ctx, approvalId).status, 'approved', 'the approval decision itself is not overwritten');
    assert.equal(ctx.runtime.scheduleExecutor.started, false, 'executor stays default OFF');

    // Executor really is not running by default: no prompt, no worker call.
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0, 'no model/provider call without the executor opt-in');

    // Same admission key + same approval → idempotent replay 200, no new row.
    const replay = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-happy-1' });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.runId, admitted.body.runId);
    const replayNoApproval = await runNowWith(ctx, schedule.id, { idempotencyKey: 'w741-happy-1' });
    assert.equal(replayNoApproval.status, 200);
    assert.equal(replayNoApproval.body.runId, admitted.body.runId);

    // A NEW run reusing the same approval → 409 consumed, no row written.
    const reuse = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-happy-2' });
    assert.equal(reuse.status, 409, JSON.stringify(reuse.body));
    assert.equal(reuse.body.code, 'schedules/approval-consumed');
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(manualOccurrences(ctx, schedule.id).length, 1);
    assert.equal(markerCount(ctx), 1);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 2. Refuse pending / rejected / unknown / malformed / mismatched approvals
//    without consuming any of them.
// ---------------------------------------------------------------------------
test('V7 approval run-now: pending, rejected, unknown, malformed and mismatched-schedule/approver approvals are refused and never consumed', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const project2 = addProject(ctx, 'W741 other project');
    const schedule = makeSchedule(ctx, projectId);
    const made = await requestApproval(ctx, schedule.id);
    assert.equal(made.status, 201);
    const approvalId = made.body.approvalId;

    // Pending approval is not authorization.
    let res = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-pending' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-invalid');
    assert.equal(runRows(ctx, schedule.id).length, 0);
    assertNoMarkers(ctx);

    // Rejected approval is not authorization (and stays terminal).
    const rejected = await decideApproval(ctx, approvalId, 'rejected');
    assert.equal(rejected.status, 200);
    res = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-rejected' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-invalid');
    assert.equal(approvalRow(ctx, approvalId).status, 'rejected');
    assertNoMarkers(ctx);

    // Unknown well-formed id and malformed id are both refused.
    res = await runNowWith(ctx, schedule.id, { approvalId: `ap_${'0'.repeat(16)}`, idempotencyKey: 'w741-unknown' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-invalid');
    res = await runNowWith(ctx, schedule.id, { approvalId: 'not-an-approval', idempotencyKey: 'w741-malformed' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-invalid');
    assert.equal(runRows(ctx, schedule.id).length, 0);

    // A fresh approved approval for tamper/binding checks.
    const made2 = await requestApproval(ctx, schedule.id);
    assert.equal(made2.status, 201);
    const a2 = made2.body.approvalId;
    assert.equal((await decideApproval(ctx, a2, 'approved')).status, 200);
    const original = approvalRow(ctx, a2);

    // wrong action kind
    ctx.db.prepare("UPDATE approvals SET kind = 'schedule.other' WHERE id = ?").run(a2);
    res = await runNowWith(ctx, schedule.id, { approvalId: a2, idempotencyKey: 'w741-kind' });
    assert.equal(res.status, 409); assert.equal(res.body.code, 'schedules/approval-invalid');
    assertNoMarkers(ctx);
    ctx.db.prepare('UPDATE approvals SET kind = ? WHERE id = ?').run(original.kind, a2);

    // same project but another schedule: the plan hash binds scheduleId
    const otherSchedule = makeSchedule(ctx, projectId, { instructions: 'different schedule instructions' });
    res = await runNowWith(ctx, otherSchedule.id, { approvalId: a2, idempotencyKey: 'w741-other-schedule' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-plan-mismatch');
    assert.equal(runRows(ctx, otherSchedule.id).length, 0);
    assertNoMarkers(ctx);

    // another project: scope_id must equal this schedule's project
    ctx.db.prepare('UPDATE approvals SET scope_id = ? WHERE id = ?').run(project2, a2);
    res = await runNowWith(ctx, schedule.id, { approvalId: a2, idempotencyKey: 'w741-other-project' });
    assert.equal(res.status, 409); assert.equal(res.body.code, 'schedules/approval-invalid');
    assertNoMarkers(ctx);
    ctx.db.prepare('UPDATE approvals SET scope_id = ? WHERE id = ?').run(projectId, a2);

    // wrong scope / wrong requester / wrong decider
    ctx.db.prepare("UPDATE approvals SET scope = 'workspace' WHERE id = ?").run(a2);
    res = await runNowWith(ctx, schedule.id, { approvalId: a2, idempotencyKey: 'w741-scope' });
    assert.equal(res.status, 409); assert.equal(res.body.code, 'schedules/approval-invalid');
    ctx.db.prepare("UPDATE approvals SET scope = 'project' WHERE id = ?").run(a2);

    ctx.db.prepare("UPDATE approvals SET requested_by = 'u_w741_someone_else' WHERE id = ?").run(a2);
    res = await runNowWith(ctx, schedule.id, { approvalId: a2, idempotencyKey: 'w741-requester' });
    assert.equal(res.status, 409); assert.equal(res.body.code, 'schedules/approval-invalid');
    ctx.db.prepare('UPDATE approvals SET requested_by = ? WHERE id = ?').run(original.requested_by, a2);

    ctx.db.prepare("UPDATE approvals SET decided_by = 'u_w741_someone_else' WHERE id = ?").run(a2);
    res = await runNowWith(ctx, schedule.id, { approvalId: a2, idempotencyKey: 'w741-decider' });
    assert.equal(res.status, 409); assert.equal(res.body.code, 'schedules/approval-invalid');
    ctx.db.prepare('UPDATE approvals SET decided_by = ? WHERE id = ?').run(original.decided_by, a2);
    assertNoMarkers(ctx);

    // Restored to exactly the valid owner approval → the same approval now works once.
    res = await runNowWith(ctx, schedule.id, { approvalId: a2, idempotencyKey: 'w741-valid-after-checks' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(markerCount(ctx), 1);
    assert.equal(runRows(ctx, schedule.id).length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 3. Plan hash binding: schedule edit, mismatch schedule, expired approvals
// ---------------------------------------------------------------------------
test('V7 approval run-now: a schedule edit after approval, another schedule/project, and expired approvals are refused without consuming', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const project2 = addProject(ctx, 'W741 second project');
    const schedule = makeSchedule(ctx, projectId);
    const made = await requestApproval(ctx, schedule.id);
    assert.equal(made.status, 201);
    const approvalId = made.body.approvalId;
    assert.equal((await decideApproval(ctx, approvalId, 'approved')).status, 200);

    // Any schedule update bumps revision and changes the payload hash.
    const updated = ctx.svc.update({
      actorId: ctx.actorId, scheduleId: schedule.id,
      instructions: `CHANGED instructions ${SENTINEL}`,
    });
    assert.equal(updated.revision, 2);
    let res = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-after-edit' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-plan-mismatch');
    assert.equal(runRows(ctx, schedule.id).length, 0);
    assertNoMarkers(ctx);

    // Approval for schedule A cannot authorize schedule B in the same project.
    const scheduleB = makeSchedule(ctx, projectId, { instructions: 'schedule B instructions' });
    const madeB = await requestApproval(ctx, scheduleB.id);
    assert.equal(madeB.status, 201);
    assert.equal((await decideApproval(ctx, madeB.body.approvalId, 'approved')).status, 200);
    res = await runNowWith(ctx, scheduleB.id, { approvalId, idempotencyKey: 'w741-wrong-schedule' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-plan-mismatch');
    assertNoMarkers(ctx);

    // Approval created for a schedule in ANOTHER project has a different scope_id.
    const scheduleC = makeSchedule(ctx, project2, { instructions: 'schedule C instructions' });
    const madeC = await requestApproval(ctx, scheduleC.id);
    assert.equal(madeC.status, 201);
    assert.equal((await decideApproval(ctx, madeC.body.approvalId, 'approved')).status, 200);
    res = await runNowWith(ctx, scheduleB.id, { approvalId: madeC.body.approvalId, idempotencyKey: 'w741-wrong-project' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-invalid');
    assertNoMarkers(ctx);

    // Expired by its expires_at (status unchanged approved).
    const madeExp = await requestApproval(ctx, scheduleB.id, { ttlMs: 60_000 });
    assert.equal(madeExp.status, 201);
    assert.equal((await decideApproval(ctx, madeExp.body.approvalId, 'approved')).status, 200);
    ctx.db.prepare("UPDATE approvals SET expires_at = '2025-12-31T23:59:59.000Z' WHERE id = ?").run(madeExp.body.approvalId);
    res = await runNowWith(ctx, scheduleB.id, { approvalId: madeExp.body.approvalId, idempotencyKey: 'w741-expired-at' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-expired');
    assert.equal(approvalRow(ctx, madeExp.body.approvalId).status, 'approved');
    assertNoMarkers(ctx);

    // Expired status row.
    const madeExp2 = await requestApproval(ctx, scheduleB.id);
    assert.equal(madeExp2.status, 201);
    assert.equal((await decideApproval(ctx, madeExp2.body.approvalId, 'approved')).status, 200);
    ctx.db.prepare("UPDATE approvals SET status = 'expired' WHERE id = ?").run(madeExp2.body.approvalId);
    res = await runNowWith(ctx, scheduleB.id, { approvalId: madeExp2.body.approvalId, idempotencyKey: 'w741-expired-status' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-expired');
    assertNoMarkers(ctx);

    // Still-valid approval madeB works exactly once after all those refusals.
    res = await runNowWith(ctx, scheduleB.id, { approvalId: madeB.body.approvalId, idempotencyKey: 'w741-b-ok' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(markerCount(ctx), 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 4. Stop / archived / overlap / paused / expired still block; no consumption
// ---------------------------------------------------------------------------
test('V7 approval run-now: stop-control, archived destination, overlap, pause and expiry still block a valid approval and never consume it', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    const made = await requestApproval(ctx, schedule.id);
    assert.equal(made.status, 201);
    const approvalId = made.body.approvalId;
    assert.equal((await decideApproval(ctx, approvalId, 'approved')).status, 200);

    // Global stop-control barrier.
    ctx.db.prepare('INSERT OR REPLACE INTO stop_control_gates (barrier_id, kind, scope_type, scope_id) VALUES (?,?,?,?)')
      .run('barrier_w741_global', 'stop', 'global', '');
    let res = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-stop' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/stop-control-barrier');
    assertNoMarkers(ctx);
    assert.equal(runRows(ctx, schedule.id).length, 0);
    ctx.db.prepare('DELETE FROM stop_control_gates WHERE barrier_id = ?').run('barrier_w741_global');

    // Archived destination.
    ctx.db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(projectId);
    res = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-archived' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/destination-archived');
    assertNoMarkers(ctx);
    ctx.db.prepare("UPDATE projects SET status = 'active' WHERE id = ?").run(projectId);

    // After the temporary blockers clear, the SAME approval is still valid once.
    res = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-after-blocks' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(markerCount(ctx), 1);

    // Overlap: a grid run queued by tick is an open occurrence.
    const overlapSchedule = makeSchedule(ctx, projectId, { title: 'W741 overlap schedule' });
    const madeOverlap = await requestApproval(ctx, overlapSchedule.id);
    assert.equal(madeOverlap.status, 201);
    assert.equal((await decideApproval(ctx, madeOverlap.body.approvalId, 'approved')).status, 200);
    ctx.clock.now = T(DUE);
    const ticked = ctx.svc.tick();
    assert.ok(ticked.runsQueued >= 1);
    const gridRun = ctx.db.prepare("SELECT * FROM schedule_runs WHERE schedule_id = ? AND occurrence_id NOT GLOB 'occ_now_*' ORDER BY rowid ASC LIMIT 1").get(overlapSchedule.id);
    assert.ok(gridRun);
    assert.equal(gridRun.status, 'queued');
    res = await runNowWith(ctx, overlapSchedule.id, { approvalId: madeOverlap.body.approvalId, idempotencyKey: 'w741-overlap' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/overlap-active');
    assert.equal(markerRow(ctx, madeOverlap.body.approvalId), undefined);
    assert.equal(manualOccurrences(ctx, overlapSchedule.id).length, 0);
    // Cancel the grid run: the same approval is still unused and now succeeds.
    ctx.svc.finishRun({ runId: gridRun.id, status: 'cancelled', now: ctx.clock.now });
    res = await runNowWith(ctx, overlapSchedule.id, { approvalId: madeOverlap.body.approvalId, idempotencyKey: 'w741-overlap-cleared' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(markerCount(ctx), 2);

    // Paused schedule: refused before any approval validation/consumption.
    const pauseSchedule = makeSchedule(ctx, projectId, { title: 'W741 pause schedule' });
    const madePause = await requestApproval(ctx, pauseSchedule.id);
    assert.equal(madePause.status, 201);
    assert.equal((await decideApproval(ctx, madePause.body.approvalId, 'approved')).status, 200);
    ctx.svc.pause({ actorId: ctx.actorId, scheduleId: pauseSchedule.id });
    res = await runNowWith(ctx, pauseSchedule.id, { approvalId: madePause.body.approvalId, idempotencyKey: 'w741-paused' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/paused');
    assert.equal(markerRow(ctx, madePause.body.approvalId), undefined);
    // Resume bumps revision → the old plan is stale (needs a fresh approval).
    ctx.svc.resume({ actorId: ctx.actorId, scheduleId: pauseSchedule.id });
    res = await runNowWith(ctx, pauseSchedule.id, { approvalId: madePause.body.approvalId, idempotencyKey: 'w741-resumed' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-plan-mismatch');
    assert.equal(markerRow(ctx, madePause.body.approvalId), undefined);
    assert.equal(runRows(ctx, pauseSchedule.id).length, 0);

    // Schedule expiry after approval.
    const expirySchedule = makeSchedule(ctx, projectId, {
      title: 'W741 expiry schedule', expiresAt: '2026-01-01T09:30:00Z',
    });
    const madeExp = await requestApproval(ctx, expirySchedule.id);
    assert.equal(madeExp.status, 201);
    assert.equal((await decideApproval(ctx, madeExp.body.approvalId, 'approved')).status, 200);
    ctx.clock.now = T('2026-01-01T10:00:00Z');
    res = await runNowWith(ctx, expirySchedule.id, { approvalId: madeExp.body.approvalId, idempotencyKey: 'w741-schedule-expired' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/expired');
    assert.equal(markerRow(ctx, madeExp.body.approvalId), undefined);
    assert.equal(runRows(ctx, expirySchedule.id).length, 0);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 5. Request-body guards, safe schedules need no approval, strict HTTP
// ---------------------------------------------------------------------------
test('V7 approval run-now: safe schedules need no approval; request body/state guards and strict HTTP validation are fixed and content-free', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const safe = makeSchedule(ctx, projectId, { title: 'W741 safe schedule', actionSafety: 'safe' });
    let res = await requestApproval(ctx, safe.id);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-not-required');
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM approvals WHERE kind = 'schedule.run_now'").get().c, 0);
    res = await runNowWith(ctx, safe.id, { approvalId: `ap_${'a'.repeat(16)}`, idempotencyKey: 'w741-safe' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/approval-not-required');
    res = await runNowWith(ctx, safe.id, { idempotencyKey: 'w741-safe-ok' });
    assert.equal(res.status, 202, JSON.stringify(res.body));
    assert.equal(res.body.requiresApproval, false);
    assert.equal(markerCount(ctx), 0);

    const ext = makeSchedule(ctx, projectId);
    for (const ttlMs of [0, 59_999, 86_400_001, '60000', 1.5]) {
      res = await requestApproval(ctx, ext.id, { ttlMs });
      assert.equal(res.status, 400, `ttlMs=${JSON.stringify(ttlMs)} → ${res.status}`);
      assert.equal(res.body.code, 'schedules/invalid-input');
    }
    res = await requestApproval(ctx, ext.id, { evil: true });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'schedules/invalid-input');
    res = await api(ctx.runtime, `/api/v1/schedules/${ext.id}/approval-request`, {
      method: 'POST', raw: '{"ttlMs":60000}', headers: { 'content-type': 'text/plain' },
    });
    assert.equal(res.status, 415);
    assert.equal(res.body.code, 'schedules/invalid-content-type');
    res = await api(ctx.runtime, `/api/v1/schedules/${ext.id}/approval-request`);
    assert.equal(res.status, 404, 'no GET approval-request route');

    // run-now body guard: approvalId must be text, bounded by the field limit.
    res = await runNowWith(ctx, ext.id, { approvalId: 123, idempotencyKey: 'w741-bad-approval-type' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'schedules/invalid-input');
    res = await runNowWith(ctx, ext.id, { approvalId: 'a'.repeat(200), idempotencyKey: 'w741-long-approval' });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'schedules/invalid-input');
    assert.equal(runRows(ctx, ext.id).length, 0);

    // Valid ttlMs is accepted; the pending approval expiry is in the future.
    res = await requestApproval(ctx, ext.id, { ttlMs: 60_000 });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.ok(Date.parse(res.body.expiresAt) > Date.now());

    // Paused / deleted schedules cannot even request an approval.
    const paused = makeSchedule(ctx, projectId, { title: 'W741 paused request' });
    ctx.svc.pause({ actorId: ctx.actorId, scheduleId: paused.id });
    res = await requestApproval(ctx, paused.id);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/paused');
    const deleted = makeSchedule(ctx, projectId, { title: 'W741 deleted request' });
    ctx.svc.delete({ actorId: ctx.actorId, scheduleId: deleted.id });
    res = await requestApproval(ctx, deleted.id);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'schedules/deleted');
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 6. Concurrency: one approval + Promise.all distinct keys → one admission
// ---------------------------------------------------------------------------
test('V7 approval run-now: Promise.all with one approval and distinct keys consumes exactly once (one 202, the rest approval-consumed, one run/marker)', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { title: 'W741 concurrent approval', overlapPolicy: 'queue' });
    const made = await requestApproval(ctx, schedule.id);
    assert.equal(made.status, 201);
    const approvalId = made.body.approvalId;
    assert.equal((await decideApproval(ctx, approvalId, 'approved')).status, 200);

    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => runNowWith(ctx, schedule.id, {
      approvalId, idempotencyKey: `w741-race-${i}`,
    })));
    const statuses = results.map((r) => r.status).sort((a, b) => a - b);
    assert.equal(statuses.filter((s) => s === 202).length, 1, JSON.stringify(statuses));
    assert.equal(statuses.filter((s) => s === 409).length, 7, JSON.stringify(statuses));
    for (const r of results.filter((x) => x.status === 409)) {
      assert.equal(r.body.code, 'schedules/approval-consumed', JSON.stringify(r.body));
    }
    const winners = results.filter((x) => x.status === 202);
    assert.equal(winners.length, 1);
    assert.equal(manualOccurrences(ctx, schedule.id).length, 1, 'exactly one manual occurrence');
    assert.equal(runRows(ctx, schedule.id).length, 1, 'exactly one queued run');
    assert.equal(runRows(ctx, schedule.id)[0].id, winners[0].body.runId);
    assert.equal(runRows(ctx, schedule.id)[0].requires_approval, 1);
    assert.equal(markerCount(ctx), 1, 'exactly one consumption marker');
    assert.equal(markerRow(ctx, approvalId).run_id, winners[0].body.runId);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);

    // The same approval may replay the SAME admission key (idempotent 200)
    // concurrently without writing anything new.
    const replay = await Promise.all(Array.from({ length: 6 }, () => runNowWith(ctx, schedule.id, {
      approvalId, idempotencyKey: 'w741-race-0',
    })));
    for (const r of replay) {
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.idempotent, true);
    }
    assert.equal(new Set(replay.map((r) => r.body.runId)).size, 1);
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(markerCount(ctx), 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 7. Loopback IdP auth matrix (401 / owner-only 403 / observer 403 / 404 and
//    an approval decided by a different account is refused as mismatched)
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w741test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w741-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-7411', email: 'w741-owner@example.invalid', email_verified: true,
  name: 'W741 Owner', picture: 'https://example.invalid/w741-owner.png',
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
      verified: true, issuer: ISSUER, subject, verifiedAt: new Date().toISOString(), method: 'w741-test-verified-identity',
    }),
  });
  const ownerUserId = runtime.bootstrap.owner.id;
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w741-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w741-test-verified-identity' } });
}
function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}

test('V7 approval run-now auth: signed-out 401, non-owner 403, observer 403, cross-tenant 404, and a different-account approval is refused as mismatched', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = makeRuntime({ extraOptions: { authTestIdp: provider } });
      try {
        await linkIdentity(ctx.runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(ctx.runtime.app);

        const proj = await api(ctx.runtime, '/api/v1/projects', {
          method: 'POST', cookie: owner.cookie,
          body: { name: 'W741 auth project', workspaceId: ctx.workspaceId },
        });
        assert.equal(proj.status, 201, JSON.stringify(proj.body));
        const projectId = proj.body.project.id;
        const created = await api(ctx.runtime, '/api/v1/schedules', {
          method: 'POST', cookie: owner.cookie,
          body: {
            projectId, title: 'W741 auth ext schedule', instructions: 'Auth approval synthetic prompt',
            timezone: 'UTC', startsAt: DUE, recurrence: { freq: 'daily', hour: 9, minute: 0 },
            actionSafety: 'external_write', actorId: 'u_spoofed', ownerUserId: 'u_spoofed',
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const schedule = created.body.schedule;
        assert.equal(schedule.actionSafety, 'external_write');
        assert.notEqual(schedule.ownerUserId, 'u_spoofed');
        const base = `/api/v1/schedules/${schedule.id}`;

        // Other same-org accounts and another tenant.
        const observerId = 'u_w741_observer';
        ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run(observerId, ctx.tenantId, 'w741-observer@example.invalid', 'W741 Observer', 'engineer', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(ctx.orgId, observerId, 'observer');
        const observerCookie = sessionCookie(ctx.runtime, observerId);
        const writerId = 'u_w741_writer';
        ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run(writerId, ctx.tenantId, 'w741-writer@example.invalid', 'W741 Writer', 'engineer', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(ctx.orgId, writerId, 'engineer');
        const writerCookie = sessionCookie(ctx.runtime, writerId);
        const adminId = 'u_w741_admin';
        ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run(adminId, ctx.tenantId, 'w741-admin@example.invalid', 'W741 Admin', 'engineer', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(ctx.orgId, adminId, 'org_admin');
        const adminCookie = sessionCookie(ctx.runtime, adminId);
        const otherTenant = 't_w741_other'; const otherOrg = 'o_w741_other'; const otherUser = 'u_w741_other_owner'; const otherWorkspace = 'w_w741_other';
        ctx.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(otherTenant, 'w741-other-tenant', 'W741 Other');
        ctx.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(otherOrg, otherTenant, 'W741 Other Org');
        ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run(otherUser, otherTenant, 'w741-other@example.invalid', 'W741 Other Owner', 'org_owner', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(otherOrg, otherUser, 'org_owner');
        ctx.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(otherWorkspace, otherOrg, 'W741 Other WS');
        const otherCookie = sessionCookie(ctx.runtime, otherUser);

        // Signed-out is 401 for both new routes.
        let res = await api(ctx.runtime, `${base}/approval-request`, { method: 'POST', body: {} });
        assert.equal(res.status, 401);
        assert.equal(res.body.code, 'auth/not-signed-in');
        res = await api(ctx.runtime, `${base}/run-now`, { method: 'POST', body: { approvalId: `ap_${'b'.repeat(16)}` } });
        assert.equal(res.status, 401);
        assert.equal(res.body.code, 'auth/not-signed-in');

        // Non-owner same-org accounts are refused on the approval request.
        res = await api(ctx.runtime, `${base}/approval-request`, { method: 'POST', cookie: observerCookie, body: {} });
        assert.equal(res.status, 403, JSON.stringify(res.body));
        res = await api(ctx.runtime, `${base}/approval-request`, { method: 'POST', cookie: writerCookie, body: {} });
        assert.equal(res.status, 403, JSON.stringify(res.body));
        assert.equal(res.body.code, 'schedules/owner-only');
        res = await api(ctx.runtime, `${base}/approval-request`, { method: 'POST', cookie: otherCookie, body: {} });
        assert.equal(res.status, 404, JSON.stringify(res.body));

        // Owner creates the approval request via the new route.
        res = await api(ctx.runtime, `${base}/approval-request`, { method: 'POST', cookie: owner.cookie, body: { ttlMs: 300_000 } });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        const approvalId = res.body.approvalId;
        assert.equal(res.body.scopeId, projectId);
        // The approval is readable through the existing inbox for the owner.
        const inbox = await api(ctx.runtime, '/api/v1/approvals?status=pending', { cookie: owner.cookie });
        assert.equal(inbox.status, 200);
        assert.ok(inbox.body.approvals.some((a) => a.id === approvalId), 'owner approvals inbox lists the schedule run-now approval');

        // Non-owner accounts cannot decide the owner's approval (engineer/observer lack approve).
        res = await api(ctx.runtime, `/api/v1/approvals/${approvalId}/decide`, { method: 'POST', cookie: writerCookie, body: { decision: 'approved' } });
        assert.ok([403, 404].includes(res.status), `engineer decide ${res.status}`);
        res = await api(ctx.runtime, `/api/v1/approvals/${approvalId}/decide`, { method: 'POST', cookie: observerCookie, body: { decision: 'approved' } });
        assert.equal(res.status, 403);
        assert.equal(approvalRow(ctx, approvalId).status, 'pending');

        // Owner decides via the existing route.
        res = await api(ctx.runtime, `/api/v1/approvals/${approvalId}/decide`, { method: 'POST', cookie: owner.cookie, body: { decision: 'approved' } });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.status, 'approved');

        // A non-owner writer still gets 403 schedules/owner-only even with the approval id.
        res = await api(ctx.runtime, `${base}/run-now`, { method: 'POST', cookie: writerCookie, body: { approvalId, idempotencyKey: 'auth-writer-approval' } });
        assert.equal(res.status, 403, JSON.stringify(res.body));
        assert.equal(res.body.code, 'schedules/owner-only');
        assert.equal(markerCount(ctx), 0, 'a refused non-owner never consumes the approval');
        res = await api(ctx.runtime, `${base}/run-now`, { method: 'POST', cookie: observerCookie, body: { approvalId, idempotencyKey: 'auth-observer-approval' } });
        assert.equal(res.status, 403);
        res = await api(ctx.runtime, `${base}/run-now`, { method: 'POST', cookie: otherCookie, body: { approvalId, idempotencyKey: 'auth-other-approval' } });
        assert.equal(res.status, 404);

        // Owner succeeds once with the untouched approval.
        res = await api(ctx.runtime, `${base}/run-now`, { method: 'POST', cookie: owner.cookie, body: { approvalId, idempotencyKey: 'auth-owner-ok' } });
        assert.equal(res.status, 202, JSON.stringify(res.body));
        assert.equal(markerCount(ctx), 1);

        // w742 F2: a different account WITH project approve (org_admin) is not
        // the schedule owner. The decide is refused before any status change
        // (403 approval/owner-only) and the approval stays pending and usable.
        const schedule2 = await api(ctx.runtime, '/api/v1/schedules', {
          method: 'POST', cookie: owner.cookie,
          body: {
            projectId, title: 'W741 auth mismatched approver', instructions: 'Second auth external schedule',
            timezone: 'UTC', startsAt: DUE, recurrence: { freq: 'daily', hour: 9, minute: 0 }, actionSafety: 'external_write',
          },
        });
        assert.equal(schedule2.status, 201, JSON.stringify(schedule2.body));
        const s2 = schedule2.body.schedule;
        res = await api(ctx.runtime, `/api/v1/schedules/${s2.id}/approval-request`, { method: 'POST', cookie: owner.cookie, body: {} });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        const a2 = res.body.approvalId;
        res = await api(ctx.runtime, `/api/v1/approvals/${a2}/decide`, { method: 'POST', cookie: adminCookie, body: { decision: 'approved' } });
        assert.equal(res.status, 403, JSON.stringify(res.body));
        assert.equal(res.body.code, 'approval/owner-only');
        let a2row = approvalRow(ctx, a2);
        assert.equal(a2row.status, 'pending', 'a refused non-owner decision leaves the approval pending');
        assert.equal(a2row.decided_by, null, 'no decider is recorded for a refused decision');
        assert.equal(a2row.decided_at, null, 'no decision timestamp is recorded for a refused decision');
        // The same non-owner inbox row is readable (project read) but cannot decide.
        res = await api(ctx.runtime, '/api/v1/approvals?status=pending', { cookie: adminCookie });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        const adminRow = res.body.approvals.find((entry) => entry.id === a2);
        assert.ok(adminRow, 'project approver can read the project-scoped approval row');
        assert.equal(adminRow.canDecide, false, 'non-owner GET approvals row cannot decide a run-now approval');
        assert.equal(adminRow.status, 'pending');
        // Owner still decides the untouched approval and can run once.
        res = await api(ctx.runtime, `/api/v1/approvals/${a2}/decide`, { method: 'POST', cookie: owner.cookie, body: { decision: 'approved' } });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        a2row = approvalRow(ctx, a2);
        assert.equal(a2row.status, 'approved');
        assert.equal(a2row.decided_by, ctx.actorId);
        res = await api(ctx.runtime, `/api/v1/schedules/${s2.id}/run-now`, { method: 'POST', cookie: owner.cookie, body: { approvalId: a2, idempotencyKey: 'auth-mismatched-approver' } });
        assert.equal(res.status, 202, JSON.stringify(res.body));
        assert.equal(markerCount(ctx), 2, 'the owner-approved run consumed the approval once');
        assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM schedule_runs WHERE schedule_id = ?').get(s2.id).c, 1);
      } finally { await closeRuntime(ctx); }
    });
  } finally { await provider.close?.(); }
});

// ---------------------------------------------------------------------------
// 8. Executor: approved run is consumed exactly once when opt-in is enabled;
//    a schedule edit after admission makes the consumed plan stale → cancelled
// ---------------------------------------------------------------------------
test('V7 approval run-now + executor: an approved run materializes once only when the opt-in tick runs; a post-admission schedule edit cancels the stale approved plan', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { title: 'W741 approved executable' });
    const made = await requestApproval(ctx, schedule.id);
    assert.equal(made.status, 201);
    const approvalId = made.body.approvalId;
    assert.equal((await decideApproval(ctx, approvalId, 'approved')).status, 200);
    const admitted = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w741-exec-approved' });
    assert.equal(admitted.status, 202, JSON.stringify(admitted.body));
    assert.equal(admitted.body.requiresApproval, true);

    // Default OFF: no timer tick, so nothing happens.
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
    assert.equal(ctx.runtime.scheduleExecutor.started, false);

    // Delivery projection no longer reports approval_required for a valid consumed approval.
    const deliveryBefore = ctx.svc.delivery({
      scheduleId: schedule.id, actorId: ctx.actorId,
      executorEnabled: true, executorTimerActive: true,
    });
    assert.deepEqual(deliveryBefore.queuedRuns.items[0].blockerCodes, [], JSON.stringify(deliveryBefore.queuedRuns.items[0]));

    ctx.runtime.scheduler.start();
    const first = ctx.runtime.scheduleExecutor.tick();
    assert.equal(first.claimed, 1, JSON.stringify(first.errors));
    assert.equal(first.promptCreated, 1);
    assert.equal(first.approvalStaleCancelled, 0);
    const prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].prompt_text, `Synthetic approved instructions ${SENTINEL}`);
    const promptMeta = JSON.parse(prompts[0].metadata_json);
    assert.equal(promptMeta.schedule.runId, admitted.body.runId);
    assert.equal(promptMeta.schedule.scheduleId, schedule.id);

    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(admitted.body.runId)?.status === 'succeeded', 'approved run completion');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
    // No second claim or prompt on further ticks.
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
  } finally { await closeRuntime(ctx); }

  const ctx2 = makeRuntime();
  try {
    const projectId = addProject(ctx2);
    const schedule = makeSchedule(ctx2, projectId, { title: 'W741 stale approved plan' });
    const made = await requestApproval(ctx2, schedule.id);
    const approvalId = made.body.approvalId;
    assert.equal((await decideApproval(ctx2, approvalId, 'approved')).status, 200);
    const admitted = await runNowWith(ctx2, schedule.id, { approvalId, idempotencyKey: 'w741-exec-stale' });
    assert.equal(admitted.status, 202, JSON.stringify(admitted.body));
    // The owner edits the instructions AFTER the approval was consumed.
    ctx2.svc.update({ actorId: ctx2.actorId, scheduleId: schedule.id, instructions: 'EDITED after approval' });
    const summary = ctx2.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0, 'a changed plan must never be materialized');
    assert.equal(summary.promptCreated, 0);
    assert.equal(summary.approvalStaleCancelled, 1);
    assert.equal(ctx2.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(admitted.body.runId).status, 'cancelled');
    assert.equal(promptRows(ctx2, projectId).length, 0);
    assert.equal(ctx2.workerState.calls.length, 0);
  } finally { await closeRuntime(ctx2); }
});

// ---------------------------------------------------------------------------
// 9. Static wiring (app.js budget unchanged; no dispatch in new service code)
// ---------------------------------------------------------------------------
test('V7 approval run-now wiring: one additive POST approval-request route, unchanged 14979-line app.js budget, no GET route, ApprovalService reused, no dispatch in requestRunNowApproval', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.equal((appSource.match(/app\.post\('\/api\/v1\/schedules\/:id\/approval-request'/g) ?? []).length, 1);
  assert.equal((appSource.match(/app\.get\('\/api\/v1\/schedules\/:id\/approval-request'/g) ?? []).length, 0);
  assert.equal((appSource.match(/createScheduleApprovalRequestHandler/g) ?? []).length >= 2, true);
  const lines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.equal(lines, 14979, 'same-line additive app.js wiring keeps the exact recorded line budget');
  assert.ok(appSource.includes('approvalService: approvals'));

  const source = readFileSync(new URL('../../../packages/shall-product/src/schedules.js', import.meta.url), 'utf8');
  const start = source.indexOf('  requestRunNowApproval(input = {}) {');
  const end = source.indexOf('  runNow(input = {}) {', start);
  assert.ok(start > 0 && end > start, 'requestRunNowApproval precedes runNow');
  const method = source.slice(start, end);
  for (const forbidden of [/\.tick\s*\(/, /\.kick\s*\(/, /fetch\s*\(/, /from ['"]node:http/, /prompt_runs/, /\.run\s*\(\s*['"]SELECT/i]) {
    assert.equal(forbidden.test(method), false, `approval request must never queue/execute: ${String(forbidden)}`);
  }
  assert.ok(method.includes('this.approvalService.request('), 'the request goes through the existing ApprovalService');
  assert.ok(method.includes("'schedules/approval-not-required'"));
  assert.ok(source.includes('scheduleRunApprovalMarkerId(approvalId)'));
});

// ---------------------------------------------------------------------------
// 10. w742 F1: approval TTL is re-checked at claim and in delivery projection
// ---------------------------------------------------------------------------
test('W742 F1 approval expiry: a consumed approval that expires after admission is reported approval_required, is cancelled on the next tick without a prompt, and a same-key replay stays idempotent', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { title: 'W742 expired approval schedule' });
    const made = await requestApproval(ctx, schedule.id, { ttlMs: 60_000 });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const approvalId = made.body.approvalId;
    const expiresAt = Date.parse(made.body.expiresAt);
    assert.ok(expiresAt > ctx.clock.now, 'the approval expiry is after admission time');
    assert.equal((await decideApproval(ctx, approvalId, 'approved')).status, 200);
    const admitted = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w742-f1-expiry' });
    assert.equal(admitted.status, 202, JSON.stringify(admitted.body));
    assert.equal(admitted.body.requiresApproval, true);

    // Before expiry the consumed approval still settles the run for delivery.
    let delivery = ctx.svc.delivery({
      scheduleId: schedule.id, actorId: ctx.actorId,
      executorEnabled: true, executorTimerActive: true,
    });
    assert.deepEqual(delivery.queuedRuns.items[0].blockerCodes, []);

    // The approval expires while the run is still queued: delivery must stop
    // reporting the consumed approval as valid (approval_required returns).
    ctx.clock.now = expiresAt + 3_600_000;
    delivery = ctx.svc.delivery({
      scheduleId: schedule.id, actorId: ctx.actorId,
      executorEnabled: true, executorTimerActive: true,
    });
    assert.equal(delivery.queuedRuns.total, 1);
    assert.ok(delivery.queuedRuns.items[0].blockerCodes.includes('approval_required'),
      JSON.stringify(delivery.queuedRuns.items[0]));
    assert.equal(delivery.blockerCounts.approval_required, 1);

    // At claim the expired consumed approval is cancelled: no claim, no prompt,
    // no worker call, and the additive approvalExpiredCancelled counter fires.
    const first = ctx.runtime.scheduleExecutor.tick();
    assert.equal(first.claimed, 0, JSON.stringify(first.errors));
    assert.equal(first.promptCreated, 0);
    assert.equal(first.approvalExpiredCancelled, 1);
    assert.equal(first.approvalStaleCancelled, 0);
    const run = ctx.db.prepare('SELECT * FROM schedule_runs WHERE id = ?').get(admitted.body.runId);
    assert.equal(run.status, 'cancelled');
    assert.equal(run.error, 'schedule run approval expired before execution');
    assert.equal(ctx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(admitted.body.occurrenceId).status, 'cancelled');
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
    assert.equal(markerCount(ctx), 1, 'the approval stays consumed; expiry does not refund it');

    // Further ticks do nothing and do not recount the cancellation.
    const second = ctx.runtime.scheduleExecutor.tick();
    assert.equal(second.claimed, 0);
    assert.equal(second.approvalExpiredCancelled, 0);
    assert.equal(promptRows(ctx, projectId).length, 0);

    // Replay with the same admission key + approval stays 200 idempotent and
    // shows the cancelled run; it never re-arms or re-queues anything.
    const replay = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w742-f1-expiry' });
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.runId, admitted.body.runId);
    assert.equal(replay.body.status, 'cancelled');
    assert.equal(runRows(ctx, schedule.id).length, 1);
    assert.equal(promptRows(ctx, projectId).length, 0);

    // A new admission key cannot reuse the consumed (and expired) approval.
    const reuse = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w742-f1-expiry-new-key' });
    assert.equal(reuse.status, 409, JSON.stringify(reuse.body));
    assert.equal(reuse.body.code, 'schedules/approval-consumed');
    assert.equal(runRows(ctx, schedule.id).length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 11. w742 F4: retry suppression keys off requires_approval as well as action_safety
// ---------------------------------------------------------------------------
test('W742 F4 retry suppression: an approved external_write run that fails after the schedule is edited to safe never creates an unapproved retry run', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, {
      title: 'W742 retry approval schedule', failurePolicy: 'retry', failureMaxRetries: 2,
    });
    const made = await requestApproval(ctx, schedule.id);
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const approvalId = made.body.approvalId;
    assert.equal((await decideApproval(ctx, approvalId, 'approved')).status, 200);
    const admitted = await runNowWith(ctx, schedule.id, { approvalId, idempotencyKey: 'w742-f4-retry' });
    assert.equal(admitted.status, 202, JSON.stringify(admitted.body));
    assert.equal(admitted.body.requiresApproval, true);

    // The run is claimed while the external_write approval still matches, then
    // the owner edits the schedule to safe before the attempt fails.
    ctx.svc.beginRun({ runId: admitted.body.runId, now: ctx.clock.now });
    const updated = ctx.svc.update({ actorId: ctx.actorId, scheduleId: schedule.id, actionSafety: 'safe' });
    assert.equal(updated.actionSafety, 'safe');
    assert.ok(updated.revision > 1);

    const failed = ctx.svc.finishRun({
      runId: admitted.body.runId, status: 'failed', error: 'synthetic approved run failure',
      now: ctx.clock.now + 1000,
    });
    assert.equal(failed.run.status, 'failed');
    assert.equal(failed.occurrence.status, 'failed');

    // No new requires_approval=0 retry run may be queued for the approved run.
    const runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 1, 'no automatic retry run was inserted');
    assert.equal(runs[0].id, admitted.body.runId);
    assert.equal(runs[0].requires_approval, 1);
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM schedule_events WHERE schedule_id = ? AND type = 'retry_queued'").get(schedule.id).c, 0);
    const suppressed = ctx.db.prepare("SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = 'retry_suppressed'").get(schedule.id);
    assert.ok(suppressed, 'retry_suppressed event recorded');
    assert.equal(JSON.parse(suppressed.detail_json).reason, 'approval_required');

    // Nothing is left for the executor to claim as an unapproved safe retry.
    const tick = ctx.runtime.scheduleExecutor.tick();
    assert.equal(tick.claimed, 0);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 12. w742 F5: content-free approval inbox context for schedule.run_now
// ---------------------------------------------------------------------------
test('W742 F5 approval context: a schedule.run_now approval records and renders content-free schedule/revision/hash context with no raw prompt or title', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const titleSentinel = 'W742-TITLE-SENTINEL-DO-NOT-RETURN';
    const schedule = makeSchedule(ctx, projectId, { title: titleSentinel });
    const made = await requestApproval(ctx, schedule.id, { ttlMs: 300_000 });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const approvalId = made.body.approvalId;

    const listed = await api(ctx.runtime, '/api/v1/approvals?status=pending');
    assert.equal(listed.status, 200);
    const row = listed.body.approvals.find((entry) => entry.id === approvalId);
    assert.ok(row, 'approval inbox row exists');
    assert.equal(row.contextRecorded, true, 'schedule.run_now records approval.context');
    assert.equal(row.scheduleId, schedule.id);
    assert.equal(row.revision, 1);
    assert.equal(row.operationDetail, `Schedule run-now · schedule ${schedule.id} · revision 1`);
    assert.equal(row.binding?.scheduleId, schedule.id);
    assert.equal(row.binding?.revision, 1);
    assert.equal(row.binding?.promptSha256, made.body.payload.promptSha256);
    assert.equal(row.binding?.titleSha256, made.body.payload.titleSha256);
    assert.equal(row.binding?.expiresAt, made.body.expiresAt);

    // Content-free: no prompt text, no raw title, no title sentinel anywhere.
    const raw = JSON.stringify(listed.body);
    assert.equal(raw.includes(SENTINEL), false, 'raw prompt text is never echoed in the approval inbox');
    assert.equal(raw.includes(titleSentinel), false, 'raw title is never echoed in the approval inbox');

    const audit = ctx.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'approval.context' AND json_extract(payload_json, '$.approvalId') = ?").get(approvalId);
    assert.ok(audit, 'an approval.context audit row was recorded for schedule.run_now');
    assert.equal(String(audit.payload_json).includes(SENTINEL), false);
    assert.equal(String(audit.payload_json).includes(titleSentinel), false);

    // The decision capability remains the owner's; the context never grants authority.
    assert.equal(row.canDecide, true);
  } finally { await closeRuntime(ctx); }
});

// S-01 — per-run owner approval for grid-created external_write schedule runs.
//
// Temp SQLite through all migrations + real createApp / ScheduleService /
// ScheduleExecutor / DurablePromptScheduler. Auth cases use the loopback test
// IdP. Every worker is deterministic and injected: NO model/provider/network
// call is made. The executor stays opt-in (default OFF) except where a test
// explicitly calls tick()/starts the scheduler.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { ScheduleExecutor } from '../src/scheduleExecutor.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';
import {
  SCHEDULE_GRID_RUN_APPROVAL_MODE, SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT,
  SCHEDULE_GRID_RUN_APPROVAL_REVOKED_EVENT, SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT,
  scheduleGridRunApprovalPayload, scheduleGridRunApprovalPayloadHash,
  scheduleGridRunApprovalRefusal, scheduleGridRunApprovalPlan,
  scheduleRunApprovalPayloadHash,
} from '../../../packages/shall-product/src/scheduleApproval.js';

const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const NEXT_DUE = '2026-01-02T09:00:00Z';
const SENTINEL = 'S01-GRID-APPROVAL-SENTINEL-PROMPT-CONTENT-DO-NOT-RETURN';
const TITLE_SENTINEL = 'S01-GRID-APPROVAL-TITLE-SENTINEL-DO-NOT-RETURN';
const APPROVAL_ID_RE = /^ap_[0-9a-f]{16}$/;

function makeRuntime({
  clock = DUE, dir = null, dbPath = null, autoRunSchedules = false,
  autoStartScheduler = false, worker = null, extraOptions = {}, schedulerOptions = {},
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-s01-grid-approval-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'grid-approval.db');
  const clockState = { now: T(clock) };
  const workerState = { calls: [] };
  const workerFn = async (run) => {
    workerState.calls.push({ id: run.id, promptText: run.prompt_text, title: run.title });
    if (typeof worker === 'function') return worker(run, workerState.calls.length - 1);
    return { status: 'completed', output: 'synthetic fixture output' };
  };
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: effectiveDbPath, dataDir: effectiveDir,
    autoStartScheduler, autoRunSchedules,
    scheduleNow: () => clockState.now, scheduleLateGraceMs: 60_000,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 1, pollMs: 10, leaseMs: 2000,
      heartbeatMs: 100, monitorMs: 20, worker: workerFn, ...schedulerOptions,
    },
    ...extraOptions,
  });
  return {
    runtime, clock: clockState, dir: effectiveDir, dbPath: effectiveDbPath, workerState,
    actorId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId,
    orgId: runtime.bootstrap.orgId, tenantId: runtime.bootstrap.tenantId,
    db: runtime.db, svc: runtime.schedules,
  };
}

async function closeRuntime(ctx, { keepDir = false } = {}) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { ctx.runtime?.scheduleExecutor?.stop?.(); } catch { /* ignore */ }
  try { await ctx.runtime?.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.runtime?.proactiveScheduler?.stop?.(); } catch { /* ignore */ }
  try { ctx.db?.close(); } catch { /* already closed */ }
  if (!keepDir) rmSync(ctx.dir, { recursive: true, force: true });
}

function addProject(ctx, name = 'S01 grid approval project') {
  const id = `p_s01_${Math.random().toString(16).slice(2, 10)}`;
  ctx.db.prepare('INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)')
    .run(id, ctx.workspaceId, name, 'greenfield', 'active');
  return id;
}

function makeSchedule(ctx, projectId, extra = {}) {
  return ctx.svc.create({
    actorId: ctx.actorId,
    ...(projectId ? { projectId } : { workspaceId: ctx.workspaceId }),
    title: `S01 grid approval schedule ${TITLE_SENTINEL}`,
    instructions: `Synthetic grid approval instructions ${SENTINEL}`,
    timezone: 'UTC', startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
    actionSafety: 'external_write',
    ...extra,
  });
}

function queueAt(ctx, when = DUE) {
  ctx.clock.now = T(when);
  return ctx.svc.tick();
}

const currentRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY rowid ASC').all(scheduleId);
const runRows = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY attempt ASC, rowid ASC').all(scheduleId);
const promptRows = (ctx, projectId) => ctx.db.prepare(
  'SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY rowid ASC').all(projectId);
const approvalRow = (ctx, id) => ctx.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id);
const markerIdFor = (approvalId) => `sevt_srac_${approvalId}`;
const markerRow = (ctx, approvalId) => ctx.db.prepare('SELECT * FROM schedule_events WHERE id = ?').get(markerIdFor(approvalId));
const consumedRows = (ctx) => ctx.db.prepare(
  'SELECT * FROM schedule_events WHERE type = ? ORDER BY rowid ASC').all(SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT);
const requestEvents = (ctx, scheduleId) => ctx.db.prepare(
  'SELECT * FROM schedule_events WHERE schedule_id = ? AND type = ? ORDER BY rowid ASC')
  .all(scheduleId, SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT);
const auditCount = (ctx, action) => ctx.db.prepare('SELECT COUNT(*) AS c FROM audit_events WHERE action = ?').get(action).c;
const blockersFor = (ctx, scheduleId) => ctx.svc.delivery({
  scheduleId, actorId: ctx.actorId, executorEnabled: true, executorTimerActive: true,
}).queuedRuns.items.map((item) => item.blockerCodes);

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

const requestRunApproval = (ctx, scheduleId, body = {}) => api(ctx.runtime,
  `/api/v1/schedules/${scheduleId}/approval-request`, { method: 'POST', body });
const decideApproval = (ctx, approvalId, decision, cookie = null) => api(ctx.runtime,
  `/api/v1/approvals/${approvalId}/decide`, { method: 'POST', body: { decision }, cookie });
const revokeApproval = (ctx, scheduleId, body, cookie = null) => api(ctx.runtime,
  `/api/v1/schedules/${scheduleId}/approval-revoke`, { method: 'POST', body, cookie });
const requestManualApproval = (ctx, scheduleId, body = {}) => api(ctx.runtime,
  `/api/v1/schedules/${scheduleId}/approval-request`, { method: 'POST', body });

/** Queue exactly one grid run for a fresh external_write schedule. */
function queueOne(ctx, projectId = addProject(ctx), extra = {}) {
  const schedule = makeSchedule(ctx, projectId, extra);
  queueAt(ctx, DUE);
  const runs = currentRows(ctx, schedule.id);
  assert.equal(runs.length, 1, 'the grid tick queued exactly one run');
  assert.equal(runs[0].requires_approval, 1);
  assert.equal(runs[0].status, 'queued');
  return { projectId, schedule, run: runs[0] };
}

/** Request + owner-approve via the real HTTP routes; returns the approval id. */
async function approvedRun(ctx, scheduleId, runId, ttlMs) {
  const made = await requestRunApproval(ctx, scheduleId, {
    runId, ...(ttlMs === undefined ? {} : { ttlMs }),
  });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.status, 'pending');
  const decided = await decideApproval(ctx, made.body.approvalId, 'approved');
  assert.equal(decided.status, 200, JSON.stringify(decided.body));
  assert.equal(approvalRow(ctx, made.body.approvalId).status, 'approved');
  return made.body;
}

// ---------------------------------------------------------------------------
// 1. Pure payload binding + refusal (exact run/schedule snapshot)
// ---------------------------------------------------------------------------
test('S-01 pure: grid-run payload binds exact run + schedule snapshot; manual v1 hash never matches; every material change moves the hash; refusal matrix', () => {
  const schedule = {
    id: 'sch_1', owner_user_id: 'u_owner', tenant_id: 't_1', workspace_id: 'w_1',
    project_id: 'p_1', action_safety: 'external_write', revision: 3,
    title: 'S01 title', instructions: 'S01 instructions',
  };
  const run = {
    id: 'srun_1', schedule_id: 'sch_1', occurrence_id: 'occ_1', attempt: 1,
    requires_approval: 1, status: 'queued',
  };
  const payload = scheduleGridRunApprovalPayload(schedule, run);
  assert.equal(payload.v, 2);
  assert.equal(payload.mode, SCHEDULE_GRID_RUN_APPROVAL_MODE);
  assert.equal(payload.action, 'schedule.run_now');
  assert.equal(payload.runId, 'srun_1');
  assert.equal(payload.occurrenceId, 'occ_1');
  assert.equal(payload.attempt, 1);
  assert.equal(payload.scheduleId, 'sch_1');
  assert.equal(payload.ownerUserId, 'u_owner');
  assert.equal(payload.projectId, 'p_1');
  assert.equal(payload.actionSafety, 'external_write');
  assert.equal(payload.revision, 3);
  assert.equal(JSON.stringify(payload).includes('S01 instructions'), false, 'no raw prompt in the payload');
  assert.equal(JSON.stringify(payload).includes('S01 title'), false, 'no raw title in the payload');
  const baseHash = scheduleGridRunApprovalPayloadHash(schedule, run);
  const plan = scheduleGridRunApprovalPlan(schedule, run);
  assert.equal(plan.kind, 'schedule.run_now');
  assert.equal(plan.scope, 'project');
  assert.equal(plan.scopeId, 'p_1');
  assert.equal(plan.payloadHash, baseHash);
  assert.notEqual(baseHash, scheduleRunApprovalPayloadHash(schedule), 'grid v2 and manual v1 hashes are disjoint');

  const variants = [
    ['scheduleId', { ...schedule, id: 'sch_2' }],
    ['runId', schedule, { ...run, id: 'srun_2' }],
    ['occurrenceId', schedule, { ...run, occurrence_id: 'occ_2' }],
    ['attempt', schedule, { ...run, attempt: 2 }],
    ['ownerUserId', { ...schedule, owner_user_id: 'u_2' }],
    ['tenantId', { ...schedule, tenant_id: 't_2' }],
    ['workspaceId', { ...schedule, workspace_id: 'w_2' }],
    ['projectId', { ...schedule, project_id: 'p_2' }],
    ['actionSafety', { ...schedule, action_safety: 'safe' }],
    ['revision', { ...schedule, revision: 4 }],
    ['instructions', { ...schedule, instructions: 'changed instructions' }],
    ['title', { ...schedule, title: 'changed title' }],
  ];
  for (const [label, s, r = run] of variants) {
    assert.notEqual(scheduleGridRunApprovalPayloadHash(s, r), baseHash, `${label} change must move the payload hash`);
  }
  assert.equal(scheduleGridRunApprovalPayloadHash(schedule, run), baseHash, 'deterministic ordering');

  const nowMs = T(DUE);
  const valid = {
    id: 'ap_aaaaaaaaaaaaaaaa', kind: 'schedule.run_now', scope: 'project', scope_id: 'p_1',
    payload_hash: baseHash, status: 'approved', requested_by: 'u_owner', decided_by: 'u_owner',
    expires_at: new Date(nowMs + 60_000).toISOString(),
  };
  assert.equal(scheduleGridRunApprovalRefusal(valid, schedule, run, nowMs), null);
  const cases = [
    ['null approval', null, 'schedules/approval-invalid'],
    ['pending', { ...valid, status: 'pending' }, 'schedules/approval-invalid'],
    ['rejected', { ...valid, status: 'rejected' }, 'schedules/approval-invalid'],
    ['invalidated', { ...valid, status: 'invalidated' }, 'schedules/approval-invalid'],
    ['expired status', { ...valid, status: 'expired' }, 'schedules/approval-expired'],
    ['expires_at passed', { ...valid, expires_at: new Date(nowMs).toISOString() }, 'schedules/approval-expired'],
    ['malformed expiry', { ...valid, expires_at: 'not-a-date' }, 'schedules/approval-expired'],
    ['wrong kind', { ...valid, kind: 'deploy_test' }, 'schedules/approval-invalid'],
    ['wrong scope', { ...valid, scope: 'workspace' }, 'schedules/approval-invalid'],
    ['wrong project', { ...valid, scope_id: 'p_2' }, 'schedules/approval-invalid'],
    ['wrong requester', { ...valid, requested_by: 'u_other' }, 'schedules/approval-invalid'],
    ['wrong decider', { ...valid, decided_by: 'u_other' }, 'schedules/approval-invalid'],
    ['wrong run hash', { ...valid, payload_hash: 'f'.repeat(64) }, 'schedules/approval-plan-mismatch'],
    ['hash of another run', { ...valid, payload_hash: scheduleGridRunApprovalPayloadHash(schedule, { ...run, id: 'srun_2' }) }, 'schedules/approval-plan-mismatch'],
    ['manual v1 hash', { ...valid, payload_hash: scheduleRunApprovalPayloadHash(schedule) }, 'schedules/approval-plan-mismatch'],
  ];
  for (const [label, approval, code] of cases) {
    const refusal = scheduleGridRunApprovalRefusal(approval, schedule, run, nowMs);
    assert.ok(refusal, `${label} must be refused`);
    assert.equal(refusal.code, code, `${label}: ${refusal.message}`);
  }
  const wrongScheduleRun = { ...run, schedule_id: 'sch_other' };
  assert.equal(scheduleGridRunApprovalRefusal(valid, schedule, wrongScheduleRun, nowMs).code, 'schedules/approval-invalid');
});

// ---------------------------------------------------------------------------
// 2. Happy path: grid run → owner request → owner approve → executor claims
//    and consumes once, materializes once, executes once; default OFF; delivery
// ---------------------------------------------------------------------------
test('S-01 grid approval: owner request for one queued grid run → approve → executor tick consumes once and executes once (default OFF, no network)', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    assert.equal(schedule.actionSafety, 'external_write');
    queueAt(ctx, DUE);
    const runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 1);
    const run = runs[0];
    assert.equal(run.requires_approval, 1);
    assert.equal(run.status, 'queued');
    assert.equal(promptRows(ctx, projectId).length, 0);

    // Default OFF + no approval: delivery reports approval_required, tick
    // claims nothing and writes nothing.
    assert.deepEqual(blockersFor(ctx, schedule.id)[0].filter((b) => b === 'approval_required'), ['approval_required']);
    ctx.runtime.scheduler.start();
    let summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0);
    assert.equal(summary.promptCreated, 0);
    assert.equal(summary.skippedApproval, 1);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);

    // No network is used by request or approve: poison global fetch.
    const realFetch = globalThis.fetch;
    let fetchCalls = 0;
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('network must not be used'); };
    let made;
    let decided;
    try {
      made = await requestRunApproval(ctx, schedule.id, { runId: run.id, ttlMs: 300_000 });
      assert.equal(made.status, 201, JSON.stringify(made.body));
      assert.equal(fetchCalls, 0, 'approval request made no network call');
      const approvalId = made.body.approvalId;
      assert.match(approvalId, APPROVAL_ID_RE);
      assert.equal(made.body.kind, 'schedule.run_now');
      assert.equal(made.body.scope, 'project');
      assert.equal(made.body.scopeId, projectId);
      assert.equal(made.body.status, 'pending');
      assert.equal(made.body.idempotent, false);
      assert.equal(made.body.runId, run.id);
      assert.equal(made.body.occurrenceId, run.occurrence_id);
      assert.equal(made.body.attempt, 1);
      assert.equal(made.body.revision, 1);
      assert.equal(made.body.payloadHash, scheduleGridRunApprovalPayloadHash(
        ctx.db.prepare('SELECT * FROM schedules WHERE id = ?').get(schedule.id), run));
      assert.deepEqual(made.body.payload, scheduleGridRunApprovalPayload(
        ctx.db.prepare('SELECT * FROM schedules WHERE id = ?').get(schedule.id), run));
      assert.equal(JSON.stringify(made.body).includes(SENTINEL), false, 'response never echoes prompt content');
      assert.equal(JSON.stringify(made.body).includes(TITLE_SENTINEL), false, 'response never echoes title content');
      const stored = approvalRow(ctx, approvalId);
      assert.equal(stored.status, 'pending');
      assert.equal(stored.requested_by, ctx.actorId);
      assert.equal(stored.decided_by, null);
      assert.equal(stored.scope_id, projectId);
      assert.equal(stored.payload_hash, made.body.payloadHash);
      assert.ok(Date.parse(stored.expires_at) > ctx.clock.now);
      assert.equal(requestEvents(ctx, schedule.id).length, 1);
      const regDetail = JSON.parse(requestEvents(ctx, schedule.id)[0].detail_json);
      assert.equal(requestEvents(ctx, schedule.id)[0].run_id, run.id);
      assert.equal(regDetail.mode, 'grid_run');
      assert.equal(regDetail.approvalId, approvalId);
      assert.equal(regDetail.approvalPayloadHash, made.body.payloadHash);
      assert.equal(runRows(ctx, schedule.id).length, 1, 'request alone queues nothing');
      assert.equal(promptRows(ctx, projectId).length, 0);
      assert.equal(ctx.workerState.calls.length, 0, 'request alone calls no worker');
      assert.equal(auditCount(ctx, 'schedule.grid_run_approval_requested'), 1, 'request is mirrored into audit_events');
      // Content-free inbox context is recorded for the grid-run approval too.
      const inbox = await api(ctx.runtime, '/api/v1/approvals?status=pending');
      assert.equal(inbox.status, 200);
      const inboxRow = inbox.body.approvals.find((entry) => entry.id === approvalId);
      assert.ok(inboxRow, 'grid-run approval is visible in the existing approvals inbox');
      assert.equal(inboxRow.contextRecorded, true);
      assert.equal(inboxRow.scheduleId, schedule.id);
      assert.equal(inboxRow.revision, 1);
      assert.equal(inboxRow.binding?.runId, run.id);
      assert.equal(JSON.stringify(inboxRow).includes(SENTINEL), false);
      assert.equal(JSON.stringify(inboxRow).includes(TITLE_SENTINEL), false);

      // Pending is not authorization: tick still claims nothing.
      summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 0);
      assert.equal(summary.promptCreated, 0);
      assert.equal(consumedRows(ctx).length, 0);
      assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
      assert.deepEqual(blockersFor(ctx, schedule.id)[0].filter((b) => b === 'approval_required'), ['approval_required']);

      // Existing ApprovalService decide route, owner-only for schedule.run_now.
      decided = await decideApproval(ctx, approvalId, 'approved');
      assert.equal(decided.status, 200, JSON.stringify(decided.body));
      assert.equal(decided.body.status, 'approved');
      assert.equal(fetchCalls, 0, 'approval decide made no network call');
      assert.equal(approvalRow(ctx, approvalId).status, 'approved');
      assert.equal(approvalRow(ctx, approvalId).decided_by, ctx.actorId);
      assert.equal(promptRows(ctx, projectId).length, 0, 'approve alone materializes nothing');
      assert.equal(ctx.workerState.calls.length, 0);
      assert.equal(consumedRows(ctx).length, 0, 'approve alone consumes/executes nothing');
      assert.equal(markerRow(ctx, approvalId), undefined);

      // Cross-path reuse is refused: the grid v2 approval cannot authorize the
      // manual run-now admission path, and no manual occurrence/run is created.
      const occurrencesBeforeCrossPath = ctx.db.prepare('SELECT COUNT(*) AS c FROM schedule_occurrences WHERE schedule_id = ?').get(schedule.id).c;
      const crossPath = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/run-now`, {
        method: 'POST', body: { approvalId, idempotencyKey: 's01-cross-path-run-now' },
      });
      assert.equal(crossPath.status, 409, JSON.stringify(crossPath.body));
      assert.equal(crossPath.body.code, 'schedules/approval-plan-mismatch');
      assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM schedule_runs WHERE schedule_id = ?').get(schedule.id).c, 1);
      assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM schedule_occurrences WHERE schedule_id = ?').get(schedule.id).c, occurrencesBeforeCrossPath);

      // Delivery now sees a live approved bound plan waiting for the claim.
      assert.equal(blockersFor(ctx, schedule.id)[0].includes('approval_required'), false,
        JSON.stringify(blockersFor(ctx, schedule.id)[0]));

      // Replay of the request is idempotent and creates NO second approval/event.
      const replay = await requestRunApproval(ctx, schedule.id, { runId: run.id, ttlMs: 300_000 });
      assert.equal(replay.status, 200, JSON.stringify(replay.body));
      assert.equal(replay.body.idempotent, true);
      assert.equal(replay.body.approvalId, approvalId);
      assert.equal(replay.body.status, 'approved');
      assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM approvals WHERE kind = 'schedule.run_now'").get().c, 1);
      assert.equal(requestEvents(ctx, schedule.id).length, 1);
      assert.equal(consumedRows(ctx).length, 0);
    } finally {
      globalThis.fetch = realFetch;
    }

    // The opt-in executor tick: consume + claim + materialize atomically.
    const approvalId = made.body.approvalId;
    const first = ctx.runtime.scheduleExecutor.tick();
    assert.equal(first.errors.length, 0, JSON.stringify(first.errors));
    assert.equal(first.claimed, 1, JSON.stringify(first));
    assert.equal(first.promptCreated, 1);
    assert.equal(first.approvalStaleCancelled, 0);
    const prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].prompt_text, `Synthetic grid approval instructions ${SENTINEL}`);
    assert.equal(prompts[0].title, `S01 grid approval schedule ${TITLE_SENTINEL}`);
    const promptMeta = JSON.parse(prompts[0].metadata_json);
    assert.equal(promptMeta.schedule.runId, run.id);
    assert.equal(promptMeta.schedule.scheduleId, schedule.id);
    const marker = markerRow(ctx, approvalId);
    assert.ok(marker, 'deterministic consumption marker exists for the grid run');
    assert.equal(marker.type, SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT);
    assert.equal(marker.run_id, run.id);
    assert.equal(marker.occurrence_id, run.occurrence_id);
    const detail = JSON.parse(marker.detail_json);
    assert.equal(detail.mode, 'grid_run');
    assert.equal(detail.approvalId, approvalId);
    assert.equal(detail.approvalPayloadHash, made.body.payloadHash);
    assert.equal(detail.attempt, 1);
    assert.equal(detail.revision, 1);
    assert.equal(auditCount(ctx, 'schedule.run_now_approval_consumed'), 1);
    assert.equal(approvalRow(ctx, approvalId).status, 'approved', 'decision status is not overwritten by consumption');
    assert.equal(ctx.runtime.scheduleExecutor.started, false, 'executor stays default OFF');

    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'approved grid run completion');
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(ctx.workerState.calls[0].promptText, prompts[0].prompt_text);

    // No duplicate on further ticks, no second prompt/worker/marker.
    const again = ctx.runtime.scheduleExecutor.tick();
    assert.equal(again.claimed, 0);
    assert.equal(again.promptCreated, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(consumedRows(ctx).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 3. Pending / rejected / expired / revoked are withheld (run stays queued);
//    re-request after rejection/expiry/revocation creates a fresh approval
// ---------------------------------------------------------------------------
test('S-01 grid approval withholding: rejected, expired and revoked approvals never execute; the queued run stays queued and a fresh declaration works', async () => {
  // (a) rejected
  {
    const ctx = makeRuntime();
    try {
      const { projectId, schedule, run } = queueOne(ctx);
      const made = await requestRunApproval(ctx, schedule.id, { runId: run.id, ttlMs: 300_000 });
      assert.equal(made.status, 201);
      const rejected = await decideApproval(ctx, made.body.approvalId, 'rejected');
      assert.equal(rejected.status, 200, JSON.stringify(rejected.body));
      assert.equal(rejected.body.status, 'rejected');
      let summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 0);
      assert.equal(summary.promptCreated, 0);
      assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
      assert.equal(consumedRows(ctx).length, 0);
      assert.equal(promptRows(ctx, projectId).length, 0);
      assert.equal(ctx.workerState.calls.length, 0);
      assert.ok(blockersFor(ctx, schedule.id)[0].includes('approval_required'));
      // A revoked/rejected row stays inert; a new request creates a NEW row.
      const again = await requestRunApproval(ctx, schedule.id, { runId: run.id });
      assert.equal(again.status, 201, JSON.stringify(again.body));
      assert.equal(again.body.idempotent, false);
      assert.notEqual(again.body.approvalId, made.body.approvalId);
      assert.equal(approvalRow(ctx, again.body.approvalId).status, 'pending');
      assert.equal((await decideApproval(ctx, again.body.approvalId, 'approved')).status, 200);
      ctx.runtime.scheduler.start();
      summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 1, JSON.stringify(summary.errors ?? []));
      await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 're-requested approved run');
      assert.equal(promptRows(ctx, projectId).length, 1);
      assert.equal(ctx.workerState.calls.length, 1);
    } finally { await closeRuntime(ctx); }
  }

  // (b) expired at claim: withheld (stays queued, NOT cancelled); fresh request works
  {
    const ctx = makeRuntime();
    try {
      const { projectId, schedule, run } = queueOne(ctx);
      const made = await approvedRun(ctx, schedule.id, run.id, 300_000);
      const expiresAt = Date.parse(made.expiresAt);
      ctx.clock.now = expiresAt + 5_000;
      let summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 0);
      assert.equal(summary.promptCreated, 0);
      assert.equal(summary.approvalExpiredCancelled, 0, 'an unconsumed expired approval is not a consumed-stale cancellation');
      assert.equal(summary.approvalStaleCancelled, 0);
      assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
      assert.equal(runRows(ctx, schedule.id)[0].error, null);
      assert.equal(consumedRows(ctx).length, 0, 'the expired approval is NOT consumed');
      assert.equal(promptRows(ctx, projectId).length, 0);
      assert.equal(ctx.workerState.calls.length, 0);
      assert.ok(blockersFor(ctx, schedule.id)[0].includes('approval_required'));

      // A fresh request at the current clock is 201 (the expired row is not
      // outstanding); default TTL still ends far in the future for this clock.
      const fresh = await requestRunApproval(ctx, schedule.id, { runId: run.id });
      assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
      assert.notEqual(fresh.body.approvalId, made.approvalId);
      assert.ok(Date.parse(fresh.body.expiresAt) > ctx.clock.now);
      assert.equal((await decideApproval(ctx, fresh.body.approvalId, 'approved')).status, 200);
      ctx.runtime.scheduler.start();
      summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 1, JSON.stringify(summary.errors ?? []));
      await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'fresh after expiry run');
      assert.equal(promptRows(ctx, projectId).length, 1);
      assert.equal(consumedRows(ctx).length, 1);
      assert.equal(markerRow(ctx, fresh.body.approvalId).run_id, run.id);
    } finally { await closeRuntime(ctx); }
  }

  // (c) revoked before consumption; revoke is owner-only + idempotent; after
  // consumption a revoke is refused as approval-consumed.
  {
    const ctx = makeRuntime();
    try {
      const { projectId, schedule, run } = queueOne(ctx);
      const made = await approvedRun(ctx, schedule.id, run.id);
      const approvalId = made.approvalId;
      const revoked = await revokeApproval(ctx, schedule.id, { runId: run.id, approvalId });
      assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
      assert.equal(revoked.body.revoked, true);
      assert.equal(revoked.body.status, 'invalidated');
      assert.equal(approvalRow(ctx, approvalId).status, 'invalidated');
      const revokeEvents = ctx.db.prepare('SELECT * FROM schedule_events WHERE schedule_id = ? AND type = ?')
        .all(schedule.id, SCHEDULE_GRID_RUN_APPROVAL_REVOKED_EVENT);
      assert.equal(revokeEvents.length, 1);
      assert.equal(revokeEvents[0].run_id, run.id);
      assert.equal(JSON.parse(revokeEvents[0].detail_json).previousStatus, 'approved');
      assert.equal(auditCount(ctx, 'approval.revoked'), 1);
      let summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 0);
      assert.equal(summary.promptCreated, 0);
      assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
      assert.equal(consumedRows(ctx).length, 0);
      assert.equal(promptRows(ctx, projectId).length, 0);
      // repeated revoke is idempotent and writes nothing new
      const again = await revokeApproval(ctx, schedule.id, { runId: run.id, approvalId });
      assert.equal(again.status, 200, JSON.stringify(again.body));
      assert.equal(again.body.idempotent, true);
      assert.equal(again.body.revoked, false);
      assert.equal(again.body.status, 'invalidated');
      // "decisions are final": the revoked approval cannot be approved later
      const late = await decideApproval(ctx, approvalId, 'approved');
      assert.ok([400, 409].includes(late.status), JSON.stringify(late.body));
      assert.equal(approvalRow(ctx, approvalId).status, 'invalidated');

      // Fresh request → approve → execute once.
      const fresh = await approvedRun(ctx, schedule.id, run.id);
      assert.notEqual(fresh.approvalId, approvalId);
      ctx.runtime.scheduler.start();
      summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 1, JSON.stringify(summary.errors ?? []));
      await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'post-revoke run');
      assert.equal(promptRows(ctx, projectId).length, 1);
      // Revoking AFTER consumption is refused and leaves the marker intact.
      const post = await revokeApproval(ctx, schedule.id, { runId: run.id, approvalId: fresh.approvalId });
      assert.equal(post.status, 409, JSON.stringify(post.body));
      assert.equal(post.body.code, 'schedules/approval-consumed');
      assert.equal(approvalRow(ctx, fresh.approvalId).status, 'approved');
      assert.equal(markerRow(ctx, fresh.approvalId).run_id, run.id);
    } finally { await closeRuntime(ctx); }
  }
});

// ---------------------------------------------------------------------------
// 5. Reuse across runs: an approval bound to run A never authorizes run B,
//    even if a registration event for run B is DB-injected pointing at it
// ---------------------------------------------------------------------------
test('S-01 grid approval reuse: run A approval executes only run A; a copied/injected registration for run B cannot reuse it', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { overlapPolicy: 'queue' });
    queueAt(ctx, DUE);
    queueAt(ctx, NEXT_DUE);
    const runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 2, 'two grid runs queued for the same schedule');
    const [runA, runB] = runs;
    assert.notEqual(runA.id, runB.id);
    assert.notEqual(runA.occurrence_id, runB.occurrence_id);

    const made = await approvedRun(ctx, schedule.id, runA.id);
    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 1, JSON.stringify(summary.errors ?? []));
    assert.equal(summary.promptCreated, 1);
    const afterFirst = runRows(ctx, schedule.id);
    assert.notEqual(afterFirst[0].status, 'queued', 'run A was claimed');
    assert.equal(afterFirst[1].status, 'queued', 'run B is still queued');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(consumedRows(ctx).length, 1);
    assert.equal(consumedRows(ctx)[0].run_id, runA.id);

    // Adversarial DB write: register run A's approval for run B with run B's
    // own payload hash. The approval row's payload_hash still binds run A, so
    // the live lookup and the candidate query both refuse it.
    const scheduleRow = ctx.db.prepare('SELECT * FROM schedules WHERE id = ?').get(schedule.id);
    const forgedDetail = {
      scheduleId: schedule.id, workspaceId: scheduleRow.workspace_id,
      mode: 'grid_run', approvalId: made.approvalId,
      approvalPayloadHash: scheduleGridRunApprovalPayloadHash(scheduleRow, runB),
      runId: runB.id, occurrenceId: runB.occurrence_id, attempt: runB.attempt,
      revision: scheduleRow.revision, expiresAt: made.expiresAt,
    };
    ctx.db.prepare(`INSERT INTO schedule_events
        (id, schedule_id, occurrence_id, run_id, type, actor_user_id, detail_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run('sevt_s01_forged_reuse', schedule.id, runB.occurrence_id, runB.id,
        SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT, ctx.actorId, JSON.stringify(forgedDetail),
        new Date(ctx.clock.now).toISOString());
    const second = ctx.runtime.scheduleExecutor.tick();
    assert.equal(second.claimed, 0, 'forged registration must not authorize run B');
    assert.equal(second.promptCreated, 0);
    assert.equal(runRows(ctx, schedule.id)[1].status, 'queued');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(consumedRows(ctx).length, 1);

    // The genuine run B needs its own approval bound to its own run identity.
    const fresh = await approvedRun(ctx, schedule.id, runB.id);
    assert.notEqual(fresh.approvalId, made.approvalId);
    assert.notEqual(fresh.payloadHash, made.payloadHash);
    const third = ctx.runtime.scheduleExecutor.tick();
    assert.equal(third.claimed, 1, JSON.stringify(third.errors ?? []));
    assert.equal(promptRows(ctx, projectId).length, 2);
    assert.equal(consumedRows(ctx).length, 2);
    assert.equal(markerRow(ctx, fresh.approvalId).run_id, runB.id);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 6. Tampered approval identity fields: wrong requester/decider/scope refuse;
//    restoring the owner-bound fields lets the same unconsumed approval run once
// ---------------------------------------------------------------------------
test('S-01 grid approval binding tamper: wrong decided_by, requested_by or scope_id withholds the run; restoring them allows the one valid execution', async () => {
  const ctx = makeRuntime();
  try {
    const { projectId, schedule, run } = queueOne(ctx);
    const made = await approvedRun(ctx, schedule.id, run.id);
    const id = made.approvalId;

    ctx.db.prepare('UPDATE approvals SET decided_by = ? WHERE id = ?').run('u_s01_other_decider', id);
    let summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0);
    assert.equal(consumedRows(ctx).length, 0);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
    assert.equal(promptRows(ctx, projectId).length, 0);
    ctx.db.prepare('UPDATE approvals SET decided_by = ? WHERE id = ?').run(ctx.actorId, id);

    ctx.db.prepare('UPDATE approvals SET requested_by = ? WHERE id = ?').run('u_s01_other_requester', id);
    summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0);
    assert.equal(consumedRows(ctx).length, 0);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
    assert.equal(promptRows(ctx, projectId).length, 0);
    ctx.db.prepare('UPDATE approvals SET requested_by = ? WHERE id = ?').run(ctx.actorId, id);

    ctx.db.prepare('UPDATE approvals SET scope_id = ? WHERE id = ?').run('p_s01_other_project', id);
    summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0);
    assert.equal(consumedRows(ctx).length, 0);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
    assert.equal(promptRows(ctx, projectId).length, 0);
    ctx.db.prepare('UPDATE approvals SET scope_id = ? WHERE id = ?').run(projectId, id);

    assert.equal(approvalRow(ctx, id).status, 'approved');
    ctx.runtime.scheduler.start();
    summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 1, JSON.stringify(summary.errors ?? []));
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'restored owner approval run');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(consumedRows(ctx).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 7. DB-injected requires_approval without a registered approval, and a manual
//    v1 approval, never authorize a grid run; a manual run cannot be approved
//    through the grid run-id route (no cross-path shortcut)
// ---------------------------------------------------------------------------
test('S-01 grid approval bypass attempts: injected requires_approval flag, manual v1 approval and manual run-now admission cannot bypass the grid per-run approval', async () => {
  // (a) safe run with a DB-injected requires_approval=1 and no marker
  {
    const ctx = makeRuntime();
    try {
      const projectId = addProject(ctx);
      const schedule = makeSchedule(ctx, projectId, { actionSafety: 'safe' });
      queueAt(ctx, DUE);
      const run = runRows(ctx, schedule.id)[0];
      assert.equal(run.requires_approval, 0);
      ctx.db.prepare('UPDATE schedule_runs SET requires_approval = 1 WHERE id = ?').run(run.id);
      ctx.runtime.scheduler.start();
      const summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 0, 'an injected flag without a registered approval is not self-authorizing');
      assert.equal(summary.promptCreated, 0);
      assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
      assert.equal(consumedRows(ctx).length, 0);
      assert.equal(promptRows(ctx, projectId).length, 0);
      assert.equal(ctx.workerState.calls.length, 0);
      assert.ok(blockersFor(ctx, schedule.id)[0].includes('approval_required'));
    } finally { await closeRuntime(ctx); }
  }

  // (b) manual v1 approval for the same schedule never authorizes its queued grid run
  {
    const ctx = makeRuntime();
    try {
      const projectId = addProject(ctx);
      const schedule = makeSchedule(ctx, projectId, { overlapPolicy: 'queue' });
      queueAt(ctx, DUE);
      const run = runRows(ctx, schedule.id)[0];
      const manual = await requestManualApproval(ctx, schedule.id, { ttlMs: 300_000 });
      assert.equal(manual.status, 201, JSON.stringify(manual.body));
      assert.equal(manual.body.payload.runId, undefined, 'manual v1 payload has no run binding');
      assert.equal(manual.body.payload.mode, undefined);
      const scheduleRow = ctx.db.prepare('SELECT * FROM schedules WHERE id = ?').get(schedule.id);
      assert.equal(manual.body.payloadHash, scheduleRunApprovalPayloadHash(scheduleRow));
      assert.notEqual(manual.body.payloadHash, scheduleGridRunApprovalPayloadHash(scheduleRow, run));
      assert.equal((await decideApproval(ctx, manual.body.approvalId, 'approved')).status, 200);
      ctx.runtime.scheduler.start();
      const summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 0, 'the v1 manual approval does not authorize the queued grid run');
      assert.equal(summary.promptCreated, 0);
      assert.equal(runRows(ctx, schedule.id).find((row) => row.id === run.id).status, 'queued');
      assert.equal(consumedRows(ctx).length, 0);
      assert.equal(promptRows(ctx, projectId).length, 0);
      assert.equal(ctx.workerState.calls.length, 0);

      // The manual run-now path consumes the v1 approval on a synthetic manual
      // run. That manual run cannot be approved again via the grid runId route.
      const admitted = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/run-now`, {
        method: 'POST', body: { approvalId: manual.body.approvalId, idempotencyKey: 's01-manual-path' },
      });
      assert.equal(admitted.status, 202, JSON.stringify(admitted.body));
      const viaRunId = await requestRunApproval(ctx, schedule.id, { runId: admitted.body.runId });
      assert.equal(viaRunId.status, 409, JSON.stringify(viaRunId.body));
      assert.equal(viaRunId.body.code, 'schedules/approval-not-applicable');
    } finally { await closeRuntime(ctx); }
  }
});

// ---------------------------------------------------------------------------
// 8. Concurrency: Promise.all requests collapse to one approval row;
//    Promise.all / raced executor ticks claim, consume and materialize once
// ---------------------------------------------------------------------------
test('S-01 grid approval concurrency: Promise.all request replay returns one approval; Promise.all and a raced executor tick claim/materialize/consume exactly once', async () => {
  const ctx = makeRuntime();
  try {
    const { projectId, schedule, run } = queueOne(ctx);
    const results = await Promise.all(Array.from({ length: 8 }, () => requestRunApproval(ctx, schedule.id, { runId: run.id })));
    const created = results.filter((r) => r.status === 201);
    const replayed = results.filter((r) => r.status === 200);
    assert.equal(created.length, 1, JSON.stringify(results.map((r) => r.status)));
    assert.equal(replayed.length, 7, JSON.stringify(results.map((r) => r.status)));
    assert.equal(new Set(results.map((r) => r.body.approvalId)).size, 1);
    assert.equal(replayed.every((r) => r.body.idempotent === true && r.body.status === 'pending'), true);
    const approvalId = created[0].body.approvalId;
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM approvals WHERE kind = 'schedule.run_now'").get().c, 1);
    assert.equal(requestEvents(ctx, schedule.id).length, 1, 'exactly one registration event');
    assert.equal((await decideApproval(ctx, approvalId, 'approved')).status, 200);

    const raced = new ScheduleExecutor({
      db: ctx.db, schedules: ctx.svc, scheduler: ctx.runtime.scheduler,
      materializePrompt: ctx.runtime.scheduleExecutor.materializePrompt,
      clock: () => ctx.clock.now,
    });
    ctx.runtime.scheduler.start();
    const summaries = await Promise.all(Array.from({ length: 8 }, (_, i) => Promise.resolve().then(
      () => (i % 2 === 0 ? ctx.runtime.scheduleExecutor : raced).tick(),
    )));
    const claimed = summaries.reduce((n, s) => n + s.claimed, 0);
    const createdPrompts = summaries.reduce((n, s) => n + s.promptCreated, 0);
    assert.equal(claimed, 1, JSON.stringify(summaries.map((s) => s.claimed)));
    assert.equal(createdPrompts, 1, JSON.stringify(summaries.map((s) => s.promptCreated)));
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'concurrent approved grid run');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(consumedRows(ctx).length, 1);
    assert.equal(markerRow(ctx, approvalId).run_id, run.id);
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    assert.equal(raced.tick().claimed, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(consumedRows(ctx).length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 9. Restart/recovery: the registration + consumed marker persist; the reopened
//    runtime never re-claims, re-consumes or recreates the prompt
// ---------------------------------------------------------------------------
test('S-01 grid approval restart: persisted approval/marker survive restart; recovery tick and scheduler execute exactly once and post-consumption revoke stays refused', async () => {
  let ctx = makeRuntime();
  const projectId = addProject(ctx);
  const schedule = makeSchedule(ctx, projectId);
  queueAt(ctx, DUE);
  const run = runRows(ctx, schedule.id)[0];
  const made = await approvedRun(ctx, schedule.id, run.id);
  const first = ctx.runtime.scheduleExecutor.tick();
  assert.equal(first.claimed, 1, JSON.stringify(first.errors ?? []));
  assert.equal(first.promptCreated, 1);
  const prompt = promptRows(ctx, projectId)[0];
  assert.equal(prompt.status, 'queued');
  assert.equal(runRows(ctx, schedule.id)[0].status, 'running');
  assert.equal(markerRow(ctx, made.approvalId).run_id, run.id);
  const { dir, dbPath } = ctx;
  await closeRuntime(ctx, { keepDir: true });

  ctx = makeRuntime({ dir, dbPath, clock: DUE });
  try {
    assert.equal(markerRow(ctx, made.approvalId).run_id, run.id, 'consumed marker persisted');
    assert.equal(requestEvents(ctx, schedule.id).length, 1, 'registration persisted');
    assert.equal(approvalRow(ctx, made.approvalId).status, 'approved');
    const rec = ctx.runtime.scheduleExecutor.recover();
    assert.equal(rec.errors.length, 0, JSON.stringify(rec.errors));
    assert.equal(rec.staleClaimsFailed, 0);
    assert.equal(rec.claimed, 0);
    assert.equal(rec.promptCreated, 0);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'running');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(consumedRows(ctx).length, 1);
    const again = ctx.runtime.scheduleExecutor.tick();
    assert.equal(again.claimed, 0);
    assert.equal(consumedRows(ctx).length, 1);
    ctx.runtime.scheduler.start();
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'recovered approved grid run');
    assert.equal(ctx.workerState.calls.length, 1, 'exactly one worker execution after restart');
    assert.equal(promptRows(ctx, projectId).length, 1, 'restart reuses the existing prompt');
    assert.equal(promptRows(ctx, projectId)[0].id, prompt.id);
    const post = await revokeApproval(ctx, schedule.id, { runId: run.id, approvalId: made.approvalId });
    assert.equal(post.status, 409, JSON.stringify(post.body));
    assert.equal(post.body.code, 'schedules/approval-consumed');
    assert.equal(ctx.runtime.scheduleExecutor.tick().claimed, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(consumedRows(ctx).length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 10. Stale plan cancel: a recurrence edit cancels the stale queued approved
//     grid run without materializing and without consuming the approval
// ---------------------------------------------------------------------------
test('S-01 grid approval stale rule: a recurrence edit cancels the stale queued approved grid run (ruleStaleCancelled) without a prompt/consumption', async () => {
  const ctx = makeRuntime();
  try {
    const { projectId, schedule, run } = queueOne(ctx);
    const made = await approvedRun(ctx, schedule.id, run.id);
    const updated = ctx.svc.update({
      actorId: ctx.actorId, scheduleId: schedule.id,
      recurrence: { freq: 'daily', hour: 10, minute: 0 },
    });
    assert.ok(updated.revision > 1);
    ctx.runtime.scheduler.start();
    const summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0);
    assert.equal(summary.promptCreated, 0);
    assert.equal(summary.ruleStaleCancelled, 1, JSON.stringify(summary));
    const after = runRows(ctx, schedule.id)[0];
    assert.equal(after.status, 'cancelled');
    assert.match(after.error, /schedule rule changed/);
    assert.equal(consumedRows(ctx).length, 0, 'the stale-plan approval was never consumed');
    assert.equal(markerRow(ctx, made.approvalId), undefined);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 11. Resumed schedule: queued grid approval-required run survives pause/resume;
//     an approval taken before pause is stale after the resume revision bump
// ---------------------------------------------------------------------------
test('S-01 grid approval resume: pause/resume leaves the queued run queued; the pre-pause approval is stale and a fresh approval on the current revision executes once', async () => {
  const ctx = makeRuntime();
  try {
    const { projectId, schedule, run } = queueOne(ctx);
    const pre = await approvedRun(ctx, schedule.id, run.id);
    ctx.svc.pause({ scheduleId: schedule.id, actorId: ctx.actorId, reason: 's01 owner paused' });
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued', 'pause does not consume or cancel the approved grid run');
    ctx.svc.resume({ scheduleId: schedule.id, actorId: ctx.actorId });
    const resumedSchedule = ctx.db.prepare('SELECT * FROM schedules WHERE id = ?').get(schedule.id);
    assert.ok(resumedSchedule.revision >= 3, 'pause/resume bumped the revision');
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
    ctx.runtime.scheduler.start();
    let summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0, 'the pre-pause approval no longer matches the current revision');
    assert.equal(consumedRows(ctx).length, 0);
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);
    assert.ok(blockersFor(ctx, schedule.id)[0].includes('approval_required'));

    const fresh = await requestRunApproval(ctx, schedule.id, { runId: run.id });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    assert.notEqual(fresh.body.approvalId, pre.approvalId);
    assert.equal(fresh.body.revision, resumedSchedule.revision);
    assert.equal((await decideApproval(ctx, fresh.body.approvalId, 'approved')).status, 200);
    summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 1, JSON.stringify(summary.errors ?? []));
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'post-resume approved run');
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(consumedRows(ctx).length, 1);
    assert.equal(markerRow(ctx, fresh.body.approvalId).run_id, run.id);
    assert.equal(ctx.workerState.calls.length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 12. Retry suppression: an approved grid external_write run that fails never
//     auto-creates a retry run / second prompt / second consumption
// ---------------------------------------------------------------------------
test('S-01 grid approval retry: an approved external_write grid run that fails suppresses retry (no second run/prompt/consumption)', async () => {
  const ctx = makeRuntime({ worker: async () => ({ status: 'failed', error: 'synthetic S01 grid failure' }) });
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId, { failurePolicy: 'retry', failureMaxRetries: 2 });
    queueAt(ctx, DUE);
    const run = runRows(ctx, schedule.id)[0];
    const made = await approvedRun(ctx, schedule.id, run.id);
    ctx.runtime.scheduler.start();
    const first = ctx.runtime.scheduleExecutor.tick();
    assert.equal(first.claimed, 1, JSON.stringify(first.errors ?? []));
    assert.equal(first.promptCreated, 1);
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'failed', 'failed approved grid run');
    const runs = runRows(ctx, schedule.id);
    assert.equal(runs.length, 1, 'no automatic retry run for a requires_approval run');
    assert.equal(runs[0].id, run.id);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(consumedRows(ctx).length, 1);
    const suppressed = ctx.db.prepare("SELECT detail_json FROM schedule_events WHERE schedule_id = ? AND type = 'retry_suppressed'").get(schedule.id);
    assert.ok(suppressed, 'retry_suppressed event recorded');
    assert.equal(JSON.parse(suppressed.detail_json).reason, 'external_write');
    assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM schedule_events WHERE schedule_id = ? AND type = 'retry_queued'").get(schedule.id).c, 0);
    const again = ctx.runtime.scheduleExecutor.tick();
    assert.equal(again.claimed, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
    assert.equal(consumedRows(ctx).length, 1);
    assert.equal(approvalRow(ctx, made.approvalId).status, 'approved');
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 4. Edited schedule parameters invalidate an approved plan; the run stays
//    queued; a fresh approval on the new revision executes the edited prompt
// ---------------------------------------------------------------------------
test('S-01 grid approval invalidation: editing instructions/title/action safety after approval makes the plan stale (never consumed); fresh approval runs the new plan', async () => {
  const ctx = makeRuntime();
  try {
    const { projectId, schedule, run } = queueOne(ctx);
    const made = await approvedRun(ctx, schedule.id, run.id);
    assert.equal(approvalRow(ctx, made.approvalId).status, 'approved');
    assert.equal(blockersFor(ctx, schedule.id)[0].includes('approval_required'), false);

    // Owner edits the material prompt text after approval (revision bumps).
    const edited = ctx.svc.update({ actorId: ctx.actorId, scheduleId: schedule.id, instructions: 'S01 EDITED instructions after approval' });
    assert.equal(edited.revision, 2);
    assert.ok(blockersFor(ctx, schedule.id)[0].includes('approval_required'), 'stale approval must not settle delivery');
    let summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0, 'a changed plan must never be materialized');
    assert.equal(summary.promptCreated, 0);
    assert.equal(consumedRows(ctx).length, 0);
    assert.equal(approvalRow(ctx, made.approvalId).status, 'approved', 'the stale approval row is not rewritten');
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);

    // New request is 201 (old approved plan is stale, not outstanding).
    const fresh = await requestRunApproval(ctx, schedule.id, { runId: run.id });
    assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
    assert.notEqual(fresh.body.approvalId, made.approvalId);
    assert.equal(fresh.body.revision, 2);
    assert.notEqual(fresh.body.payloadHash, made.payloadHash);
    assert.equal((await decideApproval(ctx, fresh.body.approvalId, 'approved')).status, 200);
    ctx.runtime.scheduler.start();
    summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 1, JSON.stringify(summary.errors ?? []));
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'edited-plan approved run');
    const prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].prompt_text, 'S01 EDITED instructions after approval');
    assert.equal(ctx.workerState.calls.length, 1);
  } finally { await closeRuntime(ctx); }

  // action safety edit after approval invalidates the plan and withholds the
  // approval-flagged run (never runs unapproved just because the schedule became safe).
  {
    const ctx = makeRuntime();
    try {
      const { projectId, schedule, run } = queueOne(ctx);
      const made = await approvedRun(ctx, schedule.id, run.id);
      const edited = ctx.svc.update({ actorId: ctx.actorId, scheduleId: schedule.id, actionSafety: 'safe' });
      assert.equal(edited.actionSafety, 'safe');
      assert.ok(edited.revision > 1);
      const summary = ctx.runtime.scheduleExecutor.tick();
      assert.equal(summary.claimed, 0);
      assert.equal(summary.promptCreated, 0);
      assert.equal(consumedRows(ctx).length, 0);
      assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
      assert.equal(runRows(ctx, schedule.id)[0].requires_approval, 1);
      assert.equal(promptRows(ctx, projectId).length, 0);
      assert.ok(markerRow(ctx, made.approvalId) === undefined);
      assert.ok(blockersFor(ctx, schedule.id)[0].includes('approval_required'));
    } finally { await closeRuntime(ctx); }
  }
});

// ---------------------------------------------------------------------------
// 13. Request/revoke guards: strict bodies, wrong/missing run, safe/manual/
//     paused/not-queued refusals, non-owner service actors; refused requests
//     write no approval and no registration event
// ---------------------------------------------------------------------------
test('S-01 grid approval guards: strict HTTP bodies, run/schedule state refusals, non-owner service actors and zero writes on refusal', async () => {
  const ctx = makeRuntime();
  try {
    const projectId = addProject(ctx);
    const schedule = makeSchedule(ctx, projectId);
    queueAt(ctx, DUE);
    const run = runRows(ctx, schedule.id)[0];
    const approvalsAtStart = ctx.db.prepare('SELECT COUNT(*) AS c FROM approvals').get().c;
    const eventsAtStart = ctx.db.prepare('SELECT COUNT(*) AS c FROM schedule_events').get().c;

    // Strict body validation: runId must be non-empty text <= 200, only known
    // fields, integer ttlMs within range, JSON content type required.
    for (const bad of [{ runId: '' }, { runId: 123 }, { runId: 'x'.repeat(201) },
      { runId: run.id, unknownField: true }, { runId: run.id, ttlMs: 1000 }, { runId: null }]) {
      const res = await requestRunApproval(ctx, schedule.id, bad);
      assert.equal(res.status, 400, `${JSON.stringify(bad)}: ${JSON.stringify(res.body)}`);
      assert.match(res.body.code, /^schedules\/(invalid-input|invalid-body)$/);
    }
    let res = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/approval-request`, {
      method: 'POST', headers: { 'content-type': 'text/plain' }, raw: JSON.stringify({ runId: run.id }),
    });
    assert.equal(res.status, 415);
    res = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/approval-request`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, raw: '{not-json',
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'schedules/invalid-json');

    // Unknown run / run from another schedule.
    res = await requestRunApproval(ctx, schedule.id, { runId: 'srun_missing' });
    assert.equal(res.status, 404, JSON.stringify(res.body));
    assert.equal(res.body.code, 'schedules/run-not-found');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM approvals').get().c, approvalsAtStart);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM schedule_events').get().c, eventsAtStart);

    // Revoke body + target guards.
    res = await revokeApproval(ctx, schedule.id, {});
    assert.equal(res.status, 400);
    res = await revokeApproval(ctx, schedule.id, { runId: run.id });
    assert.equal(res.status, 400);
    res = await revokeApproval(ctx, schedule.id, { runId: run.id, approvalId: 'not-an-approval-id' });
    assert.equal(res.status, 400);
    res = await revokeApproval(ctx, schedule.id, { runId: run.id, approvalId: `ap_${'b'.repeat(16)}`, extra: true });
    assert.equal(res.status, 400);
    res = await api(ctx.runtime, `/api/v1/schedules/${schedule.id}/approval-revoke`, { method: 'GET' });
    assert.equal(res.status, 404);
    res = await revokeApproval(ctx, schedule.id, { runId: run.id, approvalId: `ap_${'b'.repeat(16)}` });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.code, 'schedules/approval-invalid');
    res = await revokeApproval(ctx, schedule.id, { runId: 'srun_missing', approvalId: `ap_${'b'.repeat(16)}` });
    assert.equal(res.status, 404);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM approvals').get().c, approvalsAtStart);
    assert.equal(requestEvents(ctx, schedule.id).length, 0);

    // A safe schedule run never needs (and refuses) a grid approval.
    const safeSchedule = makeSchedule(ctx, projectId, {
      actionSafety: 'safe', recurrence: { freq: 'daily', hour: 11, minute: 0 },
    });
    queueAt(ctx, '2026-01-01T11:00:00Z');
    const safeRun = runRows(ctx, safeSchedule.id)[0];
    assert.equal(safeRun.requires_approval, 0);
    res = await requestRunApproval(ctx, safeSchedule.id, { runId: safeRun.id });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.code, 'schedules/approval-not-required');
    assert.equal(requestEvents(ctx, safeSchedule.id).length, 0);

    // A paused schedule refuses a new run approval request (no row written).
    ctx.svc.pause({ scheduleId: schedule.id, actorId: ctx.actorId, reason: 's01 guards paused' });
    res = await requestRunApproval(ctx, schedule.id, { runId: run.id });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.code, 'schedules/paused');
    assert.equal(requestEvents(ctx, schedule.id).length, 0);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS c FROM approvals').get().c, approvalsAtStart);

    // Only a queued run can request approval: execute one fully, then ask again.
    const late = makeSchedule(ctx, projectId, { recurrence: { freq: 'daily', hour: 12, minute: 0 } });
    queueAt(ctx, '2026-01-01T12:00:00Z');
    const lateRun = runRows(ctx, late.id)[0];
    const lateApproval = await approvedRun(ctx, late.id, lateRun.id);
    ctx.runtime.scheduler.start();
    const claimed = ctx.runtime.scheduleExecutor.tick();
    assert.ok(claimed.claimed >= 1, JSON.stringify(claimed));
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(lateRun.id)?.status === 'succeeded', 'guards late run');
    res = await requestRunApproval(ctx, late.id, { runId: lateRun.id });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal(res.body.code, 'schedules/run-not-queued');
    assert.equal(markerRow(ctx, lateApproval.approvalId).run_id, lateRun.id);

    // Service-level actor matrix (same legacy store, no session): a non-owner
    // member is 403 schedules/owner-only; a non-member is 404 schedules/not-found.
    ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
      .run('u_s01_member', ctx.tenantId, 's01-member@example.invalid', 'S01 Member', 'engineer', 'active');
    ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
      .run(ctx.orgId, 'u_s01_member', 'engineer');
    assert.throws(() => ctx.svc.requestQueuedRunApproval({
      actorId: 'u_s01_member', scheduleId: schedule.id, runId: run.id,
    }), (error) => error.code === 'schedules/owner-only' && error.status === 403);
    assert.throws(() => ctx.svc.requestQueuedRunApproval({
      actorId: 'u_s01_member', scheduleId: late.id, runId: lateRun.id,
    }), (error) => error.code === 'schedules/owner-only' && error.status === 403);
    assert.throws(() => ctx.svc.revokeRunApproval({
      actorId: 'u_s01_member', scheduleId: late.id, runId: lateRun.id, approvalId: lateApproval.approvalId,
    }), (error) => error.code === 'schedules/owner-only' && error.status === 403);
    assert.throws(() => ctx.svc.requestQueuedRunApproval({
      actorId: 'u_s01_outsider', scheduleId: schedule.id, runId: run.id,
    }), (error) => error.code === 'schedules/not-found' && error.status === 404);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 14. Static wiring: app.js line budget unchanged; exactly one additive revoke
//     POST route; the request route is reused (runId); service additions never
//     tick/kick/fetch/materialize; the executor keeps the authoritative guard
// ---------------------------------------------------------------------------
test('S-01 grid approval wiring: app.js stays 14962 lines, one approval-revoke POST and the reused approval-request POST, no dispatch/network in new service methods, executor guard intact', () => {
  const appSource = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const lines = appSource.split('\n').length - (appSource.endsWith('\n') ? 1 : 0);
  assert.equal(lines, 14962, 'same-line additive app.js wiring keeps the exact recorded line budget');
  assert.equal((appSource.match(/app\.post\('\/api\/v1\/schedules\/:id\/approval-request'/g) ?? []).length, 1);
  assert.equal((appSource.match(/app\.post\('\/api\/v1\/schedules\/:id\/approval-revoke'/g) ?? []).length, 1);
  assert.equal((appSource.match(/app\.get\('\/api\/v1\/schedules\/:id\/approval-revoke'/g) ?? []).length, 0);
  assert.equal((appSource.match(/createScheduleApprovalRevokeHandler/g) ?? []).length >= 2, true);
  assert.ok(appSource.includes('approvalService: approvals'));
  assert.ok(appSource.includes('promptQueue.armRunNextWatcher(pending.id, pending.project_id)'),
    'W753: autoStartScheduler startup re-arm uses the promptQueue use-case export (not an undefined bare identifier)');

  const source = readFileSync(new URL('../../../packages/shall-product/src/schedules.js', import.meta.url), 'utf8');
  const request = source.slice(
    source.indexOf('  requestQueuedRunApproval(input = {}) {'),
    source.indexOf('  consumeQueuedRunApproval(input = {}) {'),
  );
  const consume = source.slice(
    source.indexOf('  consumeQueuedRunApproval(input = {}) {'),
    source.indexOf('  revokeRunApproval(input = {}) {'),
  );
  const revoke = source.slice(
    source.indexOf('  revokeRunApproval(input = {}) {'),
    source.indexOf('   * Owner-only manual run-now admission.'),
  );
  assert.ok(request.length > 0 && consume.length > 0 && revoke.length > 0, 'new method slices resolved');
  for (const [name, method] of [['requestQueuedRunApproval', request], ['consumeQueuedRunApproval', consume], ['revokeRunApproval', revoke]]) {
    for (const forbidden of [/\.tick\s*\(/, /\.kick\s*\(/, /fetch\s*\(/, /from ['"]node:http/, /from ['"]node:https/,
      /prompt_runs/, /child_process/, /provider\b/i]) {
      assert.equal(forbidden.test(method), false, `${name} must not ${String(forbidden)}`);
    }
  }
  assert.ok(request.includes('this.approvalService.request('), 'the grid request goes through the existing ApprovalService');
  assert.ok(request.includes('schedules/approval-not-required'));
  assert.ok(request.includes('schedules/approval-not-applicable'));
  assert.ok(consume.includes('scheduleGridRunApprovalLiveApproval(this.db, run, schedule, nowMs)'));
  assert.ok(consume.includes('schedule.${SCHEDULE_RUN_APPROVAL_CONSUMED_EVENT}'));
  assert.ok(revoke.includes("status = 'invalidated'"));
  assert.ok(source.includes('scheduleRunApprovalReadiness(this.db, run, row, nowMs)'));

  const executor = readFileSync(new URL('../src/scheduleExecutor.js', import.meta.url), 'utf8');
  assert.ok(executor.includes('this.schedules.consumeQueuedRunApproval({ runId: run.id, now: nowMs })'));
  assert.ok(executor.includes('SCHEDULE_GRID_RUN_APPROVAL_REQUESTED_EVENT'));
  assert.ok(executor.includes('scheduleRunApprovalConsumedState(this.db, run, schedule, nowMs)'));
  assert.ok(/if \(Number\(run\.requires_approval\) === 1\) \{/.test(executor));
  assert.ok(executor.includes("else if (schedule.action_safety !== 'safe')"));

  const http = readFileSync(new URL('../src/scheduleRunNowHttp.js', import.meta.url), 'utf8');
  assert.ok(http.includes('schedules.requestQueuedRunApproval('));
  assert.ok(http.includes('schedules.revokeRunApproval('));
  assert.ok(http.includes("SCHEDULE_APPROVAL_ALLOWED_FIELDS = Object.freeze(['ttlMs', 'runId'])"));
});

// ---------------------------------------------------------------------------
// 15. Loopback IdP actor/role matrix for the grid per-run approval path
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-s01test.apps.googleusercontent.com';
const CLIENT_SECRET = 's01-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-s01', email: 's01-owner@example.invalid', email_verified: true,
  name: 'S01 Owner', picture: 'https://example.invalid/s01-owner.png',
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
      verified: true, issuer: ISSUER, subject, verifiedAt: new Date().toISOString(), method: 's01-test-verified-identity',
    }),
  });
  const ownerUserId = runtime.bootstrap.owner.id;
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `s01-link-${subject}` });
  return service.completeLink({ claimId: claim.id, proofToken: proof.token, confirmation: { type: 's01-test-verified-identity' } });
}
function sessionCookie(runtime, userId) {
  runtime.accountMigration.ensureAccountForUser(userId);
  const session = runtime.accountMigration.createSessionForUser({ userId });
  return `shall_web_session=${session.token}`;
}
function addRoleUser(ctx, id, orgRole) {
  ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
    .run(id, ctx.tenantId, `${id}@example.invalid`, id, 'engineer', 'active');
  ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(ctx.orgId, id, orgRole);
  return sessionCookie(ctx.runtime, id);
}

test('S-01 grid approval auth matrix: signed-out 401, non-owner 403/404 on request/revoke, admin decide 403 owner-only, owner request/approve/revoke work and the run executes once', async () => {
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
          body: { name: 'S01 auth project', workspaceId: ctx.workspaceId },
        });
        assert.equal(proj.status, 201, JSON.stringify(proj.body));
        const projectId = proj.body.project.id;
        const created = await api(ctx.runtime, '/api/v1/schedules', {
          method: 'POST', cookie: owner.cookie,
          body: {
            projectId, title: 'S01 auth external schedule', instructions: `Auth approval synthetic ${SENTINEL}`,
            timezone: 'UTC', startsAt: DUE, recurrence: { freq: 'daily', hour: 9, minute: 0 },
            actionSafety: 'external_write', actorId: 'u_spoofed', ownerUserId: 'u_spoofed',
          },
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const schedule = created.body.schedule;
        assert.equal(schedule.actionSafety, 'external_write');
        assert.notEqual(schedule.ownerUserId, 'u_spoofed');
        const ownerUserId = schedule.ownerUserId;
        ctx.clock.now = T(DUE);
        ctx.svc.tick({ now: T(DUE) });
        const run = runRows(ctx, schedule.id)[0];
        assert.ok(run, 'grid run queued');
        assert.equal(run.requires_approval, 1);
        const base = `/api/v1/schedules/${schedule.id}`;

        const writerCookie = addRoleUser(ctx, 'u_s01_http_writer', 'engineer');
        const observerCookie = addRoleUser(ctx, 'u_s01_http_observer', 'observer');
        const adminCookie = addRoleUser(ctx, 'u_s01_http_admin', 'org_admin');

        const otherTenant = 't_s01_other'; const otherOrg = 'o_s01_other';
        const otherUser = 'u_s01_other_owner'; const otherWorkspace = 'w_s01_other';
        ctx.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)').run(otherTenant, 's01-other-tenant', 'S01 Other');
        ctx.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(otherOrg, otherTenant, 'S01 Other Org');
        ctx.db.prepare('INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)')
          .run(otherUser, otherTenant, 's01-other@example.invalid', 'S01 Other Owner', 'org_owner', 'active');
        ctx.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(otherOrg, otherUser, 'org_owner');
        ctx.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(otherWorkspace, otherOrg, 'S01 Other WS');
        const otherCookie = sessionCookie(ctx.runtime, otherUser);

        // Signed-out: both POST routes require a session.
        let res = await api(ctx.runtime, `${base}/approval-request`, { method: 'POST', body: { runId: run.id } });
        assert.equal(res.status, 401, JSON.stringify(res.body));
        assert.equal(res.body.code, 'auth/not-signed-in');
        res = await api(ctx.runtime, `${base}/approval-revoke`, {
          method: 'POST', body: { runId: run.id, approvalId: `ap_${'b'.repeat(16)}` },
        });
        assert.equal(res.status, 401, JSON.stringify(res.body));

        // Non-owner same-org accounts cannot request; cross-tenant is 404.
        res = await api(ctx.runtime, `${base}/approval-request`, { method: 'POST', cookie: observerCookie, body: { runId: run.id } });
        assert.equal(res.status, 403, JSON.stringify(res.body));
        res = await api(ctx.runtime, `${base}/approval-request`, { method: 'POST', cookie: writerCookie, body: { runId: run.id } });
        assert.equal(res.status, 403, JSON.stringify(res.body));
        assert.equal(res.body.code, 'schedules/owner-only');
        res = await api(ctx.runtime, `${base}/approval-request`, { method: 'POST', cookie: otherCookie, body: { runId: run.id } });
        assert.equal(res.status, 404, JSON.stringify(res.body));
        assert.equal(requestEvents(ctx, schedule.id).length, 0, 'refused non-owner requests wrote no registration');

        // Owner requests approval for the exact queued grid run.
        res = await api(ctx.runtime, `${base}/approval-request`, {
          method: 'POST', cookie: owner.cookie, body: { runId: run.id, ttlMs: 300_000 },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        const approvalId = res.body.approvalId;
        assert.match(approvalId, APPROVAL_ID_RE);
        assert.equal(res.body.kind, 'schedule.run_now');
        assert.equal(res.body.scopeId, projectId);
        assert.equal(res.body.runId, run.id);
        assert.equal(approvalRow(ctx, approvalId).requested_by, ownerUserId);
        assert.equal(JSON.stringify(res.body).includes(SENTINEL), false);
        const inbox = await api(ctx.runtime, '/api/v1/approvals?status=pending', { cookie: owner.cookie });
        assert.equal(inbox.status, 200);
        assert.ok(inbox.body.approvals.some((a) => a.id === approvalId), 'owner approvals inbox lists the grid-run approval');

        // A non-owner project approver (org_admin) gets 403 owner-only at decide
        // and the approval stays pending; writer/observer cannot approve either.
        res = await api(ctx.runtime, `/api/v1/approvals/${approvalId}/decide`, {
          method: 'POST', cookie: adminCookie, body: { decision: 'approved' },
        });
        assert.equal(res.status, 403, JSON.stringify(res.body));
        assert.equal(res.body.code, 'approval/owner-only');
        res = await api(ctx.runtime, `/api/v1/approvals/${approvalId}/decide`, {
          method: 'POST', cookie: writerCookie, body: { decision: 'approved' },
        });
        assert.ok([403, 404].includes(res.status), `engineer decide ${res.status}`);
        let row = approvalRow(ctx, approvalId);
        assert.equal(row.status, 'pending', 'refused decisions leave the approval pending');
        assert.equal(row.decided_by, null);
        assert.equal(row.decided_at, null);

        // Owner decides via the existing route.
        res = await api(ctx.runtime, `/api/v1/approvals/${approvalId}/decide`, {
          method: 'POST', cookie: owner.cookie, body: { decision: 'approved' },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.status, 'approved');
        assert.equal(approvalRow(ctx, approvalId).decided_by, ownerUserId);

        // Non-owner writer/observer cannot revoke the approved grid approval; cross-tenant 404.
        res = await api(ctx.runtime, `${base}/approval-revoke`, {
          method: 'POST', cookie: writerCookie, body: { runId: run.id, approvalId },
        });
        assert.equal(res.status, 403, JSON.stringify(res.body));
        assert.equal(res.body.code, 'schedules/owner-only');
        res = await api(ctx.runtime, `${base}/approval-revoke`, {
          method: 'POST', cookie: observerCookie, body: { runId: run.id, approvalId },
        });
        assert.equal(res.status, 403, JSON.stringify(res.body));
        res = await api(ctx.runtime, `${base}/approval-revoke`, {
          method: 'POST', cookie: otherCookie, body: { runId: run.id, approvalId },
        });
        assert.equal(res.status, 404, JSON.stringify(res.body));
        assert.equal(approvalRow(ctx, approvalId).status, 'approved', 'refused non-owner revokes left the approval approved');

        // Owner revokes; the run stays queued and no non-owner can make it run.
        res = await api(ctx.runtime, `${base}/approval-revoke`, {
          method: 'POST', cookie: owner.cookie, body: { runId: run.id, approvalId },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        assert.equal(res.body.status, 'invalidated');
        assert.equal(approvalRow(ctx, approvalId).status, 'invalidated');
        let summary = ctx.runtime.scheduleExecutor.tick();
        assert.equal(summary.claimed, 0);
        assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
        assert.equal(consumedRows(ctx).length, 0);
        assert.equal(promptRows(ctx, projectId).length, 0);

        // Owner requests and approves a fresh grid-run approval → executor
        // consumes once and the synthetic worker executes exactly once.
        res = await api(ctx.runtime, `${base}/approval-request`, {
          method: 'POST', cookie: owner.cookie, body: { runId: run.id, ttlMs: 300_000 },
        });
        assert.equal(res.status, 201, JSON.stringify(res.body));
        const approval2 = res.body.approvalId;
        assert.notEqual(approval2, approvalId);
        res = await api(ctx.runtime, `/api/v1/approvals/${approval2}/decide`, {
          method: 'POST', cookie: owner.cookie, body: { decision: 'approved' },
        });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        ctx.runtime.scheduler.start();
        summary = ctx.runtime.scheduleExecutor.tick();
        assert.equal(summary.claimed, 1, JSON.stringify(summary.errors ?? []));
        await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'auth approved grid run');
        assert.equal(promptRows(ctx, projectId).length, 1);
        assert.equal(consumedRows(ctx).length, 1);
        assert.equal(markerRow(ctx, approval2).run_id, run.id);
        assert.equal(ctx.workerState.calls.length, 1);
        assert.equal(runRows(ctx, schedule.id)[0].status, 'succeeded');
      } finally { await closeRuntime(ctx); }
    });
  } finally { await provider.close?.(); }
});

// ---------------------------------------------------------------------------
// 16. Archive gate ordering: an archived destination defers the approved grid
//     run WITHOUT consuming the approval; restoring executes the same approval
// ---------------------------------------------------------------------------
test('S-01 grid approval archive gate: an archived destination defers the approved grid run without burning the approval; restoring executes it once', async () => {
  const ctx = makeRuntime();
  try {
    const { projectId, schedule, run } = queueOne(ctx);
    const made = await approvedRun(ctx, schedule.id, run.id);
    ctx.db.prepare("UPDATE projects SET status = 'archived' WHERE id = ?").run(projectId);
    let summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 0);
    assert.equal(summary.promptCreated, 0);
    assert.ok(summary.archivedDeferred >= 1, JSON.stringify(summary));
    assert.equal(consumedRows(ctx).length, 0, 'the archive deferral must not burn the approval');
    assert.equal(markerRow(ctx, made.approvalId), undefined);
    assert.equal(runRows(ctx, schedule.id)[0].status, 'queued');
    assert.equal(promptRows(ctx, projectId).length, 0);
    assert.equal(ctx.workerState.calls.length, 0);

    ctx.db.prepare("UPDATE projects SET status = 'active' WHERE id = ?").run(projectId);
    ctx.runtime.scheduler.start();
    summary = ctx.runtime.scheduleExecutor.tick();
    assert.equal(summary.claimed, 1, JSON.stringify(summary.errors ?? []));
    assert.equal(summary.promptCreated, 1);
    await waitFor(() => ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id)?.status === 'succeeded', 'unarchived approved grid run');
    assert.equal(consumedRows(ctx).length, 1);
    assert.equal(markerRow(ctx, made.approvalId).run_id, run.id);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
  } finally { await closeRuntime(ctx); }
});

// ---------------------------------------------------------------------------
// 17. W753 regression: autoStartScheduler startup re-arm of a durable
//     sendNowNext marker must use promptQueue.armRunNextWatcher (no undefined
//     identifier ReferenceError) and actually claim + execute the marked prompt.
// ---------------------------------------------------------------------------
test('W753 regression restart re-arm: autoStartScheduler with a persisted sendNowNext marker boots without ReferenceError and executes the marked prompt', async () => {
  let ctx = makeRuntime();
  const projectId = addProject(ctx);
  const created = await api(ctx.runtime, '/api/v1/prompts', {
    method: 'POST', body: { projectId, promptText: 'S01 W753 sendNowNext restart regression prompt', priority: 'low' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const promptId = created.body.id;
  assert.ok(promptId, 'prompt id present');
  const before = ctx.db.prepare('SELECT status, metadata_json FROM prompt_runs WHERE id = ?').get(promptId);
  assert.equal(before.status, 'queued');
  const meta = JSON.parse(before.metadata_json ?? '{}');
  meta.sendNowNext = { commandId: 's01-w753-rearm-command', at: new Date(ctx.clock.now).toISOString(), projectId };
  ctx.db.prepare('UPDATE prompt_runs SET metadata_json = ? WHERE id = ?').run(JSON.stringify(meta), promptId);
  const { dir, dbPath } = ctx;
  await closeRuntime(ctx, { keepDir: true });

  // Before the W753 fix this createApp call threw
  // ReferenceError: armRunNextWatcher is not defined during startup re-arm.
  ctx = makeRuntime({ dir, dbPath, clock: DUE, autoStartScheduler: true });
  try {
    await waitFor(() => ctx.workerState.calls.some((call) => call.id === promptId), 're-armed sendNowNext prompt claimed/executed');
    await waitFor(() => ctx.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId)?.status === 'completed', 're-armed prompt completed');
    assert.equal(ctx.workerState.calls.filter((call) => call.id === promptId).length, 1);
    const after = ctx.db.prepare('SELECT status, metadata_json FROM prompt_runs WHERE id = ?').get(promptId);
    assert.equal(after.status, 'completed');
    assert.equal(JSON.parse(after.metadata_json ?? '{}').sendNowNext, undefined, 'the marker is cleared by the real claim');
  } finally { await closeRuntime(ctx); }
});

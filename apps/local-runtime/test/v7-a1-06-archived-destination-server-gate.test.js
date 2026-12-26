// SW-595 / V7-A1-06 / P0 — archived destination server-side gate.
//
// Builds a REAL temp createApp (temp SQLite file + temp dataDir), drives the
// real HTTP prompt/workspace-tree/workspace-lifecycle routes, and installs a
// deterministic fake scheduler worker (no model call) to count claims.
//
// Keychain-free and credentials-suite-free by construction. No full npm test.
//
// Covered:
//   * direct POST /api/v1/prompts is refused with 409 queue/destination-archived
//     for archived project / ancestor folder / workspace / conversation, with
//     zero prompt_runs and zero queue-setting changes;
//   * non-archived and other-workspace destinations still work;
//   * send-now and retry refuse archived destinations (no row transition);
//   * DurablePromptScheduler.tick claims zero archived-destination rows, while
//     an eligible unarchived row in the same tick is still claimed;
//   * ScheduleExecutor.tick defers archived schedules without beginRun /
//     prompt materialization / worker calls; after restore an explicit tick
//     works, while restore itself resumes nothing;
//   * read routes stay available for archived destinations.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

const TREE = '/api/v1/workspace-tree';
const WINDOW = 'gate-window';
const T = (value) => Date.parse(value);
const DUE = '2026-01-01T09:00:00Z';
const ARCHIVED_CODE = 'queue/destination-archived';

async function req(app, path, { method = 'GET', body } = {}) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, body: data, text };
}

async function post(app, path, body) {
  return req(app, path, { method: 'POST', body });
}

function makeRuntime(t, { scheduleNow = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w595-archive-gate-'));
  const workerCalls = [];
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dir, 'runtime.sqlite'),
    dataDir: dir,
    autoStartScheduler: false,
    autoRunSchedules: false,
    ...(typeof scheduleNow === 'function' ? { scheduleNow } : {}),
    scheduler: {
      concurrency: 2,
      perProjectConcurrency: 2,
      pollMs: 600_000,
      leaseMs: 120_000,
      heartbeatMs: 1_000,
      monitorMs: 1_000,
      worker: async (run) => {
        workerCalls.push(run.id);
        return { status: 'completed', output: 'w595 archived-gate fixture output' };
      },
    },
  });
  t.after(async () => {
    try { runtime.scheduleExecutor?.stop?.(); } catch { /* ignore */ }
    try { await runtime.scheduler?.stop?.({ timeoutMs: 1_000 }); } catch { /* ignore */ }
    try { runtime.scheduleTickTimer && clearInterval(runtime.scheduleTickTimer); } catch { /* ignore */ }
    try { runtime.db?.close?.(); } catch { /* ignore */ }
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    runtime, app: runtime.app, db: runtime.db, bootstrap: runtime.bootstrap,
    workerCalls, dir,
  };
}

async function makeProject(ctx, name, workspaceId = ctx.bootstrap.workspaceId) {
  const res = await post(ctx.app, '/api/v1/projects', { name, workspaceId });
  assert.equal(res.status, 201, res.text);
  return res.body.project.id;
}

async function makeConversation(ctx, projectId, title = 'gate conversation') {
  const res = await post(ctx.app, '/api/v1/conversations', { projectId, title });
  assert.equal(res.status, 201, res.text);
  const id = res.body.id ?? res.body.conversation?.id;
  assert.ok(id, 'conversation id returned');
  return id;
}

async function snapshot(ctx) {
  const res = await req(ctx.app, `${TREE}?windowId=${encodeURIComponent(WINDOW)}`);
  assert.equal(res.status, 200, res.text);
  return res.body.snapshot;
}

async function archiveTreeKey(ctx, workspaceId, key) {
  const before = await snapshot(ctx);
  const preview = await post(ctx.app, `${TREE}/preview`, {
    windowId: WINDOW, workspaceId, key, action: 'archive',
  });
  assert.equal(preview.status, 200, preview.text);
  const body = {
    windowId: WINDOW, workspaceId, key,
    expectedRevision: before.revision,
    impactToken: preview.body.preview.token,
  };
  if (preview.body.preview.requiresActiveWorkDecision) body.activeWork = { decision: 'keep' };
  const archived = await post(ctx.app, `${TREE}/archive`, body);
  assert.equal(archived.status, 200, archived.text);
  assert.equal(archived.body.result.archived, true, archived.text);
  return archived.body;
}

async function restoreTreeKey(ctx, workspaceId, key) {
  const before = await snapshot(ctx);
  const restored = await post(ctx.app, `${TREE}/restore`, {
    windowId: WINDOW, workspaceId, key, expectedRevision: before.revision,
  });
  assert.equal(restored.status, 200, restored.text);
  assert.equal(restored.body.result.restored, true, restored.text);
  return restored.body;
}

async function createPrompt(ctx, projectId, text, extra = {}) {
  return post(ctx.app, '/api/v1/prompts', {
    projectId, promptText: text, mode: 'ask', priority: 'medium', ...extra,
  });
}

function promptCount(ctx, projectId = null) {
  if (projectId) return Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(projectId).c);
  return Number(ctx.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c);
}

function row(ctx, promptId) {
  return ctx.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
}

async function waitFor(predicate, label, timeoutMs = 3000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// 1. Direct HTTP prompt creation: archived destinations fail closed
// ---------------------------------------------------------------------------
test('V7-A1-06 P0 gate: direct POST /api/v1/prompts refuses archived project/folder/workspace/conversation with zero prompt_runs; active and restored destinations work', async (t) => {
  const ctx = makeRuntime(t);
  const { app, bootstrap } = ctx;
  const ws1 = bootstrap.workspaceId;
  const ws2Res = await post(app, '/api/v1/workspaces', { organizationId: bootstrap.orgId, name: 'W595 Archived Studio' });
  assert.equal(ws2Res.status, 201, ws2Res.text);
  const ws2 = ws2Res.body.workspace.id;

  // --- archived project (canonical projects.status) --------------------------
  const pProject = await makeProject(ctx, 'W595 canonical archived project');
  await archiveTreeKey(ctx, ws1, `project:${pProject}`);
  const beforeProject = promptCount(ctx);
  let res = await createPrompt(ctx, pProject, 'W595 must not queue in an archived project');
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, ARCHIVED_CODE);
  assert.equal(res.body.archived, true);
  assert.equal(res.body.reason, 'project');
  assert.equal(res.body.destination.projectId, pProject);
  assert.equal(res.body.destination.key, `project:${pProject}`);
  assert.equal(promptCount(ctx), beforeProject, 'refused create wrote no prompt_runs');
  assert.equal(promptCount(ctx, pProject), 0);
  res = await createPrompt(ctx, pProject, 'W595 must not queue execute mode either', { mode: 'execute' });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, ARCHIVED_CODE);
  assert.equal(promptCount(ctx), beforeProject, 'refused execute-mode create wrote no prompt_runs');

  // read/admin route stays available
  const readArchived = await req(app, `/api/v1/prompts?projectId=${encodeURIComponent(pProject)}`);
  assert.equal(readArchived.status, 200, readArchived.text);

  // restore lifts the gate and a direct POST then creates normally
  const restoredProject = await restoreTreeKey(ctx, ws1, `project:${pProject}`);
  assert.equal(restoredProject.result.reactivated, false);
  assert.equal(restoredProject.result.resumedSchedules, 0);
  assert.equal(restoredProject.result.resumedRuns, 0);
  res = await createPrompt(ctx, pProject, 'W595 allowed after project restore', { commandId: 'w595-restored-project' });
  assert.equal(res.status, 201, res.text);
  assert.equal(row(ctx, res.body.id).status, 'queued');

  // an idempotent replay is also refused while archived (gate runs before replay)
  const pIdempotent = await makeProject(ctx, 'W595 idempotent replay project');
  res = await createPrompt(ctx, pIdempotent, 'W595 idempotent archived replay', { commandId: 'w595-idempotent-replay' });
  assert.equal(res.status, 201, res.text);
  const countBeforeIdempotentReplay = promptCount(ctx);
  await archiveTreeKey(ctx, ws1, `project:${pIdempotent}`);
  res = await createPrompt(ctx, pIdempotent, 'W595 idempotent archived replay', { commandId: 'w595-idempotent-replay' });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, ARCHIVED_CODE);
  assert.equal(promptCount(ctx), countBeforeIdempotentReplay,
    'an idempotent replay to an archived destination creates/queues nothing and fails closed');

  // --- archived ancestor folder (owner-scoped tree overlay) ------------------
  const pFolder = await makeProject(ctx, 'W595 project under archived folder');
  let snap = await snapshot(ctx);
  const folderRes = await post(app, `${TREE}/create-folder`, {
    windowId: WINDOW, workspaceId: ws1, name: 'W595 Archived folder',
    parentId: `workspace:${ws1}`, expectedRevision: snap.revision,
  });
  assert.equal(folderRes.status, 200, folderRes.text);
  const folderKey = folderRes.body.result.folder.key;
  snap = await snapshot(ctx);
  const moved = await post(app, `${TREE}/move`, {
    windowId: WINDOW, workspaceId: ws1, key: `project:${pFolder}`,
    targetParentId: folderKey, expectedRevision: snap.revision,
  });
  assert.equal(moved.status, 200, moved.text);
  await archiveTreeKey(ctx, ws1, folderKey);
  assert.equal(ctx.db.prepare('SELECT status FROM projects WHERE id = ?').get(pFolder).status, 'active',
    'folder archive is an overlay marker, not a project status change');
  const beforeFolder = promptCount(ctx);
  res = await createPrompt(ctx, pFolder, 'W595 must not queue under an archived ancestor folder');
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, ARCHIVED_CODE);
  assert.equal(res.body.reason, 'folder');
  assert.equal(res.body.destination.key, folderKey);
  assert.equal(promptCount(ctx), beforeFolder);
  await restoreTreeKey(ctx, ws1, folderKey);
  res = await createPrompt(ctx, pFolder, 'W595 allowed after folder restore');
  assert.equal(res.status, 201, res.text);

  // --- archived workspace (workspace_lifecycle_v1, not a project column) ------
  const pWorkspace = await makeProject(ctx, 'W595 project in archived workspace', ws2);
  const wsArchive = await post(app, `/api/v1/workspaces/${encodeURIComponent(ws2)}/archive`, {});
  assert.equal(wsArchive.status, 200, wsArchive.text);
  assert.equal(wsArchive.body.workspace.status, 'archived');
  const beforeWorkspace = promptCount(ctx);
  res = await createPrompt(ctx, pWorkspace, 'W595 must not queue in an archived workspace');
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, ARCHIVED_CODE);
  assert.equal(res.body.reason, 'workspace');
  assert.equal(res.body.destination.workspaceId, ws2);
  assert.equal(promptCount(ctx), beforeWorkspace);

  // direct project status is still active: workspace lifecycle is the gate
  assert.equal(ctx.db.prepare('SELECT status FROM projects WHERE id = ?').get(pWorkspace).status, 'active');

  // --- archived conversation destination (canonical conversations.archived) ---
  const pConversation = await makeProject(ctx, 'W595 archived conversation project');
  const conversationId = await makeConversation(ctx, pConversation);
  await archiveTreeKey(ctx, ws1, `chat:${conversationId}`);
  const beforeConversation = promptCount(ctx);
  res = await createPrompt(ctx, pConversation, 'W595 must not queue into an archived conversation', { conversationId });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, ARCHIVED_CODE);
  assert.equal(res.body.reason, 'conversation');
  assert.equal(res.body.destination.key, `chat:${conversationId}`);
  assert.equal(promptCount(ctx), beforeConversation);
  // same active project, fresh (non-archived) conversation: allowed
  res = await createPrompt(ctx, pConversation, 'W595 allowed into a fresh conversation');
  assert.equal(res.status, 201, res.text);

  // --- non-archived + cross-workspace isolation -------------------------------
  const pOtherWorkspace = await makeProject(ctx, 'W595 active project in another workspace');
  const beforeOther = promptCount(ctx, pOtherWorkspace);
  res = await createPrompt(ctx, pOtherWorkspace, 'W595 allowed in active other workspace');
  assert.equal(res.status, 201, res.text);
  assert.equal(promptCount(ctx, pOtherWorkspace), beforeOther + 1,
    'archived ws2 / folder / project / conversation never block another workspace');
  assert.equal(row(ctx, res.body.id).status, 'queued');
});

// ---------------------------------------------------------------------------
// 2. send-now / retry refusal + scheduler claim skip + restore no auto-run
// ---------------------------------------------------------------------------
test('V7-A1-06 P0 gate: send-now and retry refuse archived destinations; scheduler tick skips archived rows with 0 worker calls; unarchived rows run; restore alone resumes nothing', async (t) => {
  const ctx = makeRuntime(t);
  const { app, runtime, bootstrap } = ctx;
  const ws1 = bootstrap.workspaceId;
  const ws2Res = await post(app, '/api/v1/workspaces', { organizationId: bootstrap.orgId, name: 'W595 Scheduler Archived Studio' });
  assert.equal(ws2Res.status, 201, ws2Res.text);
  const ws2 = ws2Res.body.workspace.id;

  const pProject = await makeProject(ctx, 'W595 sched archived project');
  const pFolder = await makeProject(ctx, 'W595 sched folder project');
  const pConversation = await makeProject(ctx, 'W595 sched conversation project');
  const pWorkspace = await makeProject(ctx, 'W595 sched workspace project', ws2);
  const pActive = await makeProject(ctx, 'W595 sched active project');

  // queued / failed rows exist BEFORE their destinations are archived
  let res = await createPrompt(ctx, pProject, 'W595 queued archived-project prompt');
  assert.equal(res.status, 201, res.text);
  const promptProject = res.body.id;
  res = await createPrompt(ctx, pProject, 'W595 failed archived-project retry');
  assert.equal(res.status, 201, res.text);
  const promptRetry = res.body.id;
  ctx.db.prepare("UPDATE prompt_runs SET status = 'failed' WHERE id = ?").run(promptRetry);
  res = await createPrompt(ctx, pFolder, 'W595 queued archived-folder prompt');
  assert.equal(res.status, 201, res.text);
  const promptFolder = res.body.id;
  const conversationId = await makeConversation(ctx, pConversation);
  res = await createPrompt(ctx, pConversation, 'W595 queued archived-conversation prompt', { conversationId });
  assert.equal(res.status, 201, res.text);
  const promptConversation = res.body.id;
  res = await createPrompt(ctx, pWorkspace, 'W595 queued archived-workspace prompt');
  assert.equal(res.status, 201, res.text);
  const promptWorkspace = res.body.id;
  res = await createPrompt(ctx, pActive, 'W595 eligible active prompt');
  assert.equal(res.status, 201, res.text);
  const promptActive = res.body.id;

  // archive every fixture destination through the real tree/lifecycle routes
  let snap = await snapshot(ctx);
  const folderRes = await post(app, `${TREE}/create-folder`, {
    windowId: WINDOW, workspaceId: ws1, name: 'W595 Sched archived folder',
    parentId: `workspace:${ws1}`, expectedRevision: snap.revision,
  });
  assert.equal(folderRes.status, 200, folderRes.text);
  const folderKey = folderRes.body.result.folder.key;
  snap = await snapshot(ctx);
  assert.equal((await post(app, `${TREE}/move`, {
    windowId: WINDOW, workspaceId: ws1, key: `project:${pFolder}`,
    targetParentId: folderKey, expectedRevision: snap.revision,
  })).status, 200);
  await archiveTreeKey(ctx, ws1, folderKey);
  await archiveTreeKey(ctx, ws1, `project:${pProject}`);
  await archiveTreeKey(ctx, ws1, `chat:${conversationId}`);
  const wsArchive = await post(app, `/api/v1/workspaces/${encodeURIComponent(ws2)}/archive`, {});
  assert.equal(wsArchive.status, 200, wsArchive.text);

  // --- scheduler tick: only the active destination is claimed ----------------
  runtime.scheduler.start();
  runtime.scheduler.tick();
  await waitFor(() => ctx.workerCalls.length === 1 && ctx.workerCalls[0] === promptActive,
    'only the eligible unarchived prompt is claimed');
  await waitFor(() => row(ctx, promptActive).status === 'completed', 'eligible prompt completes');
  await sleep(30); // let the post-completion kick timer tick once and prove it finds nothing else
  assert.deepEqual(ctx.workerCalls, [promptActive]);
  for (const id of [promptProject, promptFolder, promptConversation, promptWorkspace]) {
    assert.equal(row(ctx, id).status, 'queued', `archived queued row ${id} stayed queued without a worker call`);
  }
  assert.equal(row(ctx, promptRetry).status, 'failed', 'failed archived row was not silently retried');

  // --- send-now refuses every archived category ------------------------------
  const blockedSends = [
    [promptProject, pProject],
    [promptFolder, pFolder],
    [promptConversation, pConversation],
    [promptWorkspace, pWorkspace],
  ];
  for (const [promptId, projectId] of blockedSends) {
    res = await post(app, `/api/v1/prompts/${encodeURIComponent(promptId)}/send-now`, {
      projectId, onBusy: 'block',
    });
    assert.equal(res.status, 409, `${promptId}: ${res.text}`);
    assert.equal(res.body.code, ARCHIVED_CODE);
    assert.equal(res.body.archived, true);
    assert.equal(row(ctx, promptId).status, 'queued', `send-now left ${promptId} untouched`);
    assert.equal(row(ctx, promptId).lease_owner, null, `send-now never claimed ${promptId}`);
  }
  assert.deepEqual(ctx.workerCalls, [promptActive], 'send-now refusals produced zero worker calls');

  // --- retry refuses an archived destination ---------------------------------
  res = await post(app, `/api/v1/prompts/${encodeURIComponent(promptRetry)}/retry`, { projectId: pProject });
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.code, ARCHIVED_CODE);
  assert.equal(res.body.archived, true);
  assert.equal(row(ctx, promptRetry).status, 'failed', 'retry refusal left the row failed');
  assert.equal(row(ctx, promptRetry).attempts, 0);

  // --- restore returns flags and does NOT itself resume any work -------------
  const restored = await restoreTreeKey(ctx, ws1, `project:${pProject}`);
  assert.equal(restored.result.reactivated, false);
  assert.equal(restored.result.resumedSchedules, 0);
  assert.equal(restored.result.resumedRuns, 0);
  await sleep(50);
  assert.deepEqual(ctx.workerCalls, [promptActive], 'restore route alone never called a worker or scheduler tick');
  assert.equal(row(ctx, promptProject).status, 'queued', 'restored project queued row is not auto-claimed by restore');

  // a later explicit scheduler tick can claim the restored destination only
  runtime.scheduler.tick();
  await waitFor(() => ctx.workerCalls.includes(promptProject), 'explicit tick claims the restored queued prompt');
  await waitFor(() => row(ctx, promptProject).status === 'completed', 'restored prompt completes after explicit tick');
  await sleep(30);
  assert.equal(ctx.workerCalls.includes(promptFolder), false, 'still-archived folder destination stays unclaimed');
  assert.equal(ctx.workerCalls.includes(promptConversation), false, 'still-archived conversation stays unclaimed');
  assert.equal(ctx.workerCalls.includes(promptWorkspace), false, 'still-archived workspace stays unclaimed');
  assert.equal(ctx.workerCalls.includes(promptRetry), false);
});

// ---------------------------------------------------------------------------
// 3. ScheduleExecutor: no schedule prompt materialization / worker while archived
// ---------------------------------------------------------------------------
test('V7-A1-06 P0 gate: ScheduleExecutor defers an archived destination with no beginRun/prompt/worker; restore alone resumes nothing; explicit ticks work after restore', async (t) => {
  const clock = { now: T('2025-12-31T08:00:00Z') };
  const ctx = makeRuntime(t, { scheduleNow: () => clock.now });
  const { app, runtime, bootstrap } = ctx;
  const ws1 = bootstrap.workspaceId;
  const pSched = await makeProject(ctx, 'W595 scheduled archived project');
  const schedule = runtime.schedules.create({
    actorId: bootstrap.owner.id,
    projectId: pSched,
    title: 'W595 daily archived schedule',
    instructions: 'Summarize the work for W595.',
    timezone: 'UTC',
    startsAt: DUE,
    recurrence: { freq: 'daily', hour: 9, minute: 0 },
  });
  assert.ok(schedule.id, 'schedule created');

  await archiveTreeKey(ctx, ws1, `project:${pSched}`);
  assert.equal(ctx.db.prepare('SELECT status FROM projects WHERE id = ?').get(pSched).status, 'archived');

  clock.now = T(DUE);
  const queued = runtime.schedules.tick();
  assert.equal(queued.runsQueued, 1, 'the active schedule still queues its occurrence; dispatch is what is gated');
  const run = ctx.db.prepare('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY rowid ASC').get(schedule.id);
  assert.ok(run);
  assert.equal(run.status, 'queued');
  assert.equal(promptCount(ctx, pSched), 0, 'schedules.tick never creates a prompt');

  const archivedTick = runtime.scheduleExecutor.tick();
  assert.equal(archivedTick.errors.length, 0, JSON.stringify(archivedTick.errors));
  assert.equal(archivedTick.archivedDeferred, 1, 'the archived schedule run is explicitly deferred');
  assert.equal(archivedTick.claimed, 0);
  assert.equal(archivedTick.promptCreated, 0);
  assert.equal(promptCount(ctx, pSched), 0, 'no prompt_runs row materialized while archived');
  assert.equal(ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id).status, 'queued',
    'no beginRun claim was recorded while archived');
  assert.equal(ctx.db.prepare('SELECT status FROM schedule_occurrences WHERE id = ?').get(run.occurrence_id).status, 'queued');

  runtime.scheduler.start();
  runtime.scheduler.tick();
  await sleep(30);
  assert.deepEqual(ctx.workerCalls, [], 'no worker can run without a materialized prompt');

  // restore clears only the archive marker; no prompt/schedule/run state change
  const restored = await restoreTreeKey(ctx, ws1, `project:${pSched}`);
  assert.equal(restored.result.resumedSchedules, 0);
  assert.equal(restored.result.resumedRuns, 0);
  await sleep(40);
  assert.equal(promptCount(ctx, pSched), 0, 'restore alone materializes nothing');
  assert.deepEqual(ctx.workerCalls, [], 'restore alone invokes no worker');
  assert.equal(ctx.db.prepare('SELECT status FROM schedule_runs WHERE id = ?').get(run.id).status, 'queued');

  // an explicit schedule executor tick now materializes the one due prompt
  const restoredTick = runtime.scheduleExecutor.tick();
  assert.equal(restoredTick.errors.length, 0, JSON.stringify(restoredTick.errors));
  assert.equal(restoredTick.claimed, 1);
  assert.equal(restoredTick.promptCreated, 1);
  assert.equal(promptCount(ctx, pSched), 1);
  runtime.scheduler.tick();
  await waitFor(() => ctx.workerCalls.length === 1 && row(ctx, ctx.workerCalls[0]).status === 'completed',
    'restored scheduled prompt is explicitly claimed and executed once');
});

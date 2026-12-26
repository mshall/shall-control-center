// IMM-02 legacy compatibility: these tests exercise pre-existing goal behaviour that
// predates governed evidence-gate enforcement; the production default stays 'governed'.
process.env.SHALL_GOAL_EVIDENCE_GATE_MODE = 'compat';

// V6.5 §3/§4 — Goals HTTP API + inline prompt-queue backend slice.
//
// Real in-memory SQLite store + real migrations, real Hono app routes and the
// real DurablePromptScheduler. The scheduler worker is replaced by a controlled
// fake (through createApp({ scheduler: { worker } })) so claims, busy lanes and
// cooperative cancellations are observable without a model or paid API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, { timeoutMs = 2000, intervalMs = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function setup(options = {}) {
  return createApp({ dbPath: ':memory:', autoStartScheduler: false, localAIAdmissionMode: 'off', ...options }); // W876: stub-worker queue test; local-AI admission out of scope
}

async function req(app, path, { method = 'GET', body } = {}) {
  const res = await app.request(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, body: data };
}

async function createWorkspaceProject(app, name) {
  const listed = await req(app, '/api/v1/workspaces');
  assert.equal(listed.status, 200);
  const workspaceId = listed.body.workspaces[0].id;
  const created = await req(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return { project: created.body.project, workspaceId };
}

async function createPrompt(app, projectId, body = {}) {
  const created = await req(app, '/api/v1/prompts', {
    method: 'POST', body: { projectId, promptText: body.promptText ?? 'synthetic prompt', ...body },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body;
}

async function createGoal(app, projectId, body = {}) {
  const created = await req(app, '/api/v1/goals', {
    method: 'POST', body: { projectId, title: body.title ?? 'Goal', objective: body.objective ?? 'Objective', ...body },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.goal;
}

function controlledWorker() {
  const started = [];
  const gates = new Map();
  const worker = async (run, { signal }) => {
    started.push(run.id);
    await new Promise((resolve) => {
      gates.set(run.id, () => resolve({ status: 'completed', output: 'synthetic completion' }));
      signal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
    });
    return { status: 'completed', output: 'synthetic completion' };
  };
  const release = (id) => { const gate = gates.get(id); if (gate) { gates.delete(id); gate(); } };
  return { worker, started, gates, release };
}

function controlledRuntime(extra = {}, workerOptions = {}) {
  const control = controlledWorker();
  const runtime = setup({
    scheduler: { concurrency: 2, perProjectConcurrency: 1, pollMs: 60_000, leaseMs: 30_000, heartbeatMs: 5_000, monitorMs: 10, worker: control.worker, ...workerOptions },
    ...extra,
  });
  return { runtime, control };
}

async function cleanupControlled(runtime) {
  try { await runtime.scheduler.stop({ timeoutMs: 300 }); } catch { /* test cleanup */ }
  try { runtime.db.close(); } catch { /* already closed */ }
}

test('V6.5 Goals API: server-derived owner/workspace/project, list/get, revise conflict, evidence → weighted progress, attach/detach, delete/restore', async () => {
  const runtime = setup();
  const { app, db, bootstrap } = runtime;
  try {
    const { project, workspaceId } = await createWorkspaceProject(app, 'Goals API');
    const criteria = [
      { id: 'crit_one', text: 'Tests pass', weight: 2 },
      { id: 'crit_two', text: 'Docs updated', weight: 1 },
    ];
    const created = await req(app, '/api/v1/goals', {
      method: 'POST', body: {
        projectId: project.id, actorId: 'u_forged', ownerUserId: 'u_forged', tenantId: 't_forged', workspaceId,
        title: 'Ship V6.5 Goals', objective: 'Expose first-class prompt goals over HTTP',
        acceptanceCriteria: criteria, priority: 'high', checkpoints: [{ id: 'cp_review', title: 'Review', required: false }],
      },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const goal = created.body.goal;
    assert.equal(goal.ownerUserId, bootstrap.owner.id, 'owner is the server-bound bootstrap owner, never a request field');
    assert.equal(goal.workspaceId, workspaceId, 'workspace is derived from the validated project row');
    assert.equal(goal.projectId, project.id);
    assert.equal(goal.state, 'draft');
    assert.equal(goal.revision.number, 1);
    assert.equal(goal.progress.percent, 0);
    assert.equal(goal.acceptanceCriteria.length, 2);
    assert.equal(goal.dispatch.allowed, false);

    // Missing target / mismatched project+workspace / unknown project are rejected.
    assert.equal((await req(app, '/api/v1/goals', { method: 'POST', body: { title: 'x', objective: 'y' } })).status, 400);
    const mismatch = await req(app, '/api/v1/goals', { method: 'POST', body: { projectId: project.id, workspaceId: 'w_wrong', title: 'x', objective: 'y' } });
    assert.equal(mismatch.status, 409);
    assert.equal(mismatch.body.code, 'goals/workspace-project-mismatch');
    const unknownProject = await req(app, '/api/v1/goals', { method: 'POST', body: { projectId: 'p_missing', title: 'x', objective: 'y' } });
    assert.equal(unknownProject.status, 404);

    const listed = await req(app, `/api/v1/goals?projectId=${project.id}`);
    assert.equal(listed.status, 200);
    assert.equal(listed.body.total, 1);
    assert.equal(listed.body.items[0].id, goal.id);
    assert.equal((await req(app, `/api/v1/goals?workspaceId=${workspaceId}`)).body.total, 1);
    assert.equal((await req(app, '/api/v1/goals?workspaceId=w_missing')).status, 404);
    // A workspace-only create resolves the workspace for the bootstrap owner.
    const workspaceOnly = await req(app, '/api/v1/goals', { method: 'POST', body: { workspaceId, title: 'Workspace goal', objective: 'No project link', priority: 'low' } });
    assert.equal(workspaceOnly.status, 201, JSON.stringify(workspaceOnly.body));
    assert.equal(workspaceOnly.body.goal.workspaceId, workspaceId);
    assert.equal(workspaceOnly.body.goal.projectId, null);

    const got = await req(app, `/api/v1/goals/${goal.id}`);
    assert.equal(got.status, 200);
    assert.deepEqual(got.body.goal, goal);

    // Optimistic concurrency on immutable revisions.
    const stale = await req(app, `/api/v1/goals/${goal.id}/revise`, { method: 'POST', body: { expectedRevision: 7, changes: { title: 'stale' } } });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'goals/conflict');
    const revised = await req(app, `/api/v1/goals/${goal.id}/revise`, {
      method: 'POST', body: { expectedRevision: 1, changes: { title: 'Ship V6.5 Goals (revised)' }, summary: 'clarified title' },
    });
    assert.equal(revised.status, 200, JSON.stringify(revised.body));
    assert.equal(revised.body.goal.revision.number, 2);
    assert.equal(revised.body.goal.title, 'Ship V6.5 Goals (revised)');
    assert.equal(revised.body.goal.acceptanceCriteria[0].id, 'crit_one', 'unchanged criteria keep their ids');
    const noChanges = await req(app, `/api/v1/goals/${goal.id}/revise`, { method: 'POST', body: { expectedRevision: 2, changes: { title: 'Ship V6.5 Goals (revised)' } } });
    assert.equal(noChanges.status, 409);
    assert.equal(noChanges.body.code, 'goals/no-changes');

    const activated = await req(app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST' });
    assert.equal(activated.status, 200, JSON.stringify(activated.body));
    assert.equal(activated.body.goal.state, 'active');

    // create with goalId attaches the prompt and exposes goal fields on the run.
    const prompt = await createPrompt(app, project.id, { promptText: 'Run the goal work', goalId: goal.id, priority: 'high' });
    assert.equal(prompt.goalId, goal.id);
    assert.equal(prompt.goals.length, 1);
    assert.equal(prompt.status, 'queued');
    assert.equal(prompt.queuePosition, 1);
    const promptRow = await req(app, `/api/v1/prompts/${prompt.id}?projectId=${project.id}`);
    assert.equal(promptRow.status, 200);
    assert.equal(promptRow.body.goalId, goal.id);
    assert.equal(promptRow.body.goalState, 'active');
    assert.equal(promptRow.body.goals[0].progress.percent, 0);
    assert.deepEqual(promptRow.body.blockedReasons, []);
    const promptList = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    assert.equal(promptList.body.runs[0].goalId, goal.id);
    assert.equal(promptList.body.runs[0].goalTitle, 'Ship V6.5 Goals (revised)');

    const duplicateAttach = await req(app, `/api/v1/goals/${goal.id}/attach`, { method: 'POST', body: { promptRunId: prompt.id } });
    assert.equal(duplicateAttach.status, 200);
    assert.equal(duplicateAttach.body.duplicate, true);

    // Evidence bound to the current criterion hash → verified weighted progress.
    const evidence = await req(app, `/api/v1/goals/${goal.id}/evidence`, {
      method: 'POST', body: { criterionId: 'crit_one', kind: 'test', title: 'Unit test run', locator: 'test://v65', summary: 'all green' },
    });
    assert.equal(evidence.status, 201, JSON.stringify(evidence.body));
    assert.equal(evidence.body.evidence.criterionId, 'crit_one');
    const verified = await req(app, `/api/v1/goals/${goal.id}/verify`, {
      method: 'POST', body: { criterionId: 'crit_one', evidenceId: evidence.body.evidence.id, verdict: 'verified', note: 'independently checked' },
    });
    assert.equal(verified.status, 200, JSON.stringify(verified.body));
    assert.equal(verified.body.goal.progress.percent, 66.67);
    const progress = await req(app, `/api/v1/goals/${goal.id}/progress`);
    assert.equal(progress.status, 200);
    assert.equal(progress.body.progress.percent, 66.67);
    assert.equal(progress.body.proof.criteria.length, 2);
    assert.equal(progress.body.proof.evidence.length, 1);
    assert.equal(progress.body.proof.verifications.length, 1);
    assert.equal(progress.body.acceptanceCriteria.find((item) => item.id === 'crit_one').status, 'verified');

    // Pause freezes dispatch: an attached queued prompt moves to waiting and is
    // returned to the queue by resume (never while Dispatch-frozen).
    const paused = await req(app, `/api/v1/goals/${goal.id}/pause`, { method: 'POST', body: { reason: 'owner pause' } });
    assert.equal(paused.status, 200);
    assert.equal(paused.body.goal.state, 'paused');
    assert.equal(paused.body.heldPromptCount, 1);
    const heldPrompt = await req(app, `/api/v1/prompts/${prompt.id}`);
    assert.equal(heldPrompt.body.status, 'waiting');
    assert.ok(heldPrompt.body.blockedReasons.some((reason) => reason.code === 'goal_paused'));
    const resumed = await req(app, `/api/v1/goals/${goal.id}/resume`, { method: 'POST' });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.goal.state, 'active');
    assert.equal(resumed.body.releasedPromptCount, 1);
    const requeued = await req(app, `/api/v1/prompts/${prompt.id}`);
    assert.equal(requeued.body.status, 'queued');
    assert.equal(requeued.body.queuePosition, 1);
    assert.deepEqual(requeued.body.blockedReasons, []);

    // Detach closes the attachment only; the goal stays active and the run
    // still completes its evidence-preserving goal fields as empty.
    const detached = await req(app, `/api/v1/goals/${goal.id}/detach`, { method: 'POST', body: { promptRunId: prompt.id, reason: 'detach test' } });
    assert.equal(detached.status, 200, JSON.stringify(detached.body));
    assert.equal(detached.body.detached.length, 1);
    assert.ok(detached.body.detached[0].detachedAt);
    assert.equal(detached.body.goal.state, 'active');
    const afterDetach = await req(app, `/api/v1/prompts/${prompt.id}`);
    assert.equal(afterDetach.body.goalId, null);
    assert.deepEqual(afterDetach.body.goals, []);

    // Soft delete preserves revisions/history and hides the goal from list.
    const deleted = await req(app, `/api/v1/goals/${goal.id}/delete`, { method: 'POST', body: { reason: 'archive test' } });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.goal.state, 'deleted');
    assert.equal(deleted.body.goal.isDone, false);
    assert.equal((await req(app, `/api/v1/goals?projectId=${project.id}`)).body.total, 0);
    assert.equal((await req(app, `/api/v1/goals?projectId=${project.id}&includeDeleted=1`)).body.total, 1);
    assert.equal(db.prepare('SELECT COUNT(*) c FROM goal_revisions WHERE goal_id = ?').get(goal.id).c, 2, 'delete preserves immutable revisions');
    assert.equal(db.prepare('SELECT COUNT(*) c FROM goal_evidence WHERE goal_id = ?').get(goal.id).c, 1, 'delete preserves evidence');

    const restored = await req(app, `/api/v1/goals/${goal.id}/restore`, { method: 'POST' });
    assert.equal(restored.status, 200);
    assert.equal(restored.body.goal.state, 'paused', 'restore never auto-activates a goal');
    assert.equal((await req(app, '/api/v1/goals/goal_missing')).status, 404);
  } finally { db.close(); }
});

test('V6.5 Goals + scheduler: paused goal freezes its queued prompt, resume requeues it, and a real claim consumes one goal round; the worker guard also parks a goal-blocked claim', async () => {
  const { runtime, control } = controlledRuntime();
  const { app, db, scheduler, goals, bootstrap } = runtime;
  try {
    const { project } = await createWorkspaceProject(app, 'Goal dispatch guard');
    const goal = await createGoal(app, project.id, { title: 'Goal one', acceptanceCriteria: [{ id: 'c1', text: 'done' }] });
    await req(app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST' });
    const prompt = await createPrompt(app, project.id, { promptText: 'goal work', goalId: goal.id });
    assert.equal(prompt.status, 'queued');
    scheduler.started = true;

    const paused = await req(app, `/api/v1/goals/${goal.id}/pause`, { method: 'POST', body: {} });
    assert.equal(paused.body.heldPromptCount, 1);
    const whilePaused = await req(app, `/api/v1/prompts/${prompt.id}`);
    assert.equal(whilePaused.body.status, 'waiting');
    const blocked = await req(app, `/api/v1/prompts/${prompt.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'queue/blocked');
    assert.ok(blocked.body.reasons.some((reason) => reason.code === 'goal_paused' && reason.goalId === goal.id));

    const resumed = await req(app, `/api/v1/goals/${goal.id}/resume`, { method: 'POST' });
    assert.equal(resumed.body.releasedPromptCount, 1);
    const claimed = await req(app, `/api/v1/prompts/${prompt.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(claimed.status, 200, JSON.stringify(claimed.body));
    assert.equal(claimed.body.action, 'claimed');
    assert.deepEqual(control.started, [prompt.id]);
    const afterClaim = await req(app, `/api/v1/goals/${goal.id}`);
    assert.equal(afterClaim.body.goal.roundGuard.roundsUsed, 1, 'the worker wrapper records one bounded goal dispatch');
    assert.equal(afterClaim.body.goal.roundGuard.remaining, 24);
    control.release(prompt.id);
    await waitFor(async () => (await req(app, `/api/v1/prompts/${prompt.id}`)).body.status === 'completed', { label: 'first goal prompt completion' });

    // A queued prompt whose goal is paused directly through the service (no
    // route-side hold) is claimed by the scheduler but the goal-aware worker
    // refuses to run it: it parks back to waiting without touching the model.
    const goal2 = await createGoal(app, project.id, { title: 'Goal two', acceptanceCriteria: [{ id: 'c2', text: 'done' }] });
    await req(app, `/api/v1/goals/${goal2.id}/activate`, { method: 'POST' });
    const prompt2 = await createPrompt(app, project.id, { promptText: 'second goal work', goalId: goal2.id });
    goals.pause({ goalId: goal2.id, actorId: bootstrap.owner.id, reason: 'service-only pause' });
    scheduler.tick();
    await waitFor(async () => {
      const row = await req(app, `/api/v1/prompts/${prompt2.id}`);
      return row.body.status === 'waiting' ? row : null;
    }, { label: 'goal-aware worker parking the blocked claim' });
    assert.equal(control.started.includes(prompt2.id), false, 'the blocked prompt never reached the worker');
    const held = await req(app, `/api/v1/prompts/${prompt2.id}`);
    assert.ok(held.body.blockedReasons.some((reason) => reason.code === 'goal_paused'));
    assert.equal(held.body.attempts, 1, 'the scheduler claim happened; only model execution was refused');
  } finally { await cleanupControlled(runtime); }
});

test('V6.5 inline queue edit: in-place waiting-prompt edit with expectedRevision, historical snapshot, replay + command conflicts, and claimed prompts are rejected', async () => {
  const runtime = setup();
  const { app, db } = runtime;
  try {
    const { project } = await createWorkspaceProject(app, 'Queue edit');
    const prompt = await createPrompt(app, project.id, { promptText: 'original text', title: 'Original title' });
    assert.equal(prompt.status, 'queued');

    const missing = await req(app, `/api/v1/prompts/${prompt.id}/queue`, { method: 'PATCH', body: { projectId: project.id, promptText: 'no revision' } });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.code, 'queue/revision-required');

    const edited = await req(app, `/api/v1/prompts/${prompt.id}/queue`, {
      method: 'PATCH', body: { projectId: project.id, expectedRevision: 1, promptText: 'edited text', title: 'Edited title', commandId: 'edit-1' },
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));
    assert.equal(edited.body.changed, true);
    assert.equal(edited.body.version, 2);
    assert.equal(edited.body.prompt.promptText, 'edited text');
    assert.equal(edited.body.prompt.title, 'Edited title');
    const revisions = await req(app, `/api/v1/prompts/${prompt.id}/revisions?projectId=${project.id}`);
    assert.equal(revisions.body.revisions.length, 1);
    assert.equal(revisions.body.revisions[0].promptText, 'original text', 'the pre-edit snapshot is preserved');
    assert.equal(revisions.body.revisions[0].version, 1);

    const stale = await req(app, `/api/v1/prompts/${prompt.id}/queue`, {
      method: 'PATCH', body: { projectId: project.id, expectedRevision: 1, promptText: 'stale writer' },
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, 'queue/revision-conflict');
    assert.equal(stale.body.currentRevision, 2);

    const replay = await req(app, `/api/v1/prompts/${prompt.id}/queue`, {
      method: 'PATCH', body: { projectId: project.id, expectedRevision: 1, promptText: 'edited text', title: 'Edited title', commandId: 'edit-1' },
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.version, 2, 'idempotent replay does not bump the revision again');
    const conflict = await req(app, `/api/v1/prompts/${prompt.id}/queue`, {
      method: 'PATCH', body: { projectId: project.id, expectedRevision: 1, promptText: 'different text', title: 'Edited title', commandId: 'edit-1' },
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.body.code, 'queue/command-conflict');

    // queueOnly waiting prompt is editable in place too (unlike the legacy
    // PATCH which appends a follow-up child for waiting prompts).
    const waiting = await createPrompt(app, project.id, { promptText: 'waiting text', queueOnly: true });
    assert.equal(waiting.status, 'waiting');
    const waitingEdit = await req(app, `/api/v1/prompts/${waiting.id}/queue`, {
      method: 'PATCH', body: { projectId: project.id, expectedRevision: 1, title: 'Waiting edited' },
    });
    assert.equal(waitingEdit.status, 200, JSON.stringify(waitingEdit.body));
    assert.equal(waitingEdit.body.status, 'waiting');
    assert.equal(waitingEdit.body.prompt.title, 'Waiting edited');

    // A claimed/running prompt can never be edited.
    const claimed = await createPrompt(app, project.id, { promptText: 'claimed text' });
    db.prepare("UPDATE prompt_runs SET status = 'running', lease_owner = 'worker_test', lease_expires_at = ? WHERE id = ?")
      .run(new Date(Date.now() + 60_000).toISOString(), claimed.id);
    const claimedEdit = await req(app, `/api/v1/prompts/${claimed.id}/queue`, {
      method: 'PATCH', body: { projectId: project.id, expectedRevision: 1, promptText: 'must not change' },
    });
    assert.equal(claimedEdit.status, 409);
    assert.equal(claimedEdit.body.code, 'queue/claimed');
    assert.equal(db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(claimed.id).prompt_text, 'claimed text');
    const claimedDelete = await req(app, `/api/v1/prompts/${claimed.id}/queue`, { method: 'DELETE', body: { projectId: project.id, expectedRevision: 1 } });
    assert.equal(claimedDelete.status, 409);
    assert.equal(claimedDelete.body.code, 'queue/claimed');
    const claimedSend = await req(app, `/api/v1/prompts/${claimed.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(claimedSend.status, 409);
    assert.equal(claimedSend.body.code, 'queue/claimed');
  } finally { db.close(); }
});

test('V6.5 inline queue delete + Undo: atomic tombstone, preserved conversation/goal/dependencies and order, revalidating Undo and expiry', async () => {
  const runtime = setup({ queueUndoWindowMs: 60_000 });
  const { app, db, scheduler } = runtime;
  try {
    const { project } = await createWorkspaceProject(app, 'Queue delete undo');
    const a = await createPrompt(app, project.id, { promptText: 'A' });
    const b = await createPrompt(app, project.id, { promptText: 'B' });
    const c = await createPrompt(app, project.id, { promptText: 'C', dependencies: [b.id] });
    const goal = await createGoal(app, project.id, { title: 'Queue goal', acceptanceCriteria: [{ id: 'qc', text: 'done' }] });
    await req(app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST' });
    const attached = await req(app, `/api/v1/goals/${goal.id}/attach`, { method: 'POST', body: { promptRunId: b.id } });
    assert.equal(attached.status, 201);
    const conversationId = db.prepare('SELECT conversation_id FROM prompt_runs WHERE id = ?').get(b.id).conversation_id;

    const before = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    assert.deepEqual(before.body.runs.map((run) => run.id), [a.id, b.id, c.id]);
    assert.equal(before.body.runs[1].queuePosition, 2);

    const deleted = await req(app, `/api/v1/prompts/${b.id}/queue`, {
      method: 'DELETE', body: { projectId: project.id, expectedRevision: 1, commandId: 'del-b', reason: 'queue delete' },
    });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(deleted.body.deleted, true);
    assert.equal(deleted.body.tombstone.priorStatus, 'queued');
    assert.equal(deleted.body.tombstone.priorPosition, 2);
    assert.equal(Date.parse(deleted.body.tombstone.expiresAt) - Date.parse(deleted.body.tombstone.deletedAt), 60_000);
    assert.deepEqual(deleted.body.remainingOrder, [a.id, c.id]);
    assert.deepEqual(deleted.body.counts, { queued: 2, waiting: 0, running: 0, deleted: 1, total: 2 });

    // Tombstone, not a hard delete: row + conversation + Goal attachment + dependency stay intact.
    const row = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(b.id);
    assert.equal(row.status, 'cancelled');
    assert.equal(row.cancel_requested, 1);
    assert.equal(row.cancel_reason, 'queue_deleted');
    assert.ok(JSON.parse(row.metadata_json).tombstone);
    assert.ok(db.prepare('SELECT id FROM conversations WHERE id = ?').get(conversationId));
    assert.equal(db.prepare('SELECT COUNT(*) c FROM goal_attachments WHERE goal_id = ? AND prompt_run_id = ? AND detached_at IS NULL').get(goal.id, b.id).c, 1);
    assert.ok(JSON.parse(db.prepare('SELECT dependencies_json FROM prompt_runs WHERE id = ?').get(c.id).dependencies_json).includes(b.id));

    const hidden = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    assert.deepEqual(hidden.body.runs.map((run) => run.id), [a.id, c.id]);
    assert.equal(hidden.body.total, 2);
    assert.equal(hidden.body.queued, 2);
    const shown = await req(app, `/api/v1/prompts?projectId=${project.id}&includeDeleted=1`);
    assert.equal(shown.body.total, 3);
    assert.equal(shown.body.runs.find((run) => run.id === b.id).tombstoned, true);

    assert.equal((await req(app, `/api/v1/prompts/${b.id}/queue`, { method: 'PATCH', body: { projectId: project.id, expectedRevision: 2, promptText: 'nope' } })).body.code, 'queue/deleted');
    assert.equal((await req(app, `/api/v1/prompts/${b.id}/queue`, { method: 'DELETE', body: { projectId: project.id, expectedRevision: 2 } })).body.code, 'queue/deleted');
    // A repeated delete with the same commandId is an idempotent replay.
    const deletedReplay = await req(app, `/api/v1/prompts/${b.id}/queue`, {
      method: 'DELETE', body: { projectId: project.id, expectedRevision: 1, commandId: 'del-b', reason: 'queue delete' },
    });
    assert.equal(deletedReplay.status, 200);
    assert.equal(deletedReplay.body.idempotent, true);
    assert.equal(deletedReplay.body.tombstone.id, deleted.body.tombstone.id);
    // Same commandId with a different payload is refused.
    const deletedConflict = await req(app, `/api/v1/prompts/${b.id}/queue`, {
      method: 'DELETE', body: { projectId: project.id, expectedRevision: 1, commandId: 'del-b', reason: 'different' },
    });
    assert.equal(deletedConflict.status, 409);
    assert.equal(deletedConflict.body.code, 'queue/command-conflict');

    const wrongToken = await req(app, `/api/v1/prompts/${b.id}/queue/restore`, { method: 'POST', body: { projectId: project.id, undoToken: 'qt_wrong' } });
    assert.equal(wrongToken.status, 409);
    assert.equal(wrongToken.body.code, 'queue/undo-token-mismatch');

    const undo = await req(app, `/api/v1/prompts/${b.id}/queue/restore`, {
      method: 'POST', body: { projectId: project.id, undoToken: deleted.body.undoToken, commandId: 'undo-b' },
    });
    assert.equal(undo.status, 200, JSON.stringify(undo.body));
    assert.equal(undo.body.restored, true);
    assert.equal(undo.body.status, 'queued');
    assert.equal(undo.body.version, 3);
    assert.equal(undo.body.queuePosition, 2, 'Undo restores the original created_at/priority, so the queue order is revalidated in place');
    assert.deepEqual(undo.body.remainingOrder, [a.id, b.id, c.id]);
    assert.equal(undo.body.held, false);
    const undoReplay = await req(app, `/api/v1/prompts/${b.id}/queue/restore`, {
      method: 'POST', body: { projectId: project.id, undoToken: deleted.body.undoToken, commandId: 'undo-b' },
    });
    assert.equal(undoReplay.status, 200);
    assert.equal(undoReplay.body.idempotent, true);

    // Delete again, then pause the attached Goal before Undo: Undo revalidates
    // eligibility and comes back waiting (held), not queued.
    const deletedAgain = await req(app, `/api/v1/prompts/${b.id}/queue`, {
      method: 'DELETE', body: { projectId: project.id, expectedRevision: 3, commandId: 'del-b-2' },
    });
    assert.equal(deletedAgain.status, 200);
    const paused = await req(app, `/api/v1/goals/${goal.id}/pause`, { method: 'POST', body: {} });
    assert.equal(paused.body.heldPromptCount, 0, 'the deleted prompt is not a queued candidate for the route-side hold');
    const undoHeld = await req(app, `/api/v1/prompts/${b.id}/queue/restore`, {
      method: 'POST', body: { projectId: project.id, undoToken: deletedAgain.body.undoToken, commandId: 'undo-b-2' },
    });
    assert.equal(undoHeld.status, 200, JSON.stringify(undoHeld.body));
    assert.equal(undoHeld.body.status, 'waiting');
    assert.equal(undoHeld.body.held, true);
    assert.ok(undoHeld.body.blockedReasons.some((reason) => reason.code === 'goal_paused'));
    assert.equal((await req(app, `/api/v1/prompts/${b.id}`)).body.status, 'waiting');
    const resumed = await req(app, `/api/v1/goals/${goal.id}/resume`, { method: 'POST' });
    assert.equal(resumed.body.releasedPromptCount, 1, 'goal resume returns the revalidated held prompt to the queue');
    assert.equal((await req(app, `/api/v1/prompts/${b.id}`)).body.status, 'queued');

    // Expired Undo is refused (410) without changing the tombstone.
    const deletedA = await req(app, `/api/v1/prompts/${a.id}/queue`, { method: 'DELETE', body: { projectId: project.id, expectedRevision: 1, commandId: 'del-a' } });
    assert.equal(deletedA.status, 200);
    db.prepare("UPDATE prompt_runs SET metadata_json = json_set(metadata_json, '$.tombstone.expiresAt', ?) WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), a.id);
    const expired = await req(app, `/api/v1/prompts/${a.id}/queue/restore`, { method: 'POST', body: { projectId: project.id, undoToken: deletedA.body.undoToken } });
    assert.equal(expired.status, 410);
    assert.equal(expired.body.code, 'queue/undo-expired');
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(a.id).status, 'cancelled');
    assert.equal(scheduler.started, false);
  } finally { db.close(); }
});

test('V6.5 inline queue delete: the Undo deadline is derived from deletedAt with one clock read (1 ms Date.now skew regression)', async () => {
  const runtime = setup({ queueUndoWindowMs: 60_000 });
  const { app, db } = runtime;
  const realDateNow = Date.now;
  try {
    const { project } = await createWorkspaceProject(app, 'Queue delete clock skew');
    const a = await createPrompt(app, project.id, { promptText: 'A clock skew' });
    // Simulate the millisecond ticking between the handler's first clock read
    // (new Date() for deletedAt) and any later Date.now() read: Date.now() is
    // 1 ms ahead. The old two-clock implementation then produced
    // expiresAt - deletedAt = 60001 instead of the exact Undo window.
    Date.now = () => realDateNow() + 1;
    let deleted;
    try {
      deleted = await req(app, `/api/v1/prompts/${a.id}/queue`, {
        method: 'DELETE',
        body: { projectId: project.id, expectedRevision: 1, commandId: 'del-clock-skew', reason: 'clock skew regression' },
      });
    } finally { Date.now = realDateNow; }
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.equal(Date.parse(deleted.body.tombstone.expiresAt) - Date.parse(deleted.body.tombstone.deletedAt), 60_000);
    assert.equal(deleted.body.tombstone.expiresAt, new Date(Date.parse(deleted.body.tombstone.deletedAt) + 60_000).toISOString());
  } finally { Date.now = realDateNow; db.close(); }
});

test('V6.5 send-now: idle lane really claims the selected prompt ahead of older waiting work, preserves the remaining order/counts, is idempotent and never mutates a running prompt', async () => {
  const { runtime, control } = controlledRuntime();
  const { app, db, scheduler } = runtime;
  try {
    const { project } = await createWorkspaceProject(app, 'Send now idle');
    const a = await createPrompt(app, project.id, { promptText: 'A older high', priority: 'high' });
    const b = await createPrompt(app, project.id, { promptText: 'B medium', priority: 'medium' });
    const c = await createPrompt(app, project.id, { promptText: 'C newer high', priority: 'high' });
    const beforeC = db.prepare('SELECT created_at, priority FROM prompt_runs WHERE id = ?').get(c.id);
    assert.equal((await req(app, `/api/v1/prompts/${c.id}/send-now`, { method: 'POST', body: { projectId: project.id } })).body.code, 'queue/scheduler-not-running');

    scheduler.started = true;
    const revConflict = await req(app, `/api/v1/prompts/${c.id}/send-now`, { method: 'POST', body: { projectId: project.id, expectedRevision: 99 } });
    assert.equal(revConflict.status, 409);
    assert.equal(revConflict.body.code, 'queue/revision-conflict');

    const sent = await req(app, `/api/v1/prompts/${c.id}/send-now`, { method: 'POST', body: { projectId: project.id, commandId: 'send-c' } });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.action, 'claimed');
    assert.equal(sent.body.sent, true);
    assert.equal(sent.body.status, 'running');
    assert.deepEqual(control.started, [c.id], 'the selected prompt, not the older high-priority A, was actually claimed and launched');
    assert.deepEqual(sent.body.remainingOrder, [a.id, b.id]);
    assert.deepEqual(sent.body.counts, { queued: 2, waiting: 0, running: 1, deleted: 0, total: 3 });
    const rest = await req(app, `/api/v1/prompts?projectId=${project.id}`);
    assert.deepEqual(rest.body.runs.filter((run) => run.status === 'queued').map((run) => [run.id, run.queuePosition]), [[a.id, 1], [b.id, 2]]);
    const claimedRow = db.prepare('SELECT status, lease_owner, priority, created_at, prompt_text FROM prompt_runs WHERE id = ?').get(c.id);
    assert.equal(claimedRow.status, 'running');
    assert.ok(claimedRow.lease_owner);
    assert.equal(claimedRow.priority, beforeC.priority, 'the display priority is restored after the real claim');
    assert.equal(claimedRow.created_at, beforeC.created_at, 'the display created_at is restored after the real claim');
    assert.equal(claimedRow.prompt_text, 'C newer high');

    const replay = await req(app, `/api/v1/prompts/${c.id}/send-now`, { method: 'POST', body: { projectId: project.id, commandId: 'send-c' } });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.idempotent, true);
    assert.equal(replay.body.action, 'claimed');
    assert.equal(control.started.length, 1);
    const reuse = await req(app, `/api/v1/prompts/${c.id}/send-now`, { method: 'POST', body: { projectId: project.id, commandId: 'send-c', onBusy: 'next' } });
    assert.equal(reuse.status, 409);
    assert.equal(reuse.body.code, 'queue/command-conflict');

    // Running prompts are immutable: no edit, delete or second send-now.
    assert.equal((await req(app, `/api/v1/prompts/${c.id}/send-now`, { method: 'POST', body: { projectId: project.id } })).body.code, 'queue/claimed');
    assert.equal((await req(app, `/api/v1/prompts/${c.id}/queue`, { method: 'PATCH', body: { projectId: project.id, expectedRevision: 1, promptText: 'mutate' } })).body.code, 'queue/claimed');
    assert.equal((await req(app, `/api/v1/prompts/${c.id}/queue`, { method: 'DELETE', body: { projectId: project.id, expectedRevision: 1 } })).body.code, 'queue/claimed');
    assert.equal(db.prepare('SELECT prompt_text FROM prompt_runs WHERE id = ?').get(c.id).prompt_text, 'C newer high');

    control.release(c.id);
    await waitFor(async () => (await req(app, `/api/v1/prompts/${c.id}`)).body.status === 'completed', { label: 'sent prompt completion' });
  } finally { await cleanupControlled(runtime); }
});

test('V6.5 send-now blocked reasons: dependencies, pending manual approval, goal model policy; each clears only when the real gate is satisfied', async () => {
  const { runtime, control } = controlledRuntime();
  const { app, db, scheduler } = runtime;
  try {
    const { project } = await createWorkspaceProject(app, 'Send now blockers');
    scheduler.started = true;

    // 1. dependency gate
    const dep = await createPrompt(app, project.id, { promptText: 'dependency' });
    const waitingOnDep = await createPrompt(app, project.id, { promptText: 'depends on first', dependencies: [dep.id] });
    const blockedDep = await req(app, `/api/v1/prompts/${waitingOnDep.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(blockedDep.status, 409);
    assert.equal(blockedDep.body.code, 'queue/blocked');
    const dependencyReason = blockedDep.body.reasons.find((reason) => reason.code === 'dependency_incomplete');
    assert.ok(dependencyReason);
    assert.deepEqual(dependencyReason.dependencyIds, [dep.id]);
    assert.equal((await req(app, `/api/v1/prompts/${waitingOnDep.id}`)).body.status, 'queued', 'a blocked send-now does not mutate the prompt');
    // Completing the dependency makes the same prompt claimable.
    db.prepare("UPDATE prompt_runs SET status = 'completed', completed_at = ? WHERE id = ?").run(new Date().toISOString(), dep.id);
    const sentDep = await req(app, `/api/v1/prompts/${waitingOnDep.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(sentDep.status, 200, JSON.stringify(sentDep.body));
    assert.equal(sentDep.body.action, 'claimed');
    control.release(waitingOnDep.id);
    await waitFor(async () => (await req(app, `/api/v1/prompts/${waitingOnDep.id}`)).body.status === 'completed', { label: 'dependency-gated claim completion' });

    // 2. manual approval gate (one-shot owner approval cannot be bypassed)
    const manual = await createPrompt(app, project.id, { promptText: 'manual execute', mode: 'execute', permissionMode: 'manual' });
    assert.equal(manual.status, 'waiting');
    assert.ok(manual.proposalId);
    const blockedManual = await req(app, `/api/v1/prompts/${manual.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(blockedManual.status, 409);
    assert.ok(blockedManual.body.reasons.some((reason) => reason.code === 'manual_approval_pending'));
    assert.equal((await req(app, `/api/v1/prompts/${manual.id}`)).body.status, 'waiting');
    const approved = await req(app, `/api/v1/permission-proposals/${manual.proposalId}/decide`, { method: 'POST', body: { decision: 'approve_once' } });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));
    assert.equal(approved.body.promptStatus, 'queued');
    const sentManual = await req(app, `/api/v1/prompts/${manual.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(sentManual.status, 200, JSON.stringify(sentManual.body));
    assert.equal(sentManual.body.action, 'claimed');
    control.release(manual.id);
    await waitFor(async () => (await req(app, `/api/v1/prompts/${manual.id}`)).body.status === 'completed', { label: 'manual-approval claim completion' });

    // 3. goal model policy gate
    const modelId = 'm_v65_llama_other';
    db.prepare("INSERT INTO models (id, source, identifier, publisher, lifecycle) VALUES (?, 'ollama', 'llama-other', 'local', 'active')").run(modelId);
    const goal = await createGoal(app, project.id, {
      title: 'Model policy goal', acceptanceCriteria: [{ id: 'mc', text: 'done' }],
      modelPolicy: { allowed: ['llama-allowed'], denied: [], requireLocal: true },
    });
    await req(app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST' });
    const modelPrompt = await createPrompt(app, project.id, { promptText: 'use llama-other', goalId: goal.id, modelId, mode: 'plan' });
    assert.equal(modelPrompt.status, 'waiting', 'the attached goal model policy holds the queued prompt');
    const modelRow = await req(app, `/api/v1/prompts/${modelPrompt.id}`);
    assert.ok(modelRow.body.blockedReasons.some((reason) => reason.code === 'model_not_allowed' && reason.goalId === goal.id));
    const blockedModel = await req(app, `/api/v1/prompts/${modelPrompt.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(blockedModel.status, 409);
    assert.ok(blockedModel.body.reasons.some((reason) => reason.code === 'model_not_allowed' && reason.model === 'llama-other'));

    // Revising the model policy (new revision) is what unlocks the gate.
    const revised = await req(app, `/api/v1/goals/${goal.id}/revise`, {
      method: 'POST', body: { expectedRevision: 1, changes: { modelPolicy: { allowed: ['llama-other'], denied: [], requireLocal: true } }, summary: 'allow the local model' },
    });
    assert.equal(revised.status, 200, JSON.stringify(revised.body));
    const sentModel = await req(app, `/api/v1/prompts/${modelPrompt.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(sentModel.status, 200, JSON.stringify(sentModel.body));
    assert.equal(sentModel.body.action, 'claimed');
    const goalAfter = await req(app, `/api/v1/goals/${goal.id}`);
    assert.equal(goalAfter.body.goal.roundGuard.roundsUsed, 1);

    for (const id of [...control.gates.keys()]) control.release(id);
  } finally { await cleanupControlled(runtime); }
});

test('V6.5 send-now on a busy lane: block explains why; replace waits for the real cancellation acknowledgement; next claims the selected prompt before other waiting work when the lane frees', async () => {
  const { runtime, control } = controlledRuntime();
  const { app, db, scheduler } = runtime;
  try {
    const { project } = await createWorkspaceProject(app, 'Send now busy');
    const a = await createPrompt(app, project.id, { promptText: 'A current', priority: 'high' });
    const b = await createPrompt(app, project.id, { promptText: 'B low next', priority: 'low' });
    const c = await createPrompt(app, project.id, { promptText: 'C high later', priority: 'high' });
    scheduler.started = true;

    const first = await req(app, `/api/v1/prompts/${a.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(first.status, 200);
    assert.deepEqual(control.started, [a.id]);

    const blocked = await req(app, `/api/v1/prompts/${b.id}/send-now`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.body.code, 'queue/lane-busy');
    const laneReason = blocked.body.reasons.find((reason) => reason.code === 'project_lane_busy');
    assert.ok(laneReason);
    assert.deepEqual(laneReason.runningPromptIds, [a.id]);
    assert.deepEqual(blocked.body.options, ['next', 'parallel', 'replace']);
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(b.id).status, 'queued');

    // "next" arms a real dispatcher: when A's promise settles, B is claimed in
    // the same microtask turn before the scheduler's kick timer could pick C
    // (C has higher priority and would otherwise be claimed first).
    const next = await req(app, `/api/v1/prompts/${b.id}/send-now`, { method: 'POST', body: { projectId: project.id, onBusy: 'next' } });
    assert.equal(next.status, 202, JSON.stringify(next.body));
    assert.equal(next.body.action, 'run_next_pending');
    assert.equal(next.body.status, 'queued');
    const meta = JSON.parse(db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(b.id).metadata_json);
    assert.ok(meta.sendNowNext);

    control.release(a.id);
    await waitFor(async () => (await req(app, `/api/v1/prompts/${b.id}`)).body.status === 'running', { label: 'run-next watcher claim' });
    assert.deepEqual(control.started, [a.id, b.id], 'B (low priority) was claimed next ahead of high-priority C');
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(c.id).status, 'queued');
    const metaAfter = JSON.parse(db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(b.id).metadata_json);
    assert.equal(metaAfter.sendNowNext, undefined, 'the next marker is cleared by the real claim');

    // replace: cancels the current run, waits for the actual cancellation
    // acknowledgement (status leaves running), then claims the selected prompt.
    const replace = await req(app, `/api/v1/prompts/${c.id}/send-now`, { method: 'POST', body: { projectId: project.id, onBusy: 'replace' } });
    assert.equal(replace.status, 200, JSON.stringify(replace.body));
    assert.equal(replace.body.action, 'replaced_and_claimed');
    assert.equal(replace.body.replacedPromptId, b.id);
    assert.deepEqual(control.started, [a.id, b.id, c.id]);
    const replacedRow = db.prepare('SELECT status, cancel_requested, cancel_reason FROM prompt_runs WHERE id = ?').get(b.id);
    assert.equal(replacedRow.status, 'cancelled');
    assert.equal(replacedRow.cancel_requested, 1);
    assert.match(replacedRow.cancel_reason, /replaced by send-now/);
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(c.id).status, 'running');
    assert.equal((await req(app, `/api/v1/prompts/${a.id}`)).body.status, 'completed');

    control.release(c.id);
    await waitFor(async () => (await req(app, `/api/v1/prompts/${c.id}`)).body.status === 'completed', { label: 'replacement completion' });
  } finally { await cleanupControlled(runtime); }
});

test('V6.5 send-now replace: a run that does not acknowledge cancellation within the timeout is reported precisely and the selected prompt is not sent', async () => {
  const gates = new Map();
  const slowWorker = async (run, { signal }) => {
    await new Promise((resolve) => {
      gates.set(run.id, resolve);
      // Deliberately ignores signal abort: simulates a worker that has not yet
      // acknowledged cancellation when the acknowledgement timeout elapses.
      setTimeout(() => resolve({ status: 'completed', output: 'late' }), 250);
    });
    return { status: 'completed', output: 'late' };
  };
  const runtime = setup({
    queueCancelAckTimeoutMs: 30,
    scheduler: { concurrency: 2, perProjectConcurrency: 1, pollMs: 60_000, leaseMs: 30_000, heartbeatMs: 5_000, monitorMs: 10, worker: slowWorker },
  });
  const { app, db, scheduler } = runtime;
  try {
    const { project } = await createWorkspaceProject(app, 'Send now cancel timeout');
    const a = await createPrompt(app, project.id, { promptText: 'A slow' });
    const b = await createPrompt(app, project.id, { promptText: 'B waiting' });
    scheduler.started = true;
    assert.equal((await req(app, `/api/v1/prompts/${a.id}/send-now`, { method: 'POST', body: { projectId: project.id } })).status, 200);
    const replace = await req(app, `/api/v1/prompts/${b.id}/send-now`, { method: 'POST', body: { projectId: project.id, onBusy: 'replace' } });
    assert.equal(replace.status, 409);
    assert.equal(replace.body.code, 'queue/cancel-not-acknowledged');
    assert.equal(replace.body.currentPromptId, a.id);
    assert.equal(replace.body.timeoutMs, 30);
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(b.id).status, 'queued', 'the selected prompt was not sent');
    assert.equal(db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(a.id).cancel_requested, 1);
    // Let the disregardful worker finish so scheduler cleanup is deterministic.
    await sleep(320);
    await waitFor(async () => (await req(app, `/api/v1/prompts/${a.id}`)).body.status === 'cancelled', { label: 'late cancellation finalization' });
    assert.equal((await req(app, `/api/v1/prompts/${b.id}`)).body.status, 'queued');
  } finally { await cleanupControlled(runtime); }
});

test('V6.5 send-now parallel: an explicit independent fork runs while the lane is busy, gets its own context snapshot and copied goal attachment, and a full global lane is refused', async () => {
  const { runtime, control } = controlledRuntime();
  const { app, db, scheduler } = runtime;
  try {
    const { project } = await createWorkspaceProject(app, 'Send now parallel');
    const goal = await createGoal(app, project.id, { title: 'Fork goal', acceptanceCriteria: [{ id: 'fc', text: 'done' }] });
    await req(app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST' });
    const a = await createPrompt(app, project.id, { promptText: 'A running' });
    const b = await createPrompt(app, project.id, { promptText: 'B to fork', priority: 'high', goalId: goal.id });
    scheduler.started = true;
    assert.equal((await req(app, `/api/v1/prompts/${a.id}/send-now`, { method: 'POST', body: { projectId: project.id } })).status, 200);
    const sourceContext = JSON.parse(db.prepare('SELECT context_json FROM prompt_runs WHERE id = ?').get(b.id).context_json);

    const forkRes = await req(app, `/api/v1/prompts/${b.id}/send-now`, { method: 'POST', body: { projectId: project.id, onBusy: 'parallel' } });
    assert.equal(forkRes.status, 200, JSON.stringify(forkRes.body));
    assert.equal(forkRes.body.action, 'parallel_fork');
    assert.equal(forkRes.body.sent, true);
    const forkId = forkRes.body.forkPromptId;
    assert.ok(forkId && forkId !== b.id);
    assert.equal(forkRes.body.fork.independentContext, true);
    assert.equal(forkRes.body.fork.forkOf, b.id);
    assert.equal(forkRes.body.fork.parentPromptId, null);
    assert.deepEqual(control.started, [a.id, forkId], 'the fork runs in parallel while the original stays queued');
    assert.equal(db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(b.id).status, 'queued', 'the selected queue item is left intact and ordered');
    assert.equal(forkRes.body.originalPromptStatus, 'queued');
    const forkRow = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(forkId);
    assert.equal(forkRow.status, 'running');
    assert.equal(forkRow.parent_prompt_id, null);
    assert.deepEqual(JSON.parse(forkRow.dependencies_json), [], 'the fork is independent, not a follow-up child');
    const forkContext = JSON.parse(forkRow.context_json);
    assert.notEqual(forkContext.executionId, sourceContext.executionId, 'the fork has its own execution id');
    assert.notEqual(forkContext.contextHash, sourceContext.contextHash, 'the fork has an independent context snapshot');
    assert.equal(forkContext.projectId, sourceContext.projectId);
    assert.equal(forkContext.conversationId, sourceContext.conversationId);
    // The fork is governed by the same Goal (attached explicitly and counted in rounds).
    assert.equal(db.prepare('SELECT COUNT(*) c FROM goal_attachments WHERE goal_id = ? AND prompt_run_id = ? AND detached_at IS NULL').get(goal.id, forkId).c, 1);
    const goalAfter = await req(app, `/api/v1/goals/${goal.id}`);
    assert.equal(goalAfter.body.goal.roundGuard.roundsUsed, 1, 'the goal-aware worker consumed one Goal round for the fork');
    assert.equal(scheduler.perProjectConcurrency, 1, 'the temporary extra slot is restored after the fork claim');

    control.release(a.id); control.release(forkId);
    await waitFor(async () => {
      const rows = db.prepare('SELECT status FROM prompt_runs WHERE id IN (?, ?)').all(a.id, forkId);
      return rows.every((row) => row.status === 'completed');
    }, { label: 'parallel runs completion' });

    // A global lane with concurrency 1 has no slot for a parallel fork.
    const one = controlledRuntime({}, { concurrency: 1 }).runtime;
    try {
      const { app: app1, scheduler: scheduler1, db: db1 } = one;
      const { project: p1 } = await createWorkspaceProject(app1, 'Parallel global full');
      const x = await createPrompt(app1, p1.id, { promptText: 'X current' });
      const y = await createPrompt(app1, p1.id, { promptText: 'Y fork candidate' });
      scheduler1.started = true;
      assert.equal((await req(app1, `/api/v1/prompts/${x.id}/send-now`, { method: 'POST', body: { projectId: p1.id } })).status, 200);
      const refused = await req(app1, `/api/v1/prompts/${y.id}/send-now`, { method: 'POST', body: { projectId: p1.id, onBusy: 'parallel' } });
      assert.equal(refused.status, 409);
      assert.equal(refused.body.code, 'queue/lane-busy');
      assert.ok(refused.body.reasons.some((reason) => reason.code === 'global_lane_busy'));
      assert.equal(db1.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(y.id).status, 'queued');
      assert.equal((await req(app1, `/api/v1/prompts?projectId=${p1.id}`)).body.total, 2, 'no fork row was created when the global lane was full');
      await one.scheduler.stop({ timeoutMs: 300 });
    } finally { try { one.db.close(); } catch { /* closed */ } }
  } finally { await cleanupControlled(runtime); }
});

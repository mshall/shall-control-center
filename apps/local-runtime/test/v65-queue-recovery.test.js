// V6.5 queue recovery — real createApp + real temp SQLite file + real
// DurablePromptScheduler restart on the same DB. The model worker is always a
// deterministic fake injected through createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */ scheduler: { worker } }).
//
// No app.js change is required: scheduler.start() now honours the durable
// sendNowNext marker and recovers leases, so these tests create the second
// runtime with autoStartScheduler:false and call scheduler.start() directly
// (i.e. the app's in-process send-now watcher is NOT re-armed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, { timeoutMs = 4000, intervalMs = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label}`);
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

async function shutdown(runtime) {
  if (!runtime) return;
  try { await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* cleanup */ }
  try { runtime.db.close(); } catch { /* already closed */ }
}

test('V6.5 queue recovery: sendNowNext survives a runtime restart and the new scheduler claims it next without the app watcher', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-queue-recovery-'));
  const dbPath = join(dir, 'runtime.db');
  let first = null;
  let second = null;
  try {
    const firstClaims = [];
    let releaseA;
    first = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
      dbPath, dataDir: dir, autoStartScheduler: false,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 60_000, leaseMs: 30_000, heartbeatMs: 5_000, monitorMs: 10,
        worker: async (run, { signal }) => {
          firstClaims.push(run.id);
          await new Promise((resolve) => {
            if (run.id === runA.id) {
              releaseA = () => resolve();
              signal.addEventListener('abort', () => resolve(), { once: true });
            } else {
              resolve();
            }
          });
          return { status: 'completed', output: 'first-process' };
        },
      },
    });
    const { project } = await createWorkspaceProject(first.app, 'Queue recovery restart');
    const a = await createPrompt(first.app, project.id, { promptText: 'A current', priority: 'high' });
    const b = await createPrompt(first.app, project.id, { promptText: 'B low run-next', priority: 'low' });
    const c = await createPrompt(first.app, project.id, { promptText: 'C high later', priority: 'high' });
    const runA = a;

    first.scheduler.start();
    await waitFor(() => firstClaims.includes(a.id), { label: 'first scheduler claims A' });
    assert.deepEqual(firstClaims, [a.id]);

    const next = await req(first.app, `/api/v1/prompts/${b.id}/send-now`, {
      method: 'POST', body: { projectId: project.id, onBusy: 'next' },
    });
    assert.equal(next.status, 202, JSON.stringify(next.body));
    assert.equal(next.body.action, 'run_next_pending');
    const pendingMeta = JSON.parse(first.db.prepare('SELECT metadata_json FROM prompt_runs WHERE id = ?').get(b.id).metadata_json);
    assert.ok(pendingMeta.sendNowNext, 'send-now(onBusy:next) persists the watch in prompt_runs.metadata_json');

    // Graceful runtime stop is the pre-restart transition here: A is aborted
    // with the scheduler's shutdown reason and returned to queued.
    const stopped = await first.scheduler.stop({ timeoutMs: 1000 });
    assert.equal(stopped.settled, true);
    assert.equal(first.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(a.id).status, 'queued');
    await sleep(40); // let the armed in-process watcher observe stopped and exit
    await shutdown(first);
    first = null;

    const secondClaims = [];
    second = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
      dbPath, dataDir: dir, autoStartScheduler: false,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 15, leaseMs: 30_000, heartbeatMs: 5_000, monitorMs: 10,
        worker: async (run) => { secondClaims.push(run.id); await sleep(5); return { status: 'completed', output: 'second-process' }; },
      },
    });
    // The app's autoStartScheduler:true re-arm loop is skipped on purpose:
    // only the new scheduler instance / its recovery may honour the marker.
    second.scheduler.start();
    await waitFor(() => secondClaims.length >= 3 &&
      [a.id, b.id, c.id].every((id) => second.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(id)?.status === 'completed'),
    { label: 'restarted scheduler processes all three queued prompts' });
    await second.scheduler.whenIdle({ timeoutMs: 2000 });

    assert.deepEqual(secondClaims, [b.id, a.id, c.id],
      'the low-priority sendNowNext prompt is claimed first, then the original high-priority order; nothing is lost or repeated');
    assert.equal(new Set(secondClaims).size, 3);
    const bRow = second.db.prepare('SELECT status, attempts, metadata_json FROM prompt_runs WHERE id = ?').get(b.id);
    assert.equal(bRow.status, 'completed');
    assert.equal(bRow.attempts, 1);
    assert.equal(JSON.parse(bRow.metadata_json).sendNowNext, undefined, 'the marker is cleared by the real claim');
    assert.equal(second.db.prepare('SELECT attempts FROM prompt_runs WHERE id = ?').get(a.id).attempts, 2,
      'A keeps its pre-restart attempt plus the recovered claim');
    await shutdown(second);
    second = null;
  } finally {
    await shutdown(first);
    await shutdown(second);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('V6.5 queue recovery: a paused-goal freeze, stale running lease and queue tombstones survive a real runtime restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-queue-recovery-'));
  const dbPath = join(dir, 'runtime.db');
  let first = null;
  let second = null;
  try {
    first = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */ dbPath, dataDir: dir, autoStartScheduler: false });
    const { project } = await createWorkspaceProject(first.app, 'Paused goal recovery');

    const goalRes = await req(first.app, '/api/v1/goals', {
      method: 'POST', body: {
        projectId: project.id, title: 'Recovery goal', objective: 'verify paused goal freeze across a restart',
        acceptanceCriteria: [{ id: 'rc1', text: 'tests pass' }],
      },
    });
    assert.equal(goalRes.status, 201, JSON.stringify(goalRes.body));
    const goal = goalRes.body.goal;
    assert.equal((await req(first.app, `/api/v1/goals/${goal.id}/activate`, { method: 'POST' })).status, 200);
    const goalPrompt = await createPrompt(first.app, project.id, { promptText: 'goal work', goalId: goal.id, priority: 'high' });
    assert.equal(goalPrompt.status, 'queued');

    // Simulate a process crash while the goal attached run was in flight.
    const nowIso = new Date().toISOString();
    first.db.prepare(`UPDATE prompt_runs SET status = 'running', lease_owner = 'dead-worker',
        lease_expires_at = '2000-01-01T00:00:00.000Z', heartbeat_at = ?, started_at = COALESCE(started_at, ?),
        attempts = 1, updated_at = ? WHERE id = ?`).run(nowIso, nowIso, nowIso, goalPrompt.id);
    // Pausing the goal while the prompt is in-flight freezes new dispatch and
    // does not abort that in-flight row (GoalService pause semantics).
    const paused = await req(first.app, `/api/v1/goals/${goal.id}/pause`, { method: 'POST', body: { reason: 'restart test' } });
    assert.equal(paused.status, 200, JSON.stringify(paused.body));
    assert.equal(paused.body.goal.state, 'paused');
    assert.equal(first.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(goalPrompt.id).status, 'running');

    // A queue tombstone and an ordinary cancellation: neither may come back.
    const toDelete = await createPrompt(first.app, project.id, { promptText: 'tombstone me', priority: 'medium' });
    const deleted = await req(first.app, `/api/v1/prompts/${toDelete.id}/queue`, {
      method: 'DELETE', body: { projectId: project.id, expectedRevision: 1 },
    });
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    const toCancel = await createPrompt(first.app, project.id, { promptText: 'cancel me', priority: 'medium' });
    const cancelled = await req(first.app, `/api/v1/prompts/${toCancel.id}/cancel`, { method: 'POST', body: { projectId: project.id } });
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));

    await shutdown(first);
    first = null;

    const secondClaims = [];
    second = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
      dbPath, dataDir: dir, autoStartScheduler: false,
      scheduler: {
        concurrency: 2, perProjectConcurrency: 2, pollMs: 15, leaseMs: 30_000, heartbeatMs: 5_000, monitorMs: 10,
        worker: async (run) => { secondClaims.push(run.id); return { status: 'completed', output: 'synthetic completion' }; },
      },
    });
    second.scheduler.start();

    // The expired in-flight row is requeued by recovery and claimed, but the
    // real Goal-aware worker guard parks it back to waiting without invoking
    // the model worker. The pause therefore survives the restart.
    await waitFor(() => second.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(goalPrompt.id)?.status === 'waiting',
      { label: 'recovered goal prompt parked as waiting' });
    await sleep(100);
    const parked = second.db.prepare('SELECT status, lease_owner, metadata_json FROM prompt_runs WHERE id = ?').get(goalPrompt.id);
    assert.equal(parked.status, 'waiting');
    assert.equal(parked.lease_owner, null);
    const parkedMeta = JSON.parse(parked.metadata_json);
    assert.ok(parkedMeta.goalHold && parkedMeta.goalHold[goal.id], 'the worker guard records the goal hold after restart');
    const blocked = await req(second.app, `/api/v1/prompts/${goalPrompt.id}?projectId=${project.id}`);
    assert.equal(blocked.status, 200);
    assert.ok(blocked.body.blockedReasons.some((reason) => reason.code === 'goal_paused' && reason.goalId === goal.id));
    assert.deepEqual(secondClaims, [], 'no model work was dispatched while the goal remained paused');

    const tombRow = second.db.prepare('SELECT status, cancel_requested, metadata_json FROM prompt_runs WHERE id = ?').get(toDelete.id);
    assert.equal(tombRow.status, 'cancelled');
    assert.equal(tombRow.cancel_requested, 1);
    assert.ok(JSON.parse(tombRow.metadata_json).tombstone, 'the tombstone survives the restart');
    const cancelRow = second.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(toCancel.id);
    assert.equal(cancelRow.status, 'cancelled');
    assert.equal(cancelRow.cancel_requested, 1);
    const listed = await req(second.app, `/api/v1/prompts?projectId=${project.id}`);
    assert.equal(listed.status, 200);
    assert.ok(!listed.body.runs.some((run) => run.id === toDelete.id), 'the tombstoned prompt stays hidden by default');
    const listedDeleted = await req(second.app, `/api/v1/prompts?projectId=${project.id}&includeDeleted=1`);
    assert.ok(listedDeleted.body.runs.some((run) => run.id === toDelete.id && run.tombstoned === true));

    // Explicit Goal resume is still the only way the held prompt is released.
    const resumed = await req(second.app, `/api/v1/goals/${goal.id}/resume`, { method: 'POST', body: {} });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.ok(resumed.body.releasedPromptCount >= 1);
    await waitFor(() => secondClaims.includes(goalPrompt.id) &&
      second.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(goalPrompt.id)?.status === 'completed',
    { label: 'resumed goal prompt claimed and completed once' });
    assert.deepEqual(secondClaims, [goalPrompt.id], 'only the resumed goal prompt runs; cancelled/tombstoned rows never resurrect');
    assert.equal(second.db.prepare('SELECT attempts FROM prompt_runs WHERE id = ?').get(goalPrompt.id).attempts, 3,
      'the simulated running attempt + recovered goal-gated claim + resumed claim');
    assert.equal(second.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(toDelete.id).status, 'cancelled');
    assert.equal(second.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(toCancel.id).status, 'cancelled');
    await shutdown(second);
    second = null;
  } finally {
    await shutdown(first);
    await shutdown(second);
    rmSync(dir, { recursive: true, force: true });
  }
});

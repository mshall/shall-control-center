// V7.1 P0-09 — INDEPENDENT validation of the stop / pause / drain / cancel /
// emergency runtime wiring (SW-356 / P0-09 / R05).
//
// This file is validation only: it edits no source. Everything is exercised
// black-box through the real app, the real HTTP routes, the real
// DurablePromptScheduler and a temp SQLite FILE through all 70 migrations,
// with a temp dataDir, an injected fixed clock and a deterministic gated
// worker (no model/network/provider call, no OS process kill). The auth test
// uses the gated loopback IdP with a real owner and a verified non-owner.
//
// Several tests are DELIBERATELY RED: they assert the documented contract and
// expose open defects W356-D1..D4. See
// docs/implementation/workstreams/v7-p009-stop-independent-validation.md and
// reports/evidence/v7-p009-stop-independent-validation-2026-12-23.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  V7_STOP_CONTROL_STATE_KEY, V7_STOP_CONTROL_STATE_SCHEMA,
  V7_STOP_CONTROL_WORKER_ID, V7_STOP_CONTROL_EMERGENCY_IDEMPOTENCY_PREFIX,
} from '../src/stopControlRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-12-23T08:00:00.000Z');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(fn, { tries = 600, delay = 10, label = 'condition' } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { last = await fn(); if (last) return last; } catch (error) { last = error; }
    await sleep(delay);
  }
  throw new Error(`timed out waiting for ${label}: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

// Deterministic prompt worker: it is really claimed by DurablePromptScheduler,
// waits on an abort signal (cooperative cancellation), and is resolved by the
// test. No OS process, pid, model call or network is ever created.
function createGatedWorker() {
  const calls = [];
  const pending = new Map();
  const worker = (run, ctx) => {
    calls.push({ id: run.id, attempts: run.attempts });
    return new Promise((resolve) => {
      const entry = { resolve };
      pending.set(run.id, entry);
      const onAbort = () => {
        const reason = String(ctx.signal?.reason ?? '');
        if (reason === 'shutdown' || reason === 'lease-lost') return;
        if (pending.get(run.id) === entry) pending.delete(run.id);
        resolve({ status: 'cancelled', error: reason || 'cancelled' });
      };
      if (ctx.signal?.aborted) onAbort();
      else ctx.signal?.addEventListener('abort', onAbort, { once: true });
    });
  };
  return {
    worker, calls, pending,
    resolve(runId, result = { status: 'completed', output: 'synthetic done' }) {
      const entry = pending.get(runId);
      if (!entry) throw new Error(`no pending synthetic worker for ${runId}`);
      pending.delete(runId);
      entry.resolve(result);
    },
  };
}

function openRuntime({ dir, clock, gated, authTestIdp = null, appOptions = {} }) {
  return createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dir, 'stop-validation.db'),
    dataDir: dir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
    ...(authTestIdp ? { authTestIdp } : {}),
    ...appOptions,
    scheduler: {
      concurrency: 1, perProjectConcurrency: 1, pollMs: 10, leaseMs: 5000,
      heartbeatMs: 100, monitorMs: 10, worker: gated.worker,
      ...(appOptions.scheduler ?? {}),
    },
  });
}

async function closeRuntime(runtime) {
  try { clearInterval(runtime.scheduleTickTimer); } catch { /* none */ }
  try { await runtime.scheduler?.stop?.({ timeoutMs: 120 }); } catch { /* already stopped */ }
  try { runtime.proactiveScheduler?.stop?.(); } catch { /* none */ }
  try { runtime.db?.close(); } catch { /* already closed */ }
}

function apiFor(app, cookie = null) {
  const call = async (method, path, body) => {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    const init = { method, headers };
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    const res = await app.request(`http://localhost${path}`, init);
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON */ }
    return { status: res.status, body: data };
  };
  return { get: (path) => call('GET', path), post: (path, body) => call('POST', path, body ?? {}) };
}

async function createProject(api, h, name = 'W356 independent stop project') {
  const res = await api.post('/api/v1/projects', { name, workspaceId: h.bootstrap.workspaceId });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

async function createPrompt(api, projectId, promptText, extra = {}) {
  const res = await api.post('/api/v1/prompts', { projectId, promptText, mode: 'ask', ...extra });
  return res;
}

function readState(db) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_STOP_CONTROL_STATE_KEY);
  return row ? JSON.parse(row.value_json) : null;
}

function writeState(db, doc) {
  db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
    .run(JSON.stringify(doc), V7_STOP_CONTROL_STATE_KEY);
}

async function withRuntime(options, run) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'shall-w356-stop-'));
  const clock = options.clock ?? { now: BASE };
  const gated = options.gated ?? createGatedWorker();
  const runtime = openRuntime({
    dir, clock, gated, authTestIdp: options.authTestIdp ?? null, appOptions: options.appOptions ?? {},
  });
  const h = {
    runtime, app: runtime.app, appRequest: runtime.app, db: runtime.db,
    bootstrap: runtime.bootstrap, dir, clock, gated,
  };
  try {
    return await run(h);
  } finally {
    await closeRuntime(runtime);
    if (!options.keepDir) {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

function ownerAccountIdOf(h) {
  return `acc_${h.bootstrap.owner.id}`;
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------
// 1. Baseline: the real scheduler claims a queued prompt and the ledger starts
//    clean (no barrier).
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: baseline — real scheduler claims a queued prompt; empty ledger is active, not stopped', async () => {
  await withRuntime({}, async (h) => {
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    const api = apiFor(h.app);
    const projectId = await createProject(api, h);

    const before = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(before.status, 200, JSON.stringify(before.body));
    assert.equal(before.body.display, 'active');
    assert.equal(before.body.stopped, false);
    assert.deepEqual(before.body.activeBarrierIds, []);
    assert.equal(before.body.integrity.algorithm, 'sha256');
    assert.equal(before.body.stateKey, V7_STOP_CONTROL_STATE_KEY);
    assert.equal(before.body.stateSchema, V7_STOP_CONTROL_STATE_SCHEMA);
    assert.equal(before.body.workerId, V7_STOP_CONTROL_WORKER_ID);
    assert.equal(before.body.capabilities.killsProcesses, false);
    assert.equal(before.body.capabilities.signalsOsProcesses, false);

    const created = await createPrompt(api, projectId, 'baseline run');
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const promptId = created.body.id;

    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(promptId), { label: 'baseline prompt claimed' });
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId).status, 'running');
    assert.equal(h.gated.calls.filter((call) => call.id === promptId).length, 1);

    h.gated.resolve(promptId, { status: 'completed', output: 'baseline done' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(promptId).status === 'completed', { label: 'baseline completed' });

    const after = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(after.status, 200);
    assert.equal(after.body.display, 'active');
    assert.equal(after.body.stopped, false);
    assert.equal(after.body.tasks.total, 1);
    assert.equal(after.body.tasks.completed, 1);
    assert.equal(after.body.tasks.active, 0);
  });
});

// ---------------------------------------------------------------------------
// 2. Global pause = admission hold only. Active work continues untouched.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: global pause denies new admission and queued claims; the active run continues; fresh resume re-admits', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h);
    const p1 = (await createPrompt(api, projectId, 'pause: active run')).body.id;
    const p2 = (await createPrompt(api, projectId, 'pause: queued follow-up')).body.id;
    assert.ok(p1 && p2);
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'pause p1 claimed' });
    assert.equal(h.gated.pending.has(p2), false, 'only one worker slot is configured');

    const pause = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'independent pause',
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    assert.equal(pause.body.changed, true);
    assert.equal(pause.body.barrier.kind, 'pause');
    assert.deepEqual(pause.body.barrier.scope, { type: 'global' });
    assert.equal(pause.body.barrier.actor, h.bootstrap.owner.id, 'actor is server-derived');
    assert.equal(pause.body.signals.length, 0, 'pause never signals active work');
    assert.equal(pause.body.view.display, 'paused');
    assert.equal(pause.body.view.stopped, false);
    assert.equal(pause.body.view.tasks.active, 1);

    // Active work is untouched — no cancel flag, worker still waiting.
    const activeRow = h.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(p1);
    assert.equal(activeRow.status, 'running');
    assert.equal(activeRow.cancel_requested, 0);
    assert.equal(h.gated.pending.has(p1), true);

    // The durable envelope exists and is valid.
    const persisted = readState(h.db);
    assert.equal(persisted.schema, V7_STOP_CONTROL_STATE_SCHEMA);
    assert.ok(persisted.integrity.startsWith('sha256:'));
    assert.equal(persisted.state.barriers.find((b) => b.id === pause.body.barrierId).status, 'active');

    // New admission is rejected before any row is created.
    const rowsBefore = h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
    const denied = await api.post('/api/v1/prompts', { projectId, promptText: 'must not be admitted', mode: 'ask' });
    assert.equal(denied.status, 409, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'stop/claim-revoked');
    assert.equal(denied.body.barrierKind, 'pause');
    assert.ok(denied.body.barrierIds.includes(pause.body.barrierId));
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, rowsBefore);

    // Finish the active run. The pause still blocks the next claim.
    h.gated.resolve(p1, { status: 'completed', output: 'local done' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'completed', { label: 'pause p1 completed' });
    await sleep(100);
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status, 'queued');
    assert.equal(h.gated.calls.some((call) => call.id === p2), false);
    const afterView = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(afterView.body.display, 'paused', 'an admission hold is never Stopped');
    assert.equal(afterView.body.stopped, false);
    assert.equal(afterView.body.tasks.active, 0);

    // Fresh preview + resume releases the hold and the queued prompt is claimed.
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.status, 200, JSON.stringify(preview.body));
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    assert.match(preview.body.resumeToken, /^[0-9a-f]{64}$/);
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-pause-1', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);
    assert.deepEqual(resumed.body.releasedBarrierIds, [pause.body.barrierId]);
    assert.equal(resumed.body.view.display, 'active');
    await waitFor(() => h.gated.pending.has(p2), { label: 'pause p2 claimed after resume' });
    h.gated.resolve(p2, { status: 'completed', output: 'after resume' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status === 'completed', { label: 'pause p2 completed' });
  });
});

// ---------------------------------------------------------------------------
// 3. Workspace scope: denies admission/claims for every project in the
//    workspace while active work in the workspace continues untouched.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: workspace-scoped pause denies admission and claims in that workspace; the active run continues', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 workspace A');
    const other = await createProject(api, h, 'W356 workspace B');
    assert.equal(h.db.prepare('SELECT workspace_id FROM projects WHERE id = ?').get(other).workspace_id, h.bootstrap.workspaceId);
    const p1 = (await createPrompt(api, projectId, 'workspace active')).body.id;
    const p2 = (await createPrompt(api, projectId, 'workspace queued')).body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'workspace p1 claimed' });

    const pause = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'workspace', id: h.bootstrap.workspaceId }, reason: 'workspace pause',
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    assert.deepEqual(pause.body.barrier.scope, { type: 'workspace', id: h.bootstrap.workspaceId });
    assert.equal(pause.body.signals.length, 0);
    assert.equal(pause.body.view.display, 'paused');
    assert.equal(h.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(p1).status, 'running');
    assert.equal(h.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(p1).cancel_requested, 0);

    // A new prompt in *another* project of the same workspace is denied too.
    const deniedOther = await api.post('/api/v1/prompts', { projectId: other, promptText: 'workspace-wide deny', mode: 'ask' });
    assert.equal(deniedOther.status, 409, JSON.stringify(deniedOther.body));
    assert.equal(deniedOther.body.code, 'stop/claim-revoked');
    assert.equal(deniedOther.body.barrierKind, 'pause');
    const gate = h.db.prepare('SELECT scope_type, scope_id FROM stop_control_gates').all();
    assert.deepEqual(gate.map((row) => ({ ...row })), [{ scope_type: 'workspace', scope_id: h.bootstrap.workspaceId }]);

    // Complete the active run: the queued one still may not be claimed.
    h.gated.resolve(p1, { status: 'completed', output: 'done' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'completed', { label: 'workspace p1 completed' });
    await sleep(120);
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status, 'queued');
    assert.equal(h.gated.calls.some((call) => call.id === p2), false);

    // Fresh resume releases the workspace hold and the queued work is claimed.
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-workspace-1', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    await waitFor(() => h.gated.pending.has(p2), { label: 'workspace p2 claimed after resume' });
    h.gated.resolve(p2, { status: 'completed', output: 'done' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status === 'completed', { label: 'workspace p2 completed' });
  });
});

// ---------------------------------------------------------------------------
// 4. Project-scoped drain: blocks target admission/claims, leaves the active
//    run untouched, and reaches Stopped only after that work naturally ends.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: project-scoped drain blocks admission and claims, never signals active work, and reaches Stopped after natural completion', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 drain project');
    const p1 = (await createPrompt(api, projectId, 'drain active')).body.id;
    const p2 = (await createPrompt(api, projectId, 'drain queued')).body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'drain p1 claimed' });

    const drain = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'drain', scope: { type: 'project', id: projectId }, reason: 'drain project',
    });
    assert.equal(drain.status, 201, JSON.stringify(drain.body));
    assert.equal(drain.body.barrier.kind, 'drain');
    assert.deepEqual(drain.body.barrier.scope, { type: 'project', id: projectId });
    assert.equal(drain.body.signals.length, 0, 'drain waits for natural completion');
    assert.equal(drain.body.view.display, 'draining');
    assert.equal(drain.body.view.stopped, false);
    assert.equal(drain.body.view.tasks.active, 1);

    const activeRow = h.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(p1);
    assert.equal(activeRow.status, 'running');
    assert.equal(activeRow.cancel_requested, 0);
    assert.equal(h.gated.pending.has(p1), true);

    const denied = await api.post('/api/v1/prompts', { projectId, promptText: 'drain-denied', mode: 'ask' });
    assert.equal(denied.status, 409, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'stop/claim-revoked');
    assert.equal(denied.body.barrierKind, 'drain');

    // Active work completes naturally; then drain reaches Stopped.
    h.gated.resolve(p1, { status: 'completed', output: 'natural end' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'completed', { label: 'drain p1 completed' });
    const stopped = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(stopped.body.display, 'stopped');
    assert.equal(stopped.body.stopped, true);
    assert.equal(stopped.body.label, 'Stopped');
    assert.equal(stopped.body.tasks.active, 0);
    // The queued follow-up still has not been claimed while the drain holds.
    await sleep(120);
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status, 'queued');
    assert.equal(h.gated.calls.some((call) => call.id === p2), false);

    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    assert.equal(preview.body.restartsCancelledWork, false);
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-drain-1', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.view.display, 'active');
    await waitFor(() => h.gated.pending.has(p2), { label: 'drain p2 claimed after resume' });
    h.gated.resolve(p2, { status: 'completed', output: 'done' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status === 'completed', { label: 'drain p2 completed' });
  });
});

// ---------------------------------------------------------------------------
// 5. Agent-scoped cancel: signals/acks only agent-A work, denies new agent-A
//    admission and does not block out-of-scope agent-B work.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: agent-scoped cancel signals the active agent-A task only and denies new agent-A admission while agent-B is unaffected', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 agent scope');
    const orgId = h.db.prepare('SELECT w.org_id AS org_id FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?').get(projectId).org_id;
    for (const id of ['agent_w356_a', 'agent_w356_b']) {
      h.db.prepare("INSERT INTO agent_definitions (id, org_id, name, role, lifecycle_status) VALUES (?, ?, ?, 'worker', 'active')")
        .run(id, orgId, id);
    }
    const a = await createPrompt(api, projectId, 'agent A active', { agentId: 'agent_w356_a' });
    assert.equal(a.status, 201, JSON.stringify(a.body));
    const pA = a.body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(pA), { label: 'agent A active claimed' });

    const cancel = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'cancel', scope: { type: 'agent', id: 'agent_w356_a' }, reason: 'agent only',
    });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    assert.equal(cancel.body.barrier.kind, 'cancel');
    assert.deepEqual(cancel.body.barrier.scope, { type: 'agent', id: 'agent_w356_a' });
    assert.equal(cancel.body.signals.length, 1);
    assert.equal(cancel.body.signals[0].taskId, h.runtime.v7StopControl.taskIdForRun({ id: pA, attempts: 1 }));
    assert.equal(cancel.body.signals[0].ackState, 'acknowledged');
    assert.equal(cancel.body.view.acknowledgments.acknowledged, 1);

    // New agent-A admission is refused; agent-B admission is allowed.
    const deniedA = await createPrompt(api, projectId, 'agent A new blocked', { agentId: 'agent_w356_a' });
    assert.equal(deniedA.status, 409, JSON.stringify(deniedA.body));
    assert.equal(deniedA.body.code, 'stop/claim-revoked');
    assert.equal(deniedA.body.barrierKind, 'cancel');
    const b = await createPrompt(api, projectId, 'agent B allowed', { agentId: 'agent_w356_b' });
    assert.equal(b.status, 201, JSON.stringify(b.body));
    const pB = b.body.id;

    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(pA).status === 'cancelled', { label: 'agent A cancelled' });
    await waitFor(() => h.gated.pending.has(pB), { label: 'agent B claimed while agent-A barrier is active' });
    // Agent-B's task is out of the agent-A barrier scope, so the view of the
    // agent-A barrier is Stopped (agent-A task is terminal) even though B runs.
    const view = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(view.status, 200);
    assert.equal(view.body.display, 'stopped');
    assert.equal(view.body.stopped, true);
    h.gated.resolve(pB, { status: 'completed', output: 'B done' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(pB).status === 'completed', { label: 'agent B completed' });
  });
});

// ---------------------------------------------------------------------------
// 6. Cancel: persist the barrier + gate BEFORE scheduler.cancel; only a
//    live-worker cooperative cancel is auto-acknowledged; no pid / OS kill.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: cancel persists barrier + signal + gate BEFORE scheduler.cancel and never addresses a pid or calls an OS kill', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 ordering');
    const p1 = (await createPrompt(api, projectId, 'ordering run')).body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'ordering p1 claimed' });

    const observations = [];
    const originalCancel = h.runtime.scheduler.cancel.bind(h.runtime.scheduler);
    h.runtime.scheduler.cancel = (promptId, reason) => {
      const row = h.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_STOP_CONTROL_STATE_KEY);
      const doc = row ? JSON.parse(row.value_json) : null;
      const gates = h.db.prepare('SELECT scope_type, scope_id FROM stop_control_gates').all();
      observations.push({ doc, gates, promptId, reason });
      return originalCancel(promptId, reason);
    };

    // Prove no OS kill primitive is called during the real route.
    const realKill = process.kill;
    let processKillCalls = 0;
    process.kill = () => { processKillCalls += 1; throw new Error('OS process kill must never be attempted'); };
    let cancel;
    try {
      cancel = await api.post('/api/v1/v7/stop-control/request', {
        kind: 'cancel', scope: { type: 'global' }, reason: 'cooperative cancel',
      });
    } finally {
      process.kill = realKill;
    }
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    assert.equal(cancel.body.changed, true);
    assert.equal(cancel.body.barrier.kind, 'cancel');
    assert.equal(cancel.body.signals.length, 1);
    const signal = cancel.body.signals[0];
    assert.equal(signal.kind, 'cancel_requested');
    assert.equal(signal.taskId, h.runtime.v7StopControl.taskIdForRun({ id: p1, attempts: 1 }));
    assert.equal('pid' in signal, false, 'signals are task/worker-addressed, never pid-addressed');
    assert.equal(signal.emittedAt != null, true);
    assert.equal(signal.ackState, 'acknowledged', 'the live scheduler accepted the cooperative cancel for an active worker');
    assert.equal(cancel.body.view.acknowledgments.acknowledged, 1);
    assert.equal(cancel.body.view.capabilities.killsProcesses, false);
    assert.equal(cancel.body.view.capabilities.signalsOsProcesses, false);
    assert.equal(processKillCalls, 0);

    assert.equal(observations.length, 1, 'scheduler.cancel was called exactly once');
    const observed = observations[0];
    assert.equal(observed.promptId, p1);
    assert.match(observed.reason, /^stop-control:cancel_requested:/);
    assert.ok(observed.doc, 'a durable state row existed before scheduler.cancel was invoked');
    const activeBarrier = observed.doc.state.barriers.find((barrier) => barrier.status === 'active');
    assert.equal(activeBarrier.kind, 'cancel');
    assert.equal(activeBarrier.id, cancel.body.barrierId);
    const preDeliverySignal = observed.doc.state.signals.find((item) => item.id === signal.id);
    assert.ok(preDeliverySignal, 'the signal row is part of the pre-delivery snapshot');
    assert.equal(preDeliverySignal.emittedAt, null);
    assert.equal(preDeliverySignal.emittedAtMs, null);
    assert.equal(preDeliverySignal.ackState, 'pending');
    assert.deepEqual(observed.gates.map((row) => ({ ...row })), [{ scope_type: 'global', scope_id: '' }],
      'the DB claim gate projection is already active before the signal is delivered');

    // After the response the same signal row records emission + the live ack.
    const after = readState(h.db);
    const afterSignal = after.state.signals.find((item) => item.id === signal.id);
    assert.ok(afterSignal.emittedAt);
    assert.equal(afterSignal.deliveryAttempts, 1);
    assert.equal(afterSignal.ackState, 'acknowledged');
    assert.equal(after.state.signals.length, observed.doc.state.signals.length, 'no duplicate signal');

    const row = h.db.prepare('SELECT status, cancel_requested, cancel_reason FROM prompt_runs WHERE id = ?').get(p1);
    assert.ok(['running', 'cancelled'].includes(row.status), row.status);
    assert.equal(row.cancel_requested, 1);
    assert.match(row.cancel_reason, /^stop-control:cancel_requested:/);

    // The stop-control runtime itself contains no OS-kill/child-process primitive.
    const source = readFileSync(new URL('../src/stopControlRuntime.js', import.meta.url), 'utf8');
    assert.equal(/\bchild_process\b/.test(source), false, 'stop control must not import child_process');
    assert.equal(/process\.kill\s*\(/.test(source), false, 'stop control must not call process.kill');
    assert.equal(/\bexecFile(?:Sync)?\s*\(|\bspawn(?:Sync)?\s*\(/.test(source), false, 'stop control must not spawn an OS process');

    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled', { label: 'ordering p1 cancelled' });
  });
});

// ---------------------------------------------------------------------------
// 7. Honest acknowledgement: pending when no live worker received it,
//    timeout sweep = unknown, explicit owner outcome terminalises.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: a signal with no live worker stays pending; timeout is unknown (never Stopped); only an explicit owner outcome terminalises', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 ack');
    const p1 = (await createPrompt(api, projectId, 'ack timeout run')).body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'ack p1 claimed' });

    // The prompt row is still running, but the in-process scheduler entry is
    // gone: scheduler.cancel writes the row flag, but no live worker observes
    // the abort. The signal must therefore stay pending.
    h.runtime.scheduler.active.delete(p1);
    const cancel = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'cancel', scope: { type: 'global' }, deadlineMs: 1000,
    });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    assert.equal(cancel.body.signals.length, 1);
    assert.deepEqual(cancel.body.acknowledged, [], 'no ack without a live worker observing the signal');
    assert.equal(cancel.body.view.acknowledgments.pending, 1);
    assert.equal(cancel.body.view.display, 'stopping');
    assert.equal(cancel.body.view.stopped, false);
    const taskId = cancel.body.signals[0].taskId;
    assert.ok(cancel.body.view.unresolvedAckTaskIds.includes(taskId));
    assert.equal(h.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(p1).cancel_requested, 1);

    // Barely before the deadline nothing times out.
    h.clock.now += 999;
    let sweep = await api.post('/api/v1/v7/stop-control/sweep', {});
    assert.equal(sweep.status, 200, JSON.stringify(sweep.body));
    assert.equal(sweep.body.changed, false);
    assert.equal(sweep.body.view.acknowledgments.pending, 1);

    // At/past the deadline the sweep classifies it unknown; still Stopping.
    h.clock.now += 1;
    sweep = await api.post('/api/v1/v7/stop-control/sweep', {});
    assert.equal(sweep.status, 200, JSON.stringify(sweep.body));
    assert.equal(sweep.body.changed, true);
    assert.deepEqual(sweep.body.timedOutSignalIds, [cancel.body.signals[0].id]);
    assert.equal(sweep.body.view.acknowledgments.unknown, 1);
    assert.equal(sweep.body.view.acknowledgments.pending, 0);
    assert.equal(sweep.body.view.display, 'stopping');
    assert.equal(sweep.body.view.stopped, false);

    // Unknown is not an ack: an invalid ack state is rejected and leaves the
    // classification untouched.
    const invalidAck = await api.post('/api/v1/v7/stop-control/ack', { taskId, state: 'not-a-state' });
    assert.equal(invalidAck.status, 400, JSON.stringify(invalidAck.body));
    assert.equal(invalidAck.body.code, 'stop/invalid-ack-state');
    assert.equal((await api.get('/api/v1/v7/stop-control/status')).body.acknowledgments.unknown, 1);

    // A late explicit owner ack is accepted and classified honestly.
    const lateAck = await api.post('/api/v1/v7/stop-control/ack', {
      taskId, state: 'unsupported', note: 'owner observed the worker ignore the cooperative cancel',
    });
    assert.equal(lateAck.status, 200, JSON.stringify(lateAck.body));
    assert.equal(lateAck.body.late, true);
    assert.equal(lateAck.body.state, 'unsupported');
    assert.equal(lateAck.body.view.acknowledgments.unsupported, 1);
    assert.equal(lateAck.body.view.display, 'stopping');
    assert.equal(lateAck.body.view.stopped, false);

    // The task is still active: preview is blocked.
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, false);
    assert.ok(preview.body.blockers.some((blocker) => blocker.code === 'unresolved_tasks'));

    // Only an explicit terminal outcome removes the task; the view becomes
    // Stopped because no unresolved effect exists.
    const outcome = await api.post('/api/v1/v7/stop-control/outcome', { taskId, outcome: 'cancelled' });
    assert.equal(outcome.status, 200, JSON.stringify(outcome.body));
    assert.equal(outcome.body.view.tasks.active, 0);
    assert.equal(outcome.body.view.display, 'stopped');
    assert.equal(outcome.body.view.stopped, true);

    // The already-waiting worker still resolves as cancelled; the wrapper's
    // later terminal report is idempotent for the same outcome.
    h.gated.resolve(p1, { status: 'cancelled', error: 'synthetic cancel after owner outcome' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled', { label: 'ack p1 finalized cancelled' });
  });
});

// ---------------------------------------------------------------------------
// 8. Unresolved effects block Stopped and resume; only an explicit,
//    evidence-bearing reconciliation resolves them.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: unresolved effects block Stopped and resume; completed effects are irreversible; explicit evidence unlocks resume', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 effects');
    const p1 = (await createPrompt(api, projectId, 'effect run')).body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'effect p1 claimed' });

    const cancel = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'cancel', scope: { type: 'global' }, reason: 'effects test',
    });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    const taskId = cancel.body.signals[0].taskId;
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled', { label: 'effect p1 cancelled' });
    const stopped = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(stopped.body.display, 'stopped');
    assert.equal(stopped.body.stopped, true);

    const pending = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'eff-w356-pending', taskId, classification: 'pending', label: 'remote write receipt unknown',
    });
    assert.equal(pending.status, 200, JSON.stringify(pending.body));
    assert.equal(pending.body.view.display, 'reconciling');
    assert.equal(pending.body.view.stopped, false);
    assert.equal(pending.body.view.label, 'Reconciling');
    assert.deepEqual(pending.body.view.unresolvedEffectIds, ['eff-w356-pending']);

    const unknown = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'eff-w356-unknown', taskId, classification: 'unknown', label: 'provider state unknown',
    });
    assert.equal(unknown.status, 200, JSON.stringify(unknown.body));
    assert.ok(unknown.body.view.unresolvedEffectIds.includes('eff-w356-unknown'));
    assert.equal(unknown.body.view.stopped, false);

    // A completed effect is irreversible and never blocking, and cannot be
    // reconciled.
    const completed = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'eff-w356-completed', taskId, classification: 'completed', label: 'provider accepted write',
    });
    assert.equal(completed.status, 200, JSON.stringify(completed.body));
    assert.ok(completed.body.view.effects.completed >= 1);
    const cannotReconcile = await api.post('/api/v1/v7/stop-control/reconcile', {
      effectId: 'eff-w356-completed', outcome: 'not_applied', evidence: 'attempt to reverse an irreversible write',
    });
    assert.equal(cannotReconcile.status, 409, JSON.stringify(cannotReconcile.body));
    assert.equal(cannotReconcile.body.code, 'stop/effect-not-reconcilable');

    const blockedPreview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(blockedPreview.status, 200);
    assert.equal(blockedPreview.body.allowed, false);
    assert.ok(blockedPreview.body.blockers.some((blocker) => blocker.code === 'unresolved_effects'));
    assert.deepEqual(blockedPreview.body.blockingEffectIds.slice().sort(), ['eff-w356-pending', 'eff-w356-unknown']);
    assert.ok(blockedPreview.body.irreversibleEffectIds.includes('eff-w356-completed'));
    assert.equal(blockedPreview.body.reversesCompletedEffects, false);

    const blockedResume = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-blocked-effect', grantedAt: h.clock.now, digest: blockedPreview.body.resumeToken },
    });
    assert.equal(blockedResume.status, 409, JSON.stringify(blockedResume.body));
    assert.equal(blockedResume.body.code, 'stop/resume-blocked');

    // Reconciliation with no evidence is rejected and changes nothing.
    const noEvidence = await api.post('/api/v1/v7/stop-control/reconcile', {
      effectId: 'eff-w356-pending', outcome: 'not_applied', evidence: '   ',
    });
    assert.equal(noEvidence.status, 400, JSON.stringify(noEvidence.body));
    assert.equal(noEvidence.body.code, 'stop/invalid-input');
    assert.equal((await api.get('/api/v1/v7/stop-control/status')).body.unresolvedEffectIds.length, 2);

    // Resolve one; the other still blocks.
    const reconciledPending = await api.post('/api/v1/v7/stop-control/reconcile', {
      effectId: 'eff-w356-pending', outcome: 'not_applied',
      evidence: 'synthetic provider lookup: no matching write',
    });
    assert.equal(reconciledPending.status, 200, JSON.stringify(reconciledPending.body));
    assert.equal(reconciledPending.body.view.display, 'reconciling');
    assert.equal(reconciledPending.body.view.stopped, false);
    assert.deepEqual(reconciledPending.body.view.unresolvedEffectIds, ['eff-w356-unknown']);
    const stillBlocked = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(stillBlocked.body.allowed, false);
    assert.deepEqual(stillBlocked.body.blockingEffectIds, ['eff-w356-unknown']);

    const reconciledUnknown = await api.post('/api/v1/v7/stop-control/reconcile', {
      effectId: 'eff-w356-unknown', outcome: 'applied',
      evidence: 'synthetic provider receipt: exactly one accepted write',
    });
    assert.equal(reconciledUnknown.status, 200, JSON.stringify(reconciledUnknown.body));
    assert.equal(reconciledUnknown.body.view.display, 'stopped');
    assert.equal(reconciledUnknown.body.view.stopped, true);
    assert.equal(reconciledUnknown.body.effect.reconciliation.actor, h.bootstrap.owner.id);

    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-effects-1', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.view.display, 'active');
    assert.equal(resumed.body.view.stopped, false);
  });
});

// ---------------------------------------------------------------------------
// 9. Safe resume: stale digest, pre-stop grant, expiry, future grant and
//    missing confirmation/reauthorization are all denied; fresh works.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: stale preview digest, pre-stop, expired and future reauth are denied; fresh digest-bound reauth resumes and ignores a spoofed actor', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 reauth');
    const p1 = (await createPrompt(api, projectId, 'wait for resume')).body.id;

    const pause = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'global' }, reason: 'reauth test',
    });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    const barrierId = pause.body.barrierId;
    const requestedAtMs = pause.body.barrier.requestedAtMs;
    assert.equal(typeof requestedAtMs, 'number');

    const preview1 = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview1.status, 200, JSON.stringify(preview1.body));
    assert.equal(preview1.body.allowed, true);
    assert.match(preview1.body.resumeToken, /^[0-9a-f]{64}$/);
    assert.equal(preview1.body.stateRevision, pause.body.view.revision);
    assert.equal(preview1.body.restartsCancelledWork, false);
    assert.equal(preview1.body.reversesCompletedEffects, false);
    assert.ok(preview1.body.requirements.some((req) => req.code === 'explicit_confirmation'));
    assert.ok(preview1.body.requirements.some((req) => req.code === 'fresh_reauthorization'));

    const noConfirm = await api.post('/api/v1/v7/stop-control/resume', {
      reauthorization: { id: 'reauth-no-confirm', grantedAt: h.clock.now, digest: preview1.body.resumeToken },
    });
    assert.equal(noConfirm.status, 400, JSON.stringify(noConfirm.body));
    assert.equal(noConfirm.body.code, 'stop/confirmation-required');

    const noReauth = await api.post('/api/v1/v7/stop-control/resume', { confirm: true });
    assert.equal(noReauth.status, 400, JSON.stringify(noReauth.body));
    assert.equal(noReauth.body.code, 'stop/reauthorization-required');

    const stale = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-stale', grantedAt: h.clock.now, digest: '0'.repeat(64) },
    });
    assert.equal(stale.status, 409, JSON.stringify(stale.body));
    assert.equal(stale.body.code, 'stop/reauthorization-stale');

    const notFresh = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-old', grantedAt: requestedAtMs - 1, digest: preview1.body.resumeToken },
    });
    assert.equal(notFresh.status, 409, JSON.stringify(notFresh.body));
    assert.equal(notFresh.body.code, 'stop/reauthorization-not-fresh');

    const expiredGrantedAt = h.clock.now;
    const expiredAt = h.clock.now + 1000;
    h.clock.now += 2000;
    const expired = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: {
        id: 'reauth-expired', grantedAt: expiredGrantedAt, expiresAt: expiredAt,
        digest: preview1.body.resumeToken,
      },
    });
    assert.equal(expired.status, 409, JSON.stringify(expired.body));
    assert.equal(expired.body.code, 'stop/reauthorization-expired');

    const future = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-future', grantedAt: h.clock.now + 60_000, digest: preview1.body.resumeToken },
    });
    assert.equal(future.status, 409, JSON.stringify(future.body));
    assert.equal(future.body.code, 'stop/reauthorization-invalid');

    // A second, stronger scoped barrier changes state, so the old digest is
    // stale. (A pause on a narrower scope would be idempotent under the
    // covering global pause and would not create a second barrier.)
    const second = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'drain', scope: { type: 'project', id: projectId }, reason: 'second hold',
    });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const preview2 = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview2.body.allowed, true, JSON.stringify(preview2.body.blockers));
    assert.deepEqual(preview2.body.activeBarrierIds.slice().sort(), [barrierId, second.body.barrierId].sort());
    assert.notEqual(preview2.body.resumeToken, preview1.body.resumeToken);
    const staleAfterChange = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-stale-after-change', grantedAt: h.clock.now, digest: preview1.body.resumeToken },
    });
    assert.equal(staleAfterChange.status, 409, JSON.stringify(staleAfterChange.body));
    assert.equal(staleAfterChange.body.code, 'stop/reauthorization-stale');

    // Fresh reauthorization with a spoofed actor: the server-derived owner wins.
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: {
        id: 'reauth-fresh', actor: 'spoofed-actor',
        grantedAt: h.clock.now, digest: preview2.body.resumeToken,
      },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.resumed, true);
    assert.equal(resumed.body.reauthorization.actor, h.bootstrap.owner.id);
    assert.notEqual(resumed.body.reauthorization.actor, 'spoofed-actor');
    assert.deepEqual(resumed.body.releasedBarrierIds.slice().sort(), [barrierId, second.body.barrierId].sort());
    assert.equal(resumed.body.view.display, 'active');
    assert.equal(resumed.body.view.stopped, false);

    // The released hold no longer blocks the queued prompt.
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'reauth p1 claimed after fresh resume' });
    h.gated.resolve(p1, { status: 'completed', output: 'done' });
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'completed', { label: 'reauth p1 completed' });
  });
});

// ---------------------------------------------------------------------------
// 10. Emergency: global, signals active tasks, links ONE legacy emergency stop
//     with a deterministic idempotency key and repeats never duplicate it.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: emergency is global, signals and acks active work, creates exactly ONE linked legacy emergency stop, and repeats are idempotent', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 emergency');
    const p1 = (await createPrompt(api, projectId, 'emergency active')).body.id;
    const p2 = (await createPrompt(api, projectId, 'emergency queued')).body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'emergency p1 claimed' });
    assert.equal(h.gated.pending.has(p2), false);

    const emergency = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'emergency', reason: 'independent emergency',
    });
    assert.equal(emergency.status, 201, JSON.stringify(emergency.body));
    assert.equal(emergency.body.changed, true);
    assert.equal(emergency.body.idempotent, false);
    assert.equal(emergency.body.barrier.kind, 'emergency');
    assert.deepEqual(emergency.body.barrier.scope, { type: 'global' });
    assert.equal(emergency.body.signals.length, 1);
    assert.equal(emergency.body.signals[0].ackState, 'acknowledged');
    assert.equal(emergency.body.view.display, 'stopping');
    assert.equal(emergency.body.view.stopped, false);
    assert.equal(emergency.body.view.capabilities.killsProcesses, false);
    assert.equal(emergency.body.view.capabilities.signalsOsProcesses, false);

    assert.ok(emergency.body.legacyEmergency?.stopId, JSON.stringify(emergency.body.legacyEmergency));
    const stopId = emergency.body.legacyEmergency.stopId;
    const legacyRow = h.db.prepare('SELECT id, control, idempotency_key, scope_type, scope_id, status FROM emergency_stops WHERE id = ?').get(stopId);
    assert.ok(legacyRow);
    assert.equal(legacyRow.control, 'stop_all_managed_execution');
    assert.equal(legacyRow.idempotency_key, `${V7_STOP_CONTROL_EMERGENCY_IDEMPOTENCY_PREFIX}${emergency.body.barrierId}`);
    assert.equal(legacyRow.scope_type, 'account');
    assert.equal(legacyRow.scope_id, ownerAccountIdOf(h));
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, 1, 'exactly one legacy emergency hold');

    // Repeat click: same barrier, no new signal, same linked stop.
    const repeat = await api.post('/api/v1/v7/stop-control/request', { kind: 'emergency', reason: 'repeat click' });
    assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
    assert.equal(repeat.body.changed, false);
    assert.equal(repeat.body.idempotent, true);
    assert.equal(repeat.body.barrierId, emergency.body.barrierId);
    assert.equal(repeat.body.signals.length, 0);
    assert.equal(repeat.body.legacyEmergency.stopId, stopId);
    assert.equal(repeat.body.legacyEmergency.idempotent, true);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, 1);

    // The legacy freeze cancels the queued follow-up; both ledger and legacy
    // stop block new admission + retry.
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status === 'cancelled', { label: 'emergency p2 cancelled by legacy freeze' });
    const deniedCreate = await api.post('/api/v1/prompts', { projectId, promptText: 'blocked admission', mode: 'ask' });
    assert.equal(deniedCreate.status, 409, JSON.stringify(deniedCreate.body));
    assert.equal(deniedCreate.body.code, 'stop/claim-revoked');
    assert.equal(deniedCreate.body.barrierKind, 'emergency');
    const deniedRetry = await api.post(`/api/v1/prompts/${p2}/retry`, { projectId });
    assert.equal(deniedRetry.status, 409, JSON.stringify(deniedRetry.body));
    assert.equal(deniedRetry.body.code, 'stop/claim-revoked');
    assert.equal(deniedRetry.body.barrierKind, 'emergency');

    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled', { label: 'emergency p1 cancelled' });
    const stopped = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.tasks.active, 0);
    assert.equal(stopped.body.display, 'stopped');
    assert.equal(stopped.body.stopped, true);

    // Even after unrelated state changes a repeated emergency still returns
    // the SAME linked existing stop (never a second hold).
    const effect = await api.post('/api/v1/v7/stop-control/effect', {
      effectId: 'eff-after-emergency', taskId: emergency.body.signals[0].taskId,
      classification: 'pending', label: 'effect after emergency',
    });
    assert.equal(effect.status, 200, JSON.stringify(effect.body));
    assert.equal(effect.body.view.display, 'reconciling');
    assert.equal(effect.body.view.stopped, false);
    const repeatAfterStateChange = await api.post('/api/v1/v7/stop-control/request', { kind: 'emergency', reason: 'repeat after effect' });
    assert.equal(repeatAfterStateChange.status, 200, JSON.stringify(repeatAfterStateChange.body));
    assert.equal(repeatAfterStateChange.body.idempotent, true);
    assert.equal(repeatAfterStateChange.body.legacyEmergency.stopId, stopId);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, 1);

    // Unresolved effect blocks resume; after explicit reconciliation the ONE
    // linked legacy stop is resumed with the barrier.
    const blockedPreview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(blockedPreview.body.allowed, false);
    const reconciled = await api.post('/api/v1/v7/stop-control/reconcile', {
      effectId: 'eff-after-emergency', outcome: 'not_applied', evidence: 'synthetic receipt: no write happened',
    });
    assert.equal(reconciled.status, 200, JSON.stringify(reconciled.body));
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-emergency-1', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(resumed.body.view.display, 'active');
    assert.ok(resumed.body.legacyEmergency.resumed.includes(stopId), JSON.stringify(resumed.body.legacyEmergency));
    assert.equal(h.db.prepare('SELECT status FROM emergency_stops WHERE id = ?').get(stopId).status, 'resumed');
    assert.equal(h.runtime.emergencyControl.checkDispatch({ projectId }).allowed, true);
    const admitted = await api.post('/api/v1/prompts', { projectId, promptText: 'admitted after emergency resume', mode: 'ask' });
    assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
  });
});

// ---------------------------------------------------------------------------
// 11. A legacy-only emergency stop (direct /api/v1/emergency/stops) blocks
//     admission + retry through the existing EmergencyControlService freeze,
//     without being mirrored into the stop-control ledger.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: a legacy-only emergency stop blocks prompt admission + retry while the ledger stays empty; legacy resume restores admission', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 legacy emergency');
    const p1 = (await createPrompt(api, projectId, 'legacy queued one')).body.id;
    const p2 = (await createPrompt(api, projectId, 'legacy queued two')).body.id;
    assert.ok(p1 && p2);

    const legacy = await api.post('/api/v1/emergency/stops', {
      control: 'stop_all_managed_execution', reason: 'independent legacy emergency',
    });
    assert.equal(legacy.status, 201, JSON.stringify(legacy.body));
    const stopId = legacy.body.stopId ?? legacy.body.stop?.id;
    assert.ok(stopId, JSON.stringify(legacy.body));

    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p2).status === 'cancelled', { label: 'legacy p2 cancelled' });
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status, 'cancelled');

    // This legacy stop was NOT mirrored into the stop-control ledger.
    const view = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(view.status, 200, JSON.stringify(view.body));
    assert.deepEqual(view.body.activeBarrierIds, []);
    assert.equal(view.body.stopped, false);
    assert.equal(readState(h.db), null, 'no stop-control ledger row was created for a direct legacy stop');

    // ... yet the existing emergency freeze denies admission and retry.
    const denied = await api.post('/api/v1/prompts', { projectId, promptText: 'blocked by legacy emergency', mode: 'ask' });
    assert.equal(denied.status, 409, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'emergency/dispatch-frozen');
    assert.ok(Array.isArray(denied.body.emergencyBlockers) && denied.body.emergencyBlockers.length > 0);
    const deniedRetry = await api.post(`/api/v1/prompts/${p2}/retry`, { projectId });
    assert.equal(deniedRetry.status, 409, JSON.stringify(deniedRetry.body));
    assert.equal(deniedRetry.body.code, 'emergency/dispatch-frozen');

    // Resuming the legacy stop alone lifts the freeze; no ledger barrier exists.
    const resumed = await api.post(`/api/v1/emergency/stops/${stopId}/resume`, { reason: 'legacy resume' });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    const admitted = await api.post('/api/v1/prompts', { projectId, promptText: 'admitted after legacy resume', mode: 'ask' });
    assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
    const after = await api.get('/api/v1/v7/stop-control/status');
    assert.deepEqual(after.body.activeBarrierIds, []);
    assert.equal(after.body.display, 'active');
  });
});

// ---------------------------------------------------------------------------
// 12. Restart restores the barrier, ledger tasks, acks, effects, the gate
//     projection and the ONE linked legacy stop (no duplicate after restart).
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: restart restores barrier/tasks/acks/effects and the linked emergency stop without duplication; a fresh post-restart resume works', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w356-restart-'));
  const clock = { now: BASE };
  const seeded = {};
  try {
    await withRuntime({ dir, clock, keepDir: true }, async (h) => {
      assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
      const api = apiFor(h.app);
      const projectId = await createProject(api, h, 'W356 restart');
      seeded.projectId = projectId;
      const p1 = (await createPrompt(api, projectId, 'restart active run')).body.id;
      seeded.promptId = p1;
      h.runtime.scheduler.start();
      await waitFor(() => h.gated.pending.has(p1), { label: 'restart p1 claimed' });

      const emergency = await api.post('/api/v1/v7/stop-control/request', {
        kind: 'emergency', reason: 'restart emergency',
      });
      assert.equal(emergency.status, 201, JSON.stringify(emergency.body));
      seeded.barrierId = emergency.body.barrierId;
      seeded.taskId = emergency.body.signals[0].taskId;
      seeded.stopId = emergency.body.legacyEmergency.stopId;
      const effect = await api.post('/api/v1/v7/stop-control/effect', {
        effectId: 'eff-w356-restart', taskId: seeded.taskId,
        classification: 'pending', label: 'remote effect survives restart',
      });
      assert.equal(effect.status, 200, JSON.stringify(effect.body));
      await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled', { label: 'restart p1 cancelled before close' });
      const before = await api.get('/api/v1/v7/stop-control/status');
      assert.equal(before.body.display, 'reconciling');
      assert.equal(before.body.acknowledgments.acknowledged, 1);
      const snap = h.runtime.v7StopControl.snapshot();
      assert.equal(snap.tasks.length, 1);
      assert.equal(snap.tasks[0].status, 'cancelled');
      assert.equal(snap.signals[0].ackState, 'acknowledged');
      assert.equal(snap.effects[0].classification, 'pending');
    });

    await withRuntime({ dir, clock, keepDir: true }, async (h) => {
      assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
      const api = apiFor(h.app);

      // Barrier, tasks, acks and effects are restored from the same row.
      const restored = await api.get('/api/v1/v7/stop-control/status');
      assert.equal(restored.status, 200, JSON.stringify(restored.body));
      assert.equal(restored.body.display, 'reconciling');
      assert.equal(restored.body.stopped, false);
      assert.equal(restored.body.label, 'Reconciling');
      assert.deepEqual(restored.body.activeBarrierIds, [seeded.barrierId]);
      assert.deepEqual(restored.body.barrierKinds, ['emergency']);
      assert.deepEqual(restored.body.unresolvedEffectIds, ['eff-w356-restart']);
      assert.equal(restored.body.tasks.total, 1);
      assert.equal(restored.body.tasks.active, 0);
      assert.equal(restored.body.tasks.cancelled, 1);
      assert.equal(restored.body.acknowledgments.acknowledged, 1);
      const snap = h.runtime.v7StopControl.snapshot();
      assert.equal(snap.tasks.length, 1);
      assert.equal(snap.signals[0].ackState, 'acknowledged');
      assert.equal(snap.tasks[0].taskId, seeded.taskId);

      // Gate rebuilt from the restored active barrier: admission is denied.
      const denied = await api.post('/api/v1/prompts', { projectId: seeded.projectId, promptText: 'still blocked after restart', mode: 'ask' });
      assert.equal(denied.status, 409, JSON.stringify(denied.body));
      assert.equal(denied.body.code, 'stop/claim-revoked');
      assert.equal(denied.body.barrierKind, 'emergency');
      const gateRows = h.db.prepare('SELECT scope_type, scope_id FROM stop_control_gates').all();
      assert.deepEqual(gateRows.map((row) => ({ ...row })), [{ scope_type: 'global', scope_id: '' }]);

      // A repeated emergency after restart returns the same barrier and the
      // same linked legacy stop — no second emergency_stops row.
      const repeat = await api.post('/api/v1/v7/stop-control/request', { kind: 'emergency', reason: 'repeat after restart' });
      assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
      assert.equal(repeat.body.idempotent, true);
      assert.equal(repeat.body.barrierId, seeded.barrierId);
      assert.equal(repeat.body.legacyEmergency.stopId, seeded.stopId);
      assert.equal(repeat.body.legacyEmergency.idempotent, true);
      assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM emergency_stops').get().c, 1);
      assert.equal(h.db.prepare('SELECT idempotency_key FROM emergency_stops WHERE id = ?').get(seeded.stopId).idempotency_key,
        `${V7_STOP_CONTROL_EMERGENCY_IDEMPOTENCY_PREFIX}${seeded.barrierId}`);

      const blockedPreview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
      assert.equal(blockedPreview.body.allowed, false);
      assert.ok(blockedPreview.body.blockers.some((blocker) => blocker.code === 'unresolved_effects'));

      const reconciled = await api.post('/api/v1/v7/stop-control/reconcile', {
        effectId: 'eff-w356-restart', outcome: 'applied',
        evidence: 'synthetic provider audit row confirms the write',
      });
      assert.equal(reconciled.status, 200, JSON.stringify(reconciled.body));
      assert.equal(reconciled.body.view.display, 'stopped');
      assert.equal(reconciled.body.view.stopped, true);

      const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
      assert.equal(preview.status, 200);
      assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
      const resumed = await api.post('/api/v1/v7/stop-control/resume', {
        confirm: true,
        reauthorization: { id: 'reauth-restart-1', grantedAt: clock.now, digest: preview.body.resumeToken },
      });
      assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
      assert.equal(resumed.body.resumed, true);
      assert.equal(resumed.body.view.display, 'active');
      assert.ok(resumed.body.legacyEmergency.resumed.includes(seeded.stopId), JSON.stringify(resumed.body.legacyEmergency));
      assert.equal(h.db.prepare('SELECT status FROM emergency_stops WHERE id = ?').get(seeded.stopId).status, 'resumed');
      assert.equal(h.runtime.emergencyControl.checkDispatch({ projectId: seeded.projectId }).allowed, true);

      const admitted = await api.post('/api/v1/prompts', { projectId: seeded.projectId, promptText: 'admitted after restart resume', mode: 'ask' });
      assert.equal(admitted.status, 201, JSON.stringify(admitted.body));
    });
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 13. Tamper: every stop-control route answers 503, admission answers 503,
//     and once detected the fail-closed gate blocks claims (also after restart).
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: a tampered state answers 503 on all nine routes + admission, installs a fail-closed global claim gate, and stays blocked after restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w356-tamper-'));
  const clock = { now: BASE };
  const seeded = {};
  try {
    await withRuntime({ dir, clock, keepDir: true }, async (h) => {
      const api = apiFor(h.app);
      const projectId = await createProject(api, h, 'W356 tamper');
      seeded.projectId = projectId;
      seeded.p1 = (await createPrompt(api, projectId, 'tamper queued one')).body.id;
      seeded.p2 = (await createPrompt(api, projectId, 'tamper queued two')).body.id;
      const pause = await api.post('/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' } });
      assert.equal(pause.status, 201, JSON.stringify(pause.body));
      assert.equal((await api.get('/api/v1/v7/stop-control/status')).body.display, 'paused');

      // Flip the persisted barrier to released WITHOUT recomputing the SHA-256.
      const doc = readState(h.db);
      doc.state.barriers[0].status = 'released';
      writeState(h.db, doc);
      assert.deepEqual(h.db.prepare('SELECT scope_type FROM stop_control_gates').all().map((row) => row.scope_type), ['global']);

      const routes = [
        ['GET', '/api/v1/v7/stop-control/status', undefined],
        ['POST', '/api/v1/v7/stop-control/request', { kind: 'cancel', scope: { type: 'global' } }],
        ['POST', '/api/v1/v7/stop-control/ack', { taskId: 'prompt:x:1', state: 'acknowledged' }],
        ['POST', '/api/v1/v7/stop-control/outcome', { taskId: 'prompt:x:1', outcome: 'cancelled' }],
        ['POST', '/api/v1/v7/stop-control/effect', { effectId: 'eff-tamper', taskId: 'prompt:x:1', classification: 'pending' }],
        ['POST', '/api/v1/v7/stop-control/reconcile', { effectId: 'eff-tamper', outcome: 'applied', evidence: 'x' }],
        ['POST', '/api/v1/v7/stop-control/sweep', {}],
        ['POST', '/api/v1/v7/stop-control/preview-resume', {}],
        ['POST', '/api/v1/v7/stop-control/resume', { confirm: true }],
      ];
      for (const [method, path, body] of routes) {
        const response = method === 'GET' ? await api.get(path) : await api.post(path, body);
        assert.equal(response.status, 503, `${method} ${path}: ${JSON.stringify(response.body)}`);
        assert.equal(response.body.code, 'stop_control/state_corrupt', `${method} ${path}`);
        assert.equal(response.body.corrupt, true, `${method} ${path}`);
      }

      // Admission fails closed with 503 and creates no row.
      const rowsBefore = h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c;
      const admission = await api.post('/api/v1/prompts', { projectId, promptText: 'must fail closed', mode: 'ask' });
      assert.equal(admission.status, 503, JSON.stringify(admission.body));
      assert.equal(admission.body.code, 'stop_control/state_corrupt');
      assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, rowsBefore);

      // The fail-closed global gate replaced the old projection, so the
      // scheduled claim is blocked at the DB trigger.
      const gates = h.db.prepare('SELECT barrier_id, scope_type, scope_id FROM stop_control_gates').all();
      assert.deepEqual(gates.map((row) => ({ ...row })), [{ barrier_id: '__state_corrupt__', scope_type: 'global', scope_id: '' }]);
      h.runtime.scheduler.start();
      await sleep(150);
      assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.p1).status, 'queued');
      assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.p2).status, 'queued');
      assert.equal(h.gated.calls.length, 0);
      assert.ok(h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'scheduler.tick_failed'").get().c > 0);
    });

    // A restart on the same DB boots into fail-closed: routes stay 503 and the
    // rebuilt gate blocks claims before any route or admission call is made.
    await withRuntime({ dir, clock, keepDir: true }, async (h) => {
      const api = apiFor(h.app);
      const status = await api.get('/api/v1/v7/stop-control/status');
      assert.equal(status.status, 503, JSON.stringify(status.body));
      assert.equal(status.body.code, 'stop_control/state_corrupt');
      const gates = h.db.prepare('SELECT barrier_id, scope_type, scope_id FROM stop_control_gates').all();
      assert.deepEqual(gates.map((row) => ({ ...row })), [{ barrier_id: '__state_corrupt__', scope_type: 'global', scope_id: '' }]);
      h.runtime.scheduler.start();
      await sleep(150);
      assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.p1).status, 'queued');
      assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(seeded.p2).status, 'queued');
      assert.equal(h.gated.calls.length, 0);
    });
  } finally {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 14. Valid task-scope convention (ledger taskId = prompt:<runId>:<attempt>)
//     works and targets only that active task.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation: a task-scoped cancel keyed by the ledger taskId (prompt:<runId>:<attempt>) targets the active task and is acknowledged', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 task scope');
    const p1 = (await createPrompt(api, projectId, 'task scope active')).body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'task scope p1 claimed' });
    const taskId = h.runtime.v7StopControl.taskIdForRun({ id: p1, attempts: 1 });
    assert.equal(taskId, `prompt:${p1}:1`);
      assert.ok(h.runtime.v7StopControl.snapshot().tasks.some((task) => task.taskId === taskId && task.status === 'active'));

    const cancel = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'cancel', scope: { type: 'task', id: taskId }, reason: 'one attempt only',
    });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    assert.equal(cancel.body.signals.length, 1);
    assert.equal(cancel.body.signals[0].taskId, taskId);
    assert.equal(cancel.body.signals[0].ackState, 'acknowledged');
    assert.equal(cancel.body.view.display, 'stopping');
    assert.equal(cancel.body.view.stopped, false);
    assert.ok(cancel.body.view.unresolvedTaskIds.includes(taskId));
    assert.equal(cancel.body.view.acknowledgments.acknowledged, 1);
    assert.equal(h.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(p1).cancel_requested, 1);
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled', { label: 'task scope p1 cancelled' });
    const after = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(after.body.display, 'stopped');
    assert.equal(after.body.stopped, true);
  });
});

// ---------------------------------------------------------------------------
// 15. DEFECT W356-D1 — a SCOPED barrier stalls unrelated projects.
//
// The DB trigger correctly refuses the blocked candidate, but it throws inside
// DurablePromptScheduler.#claimNext. tick() catches and stops the whole claim
// loop, so the next poll selects the same blocked candidate again and an
// out-of-scope queued prompt is never claimed. The specification promises
// "a barrier applies to a claim when the claim's scope carries that id".
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation DEFECT W356-D1: a project-scoped barrier must not stall an unrelated project queued prompt (RED)', async () => {
  await withRuntime({ appOptions: { scheduler: { concurrency: 2 } } }, async (h) => {
    const api = apiFor(h.app);
    const projectA = await createProject(api, h, 'W356 scope A');
    const projectB = await createProject(api, h, 'W356 scope B');
    const pA = (await createPrompt(api, projectA, 'project A blocked queued')).body.id;
    const pB = (await createPrompt(api, projectB, 'project B should still claim')).body.id;
    assert.ok(pA && pB);

    const drain = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'drain', scope: { type: 'project', id: projectA }, reason: 'project A only',
    });
    assert.equal(drain.status, 201, JSON.stringify(drain.body));
    assert.deepEqual(drain.body.barrier.scope, { type: 'project', id: projectA });

    // In-scope admission is denied, out-of-scope admission is allowed.
    const deniedA = await api.post('/api/v1/prompts', { projectId: projectA, promptText: 'denied A', mode: 'ask' });
    assert.equal(deniedA.status, 409, JSON.stringify(deniedA.body));
    assert.equal(deniedA.body.code, 'stop/claim-revoked');
    const allowedB = await api.post('/api/v1/prompts', { projectId: projectB, promptText: 'allowed B admission', mode: 'ask' });
    assert.equal(allowedB.status, 201, JSON.stringify(allowedB.body));

    h.runtime.scheduler.start();
    await sleep(400);
    const aBefore = h.db.prepare('SELECT status, error FROM prompt_runs WHERE id = ?').get(pA);
    const bBefore = h.db.prepare('SELECT status, error FROM prompt_runs WHERE id = ?').get(pB);
    const bClaimedBeforeResume = h.gated.pending.has(pB) || h.gated.calls.some((call) => call.id === pB);
    const tickFailures = h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'scheduler.tick_failed'").get().c;
    const callsBefore = h.gated.calls.map((call) => ({ ...call }));

    // Relaxed control: release the barrier; then the same queued prompts can be
    // claimed by the same scheduler (proves this is not broken scheduling).
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-d1', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    await waitFor(() => h.gated.pending.has(pA) && h.gated.pending.has(pB), { label: 'control: both projects claim after release' });

    assert.equal(aBefore.status, 'queued', 'the blocked project must stay queued');
    assert.equal(tickFailures > 0, true, 'the DB trigger abort surfaces as scheduler.tick_failed');
    assert.equal(bClaimedBeforeResume, true,
      `DEFECT W356-D1: project-scoped barrier on A stalled out-of-scope project B; `
      + `before release B status=${bBefore.status}, A status=${aBefore.status}, tick_failed=${tickFailures}, baseCalls=${JSON.stringify(callsBefore)}; `
      + 'the scheduler selected A (blocked by the DB trigger), threw in #claimNext, and never reached B. '
      + 'After releasing A both projects claimed.');
  });
});

// ---------------------------------------------------------------------------
// 16. DEFECT W356-D2 — account-scope gate in a fresh legacy runtime.
//
// request scope {type:'account', id:'acc_<owner>'} is accepted and admission
// is denied via the pure controller (which uses the deterministic acc_ id).
// The DB GATE_MATCH account branch, however, joins shall_account_memberships,
// which do not exist until AccountMigrationService.ensureAccountForUser has
// run. In a fresh default legacy runtime the queued->running claim therefore
// passes the trigger; wrapPromptWorker denies + returns cancelled and the
// queued prompt is lost instead of staying queued for resume.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation DEFECT W356-D2: an account-scoped barrier must block the claim in a fresh legacy runtime, as it does after account normalization (RED)', async () => {
  async function runScenario(normalizeAccount) {
    const dir = mkdtempSync(join(tmpdir(), 'shall-w356-account-'));
    const clock = { now: BASE };
    const gated = createGatedWorker();
    try {
      return await withRuntime({ dir, clock, gated }, async (h) => {
        if (normalizeAccount) new AccountMigrationService(h.db, {}).ensureAccountForUser(h.bootstrap.owner.id);
        const accounts = h.db.prepare('SELECT COUNT(*) AS c FROM shall_accounts').get().c;
        const memberships = h.db.prepare('SELECT COUNT(*) AS c FROM shall_account_memberships').get().c;
        const api = apiFor(h.app);
        const projectId = await createProject(api, h, 'W356 account scope');
        const p1 = (await createPrompt(api, projectId, 'account-scope queued')).body.id;
        const accountId = ownerAccountIdOf(h);
        const barrier = await api.post('/api/v1/v7/stop-control/request', {
          kind: 'pause', scope: { type: 'account', id: accountId }, reason: 'account pause',
        });
        assert.equal(barrier.status, 201, JSON.stringify(barrier.body));
        assert.deepEqual(barrier.body.barrier.scope, { type: 'account', id: accountId });
        const denied = await api.post('/api/v1/prompts', { projectId, promptText: 'must be denied', mode: 'ask' });
        assert.equal(denied.status, 409, JSON.stringify(denied.body));
        assert.equal(denied.body.code, 'stop/claim-revoked');
        assert.equal(denied.body.barrierKind, 'pause');

        h.runtime.scheduler.start();
        await sleep(250);
        const row = h.db.prepare('SELECT status, error, cancel_requested FROM prompt_runs WHERE id = ?').get(p1);
        const gates = h.db.prepare('SELECT scope_type, scope_id FROM stop_control_gates').all();
        const tickFailed = h.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'scheduler.tick_failed'").get().c;
        const view = await api.get('/api/v1/v7/stop-control/status');
        return {
          accounts, memberships, accountId,
          row: { ...row }, gates: gates.map((g) => ({ ...g })), tickFailed,
          baseCalls: gated.calls.length, display: view.body.display,
        };
      });
    } finally {
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }

  const normalized = await runScenario(true);
  const fresh = await runScenario(false);

  // Control: after the normalized account + membership exist, the DB gate
  // really does block the queued->running claim (prompt stays queued; tick fails).
  assert.equal(normalized.memberships > 0, true, 'control: normalized owner has membership rows');
  assert.equal(normalized.row.status, 'queued', `control: normalized account gate must keep the prompt queued; got ${JSON.stringify(normalized.row)}`);
  assert.ok(normalized.tickFailed > 0, 'control: DB trigger blocks the claim');

  // Defect: the same barrier in a fresh legacy runtime is denied at admission
  // but the DB claim gate does not match, so the scheduler claims and the
  // worker wrapper cancels the queued prompt.
  assert.equal(fresh.accounts, 0, 'fresh legacy runtime has no normalized account row');
  assert.equal(fresh.memberships, 0, 'fresh legacy runtime has no membership row');
  assert.equal(fresh.row.status, 'queued',
    `DEFECT W356-D2: account-scoped barrier id=${fresh.accountId} did NOT block the claim in a fresh legacy runtime; `
    + `prompt status=${fresh.row.status}, error=${JSON.stringify(fresh.row.error)}, cancel_requested=${fresh.row.cancel_requested}, `
    + `baseCalls=${fresh.baseCalls}, tick_failed=${fresh.tickFailed}, gate=${JSON.stringify(fresh.gates)}. `
    + 'Admission was denied (409 stop/claim-revoked) but the DB GATE_MATCH account branch found no shall_account_memberships row, '
    + 'so DurablePromptScheduler claimed it and wrapPromptWorker returned cancelled (queued work lost, not left queued). '
    + `After ensureAccountForUser the control stayed queued (tick_failed=${normalized.tickFailed}).`);
});

// ---------------------------------------------------------------------------
// 17. DEFECT W356-D3 — task scope keyed by prompt-run id falsely reports Stopped.
//
// The runtime DB GATE_MATCH explicitly treats a `task` scope id as a prompt id
// (NEW.id / NEW.work_item_id), and requestStop accepts any id. The pure core
// only matches task.scope against task.taskId (prompt:<runId>:<attempt>).
// A task-scoped cancel keyed by the prompt id is accepted, blocks the DB gate,
// but is NOT modelled as affecting the active task: view says Stopped and
// preview/resume is allowed while the prompt row is still running.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation DEFECT W356-D3: a task scope keyed by the prompt-run id must not report Stopped/resumable while the task is still active (RED)', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 task id mismatch');
    const p1 = (await createPrompt(api, projectId, 'task id mismatch active')).body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'task-id p1 claimed' });
    const taskId = h.runtime.v7StopControl.taskIdForRun({ id: p1, attempts: 1 });
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status, 'running');

    // A caller uses the prompt run id (the identifier the DB task gate matches).
    const cancel = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'cancel', scope: { type: 'task', id: p1 }, reason: 'scope by prompt run id',
    });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    assert.equal(cancel.body.signals.length, 0, 'no signal: the ledger does not match prompt id to the task');
    const view = (await api.get('/api/v1/v7/stop-control/status')).body;
    const snap = h.runtime.v7StopControl.snapshot();
    const activeTask = snap.tasks.find((task) => task.taskId === taskId);
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-d3', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    const rowAfterResume = h.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(p1);

    assert.equal(rowAfterResume.status, 'running', 'the worker is still active after the false resume');
    assert.equal(activeTask.status, 'active', 'ledger task is still active');
    assert.equal(view.stopped, false,
      `DEFECT W356-D3: task scope id=${p1} (prompt run id) was accepted but not matched by the ledger `
      + `(ledger taskId=${taskId}, status=${activeTask.status}); view display=${view.display}, `
      + `label=${view.label}, stopped=${view.stopped}, affectedTasks=${view.tasks.total}, totals.activeTasks=${view.totals.activeTasks}, `
      + `resumeBlockers=${JSON.stringify(view.resumeBlockers)}, preview.allowed=${preview.body.allowed}, `
      + `resume.status=${resumed.status}, prompt row status=${rowAfterResume.status}. `
      + 'The DB gate wrote scope_type=task,scope_id=' + p1 + ' (the prompt id) while the pure core only matches taskId. '
      + 'A task scope validated by the prompt id therefore falsely reports Stopped and permits resume while work is active.');
  });
});

// ---------------------------------------------------------------------------
// 18. DEFECT W356-D4 — tamper detection is lazy; the first post-tamper claim
//     is claimed and then cancelled instead of being blocked at the DB gate.
//
// After a resume the gate table is empty (no active barrier) and tamper
// detection only runs on a stop-control route, admission or the worker
// wrapper. Starting the scheduler first lets #claimNext succeed; the wrapper
// then detects corruption, installs the fail-closed gate, and returns
// cancelled. The queued prompt is then cancelled rather than staying queued.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation DEFECT W356-D4: a tampered ledger must be fail-closed at claim time (the first post-tamper queued prompt must not be cancelled) (RED)', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 lazy tamper');
    const p1 = (await createPrompt(api, projectId, 'tamper first queued')).body.id;
    const p2 = (await createPrompt(api, projectId, 'tamper second queued')).body.id;
    const pause = await api.post('/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' } });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
    const resumed = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-before-tamper', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM stop_control_gates').get().c, 0, 'no active barrier after resume');

    // Healthy durable state exists (revision > 0); change state.revision
    // WITHOUT recomputing the integrity hash.
    const doc = readState(h.db);
    assert.ok(doc && doc.state.revision > 0);
    doc.state.revision += 1;
    writeState(h.db, doc);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM stop_control_gates').get().c, 0);

    // No stop-control route/admission has been called yet: start the scheduler.
    h.runtime.scheduler.start();
    await sleep(300);
    const row1 = { ...h.db.prepare('SELECT status, error, cancel_requested FROM prompt_runs WHERE id = ?').get(p1) };
    const row2 = { ...h.db.prepare('SELECT status, error FROM prompt_runs WHERE id = ?').get(p2) };
    const baseCalls = h.gated.calls.length;
    const gatesAfterFirstTick = h.db.prepare('SELECT barrier_id, scope_type FROM stop_control_gates').all().map((g) => ({ ...g }));
    const statusAfter = await api.get('/api/v1/v7/stop-control/status');

    // After the wrapper detected corruption on the first claim, the
    // fail-closed gate is installed and the second prompt stays queued; the
    // route now answers 503. That part is honest — the defect is the first
    // queued prompt being claimed + cancelled despite the tampered ledger.
    assert.equal(statusAfter.status, 503, JSON.stringify(statusAfter.body));
    assert.equal(gatesAfterFirstTick.some((g) => g.barrier_id === '__state_corrupt__'), true);
    assert.equal(row2.status, 'queued', 'after detection the fail-closed gate blocks the next prompt');
    assert.equal(baseCalls, 0, 'the worker wrapper prevented real execution (base worker never called)');
    assert.equal(row1.status, 'queued',
      `DEFECT W356-D4: first post-tamper scheduler tick claimed and cancelled the queued prompt instead of blocking the claim; `
      + `prompt status=${row1.status}, error=${JSON.stringify(row1.error)}, cancel_requested=${row1.cancel_requested}; `
      + `second prompt status=${row2.status}; gates=${JSON.stringify(gatesAfterFirstTick)}; baseCalls=${baseCalls}; `
      + `status route after detection=${statusAfter.status}. `
      + 'Detection is lazy: the failClosedGate is installed only inside expectHealthy() (rewritten after the first claim), '
      + 'so the DB gate projection was empty at claim time and DurablePromptScheduler claimed row1 before the wrapper revoked it.');
  });
});

// ---------------------------------------------------------------------------
// 19. OBSERVATION W356-O1 — idempotent create replay is denied 409 while a
//     barrier covers the project even though it would create no new row.
//     Not counted as a failed core criterion; recorded for triage.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 independent validation OBSERVATION W356-O1: replaying an idempotent prompt create is 200 before a barrier but 409 while the pause is active', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'W356 idempotent replay');
    const body = { projectId, promptText: 'idempotent create', mode: 'ask', commandId: 'w356-idem-1' };
    const first = await api.post('/api/v1/prompts', body);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const replayBefore = await api.post('/api/v1/prompts', body);
    assert.equal(replayBefore.status, 200, JSON.stringify(replayBefore.body));
    assert.equal(replayBefore.body.idempotent, true);
    assert.equal(replayBefore.body.id, first.body.id);

    const pause = await api.post('/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' } });
    assert.equal(pause.status, 201);
    const replayDuring = await api.post('/api/v1/prompts', body);
    assert.equal(replayDuring.status, 409, JSON.stringify(replayDuring.body));
    assert.equal(replayDuring.body.code, 'stop/claim-revoked');
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c, 1, 'no new row was created by the replay');
  });
});

// ---------------------------------------------------------------------------
// 20. Owner auth on all nine routes via the gated loopback IdP: signed-out
//     401, signed-in non-owner 403, owner succeeds; actor is server-derived.
// ---------------------------------------------------------------------------
const CLIENT_ID = '1234567890-w356test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w356-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-w356-owner', email: 'w356-owner@example.invalid', email_verified: true,
  name: 'W356 Owner', picture: 'https://example.invalid/w356-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-w356-second', email: 'w356-second@example.invalid', email_verified: true,
  name: 'W356 Second', picture: 'https://example.invalid/w356-second.png',
});
const AUTH_ENV_RESET = Object.freeze({
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined, SHALL_GOOGLE_REDIRECT_URI: undefined,
  SHALL_AUTH_TEST_IDP: undefined, SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  NODE_ENV: undefined, SHALL_RELEASE: undefined, SHALL_CHANNEL: undefined, SHALL_API_TOKEN: undefined,
  SHALL_TEST_ONLY_IDP: undefined,
});

async function withAuthEnv(overrides, run) {
  const merged = { ...AUTH_ENV_RESET, ...overrides };
  const saved = {};
  for (const key of Object.keys(merged)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(merged)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    return await run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

async function startIdp() {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  try {
    return await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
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

function requestWithCookie(app, method, path, { body, cookie, headers = {} } = {}) {
  const init = { method, headers: { ...headers } };
  if (cookie) init.headers.cookie = cookie;
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  return app.request(`http://localhost${path}`, init);
}

async function signIn(app, { params = {} } = {}) {
  const startRes = await requestWithCookie(app, 'POST', '/api/v1/auth/google/start', { body: { returnTo: '/v3' } });
  assert.equal(startRes.status, 200, `start failed: ${await startRes.clone().text()}`);
  const started = await startRes.json();
  const binding = setCookieInfo(startRes, 'shall_auth_binding');
  assert.ok(binding, 'start must set a binding cookie');
  const url = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));
  const response = await fetch(url, { redirect: 'manual' });
  assert.equal(response.status, 302, `test IdP authorize status ${response.status}`);
  const callbackUrl = new URL(response.headers.get('location'));
  const callbackRes = await app.request(`http://localhost${callbackUrl.pathname}${callbackUrl.search}`, {
    headers: { cookie: `shall_auth_binding=${binding.value}` },
  });
  assert.equal(callbackRes.status, 302, `callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w356-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: `w356-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w356-test-verified-identity' },
  });
}

test('V7.1 P0-09 independent validation: all stop-control routes are owner-only (401 signed-out, 403 signed-in non-owner) and use the server-derived actor', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w356-auth-'));
      const clock = { now: BASE };
      const gated = createGatedWorker();
      const runtime = openRuntime({ dir, clock, gated, authTestIdp: provider });
      try {
        assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);

        const stopRoutes = [
          ['GET', '/api/v1/v7/stop-control/status', undefined],
          ['POST', '/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' } }],
          ['POST', '/api/v1/v7/stop-control/ack', {}],
          ['POST', '/api/v1/v7/stop-control/outcome', {}],
          ['POST', '/api/v1/v7/stop-control/effect', {}],
          ['POST', '/api/v1/v7/stop-control/reconcile', {}],
          ['POST', '/api/v1/v7/stop-control/sweep', {}],
          ['POST', '/api/v1/v7/stop-control/preview-resume', {}],
          ['POST', '/api/v1/v7/stop-control/resume', { confirm: true }],
        ];

        // Signed-out: central auth gate answers 401 on every route.
        for (const [method, path, body] of stopRoutes) {
          const res = await requestWithCookie(runtime.app, method, path, { body });
          assert.equal(res.status, 401, `signed-out ${method} ${path}`);
        }

        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const owner = await signIn(runtime.app);
        const ownerApi = apiFor(runtime.app, owner.cookie);
        const ownerStatus = await ownerApi.get('/api/v1/v7/stop-control/status');
        assert.equal(ownerStatus.status, 200, JSON.stringify(ownerStatus.body));
        assert.equal(ownerStatus.body.display, 'active');

        // A second signed-in account is a non-owner: 403 on read AND write.
        const ownerRow = runtime.db.prepare('SELECT tenant_id FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
        runtime.db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o_w356_second', ?, 'W356 Second Org')").run(ownerRow.tenant_id);
        runtime.db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES ('u_w356_second', ?, 'w356-second@example.invalid', 'W356 Second', 'org_owner', 'active')").run(ownerRow.tenant_id);
        runtime.db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o_w356_second', 'u_w356_second', 'org_owner')").run();
        runtime.db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w_w356_second', 'o_w356_second', 'W356 Second Workspace')").run();
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: 'u_w356_second' });
        const second = await signIn(runtime.app, { params: { test_user: '1' } });
        const secondApi = apiFor(runtime.app, second.cookie);
        for (const [method, path, body] of stopRoutes) {
          const res = await secondApi.get('/api/v1/v7/stop-control/status');
          if (method === 'GET' && path === '/api/v1/v7/stop-control/status') {
            assert.equal(res.status, 403, JSON.stringify(res.body));
            assert.equal(res.body.code, 'authz/route-not-wired');
            continue;
          }
          const denied = method === 'GET' ? await secondApi.get(path) : await secondApi.post(path, body);
          assert.equal(denied.status, 403, `non-owner ${method} ${path}: ${JSON.stringify(denied.body)}`);
          assert.equal(denied.body.code, 'authz/route-not-wired', `non-owner ${method} ${path}`);
        }
        const unchanged = await ownerApi.get('/api/v1/v7/stop-control/status');
        assert.equal(unchanged.body.display, 'active', 'denied non-owner calls changed nothing');
        assert.deepEqual(unchanged.body.activeBarrierIds, []);

        // Owner succeeds; a spoofed body actor is overwritten by the session.
        const pause = await ownerApi.post('/api/v1/v7/stop-control/request', {
          kind: 'pause', scope: { type: 'global' }, actor: 'spoofed-actor',
        });
        assert.equal(pause.status, 201, JSON.stringify(pause.body));
        assert.equal(pause.body.barrier.actor, runtime.bootstrap.owner.id);
        assert.equal((await ownerApi.get('/api/v1/v7/stop-control/status')).body.display, 'paused');

        const preview = await ownerApi.post('/api/v1/v7/stop-control/preview-resume', {});
        assert.equal(preview.status, 200, JSON.stringify(preview.body));
        const deniedResume = await secondApi.post('/api/v1/v7/stop-control/resume', {
          confirm: true,
          reauthorization: { id: 'reauth-nonowner', grantedAt: clock.now, digest: preview.body.resumeToken },
        });
        assert.equal(deniedResume.status, 403, JSON.stringify(deniedResume.body));
        assert.equal((await ownerApi.get('/api/v1/v7/stop-control/status')).body.display, 'paused', 'non-owner resume changed nothing');

        const resumed = await ownerApi.post('/api/v1/v7/stop-control/resume', {
          confirm: true,
          reauthorization: {
            id: 'reauth-owner', actor: 'spoofed-actor',
            grantedAt: clock.now, digest: preview.body.resumeToken,
          },
        });
        assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
        assert.equal(resumed.body.reauthorization.actor, runtime.bootstrap.owner.id);
        assert.equal(resumed.body.view.display, 'active');
      } finally {
        await closeRuntime(runtime);
        try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
      }
    });
  } finally {
    await provider.close();
  }
});

// V7.1 P0-09 stop-control defect fixes (SW-363 / P0-09) — regression tests for
// the four defects exposed by the independent W356 validation:
//   W356-D1 scoped barrier head-of-line starvation of out-of-scope claims
//   W356-D2 account-scoped barrier in a fresh legacy runtime (no accounts yet)
//   W356-D3 task scope keyed by prompt-run id never a false Stopped/resume
//   W356-D4 tamper fails closed at claim time without any route call
//
// Black-box: real createApp, temp SQLite through all 70 migrations, real
// DurablePromptScheduler and the real stop-control routes. The worker is the
// same deterministic abort-signal-following worker style as W356; no model,
// provider, network, pid or OS kill exists here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_STOP_CONTROL_STATE_KEY } from '../src/stopControlRuntime.js';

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
  return { worker, calls, pending };
}

function openRuntime({ dir, clock, gated, appOptions = {} }) {
  return createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dir, 'stop-fixes.db'),
    dataDir: dir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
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

async function withRuntime(options, run) {
  const dir = options.dir ?? mkdtempSync(join(tmpdir(), 'shall-ind-stop-fixes-'));
  const clock = options.clock ?? { now: BASE };
  const gated = options.gated ?? createGatedWorker();
  const runtime = openRuntime({ dir, clock, gated, appOptions: options.appOptions ?? {} });
  const h = {
    runtime, app: runtime.app, db: runtime.db,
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

function apiFor(app) {
  const call = async (method, path, body) => {
    const headers = {};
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

async function createProject(api, h, name) {
  const res = await api.post('/api/v1/projects', { name, workspaceId: h.bootstrap.workspaceId });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

async function createPrompt(api, projectId, promptText, extra = {}) {
  return api.post('/api/v1/prompts', { projectId, promptText, mode: 'ask', ...extra });
}

function readState(db) {
  const row = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_STOP_CONTROL_STATE_KEY);
  return row ? JSON.parse(row.value_json) : null;
}

function writeState(db, doc) {
  db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
    .run(JSON.stringify(doc), V7_STOP_CONTROL_STATE_KEY);
}

const tickFailures = (db) => db.prepare(
  "SELECT COUNT(*) AS c FROM audit_events WHERE action = 'scheduler.tick_failed'",
).get().c;

async function freshResume(api, h, id) {
  const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
  return api.post('/api/v1/v7/stop-control/resume', {
    confirm: true,
    reauthorization: { id, grantedAt: h.clock.now, digest: preview.body.resumeToken },
  });
}

// ---------------------------------------------------------------------------
// W356-D1 — a blocked (even higher-priority) in-scope candidate is skipped;
// an out-of-scope queued prompt is claimed in the same scheduling pass, and
// the tick_failed loop stops once the gate-aware candidate filter is on.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 fix W356-D1: a blocked project candidate is skipped and an unrelated project claims without a tick_failed spin', async () => {
  await withRuntime({ appOptions: { scheduler: { concurrency: 2 } } }, async (h) => {
    const api = apiFor(h.app);
    const projectA = await createProject(api, h, 'fix D1 project A');
    const projectB = await createProject(api, h, 'fix D1 project B');
    const pA = (await createPrompt(api, projectA, 'blocked A queued first')).body.id;
    const pB = (await createPrompt(api, projectB, 'eligible B queued second')).body.id;
    // Ensure the blocked candidate would sort in front in every priority band.
    h.db.prepare("UPDATE prompt_runs SET priority = 'critical' WHERE id = ?").run(pA);

    const drain = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'drain', scope: { type: 'project', id: projectA }, reason: 'project A only',
    });
    assert.equal(drain.status, 201, JSON.stringify(drain.body));

    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(pB), { label: 'out-of-scope project B claimed' });

    const aBefore = h.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(pA);
    assert.equal(aBefore.status, 'queued', 'blocked project A must stay queued');
    assert.equal(h.gated.pending.has(pA), false);
    const failuresAtClaim = tickFailures(h.db);
    assert.ok(failuresAtClaim >= 1, 'the DB trigger abort is still audited as scheduler.tick_failed');

    // The blocked candidate is no longer reselected: the failure count is stable.
    await sleep(120);
    assert.equal(tickFailures(h.db), failuresAtClaim,
      'no tight scheduler.tick_failed loop after the gate-aware candidate filter activates');
    assert.equal(h.gated.pending.has(pB), true);

    // Releasing the barrier makes the previously blocked row claimable again.
    const resumed = await freshResume(api, h, 'reauth-d1-fix');
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    await waitFor(() => h.gated.pending.has(pA), { label: 'blocked project A claimed after release' });
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(pA).status, 'running');
  });
});

// ---------------------------------------------------------------------------
// W356-D2 — a fresh legacy runtime has no shall_accounts / membership rows.
// The account-scoped barrier still blocks the queued -> running claim (the
// deterministic owner account id is matched to the legacy org relation) and
// does not normalize identity tables, cancel work or let the worker run.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 fix W356-D2: account-scoped barrier blocks the fresh legacy claim without normalizing identities; fresh resume re-admits', async () => {
  await withRuntime({}, async (h) => {
    const count = (table) => h.db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get().c;
    assert.equal(count('shall_accounts'), 0, 'fresh legacy runtime starts with no normalized accounts');
    assert.equal(count('shall_account_memberships'), 0, 'fresh legacy runtime starts with no memberships');

    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'fix D2 legacy account');
    const p1 = (await createPrompt(api, projectId, 'account-scope queued work')).body.id;
    const accountId = `acc_${h.bootstrap.owner.id}`;

    const barrier = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'account', id: accountId }, reason: 'account pause',
    });
    assert.equal(barrier.status, 201, JSON.stringify(barrier.body));
    assert.deepEqual(barrier.body.barrier.scope, { type: 'account', id: accountId });

    const denied = await api.post('/api/v1/prompts', { projectId, promptText: 'must be denied', mode: 'ask' });
    assert.equal(denied.status, 409, JSON.stringify(denied.body));
    assert.equal(denied.body.barrierKind, 'pause');

    h.runtime.scheduler.start();
    await waitFor(() => tickFailures(h.db) >= 1, { label: 'legacy account barrier reached the DB claim gate' });
    await sleep(80);

    const row = h.db.prepare('SELECT status, error, cancel_requested FROM prompt_runs WHERE id = ?').get(p1);
    assert.equal(row.status, 'queued', 'the queued prompt must stay queued, not be claimed and cancelled');
    assert.equal(row.error, null);
    assert.equal(Number(row.cancel_requested), 0);
    assert.equal(h.gated.calls.length, 0, 'the base worker must never be called');
    assert.equal(count('shall_accounts'), 0, 'the barrier did not normalize accounts');
    assert.equal(count('shall_account_memberships'), 0, 'the barrier did not create memberships');
    const gates = h.db.prepare("SELECT scope_type, scope_id FROM stop_control_gates WHERE scope_type = 'account'").all();
    assert.deepEqual(gates.map((g) => ({ ...g })), [{ scope_type: 'account', scope_id: accountId }]);

    const resumed = await freshResume(api, h, 'reauth-d2-fix');
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    await waitFor(() => h.gated.pending.has(p1), { label: 'account-scope prompt claimed after release' });
    assert.equal(h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status, 'running');
  });
});

// ---------------------------------------------------------------------------
// W356-D3 — a task scope keyed by the prompt-run id is a conservative
// view/resume hold over every attempt of that prompt. It never emits an
// ambiguous per-attempt cancel signal, yet it must not report Stopped or allow
// resume while the ledger task is active. The exact ledger taskId still
// signals normally.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 fix W356-D3: a prompt-run-id task scope blocks Stopped/resume while active without an ambiguous signal', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'fix D3 task id mismatch');
    const p1 = (await createPrompt(api, projectId, 'task-id alias active')).body.id;
    h.runtime.scheduler.start();
    await waitFor(() => h.gated.pending.has(p1), { label: 'prompt p1 claimed' });
    const taskId = h.runtime.v7StopControl.taskIdForRun({ id: p1, attempts: 1 });
    assert.equal(taskId, `prompt:${p1}:1`);

    const cancel = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'cancel', scope: { type: 'task', id: p1 }, reason: 'scope by prompt run id',
    });
    assert.equal(cancel.status, 201, JSON.stringify(cancel.body));
    assert.equal(cancel.body.signals.length, 0,
      'a prompt-run-id task scope is ambiguous across attempts and must not emit a per-attempt signal');

    const view = (await api.get('/api/v1/v7/stop-control/status')).body;
    assert.equal(view.stopped, false, 'never Stopped while the ledger attempt is active');
    assert.equal(view.display, 'stopping');
    assert.equal(view.tasks.active, 1);
    assert.deepEqual(view.unresolvedTaskIds, [taskId]);
    assert.ok(view.resumeBlockers.some((b) => b.code === 'unresolved_tasks'), JSON.stringify(view.resumeBlockers));

    const preview = await api.post('/api/v1/v7/stop-control/preview-resume', {});
    assert.equal(preview.body.allowed, false, JSON.stringify(preview.body.blockers));
    assert.ok(preview.body.blockingTaskIds.includes(taskId));
    const resume = await api.post('/api/v1/v7/stop-control/resume', {
      confirm: true,
      reauthorization: { id: 'reauth-d3-fix', grantedAt: h.clock.now, digest: preview.body.resumeToken },
    });
    assert.equal(resume.status, 409, JSON.stringify(resume.body));
    assert.equal(resume.body.code, 'stop/resume-blocked');
    assert.equal(h.db.prepare('SELECT status, cancel_requested FROM prompt_runs WHERE id = ?').get(p1).status, 'running');
    assert.equal(h.db.prepare('SELECT cancel_requested FROM prompt_runs WHERE id = ?').get(p1).cancel_requested, 0);
    assert.equal(h.runtime.v7StopControl.snapshot().tasks.find((t) => t.taskId === taskId).status, 'active');

    // The canonical ledger taskId is still the signalled, cooperative cancel.
    const exact = await api.post('/api/v1/v7/stop-control/request', {
      kind: 'cancel', scope: { type: 'task', id: taskId }, reason: 'one exact attempt',
    });
    assert.equal(exact.status, 201, JSON.stringify(exact.body));
    assert.equal(exact.body.signals.length, 1);
    assert.equal(exact.body.signals[0].taskId, taskId);
    await waitFor(() => h.db.prepare('SELECT status FROM prompt_runs WHERE id = ?').get(p1).status === 'cancelled',
      { label: 'exact taskId cancels the attempt cooperatively' });
  });
});

// ---------------------------------------------------------------------------
// W356-D4 — after a tamper with an EMPTY gate table (post-resume) and NO
// stop-control route / admission call, the very first scheduler tick must
// fail closed: the first queued prompt stays queued (not claimed/cancelled)
// and the durable fail-closed global gate is installed.
// ---------------------------------------------------------------------------
test('V7.1 P0-09 fix W356-D4: a tampered ledger installs the fail-closed gate before the first post-tamper claim without a route call', async () => {
  await withRuntime({}, async (h) => {
    const api = apiFor(h.app);
    const projectId = await createProject(api, h, 'fix D4 lazy tamper');
    const p1 = (await createPrompt(api, projectId, 'tamper first queued')).body.id;
    const p2 = (await createPrompt(api, projectId, 'tamper second queued')).body.id;

    const pause = await api.post('/api/v1/v7/stop-control/request', { kind: 'pause', scope: { type: 'global' } });
    assert.equal(pause.status, 201, JSON.stringify(pause.body));
    const resumed = await freshResume(api, h, 'reauth-before-tamper');
    assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM stop_control_gates').get().c, 0,
      'no active barrier after resume => empty gate projection');

    // Tamper the durable state without recomputing the integrity hash.
    const doc = readState(h.db);
    assert.ok(doc && doc.state.revision > 0);
    doc.state.revision += 1;
    writeState(h.db, doc);
    assert.equal(h.db.prepare('SELECT COUNT(*) AS c FROM stop_control_gates').get().c, 0);

    // No route / admission call: start the scheduler directly.
    h.runtime.scheduler.start();
    await sleep(300);

    const beforeRouteGate = h.db.prepare('SELECT barrier_id, scope_type FROM stop_control_gates').all()
      .map((g) => ({ ...g }));
    const row1 = h.db.prepare('SELECT status, error, cancel_requested FROM prompt_runs WHERE id = ?').get(p1);
    const row2 = h.db.prepare('SELECT status, error FROM prompt_runs WHERE id = ?').get(p2);
    assert.equal(row1.status, 'queued',
      `the first post-tamper tick must not claim+cancel the prompt (got ${row1.status}/${JSON.stringify(row1.error)})`);
    assert.equal(row1.error, null);
    assert.equal(Number(row1.cancel_requested), 0);
    assert.equal(row2.status, 'queued');
    assert.equal(h.gated.calls.length, 0, 'no base worker executed');
    assert.ok(beforeRouteGate.some((g) => g.barrier_id === '__state_corrupt__' && g.scope_type === 'global'),
      `claim-time detection persisted the fail-closed gate: ${JSON.stringify(beforeRouteGate)}`);

    const status = await api.get('/api/v1/v7/stop-control/status');
    assert.equal(status.status, 503, JSON.stringify(status.body));
    assert.equal(status.body.code, 'stop_control/state_corrupt');
  });
});

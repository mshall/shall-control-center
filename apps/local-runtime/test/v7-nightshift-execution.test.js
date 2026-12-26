// V7 C1 Night Shift execution — persisted NightShiftController session ->
// real prompt_runs rows claimed by the existing DurablePromptScheduler.
//
// Every runtime below uses a temp SQLite FILE through all 70 migrations, a
// temp dataDir and an injected deterministic prompt worker / fake clock. The
// auth cases use the loopback test IdP. No model, provider, paid API, network
// or external tool call is made; no real prompt worker is invoked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { NIGHT_SHIFT_ACK_KEY, nightShiftCommandId } from '../src/nightShiftExecutor.js';
import { V7_NIGHT_SHIFT_STATE_KEY } from '../src/v7Orchestration.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const T = (value) => Date.parse(value);
const iso = (ms) => new Date(ms).toISOString();
const CLOCK_START = T('2026-12-22T12:00:00.000Z');
const OPEN_WINDOW = Object.freeze({ timezone: 'UTC', startLocal: '00:00', endLocal: '23:59' });
const SESSION_ID = 'w255-night-1';

function makeDeferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function request(app, method, path, body, headers = {}) {
  const init = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { res, status: res.status, body: json };
}

function makeRuntime({
  dir = null, dbPath = null, clock = { now: CLOCK_START }, worker = null,
  autoStartScheduler = false, autoRunNightShift = false, scheduleTickMs = 30_000,
  schedulerOptions = {}, extraOptions = {},
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-w255-nightshift-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'nightshift-exec.db');
  const workerState = { calls: [] };
  const workerFn = async (run, ctx) => {
    let taskId = null;
    try { taskId = JSON.parse(run.metadata_json ?? '{}')?.nightShift?.taskId ?? null; } catch { taskId = null; }
    workerState.calls.push({ id: run.id, taskId, promptText: run.prompt_text, title: run.title, status: run.status });
    if (typeof worker === 'function') return worker(run, ctx, workerState.calls.length - 1);
    return { status: 'completed', costMinor: 0 };
  };
  const runtime = createApp({
    localAIAdmissionMode: 'off', /* W887: this suite injects a deterministic stub prompt worker and makes no local-model call; local-AI admission is out of scope */
    dbPath: effectiveDbPath,
    dataDir: effectiveDir,
    autoStartScheduler,
    autoRunNightShift,
    scheduleTickMs,
    scheduleNow: () => clock.now,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ({}),
    v7NightShiftHostReadiness: () => ({
      checkedAt: iso(clock.now),
      hostId: 'w255-test-host',
      checks: ['awake', 'power', 'disk', 'runtime'].map((name) => ({ name, ok: true })),
    }),
    scheduler: {
      concurrency: 2, perProjectConcurrency: 1, pollMs: 10, leaseMs: 2000,
      heartbeatMs: 100, monitorMs: 20, worker: workerFn, ...schedulerOptions,
    },
    ...extraOptions,
  });
  return { runtime, dir: effectiveDir, dbPath: effectiveDbPath, clock, workerState };
}

async function closeRuntime(ctx, { keepDir = false } = {}) {
  try { if (ctx.runtime?.scheduleTickTimer) clearInterval(ctx.runtime.scheduleTickTimer); } catch { /* ignore */ }
  try { await ctx.runtime?.scheduler?.stop?.({ timeoutMs: 1000 }); } catch { /* ignore */ }
  try { ctx.runtime?.proactiveScheduler?.stop?.(); } catch { /* ignore */ }
  try { ctx.runtime?.db?.close(); } catch { /* already closed */ }
  if (!keepDir) {
    try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function createProject(runtime, name = 'W255 Night Shift project') {
  const res = await request(runtime.app, 'POST', '/api/v1/projects', {
    name, workspaceId: runtime.bootstrap.workspaceId,
  });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

function baseConfig(runtime, projectId, overrides = {}) {
  return {
    ownerId: runtime.bootstrap.owner.id,
    workspaceId: runtime.bootstrap.workspaceId,
    sessionId: SESSION_ID,
    selectedProjects: [projectId],
    allowedTools: ['read_file', 'run_tests'],
    window: OPEN_WINDOW,
    maxSpendMinor: 1000,
    currency: 'USD',
    maxRetries: 0,
    maxParallelism: 1,
    notificationExceptions: [],
    stopRules: { maxTotalFailures: 5 },
    ...overrides,
  };
}

function makeTasks(projectId, tasks = null) {
  return tasks ?? [{
    id: 't1', projectId, title: 'Read-only review', category: 'read_only',
    tools: ['read_file'], estimatedMaxMinor: 50,
  }];
}

async function previewAndStart(runtime, { config, tasks, expectReady = true }) {
  const preview = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/preview', { config, tasks });
  assert.equal(preview.status, 200, `preview failed: ${JSON.stringify(preview.body)}`);
  if (expectReady) assert.equal(preview.body.ready, true, `preview not ready: ${JSON.stringify(preview.body.blockers)}`);
  const started = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/start', {
    config, tasks, previewDigest: preview.body.previewDigest, explicitStart: true,
  });
  assert.equal(started.status, 200, `start failed: ${JSON.stringify(started.body)}`);
  return { preview: preview.body, started: started.body };
}

function execute(runtime, body = {}) {
  return request(runtime.app, 'POST', '/api/v1/v7/night-shift/execute', body);
}

function nightStatus(runtime) {
  return request(runtime.app, 'GET', '/api/v1/v7/night-shift/status');
}

function promptRows(ctx, projectId) {
  return ctx.runtime.db.prepare('SELECT * FROM prompt_runs WHERE project_id = ? ORDER BY rowid ASC').all(projectId);
}

function stateRow(ctx) {
  const row = ctx.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_NIGHT_SHIFT_STATE_KEY);
  return row ? JSON.parse(row.value_json) : null;
}

function ackLedger(ctx) {
  const row = ctx.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(NIGHT_SHIFT_ACK_KEY);
  return row ? JSON.parse(row.value_json) : null;
}

function taskState(controllerView, taskId) {
  return controllerView.tasks.find((task) => task.id === taskId) ?? null;
}

async function waitFor(predicate, label, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function waitForIdle(ctx, timeoutMs = 5000) {
  const idle = await ctx.runtime.scheduler.whenIdle({ timeoutMs });
  assert.equal(idle, true, 'prompt scheduler did not become idle');
}

// ---------------------------------------------------------------------------
// 1. A clean execute creates one real prompt, runs the worker once, and
//    settles the controller through the worker-wrapper reportResult.
// ---------------------------------------------------------------------------

test('V7 night shift execution: execute materializes one real prompt row/run for a safe queued task and settles the controller', async () => {
  const ctx = makeRuntime({ clock: { now: CLOCK_START } });
  const { runtime } = ctx;
  try {
    const { db } = runtime;
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70);
    const projectId = await createProject(runtime);

    // Before any explicit start nothing dispatches and nothing is created.
    let r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.started, false);
    assert.equal(r.body.promptCreated, 0);
    assert.equal(promptRows(ctx, projectId).length, 0);

    await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId),
      tasks: makeTasks(projectId),
    });

    // The pure tick route still never dispatches.
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/tick', {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(promptRows(ctx, projectId).length, 0, 'tick alone must not materialize a prompt');

    runtime.scheduler.start();
    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1, JSON.stringify(r.body));
    assert.equal(r.body.dispatched.length, 1);
    const dispatched = r.body.dispatched[0];
    assert.equal(dispatched.taskId, 't1');
    assert.equal(dispatched.attempt, 1);
    assert.equal(dispatched.commandId, 'ns:w255-night-1:t1:1');
    assert.equal(dispatched.commandId, nightShiftCommandId(SESSION_ID, 't1', 1));

    assert.equal(promptRows(ctx, projectId).length, 1, 'exactly one prompt row is created');
    const prompt = promptRows(ctx, projectId)[0];
    assert.equal(prompt.id, dispatched.promptId);
    assert.equal(prompt.title, 'Read-only review');
    assert.match(prompt.prompt_text, /Night Shift task: Read-only review/);
    assert.match(prompt.prompt_text, /Allowed tools: read_file/);
    assert.equal(prompt.mode, 'ask');
    assert.equal(prompt.permission_mode, 'auto');
    assert.equal(prompt.backlog_id, 'bl_general');
    assert.equal(prompt.priority, 'medium');
    const meta = JSON.parse(prompt.metadata_json);
    assert.equal(meta.commandId, 'ns:w255-night-1:t1:1');
    assert.equal(meta.nightShift.version, 1);
    assert.equal(meta.nightShift.sessionId, SESSION_ID);
    assert.equal(meta.nightShift.taskId, 't1');
    assert.equal(meta.nightShift.attempt, 1);
    assert.equal(meta.nightShift.dispatchId, dispatched.dispatchId);
    assert.deepEqual(meta.nightShift.writeScopes, []);
    assert.equal(meta.nightShift.category, 'read_only');
    const context = JSON.parse(prompt.context_json);
    assert.equal(context.initiatingUserId, runtime.bootstrap.owner.id);
    assert.ok(db.prepare('SELECT * FROM execution_contexts WHERE prompt_run_id = ?').get(prompt.id), 'execution context persisted');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM conversations WHERE project_id = ?').get(projectId).c, 1);
    assert.ok(JSON.parse(prompt.steps_json).some((step) => step.label === 'Night Shift task'));

    await waitForIdle(ctx);
    assert.equal(ctx.workerState.calls.length, 1, 'the real scheduler claims and runs the prompt exactly once');
    assert.equal(ctx.workerState.calls[0].id, prompt.id);
    assert.equal(ctx.workerState.calls[0].promptText, prompt.prompt_text);
    const finalPrompt = db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(prompt.id);
    assert.equal(finalPrompt.status, 'completed');
    const finalMeta = JSON.parse(finalPrompt.metadata_json);
    assert.equal(finalMeta.nightShift.outcome.via, 'worker');
    assert.equal(finalMeta.nightShift.outcome.outcome, 'succeeded');
    assert.equal(finalMeta.nightShift.outcome.taskStatus, 'succeeded');

    let st = await nightStatus(runtime);
    assert.equal(st.status, 200, JSON.stringify(st.body));
    assert.equal(st.body.status, 'completed');
    assert.equal(st.body.counts.succeeded, 1);
    assert.equal(st.body.budget.reservedMinor, 0);
    assert.equal(st.body.budget.spentMinor, 0, 'worker reported actual cost 0');
    assert.equal(st.body.budget.unknownCosts.length, 0);

    // A duplicate tick after completion can never create a second prompt.
    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 1);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. Duplicate / concurrent execute ticks while the first prompt is active.
// ---------------------------------------------------------------------------

test('V7 night shift execution: concurrent and repeated execute ticks create only one prompt and one worker call', async () => {
  const gate = makeDeferred();
  let workerStarts = 0;
  const ctx = makeRuntime({
    clock: { now: CLOCK_START },
    worker: async () => {
      workerStarts += 1;
      await gate.promise;
      return { status: 'completed', costMinor: 0 };
    },
  });
  const { runtime } = ctx;
  try {
    const projectId = await createProject(runtime);
    await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId, { maxParallelism: 2 }),
      tasks: makeTasks(projectId),
    });
    runtime.scheduler.start();

    const [a, b] = await Promise.all([execute(runtime), execute(runtime)]);
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(a.body.promptCreated + b.body.promptCreated, 1, 'only one concurrent tick may create the prompt');
    assert.equal(promptRows(ctx, projectId).length, 1);

    await waitFor(() => workerStarts === 1, 'worker start');
    const c = await execute(runtime);
    assert.equal(c.status, 200, JSON.stringify(c.body));
    assert.equal(c.body.promptCreated, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);

    gate.resolve();
    await waitForIdle(ctx);
    await waitFor(async () => {
      const st = await nightStatus(runtime);
      return st.body.counts.succeeded === 1;
    }, 'controller task succeeded');

    const d = await execute(runtime);
    assert.equal(d.body.promptCreated, 0);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(workerStarts, 1);
  } finally {
    try { gate.resolve(); } catch { /* ignore */ }
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 3. Stop before dispatch cancels the not-yet-started prompt; explicit resume
//    reconciliation lets a new attempt dispatch; expired windows never dispatch.
// ---------------------------------------------------------------------------

test('V7 night shift execution: stopped and expired sessions never dispatch; resume + complete reconciliation allows attempt 2', async () => {
  const ctx = makeRuntime({ clock: { now: CLOCK_START }, worker: async () => ({ status: 'completed', costMinor: 0 }) });
  const { runtime } = ctx;
  try {
    const projectId = await createProject(runtime);
    await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId, { maxRetries: 1 }),
      tasks: makeTasks(projectId),
    });

    // Execute without starting the prompt scheduler: a real prompt is queued.
    let r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    let prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].status, 'queued');

    // Stop: the controller persists the stop flag before signals; the executor
    // acknowledgement cancels the queued (not-yet-started) prompt.
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/stop', { reason: 'owner sleeps' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'stopped');
    assert.equal(r.body.signals.length, 1);
    assert.equal(r.body.signals[0].kind, 'checkpoint_requested');
    assert.equal(r.body.executionAcks.acknowledgedSignals.length, 1);
    assert.equal(r.body.executionAcks.acknowledgedSignals[0].action, 'not_started_cancelled');
    assert.equal(r.body.executionAcks.promptsCancelled, 1);
    prompts = promptRows(ctx, projectId);
    assert.equal(prompts[0].status, 'cancelled');
    assert.equal(Number(prompts[0].cancel_requested), 1);
    const ack = ackLedger(ctx);
    assert.equal(ack.acks['sig-000001'].action, 'not_started_cancelled');

    // Start the scheduler now: the cancelled prompt is never claimed.
    runtime.scheduler.start();
    await waitForIdle(ctx);
    assert.equal(ctx.workerState.calls.length, 0);

    // Still stopped: execute refuses to dispatch.
    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 0);
    assert.equal(r.body.dispatchBlockedReason, 'stopped');
    assert.equal(promptRows(ctx, projectId).length, 1);

    // Resume requires the explicit reauthorization and a complete
    // reconciliation for the still-in_flight task.
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/resume', {
      reconciliation: [{ taskId: 't1', outcome: 'requeue', actualCostMinor: 0 }],
    });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'nightshift/reauthorization-required');
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/resume', {
      explicitReauthorize: true,
      reconciliation: [{ taskId: 't1', outcome: 'requeue', actualCostMinor: 0 }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.resumed, true);
    assert.equal(r.body.status, 'active');

    // The next execute dispatches attempt 2 with a new stable commandId.
    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(r.body.dispatched[0].attempt, 2);
    assert.equal(r.body.dispatched[0].commandId, 'ns:w255-night-1:t1:2');
    prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 2);
    assert.equal(JSON.parse(prompts[1].metadata_json).commandId, 'ns:w255-night-1:t1:2');
    await waitForIdle(ctx);
    await waitFor(async () => (await nightStatus(runtime)).body.counts.succeeded === 1, 'attempt 2 succeeded');
    assert.equal(ctx.workerState.calls.length, 1, 'only the attempt 2 prompt reached the worker');
  } finally {
    await closeRuntime(ctx);
  }

  // Expired window: a prompt materialized before expiry is cancelled (never
  // started) and its not-started attempt is settled; pending work never starts.
  const clock = { now: CLOCK_START };
  const expired = makeRuntime({ clock });
  try {
    const projectId = await createProject(expired.runtime);
    await previewAndStart(expired.runtime, {
      config: baseConfig(expired.runtime, projectId, {
        expiresAt: iso(CLOCK_START + 30 * 60 * 1000), maxParallelism: 1,
      }),
      tasks: makeTasks(projectId, [
        { id: 't1', projectId, title: 'Dispatched before expiry', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 50 },
        { id: 't2', projectId, title: 'Pending at expiry', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 50 },
      ]),
    });
    // Dispatch t1 before expiry; no scheduler yet, so its prompt stays queued.
    let r = await execute(expired.runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(promptRows(expired, projectId).length, 1);
    assert.equal(promptRows(expired, projectId)[0].status, 'queued');

    clock.now = CLOCK_START + 31 * 60 * 1000;
    r = await execute(expired.runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 0, 'expired window never dispatches new work');
    assert.equal(r.body.status, 'expired');
    assert.equal(r.body.expiredSettled, 1, 'the cancelled not-started attempt is settled at expiry');
    let prompts = promptRows(expired, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].status, 'cancelled');
    assert.equal(Number(prompts[0].cancel_requested), 1);
    r = await execute(expired.runtime);
    assert.equal(r.body.promptCreated, 0);
    assert.equal(promptRows(expired, projectId).length, 1);
    expired.runtime.scheduler.start();
    await waitForIdle(expired);
    assert.equal(expired.workerState.calls.length, 0);
    const st = await nightStatus(expired.runtime);
    assert.equal(st.body.status, 'expired');
    assert.equal(st.body.window.phase, 'expired');
    assert.equal(taskState(st.body, 't1').status, 'failed');
    assert.equal(taskState(st.body, 't2').status, 'pending', 'queued work never started after expiry');
    assert.equal(st.body.counts.pending, 1);
    assert.equal(st.body.budget.reservedMinor, 0);
    assert.equal(st.body.budget.spentMinor, 0);
  } finally {
    await closeRuntime(expired);
  }
});

// ---------------------------------------------------------------------------
// 4. Stop while the prompt is ACTIVE: no kill, ack/mark only, safe drain.
// ---------------------------------------------------------------------------

test('V7 night shift execution: stopping an active prompt does not kill it — signals are marked/acked and the real result still settles', async () => {
  const gate = makeDeferred();
  let workerStarts = 0;
  const ctx = makeRuntime({
    clock: { now: CLOCK_START },
    worker: async () => {
      workerStarts += 1;
      await gate.promise;
      return { status: 'completed', costMinor: 12 };
    },
  });
  const { runtime } = ctx;
  try {
    const projectId = await createProject(runtime);
    await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId, { maxParallelism: 1 }),
      tasks: makeTasks(projectId, [{
        id: 't1', projectId, title: 'Active local analysis', category: 'local_analysis',
        tools: ['read_file'], estimatedMaxMinor: 50,
      }]),
    });
    runtime.scheduler.start();
    let r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await waitFor(() => workerStarts === 1, 'worker start');
    const promptId = promptRows(ctx, projectId)[0].id;
    assert.equal(runtime.scheduler.active.has(promptId), true, 'the real scheduler has the prompt in flight');

    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/stop', { reason: 'owner stop with active prompt' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, 'stopped');
    assert.equal(r.body.signals.length, 1);
    const ackView = r.body.executionAcks;
    assert.equal(ackView.signalsAcknowledged, 1);
    assert.equal(ackView.acknowledgedSignals[0].action, 'active_no_kill');
    assert.equal(ackView.activePromptsSignaled, 1);
    assert.equal(ackView.promptsCancelled, 0);

    // The active prompt was NOT cancelled/aborted and is still the scheduler's.
    let prompt = ctx.runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
    assert.equal(prompt.status, 'running');
    assert.equal(Number(prompt.cancel_requested ?? 0), 0);
    assert.equal(runtime.scheduler.active.has(promptId), true, 'no kill/abort of an active prompt');
    const marked = JSON.parse(prompt.metadata_json).nightShift.checkpoint;
    assert.equal(marked.action, 'active_no_kill');
    assert.equal(marked.signalId, 'sig-000001');
    assert.equal(marked.reason, 'stop');
    assert.equal(ackLedger(ctx).acks['sig-000001'].action, 'active_no_kill');

    // While stopped no new dispatch happens (the task is already in flight).
    r = await execute(runtime);
    assert.equal(r.body.promptCreated, 0);
    assert.equal(r.body.dispatchBlockedReason, 'stopped');

    gate.resolve();
    await waitForIdle(ctx);
    await waitFor(async () => (await nightStatus(runtime)).body.counts.succeeded === 1, 'safe-drain result reported');
    prompt = ctx.runtime.db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(promptId);
    assert.equal(prompt.status, 'completed');
    const st = await nightStatus(runtime);
    assert.equal(st.body.status, 'stopped');
    assert.equal(st.body.counts.succeeded, 1);
    assert.equal(st.body.budget.reservedMinor, 0);
    assert.equal(st.body.budget.spentMinor, 12, 'real reported cost reconciled after the stop');
    assert.equal(st.body.stop.active, true);
  } finally {
    try { gate.resolve(); } catch { /* ignore */ }
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 5. Forbidden categories are never materialized; an approval task waits for
//    an explicit digest-bound owner decision and is not auto-approved.
// ---------------------------------------------------------------------------

test('V7 night shift execution: purchase/production tasks stay blocked, requiresApproval waits for an explicit decision (never auto-approved)', async () => {
  const ctx = makeRuntime({ clock: { now: CLOCK_START } });
  const { runtime } = ctx;
  try {
    const projectId = await createProject(runtime);
    const tasks = [
      {
        id: 't1', projectId, title: 'Safe read', category: 'read_only',
        tools: ['read_file'], estimatedMaxMinor: 10,
      },
      {
        id: 't2', projectId, title: 'Buy something', category: 'purchase',
        tools: ['read_file'], estimatedMaxMinor: 0, requiresApproval: true, priority: 1,
      },
      {
        id: 't3', projectId, title: 'Draft documentation', category: 'documentation',
        tools: ['run_tests'], estimatedMaxMinor: 10, requiresApproval: true, priority: 2,
      },
      {
        id: 't4', projectId, title: 'Production mutation', category: 'production_mutation',
        tools: ['read_file'], estimatedMaxMinor: 0, priority: 3,
      },
    ];
    const { preview } = await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId, { maxParallelism: 2 }),
      tasks,
    });
    assert.ok(preview.blockers === undefined || Array.isArray(preview.blockers));
    assert.equal(preview.plan.tasks.find((task) => task.id === 't2').status, 'blocked');
    assert.equal(preview.plan.tasks.find((task) => task.id === 't4').status, 'blocked');
    assert.equal(preview.plan.tasks.find((task) => task.id === 't3').status, 'waiting_approval');
    assert.ok(preview.plan.tasks.find((task) => task.id === 't2').blockedReasons.includes('forbidden_category:purchase'));
    assert.ok(preview.plan.tasks.find((task) => task.id === 't4').blockedReasons.includes('forbidden_category:production_mutation'));

    runtime.scheduler.start();
    let r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.deepEqual(r.body.dispatched.map((entry) => entry.taskId), ['t1']);
    await waitForIdle(ctx);

    // Repeated ticks never create prompts for the blocked or the unapproved task.
    r = await execute(runtime);
    assert.equal(r.body.promptCreated, 0);
    let prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);
    assert.ok(!prompts.some((prompt) => JSON.parse(prompt.metadata_json).nightShift.taskId !== 't1'));
    let st = await nightStatus(runtime);
    assert.equal(taskState(st.body, 't2').status, 'blocked');
    assert.equal(taskState(st.body, 't4').status, 'blocked');
    assert.equal(taskState(st.body, 't3').status, 'waiting_approval');
    assert.equal(st.body.pendingApprovals.length, 1);
    assert.equal(st.body.pendingApprovals[0].taskId, 't3');

    // A forbidden task cannot be approved into running.
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/decide', {
      taskId: 't2', decision: 'approved', digest: 'whatever',
    });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, 'nightshift/invalid-task-state');

    // Wrong digest for t3 is refused; the exact pending digest is required.
    const digest = st.body.pendingApprovals[0].digest;
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/decide', {
      taskId: 't3', decision: 'approved', digest: 'not-the-digest',
    });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.equal(r.body.code, 'nightshift/approval-digest-mismatch');
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/decide', {
      taskId: 't3', decision: 'approved', digest, reason: 'owner reviewed the documentation task',
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.task.status, 'pending');

    // Only now does the approved safe task materialize; attempts=1, commandId stable.
    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(r.body.dispatched[0].taskId, 't3');
    assert.equal(r.body.dispatched[0].commandId, 'ns:w255-night-1:t3:1');
    await waitForIdle(ctx);
    prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 2);
    assert.deepEqual(prompts.map((prompt) => JSON.parse(prompt.metadata_json).nightShift.taskId).sort(), ['t1', 't3']);
    assert.equal(prompts.some((prompt) => JSON.parse(prompt.metadata_json).nightShift.taskId === 't2'), false);
    assert.equal(prompts.some((prompt) => JSON.parse(prompt.metadata_json).nightShift.taskId === 't4'), false);
    st = await nightStatus(runtime);
    assert.equal(taskState(st.body, 't3').approval.status, 'consumed');
    assert.equal(taskState(st.body, 't2').status, 'blocked');
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 6. Failure policy: failed attempt -> bounded retry -> final failure ->
//    stop rule; actual costs accumulate and no third attempt is dispatched.
// ---------------------------------------------------------------------------

test('V7 night shift execution: failed prompts report through reportResult, retry by maxRetries, and the stop rule halts further dispatch', async () => {
  let attemptCounter = 0;
  const ctx = makeRuntime({
    clock: { now: CLOCK_START },
    worker: async () => {
      attemptCounter += 1;
      const cost = attemptCounter === 1 ? 7 : 3;
      return { status: 'failed', error: `fixture failure ${attemptCounter}`, costMinor: cost };
    },
  });
  const { runtime } = ctx;
  try {
    const projectId = await createProject(runtime);
    await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId, {
        maxRetries: 1, stopRules: { maxTotalFailures: 2 }, maxParallelism: 1,
      }),
      tasks: makeTasks(projectId, [
        { id: 't1', projectId, title: 'Failing local task', category: 'local_analysis', tools: ['read_file'], estimatedMaxMinor: 50 },
        { id: 't2', projectId, title: 'Never dispatched after stop', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 50 },
      ]),
    });
    runtime.scheduler.start();

    let r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(r.body.dispatched[0].attempt, 1);
    await waitForIdle(ctx);
    await waitFor(async () => (await nightStatus(runtime)).body.counts.pending === 2, 'attempt 1 failure recorded (retry pending)');

    let st = await nightStatus(runtime);
    assert.equal(taskState(st.body, 't1').status, 'pending');
    assert.equal(taskState(st.body, 't1').attempts, 1);
    assert.equal(st.body.failureStats.totalFailures, 1);
    assert.equal(st.body.budget.spentMinor, 7, 'failed attempt actual cost is counted');
    assert.equal(st.body.budget.reservedMinor, 0);

    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1, 'the controller retry is materialized as attempt 2');
    assert.equal(r.body.dispatched[0].attempt, 2);
    assert.equal(r.body.dispatched[0].commandId, 'ns:w255-night-1:t1:2');
    await waitForIdle(ctx);
    await waitFor(async () => (await nightStatus(runtime)).body.status === 'stopped', 'stop rule stopped the session');

    st = await nightStatus(runtime);
    assert.equal(st.body.status, 'stopped');
    assert.equal(st.body.stop.source, 'stop_rule');
    assert.equal(st.body.stop.rule, 'max_total_failures');
    assert.equal(st.body.stop.active, true);
    assert.equal(st.body.failureStats.totalFailures, 2);
    assert.equal(taskState(st.body, 't1').status, 'failed');
    assert.equal(taskState(st.body, 't2').status, 'pending');
    assert.equal(st.body.budget.spentMinor, 10);
    assert.equal(st.body.budget.reservedMinor, 0);
    assert.equal(promptRows(ctx, projectId).length, 2);
    assert.equal(ctx.workerState.calls.length, 2);

    // Stop rule behaves like an owner stop: no further dispatch.
    r = await execute(runtime);
    assert.equal(r.body.promptCreated, 0);
    assert.equal(r.body.dispatchBlockedReason, 'stopped');
    assert.equal(promptRows(ctx, projectId).length, 2);
    assert.equal(ctx.workerState.calls.length, 2);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 7. Budget: actual overrun is truthful, budget cap blocks, unknown is never
//    zero, zero-ceiling work may continue, owner resolution unblocks.
// ---------------------------------------------------------------------------

test('V7 night shift execution: actual cost reconciliation, budget cap, unknown-cost quarantine and owner resolution', async () => {
  const outcomes = {
    t1: { status: 'completed', costMinor: 60 },
    t3: { status: 'completed' },            // no cost reported -> UNKNOWN, never zero
    t5: { status: 'completed', costMinor: 0 },
    t4: { status: 'completed', costMinor: 20 },
  };
  const ctx = makeRuntime({
    clock: { now: CLOCK_START },
    worker: async (run) => {
      const taskId = JSON.parse(run.metadata_json).nightShift.taskId;
      return outcomes[taskId];
    },
  });
  const { runtime } = ctx;
  try {
    const projectId = await createProject(runtime);
    const tasks = [
      { id: 't1', projectId, title: 'Costly safe task', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 50 },
      { id: 't2', projectId, title: 'Over the session cap', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 50 },
      { id: 't3', projectId, title: 'Unknown actual cost', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 30 },
      { id: 't4', projectId, title: 'Blocked by unknown cost', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 10 },
      { id: 't5', projectId, title: 'Zero ceiling work', category: 'read_only', tools: ['read_file'], estimatedMaxMinor: 0 },
    ];
    await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId, { maxSpendMinor: 100, maxParallelism: 1 }),
      tasks,
    });
    runtime.scheduler.start();

    // t1 dispatches, actual 60 > reservation 50: spent truthfully 60.
    let r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(r.body.dispatched[0].taskId, 't1');
    await waitForIdle(ctx);
    await waitFor(async () => (await nightStatus(runtime)).body.budget.spentMinor === 60, 't1 actual cost reconciled');
    let st = await nightStatus(runtime);
    assert.equal(st.body.budget.spentMinor, 60);
    assert.equal(st.body.budget.reservedMinor, 0);
    assert.equal(st.body.budget.overBudget, false);
    assert.equal(taskState(st.body, 't1').status, 'succeeded');

    // t2 (60+50 > 100) does not fit; t3 (60+30 <= 100) does and reports no cost.
    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(r.body.dispatched[0].taskId, 't3');
    await waitForIdle(ctx);
    await waitFor(async () => (await nightStatus(runtime)).body.budget.unknownCosts.length === 1, 'unknown cost recorded');
    st = await nightStatus(runtime);
    assert.equal(st.body.budget.spentMinor, 60, 'unknown actual cost is never added as zero');
    assert.equal(st.body.budget.unknownCosts.length, 1);
    assert.equal(st.body.budget.unknownCosts[0].taskId, 't3');
    assert.equal(st.body.budget.unknownCosts[0].amountMinor, null);
    assert.equal(st.body.budget.unknownCosts[0].resolved, false);
    const unknownId = st.body.budget.unknownCosts[0].id;
    assert.equal(taskState(st.body, 't3').status, 'succeeded');

    // With the unknown unresolved: paid t2/t4 stay pending; zero-ceiling t5 runs.
    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(r.body.dispatched[0].taskId, 't5');
    await waitForIdle(ctx);
    st = await nightStatus(runtime);
    assert.equal(st.body.counts.pending, 2, 't2 and t4 remain pending');
    assert.equal(promptRows(ctx, projectId).some((p) => JSON.parse(p.metadata_json).nightShift.taskId === 't4'), false);

    // Validation of the resolution route is the pure controller's own.
    r = await request(runtime.app, 'POST', `/api/v1/v7/night-shift/unknown-costs/${unknownId}/resolve`, { actualCostMinor: -1 });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'nightshift/invalid-argument');
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/unknown-costs/unk-999999/resolve', { actualCostMinor: 1 });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.equal(r.body.code, 'nightshift/unknown-cost-not-found');

    // Owner resolves the unknown with a real actual amount: spent 60 + 5 = 65.
    r = await request(runtime.app, 'POST', `/api/v1/v7/night-shift/unknown-costs/${unknownId}/resolve`, { actualCostMinor: 5 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.amountMinor, 5);
    assert.equal(r.body.budget.spentMinor, 65);
    assert.equal(r.body.budget.unknownCosts[0].resolved, true);

    // Now t4 (10) fits and dispatches; t2 (65+50 > 100) still never dispatches.
    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(r.body.dispatched[0].taskId, 't4');
    await waitForIdle(ctx);
    await waitFor(async () => (await nightStatus(runtime)).body.budget.spentMinor === 85, 't4 actual cost reconciled');
    st = await nightStatus(runtime);
    assert.equal(st.body.budget.spentMinor, 85);
    assert.equal(st.body.budget.reservedMinor, 0);
    assert.equal(st.body.budget.unknownCosts.length, 1);
    assert.equal(st.body.budget.unknownCosts[0].resolved, true);
    assert.equal(st.body.counts.pending, 1);
    assert.equal(taskState(st.body, 't2').status, 'pending');

    r = await execute(runtime);
    assert.equal(r.body.promptCreated, 0);
    assert.equal(r.body.dispatchBlockedReason, 'budget_cap');
    const prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 4);
    assert.deepEqual(
      prompts.map((p) => JSON.parse(p.metadata_json).nightShift.taskId).sort(),
      ['t1', 't3', 't4', 't5'],
      'the over-budget t2 has no prompt row',
    );
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 8. Parallelism + write-scope serialization come from the controller.
// ---------------------------------------------------------------------------

test('V7 night shift execution: maxParallelism and overlapping write scopes bound materialization; releasing the scope lets the next task run', async () => {
  const gate = makeDeferred();
  let workerStarts = 0;
  const ctx = makeRuntime({
    clock: { now: CLOCK_START },
    schedulerOptions: { concurrency: 3, perProjectConcurrency: 3 },
    worker: async () => {
      workerStarts += 1;
      await gate.promise;
      return { status: 'completed', costMinor: 0 };
    },
  });
  const { runtime } = ctx;
  try {
    const projectId = await createProject(runtime);
    const tasks = [
      { id: 't1', projectId, title: 'Edit scope A', category: 'local_edit', tools: ['read_file'], estimatedMaxMinor: 1, writeScopes: ['src/a.js'] },
      { id: 't2', projectId, title: 'Also scope A', category: 'local_edit', tools: ['read_file'], estimatedMaxMinor: 1, writeScopes: ['src/a.js'] },
      { id: 't3', projectId, title: 'Edit scope B', category: 'local_edit', tools: ['read_file'], estimatedMaxMinor: 1, writeScopes: ['src/b.js'] },
    ];
    await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId, { maxParallelism: 3 }),
      tasks,
    });
    runtime.scheduler.start();

    let r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 2, 't1 and t3 run; t2 overlaps t1 write scope');
    assert.deepEqual(r.body.dispatched.map((entry) => entry.taskId), ['t1', 't3']);
    assert.equal(r.body.dispatchBlockedReason, 'write_scope_busy');
    const prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 2);
    assert.equal(prompts.some((p) => JSON.parse(p.metadata_json).nightShift.taskId === 't2'), false);
    const p1 = prompts.find((p) => JSON.parse(p.metadata_json).nightShift.taskId === 't1');
    assert.deepEqual(JSON.parse(p1.metadata_json).nightShift.writeScopes, ['src/a.js']);
    assert.match(p1.prompt_text, /Write scopes: src\/a\.js/);

    await waitFor(() => workerStarts === 2, 'two parallel workers started');
    r = await execute(runtime);
    assert.equal(r.body.promptCreated, 0, 'the blocked tick creates nothing');
    assert.equal(r.body.dispatchBlockedReason, 'reconciliation_required');
    assert.equal(promptRows(ctx, projectId).length, 2);

    gate.resolve();
    await waitForIdle(ctx);
    await waitFor(async () => {
      const st = await nightStatus(runtime);
      return st.body.counts.succeeded === 2;
    }, 'first two tasks succeeded');

    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(r.body.dispatched[0].taskId, 't2');
    assert.equal(r.body.dispatched[0].commandId, 'ns:w255-night-1:t2:1');
    await waitForIdle(ctx);
    await waitFor(async () => (await nightStatus(runtime)).body.counts.succeeded === 3, 't2 succeeded after scope release');
  } finally {
    try { gate.resolve(); } catch { /* ignore */ }
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 9. Restart: persisted session survives close/reopen; pending reconciliation
//    blocks dispatch; explicit reconcile(requeue) -> attempt 2 with a new
//    commandId; the stale attempt-1 prompt is never executed.
// ---------------------------------------------------------------------------

test('V7 night shift execution: restart requires reconciliation; requeue dispatches attempt 2 and the stale attempt-1 prompt is cancelled, not run', async () => {
  const clock = { now: CLOCK_START };
  const first = makeRuntime({ clock });
  let dir = null;
  let dbPath = null;
  let projectId = null;
  try {
    const { runtime } = first;
    dir = first.dir;
    dbPath = first.dbPath;
    projectId = await createProject(runtime);
    await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId, { maxRetries: 1 }),
      tasks: makeTasks(projectId),
    });
    const r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(promptRows(first, projectId)[0].status, 'queued');
    assert.equal(runtime.scheduler.started, false);
    assert.ok(stateRow(first).session.id === SESSION_ID);
  } finally {
    await closeRuntime(first, { keepDir: true });
  }

  const second = makeRuntime({ clock, dir, dbPath });
  try {
    const { runtime } = second;
    let st = await nightStatus(runtime);
    assert.equal(st.status, 200, JSON.stringify(st.body));
    assert.equal(st.body.status, 'active');
    assert.ok(st.body.pendingReconciliation, 'a restored active in-flight session is gated');
    assert.deepEqual(st.body.pendingReconciliation.taskIds, ['t1']);
    assert.equal(st.body.dispatchBlockedReason, 'reconciliation_required');
    assert.equal(promptRows(second, projectId).length, 1, 'restart alone never creates a second prompt');

    let r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 0);
    assert.equal(r.body.dispatchBlockedReason, 'reconciliation_required');
    assert.equal(promptRows(second, projectId).length, 1);

    // Incomplete reconciliation is refused.
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/reconcile', { outcomes: [] });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'nightshift/reconciliation-incomplete');
    // Explicit requeue releases the reservation and returns the task to pending.
    r = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/reconcile', {
      outcomes: [{ taskId: 't1', outcome: 'requeue', actualCostMinor: 0 }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.reconciled, true);
    assert.equal(r.body.counts.pending, 1);
    assert.equal(r.body.budget.reservedMinor, 0);

    // New execute: attempt 2 prompt (new commandId) is materialized.
    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    assert.equal(r.body.dispatched[0].attempt, 2);
    assert.equal(r.body.dispatched[0].commandId, 'ns:w255-night-1:t1:2');
    assert.equal(promptRows(second, projectId).length, 2);

    runtime.scheduler.start();
    await waitForIdle(second);
    await waitFor(async () => (await nightStatus(runtime)).body.counts.succeeded === 1, 'attempt 2 succeeded after restart');
    const prompts = promptRows(second, projectId);
    assert.equal(prompts.length, 2);
    const attempt1 = prompts.find((p) => JSON.parse(p.metadata_json).commandId === 'ns:w255-night-1:t1:1');
    const attempt2 = prompts.find((p) => JSON.parse(p.metadata_json).commandId === 'ns:w255-night-1:t1:2');
    assert.equal(attempt1.status, 'cancelled', 'the stale attempt-1 prompt is never executed');
    assert.equal(attempt2.status, 'completed');
    assert.equal(second.workerState.calls.length, 1);
    assert.equal(second.workerState.calls[0].id, attempt2.id);
    st = await nightStatus(runtime);
    assert.equal(st.body.pendingReconciliation, null);
    assert.equal(st.body.counts.succeeded, 1);
  } finally {
    await closeRuntime(second);
  }
});

// ---------------------------------------------------------------------------
// 10. Completion reconciliation from a terminal prompt row (worker crashed /
//     wrapper never reported) settles the task without re-executing it.
// ---------------------------------------------------------------------------

test('V7 night shift execution: a terminal prompt is reconciled in tick without re-execution; its missing actual cost is recorded as unknown and resolvable', async () => {
  const ctx = makeRuntime({ clock: { now: CLOCK_START } });
  const { runtime } = ctx;
  try {
    const projectId = await createProject(runtime);
    await previewAndStart(runtime, {
      config: baseConfig(runtime, projectId, { maxRetries: 0 }),
      tasks: makeTasks(projectId),
    });
    let r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 1);
    const prompts = promptRows(ctx, projectId);
    assert.equal(prompts.length, 1);

    // Simulate a crash after the real prompt row was finalized as completed
    // but before any worker-wrapper report reached the controller.
    runtime.db.prepare("UPDATE prompt_runs SET status = 'completed', output_text = 'done', completed_at = ?, updated_at = ? WHERE id = ?")
      .run(iso(CLOCK_START), iso(CLOCK_START), prompts[0].id);

    r = await execute(runtime);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.promptCreated, 0, 'a terminal linked prompt is never re-materialized');
    assert.equal(r.body.reconciled, 1);
    assert.equal(promptRows(ctx, projectId).length, 1);
    assert.equal(ctx.workerState.calls.length, 0);
    let st = await nightStatus(runtime);
    assert.equal(st.body.counts.succeeded, 1);
    assert.equal(st.body.budget.spentMinor, 0, 'unknown is never silently zero');
    assert.equal(st.body.budget.unknownCosts.length, 1);
    assert.equal(st.body.budget.unknownCosts[0].amountMinor, null);
    assert.equal(st.body.pendingReconciliation, null);
    const resolved = await request(runtime.app, 'POST',
      `/api/v1/v7/night-shift/unknown-costs/${st.body.budget.unknownCosts[0].id}/resolve`,
      { actualCostMinor: 4 });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    st = await nightStatus(runtime);
    assert.equal(st.body.budget.spentMinor, 4);
  } finally {
    await closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 11. Owner-only auth (loopback IdP) + cross-account isolation.
// ---------------------------------------------------------------------------

function createForeignTenant(runtime) {
  const tenantId = 't_w255_foreign';
  runtime.db.prepare('INSERT INTO tenants (id, slug, name) VALUES (?,?,?)')
    .run(tenantId, 'w255-foreign-tenant', 'W255 Foreign Tenant');
  const orgId = 'o_w255_foreign';
  const userId = 'u_w255_foreign';
  const workspaceId = 'w_w255_foreign';
  const projectId = 'p_w255_foreign';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, tenantId, 'W255 Foreign Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, tenantId, 'w255-foreign@example.invalid', 'W255 Foreign User', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W255 Foreign Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W255 Foreign Project', 'greenfield', 'active');
  return { tenantId, orgId, userId, workspaceId, projectId };
}

async function withAuthEnv(overrides, run) {
  const saved = {};
  for (const key of Object.keys(overrides)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(overrides)) {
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

const CLIENT_ID = '1234567890-w255test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w255-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2551', email: 'w255-owner@example.invalid', email_verified: true,
  name: 'W255 Owner', picture: 'https://example.invalid/w255-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2552', email: 'w255-second@example.invalid', email_verified: true,
  name: 'W255 Second', picture: 'https://example.invalid/w255-second.png',
});

function setCookieInfo(response, name) {
  for (const line of response.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), raw: line };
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
  const authorizeUrl = new URL(started.authorizationUrl);
  for (const [key, value] of Object.entries(params)) authorizeUrl.searchParams.set(key, String(value));
  const response = await fetch(authorizeUrl, { redirect: 'manual' });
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

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w255-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w255-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w255-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w255_second';
  const userId = 'u_w255_second_owner';
  const workspaceId = 'w_w255_second';
  const projectId = 'p_w255_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W255 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w255-second@example.invalid', 'W255 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W255 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W255 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('V7 night shift execution routes: loopback-IdP owner-only auth (401/403/200) and cross-account project/config isolation', async () => {
  const previous = process.env.SHALL_TEST_ONLY_IDP;
  process.env.SHALL_TEST_ONLY_IDP = '1';
  let provider;
  try {
    provider = await startLoopbackTestIdentityProvider({
      clientId: CLIENT_ID, redirectUri: REDIRECT_URI, clientSecret: CLIENT_SECRET,
      users: [OWNER_USER, SECOND_USER], issuer: ISSUER,
    });
  } finally {
    if (previous === undefined) delete process.env.SHALL_TEST_ONLY_IDP;
    else process.env.SHALL_TEST_ONLY_IDP = previous;
  }
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1',
      SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const ctx = makeRuntime({ clock: { now: CLOCK_START }, extraOptions: { authTestIdp: provider } });
      const { runtime } = ctx;
      try {
        const { app, bootstrap } = runtime;
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(app);
        const other = await signIn(app, { params: { test_user: '1' } });

        // Signed out: the new executor + unknown-cost routes are gated (401).
        for (const [path, body] of [
          ['/api/v1/v7/night-shift/execute', {}],
          ['/api/v1/v7/night-shift/unknown-costs/unk-000001/resolve', { actualCostMinor: 1 }],
        ]) {
          const r = await request(app, 'POST', path, body);
          assert.equal(r.status, 401, `signed-out POST ${path}`);
          assert.equal(r.body.code, 'auth/not-signed-in');
        }
        // Non-owner (second account): 403 authz/route-not-wired, even with forged body fields.
        for (const [path, body] of [
          ['/api/v1/v7/night-shift/execute', { actor: 'owner', ownerId: bootstrap.owner.id, projectId: second.projectId, limit: 1 }],
          ['/api/v1/v7/night-shift/unknown-costs/unk-000001/resolve', { actor: 'owner', actualCostMinor: 1 }],
        ]) {
          const r = await requestWithCookie(app, 'POST', path, { cookie: other.cookie, body });
          assert.equal(r.status, 403, `non-owner POST ${path}`);
          assert.equal((await r.json()).code, 'authz/route-not-wired');
        }
        assert.equal(stateRow(ctx), null, 'denied callers never created Night Shift state');

        // Owner admitted: creates project via HTTP with the real owner session.
        let r = await requestWithCookie(app, 'POST', '/api/v1/projects', {
          cookie: owner.cookie, body: { name: 'W255 Auth Project', workspaceId: bootstrap.workspaceId },
        });
        assert.equal(r.status, 201, await r.clone().text());
        const projectId = (await r.json()).project.id;

        // A project outside the confirmed workspace is refused for the owner.
        r = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/preview', {
          cookie: owner.cookie,
          body: { config: baseConfig(runtime, projectId, { selectedProjects: [second.projectId] }),
            tasks: makeTasks(second.projectId) },
        });
        assert.equal(r.status, 403, await r.clone().text());
        assert.equal((await r.json()).code, 'nightshift/project-denied');

        // Cross-account/tenant config: a foreign tenant workspace or project
        // can never be selected into the owner's Night Shift session.
        const foreign = createForeignTenant(runtime);
        r = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/preview', {
          cookie: owner.cookie,
          body: {
            config: baseConfig(runtime, projectId, {
              workspaceId: foreign.workspaceId, selectedProjects: [foreign.projectId],
            }),
            tasks: makeTasks(foreign.projectId),
          },
        });
        assert.equal(r.status, 403, await r.clone().text());
        assert.equal((await r.json()).code, 'nightshift/workspace-denied');
        r = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/preview', {
          cookie: owner.cookie,
          body: { config: baseConfig(runtime, projectId, { selectedProjects: [foreign.projectId] }), tasks: makeTasks(foreign.projectId) },
        });
        assert.equal(r.status, 403, await r.clone().text());
        assert.equal((await r.json()).code, 'nightshift/project-denied');

        // Owner preview + explicit start on the owner's own project.
        const config = baseConfig(runtime, projectId, { maxParallelism: 1 });
        const tasks = makeTasks(projectId);
        r = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/preview', { cookie: owner.cookie, body: { config, tasks } });
        assert.equal(r.status, 200, await r.clone().text());
        const preview = await r.json();
        assert.equal(preview.ready, true, JSON.stringify(preview.blockers));
        r = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/start', {
          cookie: owner.cookie,
          body: { config, tasks, previewDigest: preview.previewDigest, explicitStart: true, actor: 'attacker' },
        });
        assert.equal(r.status, 200, await r.clone().text());

        // Non-owner execute is still 403 and creates no prompt.
        r = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/execute', { cookie: other.cookie, body: {} });
        assert.equal(r.status, 403, await r.clone().text());
        assert.equal(promptRows(ctx, projectId).length, 0);

        // Owner execute is admitted and materializes the prompt for the owner only.
        r = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/execute', {
          cookie: owner.cookie, body: { actor: 'attacker', ownerId: second.userId },
        });
        assert.equal(r.status, 200, await r.clone().text());
        const executed = await r.json();
        assert.equal(executed.promptCreated, 1);
        const prompts = promptRows(ctx, projectId);
        assert.equal(prompts.length, 1);
        assert.equal(JSON.parse(prompts[0].context_json).initiatingUserId, bootstrap.owner.id);
        assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE project_id = ?').get(second.projectId).c, 0);

        // Owner unknown-cost route reaches the controller (not 401/403) even
        // though this id does not exist yet: the controller refuses it 400.
        r = await requestWithCookie(app, 'POST', '/api/v1/v7/night-shift/unknown-costs/unk-000001/resolve', {
          cookie: owner.cookie, body: { actualCostMinor: 3 },
        });
        assert.equal(r.status, 400, await r.clone().text());
        assert.equal((await r.json()).code, 'nightshift/unknown-cost-not-found');

        // Non-owner status remains forbidden: the state is owner-scoped.
        r = await requestWithCookie(app, 'GET', '/api/v1/v7/night-shift/status', { cookie: other.cookie });
        assert.equal(r.status, 403);
      } finally {
        await closeRuntime(ctx);
      }
    });
  } finally {
    await provider?.close?.();
  }
});

// ---------------------------------------------------------------------------
// 12. Default OFF background execution; explicit autoRunNightShift opt-in
//     uses the existing schedule tick timer (no new timer).
// ---------------------------------------------------------------------------

test('V7 night shift execution: background execution is default OFF; autoRunNightShift opt-in runs from the existing schedule tick timer', async () => {
  // Default OFF: the timer exists but never calls the Night Shift executor.
  const clockA = { now: CLOCK_START };
  const off = makeRuntime({ clock: clockA, autoStartScheduler: true, scheduleTickMs: 1000 });
  try {
    const projectId = await createProject(off.runtime);
    await previewAndStart(off.runtime, { config: baseConfig(off.runtime, projectId), tasks: makeTasks(projectId) });
    assert.equal(off.runtime.nightShiftExecutor.started, false, 'the executor has no timer of its own');
    await new Promise((resolve) => setTimeout(resolve, 1150));
    assert.equal(promptRows(off, projectId).length, 0, 'default OFF leaves the started session unexecuted');
    assert.equal(off.workerState.calls.length, 0);
  } finally {
    await closeRuntime(off);
  }

  // Explicit opt-in: the same schedule tick timer drives the executor.
  const clockB = { now: CLOCK_START };
  const on = makeRuntime({ clock: clockB, autoStartScheduler: true, autoRunNightShift: true, scheduleTickMs: 1000 });
  try {
    const projectId = await createProject(on.runtime);
    await previewAndStart(on.runtime, { config: baseConfig(on.runtime, projectId), tasks: makeTasks(projectId) });
    assert.equal(on.runtime.nightShiftExecutor.started, false);
    await waitFor(() => promptRows(on, projectId).length === 1, 'autoRunNightShift timer materialized the prompt', 5000);
    await waitForIdle(on);
    await waitFor(async () => (await nightStatus(on.runtime)).body.counts.succeeded === 1, 'auto-run prompt succeeded');
    assert.equal(on.workerState.calls.length, 1);
    const prompts = promptRows(on, projectId);
    assert.equal(prompts.length, 1);
    assert.equal(JSON.parse(prompts[0].metadata_json).commandId, 'ns:w255-night-1:t1:1');
  } finally {
    await closeRuntime(on);
  }
});

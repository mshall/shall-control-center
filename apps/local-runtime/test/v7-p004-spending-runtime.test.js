// V7.1 P0-04 — unified SpendingAuthority runtime wiring.
//
// Every runtime below uses a temp SQLite FILE through all 70 migrations, a
// temp dataDir, a fake clock, the real DurablePromptScheduler with an injected
// deterministic "local model" worker (never a real provider call) and, for
// the auth test, the loopback test IdP. No network, paid API or real model is
// invoked. The opt-in unified flag is OFF by default; these tests turn it ON
// (except the last, which asserts the default stays unchanged).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import {
  V7_SPENDING_STATE_KEY, V7_SPENDING_STATE_SCHEMA, V7_SPENDING_STATUS_SCHEMA,
  V7_SPENDING_NIGHT_SHIFT, SpendingRuntimeError,
} from '../src/spendingRuntime.js';
import { NIGHT_SHIFT_STATE_KEY } from '../src/nightShiftExecutor.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-12-23T00:00:00Z');
const ONES = Object.freeze({});
const iso = (ms) => new Date(ms).toISOString();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

async function waitFor(check, { timeoutMs = 6000, intervalMs = 12, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await check();
      if (last) return last;
    } catch (error) { last = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label} (last=${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

function newRuntime({
  dir = null, dbPath = null, clock = { now: BASE }, autoStartScheduler = false,
  worker = null, scheduler = {}, extra = {},
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-w272-spending-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'v7-spending.db');
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: effectiveDbPath,
    dataDir: effectiveDir,
    autoStartScheduler,
    v7WatchdogTickMs: 0,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ONES,
    v7UnifiedSpending: true,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 2, pollMs: 10, heartbeatMs: 80, leaseMs: 5000, monitorMs: 20,
      now: () => clock.now,
      ...(worker ? { worker } : {}),
      ...scheduler,
    },
    ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: effectiveDbPath, clock };
}

function closeCtx(ctx) {
  try { ctx?.runtime?.db?.close(); } catch { /* closed */ }
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function createProject(runtime, name = 'W272 Spending Project') {
  const res = await request(runtime.app, 'POST', '/api/v1/projects', { name, workspaceId: runtime.bootstrap.workspaceId });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

async function submitPrompt(runtime, projectId, promptText, extra = {}) {
  const res = await request(runtime.app, 'POST', '/api/v1/prompts', { projectId, promptText, ...extra });
  assert.equal(res.status, 201, `prompt create failed: ${JSON.stringify(res.body)}`);
  return res.body.id ?? res.body.prompt?.id;
}

function promptRow(db, id) {
  return db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
}

function metaOf(row) {
  try { return JSON.parse(row?.metadata_json ?? '{}') ?? {}; } catch { return {}; }
}

async function spendingStatus(runtime) {
  const res = await request(runtime.app, 'GET', '/api/v1/v7/spending/status');
  assert.equal(res.status, 200, `spending status failed: ${JSON.stringify(res.body)}`);
  return res.body.spending;
}

async function setBudget(runtime, body) {
  const res = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', body);
  assert.equal(res.status, 201, `budget set failed: ${JSON.stringify(res.body)}`);
  return res.body.budget;
}

const ACCOUNT_BUDGET = (runtime, extra = {}) => ({
  path: { accountId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId },
  ...extra,
});

function fixedEstimate(estimatedMaxMinor, extra = {}) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'w272-test', ...extra,
  });
}

// ---------------------------------------------------------------------------
// 1. Concurrent final allocation: exactly one atomic reservation + dispatch.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: two concurrently claimed prompts compete for the final allocation — exactly one reserves and dispatches', async () => {
  const clock = { now: BASE };
  let started = 0;
  const ctx = newRuntime({
    clock,
    autoStartScheduler: false,
    worker: async () => { started += 1; await sleep(40); return { status: 'completed' }; },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70,
      'temp SQLite runs all 70 migrations');
    const projectId = await createProject(runtime);
    await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 60, monthlyMinor: 60, label: 'final allocation cap' }));

    // Two requests are queued before the scheduler is started, then claimed in
    // the SAME synchronous tick (concurrency 2). The reserve is synchronous in
    // each worker before its first await, so only one can take the last 60.
    const p1 = await submitPrompt(runtime, projectId, 'allocation one');
    const p2 = await submitPrompt(runtime, projectId, 'allocation two');
    runtime.scheduler.start();

    await waitFor(
      () => runtime.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status IN ('completed','waiting')").get().c >= 2,
      { label: 'both prompts settled into completed/waiting' },
    );
    assert.equal(started, 1, 'only ONE real prompt dispatch may happen for the final allocation');

    const rows = runtime.db.prepare('SELECT * FROM prompt_runs ORDER BY rowid').all();
    const completed = rows.filter((row) => row.status === 'completed');
    const waiting = rows.filter((row) => row.status === 'waiting');
    assert.equal(completed.length, 1, 'exactly one prompt won the allocation');
    assert.equal(waiting.length, 1, 'the loser is held, not dispatched');
    const heldMeta = metaOf(waiting[0]);
    assert.equal(heldMeta.v7SpendingHold.code, 'budget_exceeded');
    assert.equal(waiting[0].attempts, 1, 'the held loser was claimed once and denied once');
    assert.equal(completed[0].attempts, 1);

    const status = await spendingStatus(runtime);
    assert.equal(status.schema, V7_SPENDING_STATUS_SCHEMA);
    assert.equal(status.enabled, true);
    assert.equal(status.flag, 'SHALL_V7_UNIFIED_SPENDING');
    assert.equal(status.promptReservationCount, 1, 'one prompt reservation exists (the denied attempt recorded nothing)');
    assert.equal(status.outstandingPromptReservationCount, 0);
    assert.equal(status.operations.callCount, 1);
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.totals.byLabel.estimated.count, 1);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(status.budgets.length, 1);
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 0, 'the 60 cap is exactly consumed');

    const reservations = await request(runtime.app, 'GET', '/api/v1/v7/spending/reservations');
    assert.equal(reservations.status, 200);
    assert.equal(reservations.body.reservations.length, 1);
    assert.equal(reservations.body.reservations[0].status, 'settled');
    assert.equal(reservations.body.reservations[0].promptRunId, completed[0].id);

    const receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${completed[0].id}`);
    assert.equal(receipts.status, 200);
    assert.equal(receipts.body.receipts.length, 1);
    assert.equal(receipts.body.receipts[0].amountMinor, 60);
    assert.equal(receipts.body.receipts[0].kind, 'estimated');
    assert.equal(receipts.body.receipts[0].settlement, 'reconcile');

    // The denied prompt really had no authority call and no ledger usage.
    const deniedReceipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${waiting[0].id}`);
    assert.equal(deniedReceipts.body.receipts.length, 0);
    const state = JSON.parse(runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY).value_json);
    assert.equal(state.schema, V7_SPENDING_STATE_SCHEMA);
    assert.equal(state.digest.algorithm, 'sha256');
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. Measured actual / unused release / explicit overrun recorded + blocked.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: completion reconciles measured truth, releases unused hold, and records+blocks an overrun', async () => {
  const clock = { now: BASE };
  let actualCalls = 0;
  const ctx = newRuntime({
    clock,
    autoStartScheduler: true,
    worker: async () => ({ status: 'completed' }),
    extra: {
      v7PromptCostEstimator: () => ({
        pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 20, estimatedMaxTimeMs: 300,
        category: 'prompt', source: 'w272-test',
      }),
      v7PromptCostActual: () => {
        actualCalls += 1;
        if (actualCalls === 1) return { kind: 'measured', amountMinor: 45, tokens: 12, timeMs: 100 };
        return { kind: 'measured', amountMinor: 80, tokens: 20, timeMs: 200 };
      },
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 105, monthlyMinor: 105 }));

    const a = await submitPrompt(runtime, projectId, 'measured actual prompt');
    await waitFor(() => promptRow(runtime.db, a).status === 'completed', { label: 'prompt A completed' });
    let status = await spendingStatus(runtime);
    assert.equal(status.totals.byLabel.measured.count, 1);
    assert.equal(status.totals.byLabel.measured.amountMinor, 45, 'settled at the measured actual, not the estimate');
    assert.equal(status.totals.byLabel.estimated.count, 0);
    assert.equal(status.outstanding.amountMinor, 0);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 45);
    let reservations = await request(runtime.app, 'GET', '/api/v1/v7/spending/reservations');
    const aReservation = reservations.body.reservations.find((entry) => entry.promptRunId === a);
    assert.equal(aReservation.reserved.amountMinor, 60, 'the maximum (60) was reserved before dispatch');
    let receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${a}`);
    const aReceipt = receipts.body.receipts[0];
    assert.equal(aReceipt.settlement, 'reconcile');
    assert.equal(aReceipt.kind, 'measured');
    assert.equal(aReceipt.amountMinor, 45);
    assert.equal(aReceipt.released.amountMinor, 15, 'the unused 15 is released back to the cap');
    assert.equal(aReceipt.overrun.amountMinor, 0, 'no amount overrun on the measured actual');
    assert.equal(aReceipt.capBreached, false);

    // 45 used + 60 estimate fits exactly in 105 -> allowed; actual 80 overruns.
    const b = await submitPrompt(runtime, projectId, 'overrun prompt');
    await waitFor(() => promptRow(runtime.db, b).status === 'completed', { label: 'prompt B completed' });
    status = await spendingStatus(runtime);
    assert.equal(status.totals.byLabel.measured.count, 2);
    assert.equal(status.totals.byLabel.measured.amountMinor, 125, 'the full overrun is recorded, never clamped to the estimate');
    receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${b}`);
    const bReceipt = receipts.body.receipts[0];
    assert.equal(bReceipt.amountMinor, 80);
    assert.equal(bReceipt.overrun.amountMinor, 20, 'overrun 80 - 60 is recorded');
    assert.equal(bReceipt.capBreached, true, 'the overrun is flagged against the cap');
    assert.equal(status.budgets[0].windows.daily.amountMinor.overrun, true);
    assert.ok(status.budgets[0].windows.daily.amountMinor.remaining < 0, 'remaining is negative after an acknowledged overrun');

    // After the overrun, further paid allocation is blocked (not silently clamped).
    const c = await submitPrompt(runtime, projectId, 'after overrun');
    await waitFor(() => promptRow(runtime.db, c).status === 'waiting', { label: 'prompt C held' });
    assert.equal(metaOf(promptRow(runtime.db, c)).v7SpendingHold.code, 'budget_exceeded');
    const receiptsC = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${c}`);
    assert.equal(receiptsC.body.receipts.length, 0);
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 3. Retry attempts are captured separately; a failed attempt releases its hold.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: a failed attempt releases its hold and the retry is a separately reserved, separately receipted attempt', async () => {
  const clock = { now: BASE };
  let calls = 0;
  const ctx = newRuntime({
    clock,
    autoStartScheduler: true,
    worker: async () => {
      calls += 1;
      return calls === 1 ? { status: 'failed', error: 'first attempt failed' } : { status: 'completed' };
    },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 200, monthlyMinor: 200 }));

    const promptId = await submitPrompt(runtime, projectId, 'retry is separately counted');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'failed', { label: 'first attempt failed' });

    let status = await spendingStatus(runtime);
    assert.equal(status.totals.entryCount, 0, 'a failed attempt releases its hold and invents no usage');
    assert.equal(status.outstanding.amountMinor, 0);
    assert.equal(status.promptReservationCount, 1);
    assert.equal(status.promptReservations[0].status, 'released');
    assert.equal(promptRow(runtime.db, promptId).attempts, 1);

    const retry = await request(runtime.app, 'POST', `/api/v1/prompts/${promptId}/retry`, { projectId });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'retry completed' });
    assert.equal(promptRow(runtime.db, promptId).attempts, 2, 'the retry is scheduler attempt 2');
    assert.equal(calls, 2);

    status = await spendingStatus(runtime);
    assert.equal(status.promptReservationCount, 2, 'two distinct authority reservations for two attempts');
    assert.deepEqual(
      status.promptReservations.map((entry) => entry.attempt).sort(),
      [1, 2],
      'the retry used a new attempt identity and was reserved separately',
    );
    assert.equal(status.promptReservations[0].reservationId === status.promptReservations[1].reservationId, false);
    assert.equal(status.operations.callCount, 2, 'the authority saw two calls (attempt 1 released, attempt 2 settled)');
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60, 'only the successful retry consumes usage');

    const receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${promptId}`);
    assert.equal(receipts.body.receipts.length, 1);
    assert.equal(receipts.body.receipts[0].attempt, 2, 'the receipt records the retry attempt');
    assert.equal(receipts.body.receipts[0].category, 'retry', 'a scheduler retry is attributed to the retry category');
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 4. Crash restart: the outstanding reservation is reused (no double reserve).
// ---------------------------------------------------------------------------

test('V7.1 unified spending: persisted state reloads on boot and an outstanding reservation is reused across restart (no double reserve)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w272-spend-restart-'));
  const clock = { now: BASE };
  const estimator = fixedEstimate(60);
  let startedA = 0;
  let neverResolve = null;
  const held = new Promise((resolve) => { neverResolve = resolve; });
  let ctxA = null;
  let ctxB = null;
  try {
    ctxA = newRuntime({
      dir, clock, autoStartScheduler: true,
      worker: async () => { startedA += 1; await held; return { status: 'completed' }; },
      scheduler: { leaseMs: 200, heartbeatMs: 40 },
      extra: { v7PromptCostEstimator: estimator },
    });
    const projectId = await createProject(ctxA.runtime);
    await setBudget(ctxA.runtime, ACCOUNT_BUDGET(ctxA.runtime, { dailyMinor: 120, monthlyMinor: 120 }));
    const promptId = await submitPrompt(ctxA.runtime, projectId, 'reservation survives crash');
    await waitFor(() => startedA === 1, { label: 'runtime A claimed the prompt' });
    await waitFor(() => ctxA.runtime.v7Spending.listReservations().reservations.length === 1, { label: 'reservation persisted' });
    const before = ctxA.runtime.v7Spending.status();
    const reservationId = before.promptReservations[0].reservationId;
    assert.equal(before.promptReservations[0].attempt, 1);
    assert.equal(before.outstandingPromptReservationCount, 1);

    // Simulate a process crash: no settle, timers cleared, DB closed.
    const oldScheduler = ctxA.runtime.scheduler;
    oldScheduler.stopping = true; oldScheduler.started = false;
    if (oldScheduler.timer) { clearTimeout(oldScheduler.timer); oldScheduler.timer = null; }
    for (const entry of oldScheduler.active.values()) {
      clearInterval(entry.heartbeatTimer); clearInterval(entry.monitorTimer);
    }
    ctxA.runtime.db.close();
    ctxA.runtime = null;

    clock.now += 1000; // expire the lease (200ms) and recover
    ctxB = newRuntime({
      dir, dbPath: ctxA.dbPath, clock, autoStartScheduler: true,
      worker: async () => ({ status: 'completed' }),
      scheduler: { leaseMs: 200, heartbeatMs: 40 },
      extra: { v7PromptCostEstimator: estimator },
    });
    await waitFor(() => promptRow(ctxB.runtime.db, promptId).status === 'completed', { timeoutMs: 8000, label: 'recovered prompt completed' });

    const statusB = await spendingStatus(ctxB.runtime);
    const records = statusB.promptReservations.filter((entry) => entry.runId === promptId);
    assert.equal(records.length, 1);
    assert.equal(records[0].reservationId, reservationId, 'the restart reused the SAME reservation id');
    assert.equal(records[0].status, 'settled');
    assert.equal(statusB.operations.callCount, 1, 'no second authority call was made on the restart re-claim');
    assert.equal(statusB.operations.receiptCount, 1);
    assert.equal(statusB.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(statusB.outstanding.amountMinor, 0);
    assert.equal(ctxB.runtime.db.prepare('SELECT attempts FROM prompt_runs WHERE id = ?').get(promptId).attempts, 2,
      'lease recovery re-claimed the same prompt run');
    assert.equal(statusB.budgets.length, 1, 'the budget hierarchy was reloaded from the persisted state');
    assert.equal(statusB.budgets[0].requested.dailyMinor, 120);
    assert.equal(neverResolve !== null, true);
  } finally {
    try { if (ctxA?.runtime) await ctxA.runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* closed */ }
    try { if (ctxB?.runtime) await ctxB.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { ctxA?.runtime?.db?.close(); } catch { /* closed */ }
    try { ctxB?.runtime?.db?.close(); } catch { /* best effort */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 5. Night Shift session cap shares + narrows the same authority.
// ---------------------------------------------------------------------------

const OPEN_WINDOW = Object.freeze({ timezone: 'UTC', startLocal: '00:00', endLocal: '23:59' });
const NS_SESSION_ID = 'w272-night-1';

function nsConfig(runtime, projectId, overrides = {}) {
  return {
    ownerId: runtime.bootstrap.owner.id,
    workspaceId: runtime.bootstrap.workspaceId,
    sessionId: NS_SESSION_ID,
    selectedProjects: [projectId],
    allowedTools: ['read_file'],
    window: OPEN_WINDOW,
    maxSpendMinor: 100,
    currency: 'USD',
    maxRetries: 0,
    maxParallelism: 1,
    notificationExceptions: [],
    stopRules: { maxTotalFailures: 5 },
    ...overrides,
  };
}

function nsTasks(projectId) {
  return [{
    id: 't1', projectId, title: 'Night Shift read-only task', category: 'read_only',
    tools: ['read_file'], estimatedMaxMinor: 50,
  }];
}

async function previewAndStartNs(runtime, { config, tasks }) {
  const preview = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/preview', { config, tasks });
  assert.equal(preview.status, 200, `NS preview failed: ${JSON.stringify(preview.body)}`);
  assert.equal(preview.body.ready, true, `NS preview not ready: ${JSON.stringify(preview.body.blockers)}`);
  const started = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/start', {
    config, tasks, previewDigest: preview.body.previewDigest, explicitStart: true,
  });
  assert.equal(started.status, 200, `NS start failed: ${JSON.stringify(started.body)}`);
  return { preview: preview.body, started: started.body };
}

test('V7.1 unified spending: the Night Shift session limit narrows the shared parent and shares its cap with a normal prompt (one hold per attempt)', async () => {
  const clock = { now: BASE };
  let nsWorkerRuns = 0;
  let normalWorkerRuns = 0;
  const estimator = (run) => {
    let meta = {};
    try { meta = JSON.parse(run.metadata_json ?? '{}'); } catch { meta = {}; }
    if (meta?.nightShift) return null; // fall through to the owner-confirmed task bound (50)
    return { pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0, category: 'prompt', source: 'w272-test' };
  };
  const ctx = newRuntime({
    clock,
    autoStartScheduler: false,
    worker: async (run) => {
      let meta = {};
      try { meta = JSON.parse(run.metadata_json ?? '{}'); } catch { meta = {}; }
      if (meta?.nightShift) nsWorkerRuns += 1; else normalWorkerRuns += 1;
      return { status: 'completed' };
    },
    extra: {
      v7PromptCostEstimator: estimator,
      v7NightShiftHostReadiness: () => ({
        checkedAt: iso(clock.now), hostId: 'w272-test-host',
        checks: ['awake', 'power', 'disk', 'runtime'].map((name) => ({ name, ok: true })),
      }),
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    // Shared parent cap 80, session requested cap 100 -> the session node is
    // clamped to 80 and can never widen the parent.
    const parentBudget = await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 80, monthlyMinor: 80, label: 'shared parent cap' }));

    await previewAndStartNs(runtime, { config: nsConfig(runtime, projectId), tasks: nsTasks(projectId) });
    runtime.scheduler.start();
    const execute = await request(runtime.app, 'POST', '/api/v1/v7/night-shift/execute', {});
    assert.equal(execute.status, 200, JSON.stringify(execute.body));
    assert.equal(execute.body.promptCreated, 1, JSON.stringify(execute.body));
    await waitFor(() => runtime.db.prepare('SELECT COUNT(*) AS c FROM prompt_runs').get().c === 1
      && runtime.db.prepare("SELECT COUNT(*) AS c FROM prompt_runs WHERE status = 'completed'").get().c === 1,
    { label: 'NS prompt completed' });
    await waitFor(async () => {
      const r = await request(runtime.app, 'GET', '/api/v1/v7/night-shift/status');
      return r.body?.status?.tasks?.find?.((task) => task.id === 't1')?.status === 'succeeded'
        || r.body?.tasks?.find?.((task) => task.id === 't1')?.status === 'succeeded';
    }, { label: 'NS controller recorded success' });

    assert.equal(nsWorkerRuns, 1, 'the NS prompt ran once through the real scheduler');
    let status = await spendingStatus(runtime);
    assert.equal(status.budgets.length, 2, 'one shared parent budget + one overnight_session budget node');
    const sessionNode = status.budgets.find((entry) => entry.path?.overnightSessionId === NS_SESSION_ID);
    assert.ok(sessionNode, 'the Night Shift session maxSpendMinor became a hierarchy budget node');
    assert.equal(sessionNode.requested.dailyMinor, 100);
    assert.equal(sessionNode.effective.dailyMinor, 80, 'the parent cap narrowed the session cap (it cannot widen the parent)');
    assert.ok(sessionNode.clampedMetrics.includes('dailyMinor'));
    assert.equal(sessionNode.parentId, parentBudget.id);
    assert.equal(sessionNode.path.teamId, V7_SPENDING_NIGHT_SHIFT.teamId);
    assert.equal(sessionNode.path.taskId, V7_SPENDING_NIGHT_SHIFT.taskId);

    assert.equal(status.promptReservationCount, 1, 'exactly ONE authority hold for the NS prompt attempt (no separate double reservation)');
    const nsReservation = status.promptReservations[0];
    assert.equal(nsReservation.channel, 'night_shift');
    assert.equal(nsReservation.attempt, 1);
    assert.equal(nsReservation.nightShiftSessionId, NS_SESSION_ID);
    assert.equal(nsReservation.billing, 'paid');
    assert.equal(status.operations.callCount, 1);
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 50, 'the NS task bound (50) reserved through the one authority');
    assert.equal(status.nightShiftSessions[NS_SESSION_ID]?.maxSpendMinor, 100);

    // The Night Shift controller's own budget reflects the AUTHORITY receipt
    // (50), not an independent estimate.
    const nsStatus = await request(runtime.app, 'GET', '/api/v1/v7/night-shift/status');
    const budgetView = nsStatus.body.budget ?? nsStatus.body.status?.budget;
    assert.equal(budgetView.spentMinor, 50, JSON.stringify(nsStatus.body).slice(0, 500));
    assert.equal(budgetView.reservedMinor, 0);

    // A normal prompt shares the same 80 cap: 50 used + 60 estimate > 80.
    const normalId = await submitPrompt(runtime, projectId, 'normal prompt shares the Night Shift cap');
    await waitFor(() => promptRow(runtime.db, normalId).status === 'waiting', { label: 'normal prompt held by the shared cap' });
    assert.equal(metaOf(promptRow(runtime.db, normalId)).v7SpendingHold.code, 'budget_exceeded');
    assert.equal(normalWorkerRuns, 0, 'the held normal prompt never reached the worker');

    // Raise the parent -> the session node''s effective cap becomes its own 100
    // and the held normal prompt is promoted and dispatched (50 + 60 = 110).
    await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 200, monthlyMinor: 200, label: 'shared parent cap' }));
    await waitFor(() => promptRow(runtime.db, normalId).status === 'completed', { label: 'normal prompt completed after headroom freed' });
    assert.equal(normalWorkerRuns, 1);
    status = await spendingStatus(runtime);
    const raisedNode = status.budgets.find((entry) => entry.path?.overnightSessionId === NS_SESSION_ID);
    assert.equal(raisedNode.effective.dailyMinor, 100, 'raising the parent restores the session cap, never above it');
    assert.equal(raisedNode.clampedMetrics.includes('dailyMinor'), false);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 110);
    assert.equal(status.promptReservationCount, 2);
    assert.equal(status.operations.callCount, 2);
    assert.equal(nsWorkerRuns, 1, 'the NS prompt was never dispatched twice');
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 6. Unknown quarantine + resolve route; unknown is null, blocks then clears.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: an expired outstanding hold quarantines to unknown (null, never zero), blocks paid dispatch, and the owner resolve route clears it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w272-spend-unknown-'));
  const clock = { now: BASE };
  let neverResolve = null;
  const held = new Promise((resolve) => { neverResolve = resolve; });
  let ctxA = null;
  let ctxB = null;
  try {
    ctxA = newRuntime({
      dir, clock, autoStartScheduler: false,
      worker: async () => { await held; return { status: 'completed' }; },
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    const projectId = await createProject(ctxA.runtime);
    await setBudget(ctxA.runtime, ACCOUNT_BUDGET(ctxA.runtime, { dailyMinor: 200, monthlyMinor: 200 }));
    ctxA.runtime.scheduler.start();
    const promptId = await submitPrompt(ctxA.runtime, projectId, 'outstanding hold for quarantine');
    await waitFor(() => promptRow(ctxA.runtime.db, promptId).status === 'running', { label: 'quarantine prompt running' });
    const before = ctxA.runtime.v7Spending.status();
    assert.equal(before.outstandingPromptReservationCount, 1);
    const reservationId = before.promptReservations[0].reservationId;
    const failedAttempts = promptRow(ctxA.runtime.db, promptId).attempts;

    // Simulated crash (same shape as the restart test): timers gone, DB closed.
    const oldScheduler = ctxA.runtime.scheduler;
    oldScheduler.stopping = true; oldScheduler.started = false;
    if (oldScheduler.timer) { clearTimeout(oldScheduler.timer); oldScheduler.timer = null; }
    for (const entry of oldScheduler.active.values()) {
      clearInterval(entry.heartbeatTimer); clearInterval(entry.monitorTimer);
    }
    ctxA.runtime.db.close();
    ctxA.runtime = null;

    clock.now += 7 * 24 * 60 * 60 * 1000 + 60_000; // past the 7-day prompt reservation TTL
    let newWorkerRuns = 0;
    ctxB = newRuntime({
      dir, dbPath: ctxA.dbPath, clock, autoStartScheduler: false,
      worker: async () => { newWorkerRuns += 1; return { status: 'completed' }; },
      scheduler: { leaseMs: 200 },
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    const runtime = ctxB.runtime;

    let status = await spendingStatus(runtime);
    assert.equal(status.outstandingPromptReservationCount, 1, 'the outstanding hold reloaded on boot');
    assert.equal(status.outstandingCalls.length, 1);
    assert.equal(status.outstandingCalls[0].expired, true, 'the 7-day TTL expired');

    // Owner quarantine route (no body -> default expired-at-now behaviour).
    let res = await request(runtime.app, 'POST', '/api/v1/v7/spending/quarantine', {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.quarantine.quarantinedCount, 1);
    assert.equal(res.body.quarantine.quarantined[0].reservationId, reservationId);

    status = await spendingStatus(runtime);
    assert.equal(status.unresolvedCosts.length, 1);
    const unresolved = status.unresolvedCosts[0];
    assert.equal(unresolved.label, 'unknown');
    assert.equal(unresolved.amountMinor, null, 'unknown is NEVER zero');
    assert.equal(unresolved.amountDisplay, 'Unknown');
    assert.equal(unresolved.operationId, `prompt:${promptId}`);
    assert.equal(unresolved.attempt, failedAttempts);
    assert.equal(status.totals.unknownAmountMinor, null);
    assert.equal(status.totals.byLabel.unknown.amountMinor, null);
    assert.equal(status.totals.unknownCount, 1);
    assert.equal(status.complete, false);
    assert.equal(status.outstandingPromptReservationCount, 0);

    // With unresolved unknown usage in an overlapping scope, a new paid prompt
    // is denied and never dispatched.
    runtime.scheduler.start();
    const blockedId = await submitPrompt(runtime, projectId, 'blocked by unresolved unknown cost');
    await waitFor(() => promptRow(runtime.db, blockedId).status === 'waiting', { label: 'paid prompt blocked by unknown' });
    assert.equal(metaOf(promptRow(runtime.db, blockedId)).v7SpendingHold.code, 'unresolved_unknown_cost');
    assert.equal(newWorkerRuns, 0, 'nothing dispatched while the unknown is unresolved');

    // Owner resolution route: append measured truth, never edit the unknown.
    const usageId = unresolved.usageId;
    res = await request(runtime.app, 'POST', `/api/v1/v7/spending/unknown/${usageId}/resolve`, { kind: 'measured', amountMinor: 25, note: 'owner verified provider receipt' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(res.body.resolution, 'resolution result returned');
    assert.ok(res.body.resolution.resolutionUsageId || res.body.resolution.entry?.id);
    status = await spendingStatus(runtime);
    assert.equal(status.unresolvedCosts.length, 0);
    assert.equal(status.complete, true);
    assert.equal(status.totals.byLabel.measured.amountMinor, 25, 'the appended resolution carries the measured truth');
    assert.equal(status.totals.unknownAmountMinor, null, 'the original immutable unknown entry still has null amount');

    // Resolution promotes the held prompt through preflight and it completes.
    await waitFor(() => promptRow(runtime.db, blockedId).status === 'completed', { label: 'held prompt completed after resolution' });
    assert.ok(newWorkerRuns >= 1);
    status = await spendingStatus(runtime);
    assert.ok(status.totals.byLabel.estimated.amountMinor >= 60, 'the post-resolution prompt was reserved and settled normally');
    assert.equal(status.complete, true);
  } finally {
    try { if (ctxA?.runtime) await ctxA.runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* closed */ }
    try { if (ctxB?.runtime) await ctxB.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { ctxA?.runtime?.db?.close(); } catch { /* closed */ }
    try { ctxB?.runtime?.db?.close(); } catch { /* best effort */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. Unpriced completion is an unpriced unknown that blocks until resolved.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: an unpriced completed prompt reconciles to amount null labelled unpriced (not zero) and blocks until resolved', async () => {
  const clock = { now: BASE };
  let actualCalls = 0;
  const ctx = newRuntime({
    clock,
    autoStartScheduler: true,
    worker: async () => ({ status: 'completed' }),
    extra: {
      v7PromptCostEstimator: fixedEstimate(60),
      v7PromptCostActual: () => {
        actualCalls += 1;
        return actualCalls === 1 ? { kind: 'unpriced' } : { kind: 'measured', amountMinor: 10, tokens: 1, timeMs: 2 };
      },
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 200, monthlyMinor: 200 }));

    const first = await submitPrompt(runtime, projectId, 'unpriced actual prompt');
    await waitFor(() => promptRow(runtime.db, first).status === 'completed', { label: 'unpriced prompt completed' });
    let status = await spendingStatus(runtime);
    assert.equal(status.unresolvedCosts.length, 1);
    assert.equal(status.unresolvedCosts[0].label, 'unpriced');
    assert.equal(status.unresolvedCosts[0].amountMinor, null, 'unpriced is null, never zero');
    assert.equal(status.unresolvedCosts[0].amountDisplay, 'Unpriced');
    assert.equal(status.totals.byLabel.unpriced.count, 1);
    assert.equal(status.totals.byLabel.unpriced.amountMinor, null);
    assert.equal(status.totals.unpricedAmountMinor, null);
    assert.equal(status.complete, false);
    const receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${first}`);
    assert.equal(receipts.body.receipts[0].kind, 'unpriced');
    assert.equal(receipts.body.receipts[0].amountMinor, null);
    assert.equal(receipts.body.receipts[0].amountDisplay, 'Unpriced');

    const blocked = await submitPrompt(runtime, projectId, 'blocked by unpriced usage');
    await waitFor(() => promptRow(runtime.db, blocked).status === 'waiting', { label: 'second prompt blocked by unpriced usage' });
    assert.equal(metaOf(promptRow(runtime.db, blocked)).v7SpendingHold.code, 'unresolved_unknown_cost');

    const usageId = status.unresolvedCosts[0].usageId;
    let res = await request(runtime.app, 'POST', `/api/v1/v7/spending/unknown/${usageId}/resolve`, { kind: 'measured', amountMinor: 12 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await waitFor(() => promptRow(runtime.db, blocked).status === 'completed', { label: 'second prompt completed after resolve' });
    status = await spendingStatus(runtime);
    assert.equal(status.unresolvedCosts.length, 0);
    assert.equal(status.complete, true);
    assert.equal(status.totals.byLabel.measured.amountMinor, 22, '12 resolved + 10 measured for the next prompt');
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 7b. An explicit unknown actual is recorded as interrupted unknown (null) and
//     blocks until resolved; included/estimated actuals keep their own labels.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: an explicit unknown actual is recorded as interrupted unknown (null) and blocks until resolved', async () => {
  const clock = { now: BASE };
  let actualCalls = 0;
  const ctx = newRuntime({
    clock,
    autoStartScheduler: true,
    worker: async () => ({ status: 'completed' }),
    extra: {
      v7PromptCostEstimator: fixedEstimate(60),
      v7PromptCostActual: () => {
        actualCalls += 1;
        return actualCalls === 1 ? { kind: 'unknown' } : { kind: 'measured', amountMinor: 10 };
      },
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 200, monthlyMinor: 200 }));

    const first = await submitPrompt(runtime, projectId, 'unknown actual prompt');
    await waitFor(() => promptRow(runtime.db, first).status === 'completed', { label: 'unknown-actual prompt completed' });
    let status = await spendingStatus(runtime);
    assert.equal(status.unresolvedCosts.length, 1);
    assert.equal(status.unresolvedCosts[0].label, 'unknown');
    assert.equal(status.unresolvedCosts[0].amountMinor, null, 'unknown is never zero');
    assert.equal(status.unresolvedCosts[0].amountDisplay, 'Unknown');
    assert.equal(status.complete, false);
    assert.equal(status.totals.byLabel.unknown.count, 1);
    assert.equal(status.totals.byLabel.unknown.amountMinor, null);
    const receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${first}`);
    assert.equal(receipts.body.receipts[0].settlement, 'interrupted');
    assert.equal(receipts.body.receipts[0].kind, 'unknown');
    assert.equal(receipts.body.receipts[0].amountMinor, null);

    const second = await submitPrompt(runtime, projectId, 'blocked after unknown actual');
    await waitFor(() => promptRow(runtime.db, second).status === 'waiting', { label: 'second prompt blocked by unknown actual' });
    assert.equal(metaOf(promptRow(runtime.db, second)).v7SpendingHold.code, 'unresolved_unknown_cost');

    const usageId = status.unresolvedCosts[0].usageId;
    const res = await request(runtime.app, 'POST', `/api/v1/v7/spending/unknown/${usageId}/resolve`, { kind: 'measured', amountMinor: 7 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await waitFor(() => promptRow(runtime.db, second).status === 'completed', { label: 'second prompt completed after resolving the unknown actual' });
    status = await spendingStatus(runtime);
    assert.equal(status.unresolvedCosts.length, 0);
    assert.equal(status.complete, true);
    assert.equal(status.totals.byLabel.measured.amountMinor, 17, '7 resolved + 10 measured');
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

test('V7.1 unified spending: included and estimated actuals are recorded with their own labels (included is amount 0, not unknown)', async () => {
  const clock = { now: BASE };
  let actualCalls = 0;
  const ctx = newRuntime({
    clock,
    autoStartScheduler: true,
    worker: async () => ({ status: 'completed' }),
    extra: {
      v7PromptCostEstimator: fixedEstimate(60),
      v7PromptCostActual: () => {
        actualCalls += 1;
        return actualCalls === 1 ? { kind: 'included', amountMinor: 0, tokens: 3, timeMs: 4 } : { kind: 'estimated', amountMinor: 42 };
      },
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 200, monthlyMinor: 200 }));
    const first = await submitPrompt(runtime, projectId, 'included actual prompt');
    await waitFor(() => promptRow(runtime.db, first).status === 'completed', { label: 'included prompt completed' });
    let status = await spendingStatus(runtime);
    assert.equal(status.totals.byLabel.included.count, 1);
    assert.equal(status.totals.byLabel.included.amountMinor, 0);
    assert.equal(status.complete, true, 'included is known usage, not unknown');
    let receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${first}`);
    assert.equal(receipts.body.receipts[0].kind, 'included');
    assert.equal(receipts.body.receipts[0].amountMinor, 0);

    const second = await submitPrompt(runtime, projectId, 'estimated actual prompt');
    await waitFor(() => promptRow(runtime.db, second).status === 'completed', { label: 'estimated prompt completed' });
    status = await spendingStatus(runtime);
    assert.equal(status.totals.byLabel.estimated.count, 1);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 42);
    receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${second}`);
    assert.equal(receipts.body.receipts[0].kind, 'estimated');
    assert.equal(receipts.body.receipts[0].amountMinor, 42);
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 8. Zero-cost paid needs explicit permission; revoke invalidates a queued
//    prompt; unpriced needs an explicit ceiling; no silent paid fallback.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: zero-cost paid requires an explicit permission, a revoked grant invalidates queued work, unpriced needs a ceiling and paid fallback is never implicit', async () => {
  const clock = { now: BASE };
  const plan = { value: null };
  let calls = 0;
  const ctx = newRuntime({
    clock,
    autoStartScheduler: true,
    worker: async () => { calls += 1; return { status: 'completed' }; },
    extra: { v7PromptCostEstimator: () => plan.value },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 1000, monthlyMinor: 1000 }));

    // (a) a ZERO estimate with usesPaidApi is still a paid call: no permission -> denied.
    plan.value = { pricing: 'fixed', estimatedMaxMinor: 0, category: 'prompt', usesPaidApi: true };
    const zeroId = await submitPrompt(runtime, projectId, 'zero-cost paid without permission');
    await waitFor(() => promptRow(runtime.db, zeroId).status === 'waiting', { label: 'zero paid held without permission' });
    assert.equal(metaOf(promptRow(runtime.db, zeroId)).v7SpendingHold.code, 'paid_api_permission_required');
    assert.equal(calls, 0, 'zero-cost paid did not dispatch without an explicit permission');

    // Explicit scoped, expiring owner permission unlocks it (grantedBy is server-derived).
    let res = await request(runtime.app, 'POST', '/api/v1/v7/spending/billing-permissions', {
      scope: { accountId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId, projectId },
      expiresAt: clock.now + 3600_000, note: 'w272 paid test', grantedBy: 'forged-attacker',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const permissionId = res.body.billingPermission.id;
    assert.notEqual(res.body.billingPermission.grantedBy, 'forged-attacker', 'body grantedBy is never trusted');
    await waitFor(() => promptRow(runtime.db, zeroId).status === 'completed', { label: 'zero-cost paid completed after permission' });
    assert.equal(calls, 1);

    // (b) revoke invalidates QUEUED work: stop the scheduler, queue a prompt,
    // revoke the grant, then start -> the claim must be denied, no dispatch.
    await runtime.scheduler.stop({ timeoutMs: 1000 });
    const queuedId = await submitPrompt(runtime, projectId, 'queued while permission valid, revoked before claim');
    assert.equal(promptRow(runtime.db, queuedId).status, 'queued');
    res = await request(runtime.app, 'POST', `/api/v1/v7/spending/billing-permissions/${permissionId}/revoke`, {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    runtime.scheduler.start();
    await waitFor(() => promptRow(runtime.db, queuedId).status === 'waiting', { label: 'queued paid prompt denied after revoke' });
    assert.equal(metaOf(promptRow(runtime.db, queuedId)).v7SpendingHold.code, 'paid_api_permission_required');
    assert.equal(calls, 1, 'the revoked permission blocked the queued prompt before any dispatch');

    // (c) unpriced paid with NO ceiling is blocked even with a valid permission.
    res = await request(runtime.app, 'POST', '/api/v1/v7/spending/billing-permissions', {
      scope: { accountId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId, projectId },
      expiresAt: clock.now + 7200_000, note: 'w272 paid test 2',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const permission2 = res.body.billingPermission.id;
    plan.value = { pricing: 'unknown', category: 'prompt', usesPaidApi: true };
    const unpricedId = await submitPrompt(runtime, projectId, 'unpriced paid without ceiling');
    await waitFor(() => promptRow(runtime.db, unpricedId).status === 'waiting', { label: 'unpriced paid held without ceiling' });
    const unpricedHold = metaOf(promptRow(runtime.db, unpricedId)).v7SpendingHold;
    assert.equal(unpricedHold.code, 'unpriced_charge_blocked');
    assert.equal(calls, 1, 'unpriced paid without a ceiling did not dispatch');

    // (d) no silent paid fallback: an unknown subscription with no fallback is denied.
    plan.value = { pricing: 'fixed', estimatedMaxMinor: 10, category: 'prompt', subscriptionId: 'sub-does-not-exist' };
    const subId = await submitPrompt(runtime, projectId, 'unavailable subscription without fallback');
    await waitFor(() => promptRow(runtime.db, subId).status === 'waiting', { label: 'subscription prompt held' });
    const subHold = metaOf(promptRow(runtime.db, subId)).v7SpendingHold;
    assert.equal(subHold.code, 'subscription_unknown', 'an unavailable subscription is never silently billed as paid');
    assert.equal(calls, 1);

    assert.ok(permission2);
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

test('V7.1 unified spending: an explicit ceiling plus a valid permission admits unpriced paid usage, whose completion is an unpriced unknown (never zero)', async () => {
  const clock = { now: BASE };
  let calls = 0;
  let unpriced = true;
  const ctx = newRuntime({
    clock,
    autoStartScheduler: true,
    worker: async () => { calls += 1; return { status: 'completed' }; },
    extra: {
      v7PromptCostEstimator: () => (unpriced
        ? {
          pricing: 'unknown', estimatedMaxMinor: 10, ceilingMinor: 40, category: 'prompt',
          usesPaidApi: true, source: 'w272-unpriced-ceiling',
        }
        : { pricing: 'fixed', estimatedMaxMinor: 40, category: 'prompt', source: 'w272-after-ceiling' }),
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, ACCOUNT_BUDGET(runtime, { dailyMinor: 1000, monthlyMinor: 1000 }));
    let res = await request(runtime.app, 'POST', '/api/v1/v7/spending/billing-permissions', {
      scope: { accountId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId, projectId },
      expiresAt: clock.now + 3600_000, note: 'w272 cold ceiling',
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));

    const ceilingId = await submitPrompt(runtime, projectId, 'unpriced paid with explicit ceiling');
    await waitFor(() => promptRow(runtime.db, ceilingId).status === 'completed', { label: 'explicit ceiling prompt completed' });
    assert.equal(calls, 1);

    const status = await spendingStatus(runtime);
    assert.equal(status.promptReservations[0].reserved.amountMinor, 40, 'the explicit ceiling is the reserved maximum');
    assert.equal(status.totals.byLabel.unpriced.count, 1, 'the unpriced completion is labelled unpriced (not measured zero)');
    assert.equal(status.totals.byLabel.unpriced.amountMinor, null, 'unpriced is null, never zero');
    assert.equal(status.totals.unpricedAmountMinor, null);
    assert.equal(status.complete, false);

    // The unpriced completion then blocks the next paid reservation (unknown
    // is not zero) until the owner resolves the recorded usage entry.
    unpriced = false;
    const nextId = await submitPrompt(runtime, projectId, 'blocked after unpriced completion');
    await waitFor(() => promptRow(runtime.db, nextId).status === 'waiting', { label: 'next paid prompt blocked after unpriced completion' });
    assert.equal(metaOf(promptRow(runtime.db, nextId)).v7SpendingHold.code, 'unresolved_unknown_cost');
    const usageId = status.unresolvedCosts[0].usageId;
    res = await request(runtime.app, 'POST', `/api/v1/v7/spending/unknown/${usageId}/resolve`, { kind: 'measured', amountMinor: 30 });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    await waitFor(() => promptRow(runtime.db, nextId).status === 'completed', { label: 'next prompt completed after resolve' });
    assert.equal(calls, 2);
    const after = await spendingStatus(runtime);
    assert.equal(after.complete, true);
    assert.equal(after.totals.byLabel.measured.amountMinor, 30);
    assert.equal(after.totals.byLabel.estimated.amountMinor, 40, 'the next prompt completes at its reserved ceiling without an actual seam');
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 9. Tamper-evident state: sha256 mismatch / malformed mapping fails closed.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: the persisted state is sha256 tamper-evident, reloads on boot, and a tampered row fails closed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w272-spend-tamper-'));
  const clock = { now: BASE };
  let ctx = null;
  let ctx2 = null;
  let ctx3 = null;
  try {
    ctx = newRuntime({ dir, clock, autoStartScheduler: true, worker: async () => ({ status: 'completed' }),
      extra: { v7PromptCostEstimator: fixedEstimate(60) } });
    const projectId = await createProject(ctx.runtime);
    await setBudget(ctx.runtime, ACCOUNT_BUDGET(ctx.runtime, { dailyMinor: 100, monthlyMinor: 100 }));
    const promptId = await submitPrompt(ctx.runtime, projectId, 'state is tamper evident');
    await waitFor(() => promptRow(ctx.runtime.db, promptId).status === 'completed', { label: 'prompt completed' });
    const dbPath = ctx.dbPath;
    const rawRow = ctx.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY);
    assert.ok(rawRow, 'state row persisted');
    const envelope = JSON.parse(rawRow.value_json);
    assert.equal(envelope.schema, V7_SPENDING_STATE_SCHEMA);
    assert.equal(envelope.digest.algorithm, 'sha256');
    assert.match(envelope.digest.hex, /^[0-9a-f]{64}$/);
    assert.equal(typeof envelope.payload.authority, 'string');
    ctx.runtime.db.close(); ctx.runtime = null;

    // Normal restart reloads the same state.
    ctx2 = newRuntime({ dir, dbPath, clock, autoStartScheduler: false, extra: { v7PromptCostEstimator: fixedEstimate(60) } });
    const reloaded = await spendingStatus(ctx2.runtime);
    assert.equal(reloaded.revision >= 1, true);
    assert.equal(reloaded.budgets.length, 1);
    assert.equal(reloaded.totals.byLabel.estimated.amountMinor, 60, 'the authority usage reloaded on boot');
    assert.equal(reloaded.promptReservations.length, 1);

    // Tamper: change an amount in the authority payload but keep the old digest.
    const tampered = JSON.parse(JSON.stringify(envelope));
    const state = JSON.parse(tampered.payload.authority);
    const target = state.ledger.usage.find((entry) => entry.kind === 'estimated');
    assert.ok(target, 'estimated usage entry exists');
    target.amountMinor = 1;
    tampered.payload.authority = JSON.stringify(state);
    ctx2.runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(tampered), V7_SPENDING_STATE_KEY);
    ctx2.runtime.db.close();

    ctx3 = newRuntime({ dir, dbPath, clock, autoStartScheduler: true, extra: { v7PromptCostEstimator: fixedEstimate(60) } });
    let res = await request(ctx3.runtime.app, 'GET', '/api/v1/v7/spending/status');
    assert.equal(res.status, 503, `tampered state must fail closed: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.code, 'v7/spending-state-unreadable');
    assert.match(res.body.error, /sha256/i);

    // The prompt gate also fails closed: the prompt is held, never dispatched.
    const tamperedPrompt = await submitPrompt(ctx3.runtime, projectId, 'must not dispatch on tampered state');
    await waitFor(() => promptRow(ctx3.runtime.db, tamperedPrompt).status === 'waiting', { label: 'prompt held under tampered state' });
    const hold = metaOf(promptRow(ctx3.runtime.db, tamperedPrompt)).v7SpendingHold;
    assert.equal(hold.code, 'v7/spending-state-unreadable');
    assert.equal(promptRow(ctx3.runtime.db, tamperedPrompt).status !== 'completed', true);
    // The row is left as found (fail closed, never silently rewritten).
    const after = JSON.parse(ctx3.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY).value_json);
    assert.equal(after.digest.hex, tampered.digest.hex);
  } finally {
    try { if (ctx?.runtime) await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* closed */ }
    try { if (ctx2?.runtime) await ctx2.runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* closed */ }
    try { if (ctx3?.runtime) await ctx3.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { ctx?.runtime?.db?.close(); } catch { /* closed */ }
    try { ctx2?.runtime?.db?.close(); } catch { /* closed */ }
    try { ctx3?.runtime?.db?.close(); } catch { /* best effort */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 10. Default (flag off) stays unchanged; flag on, local-free fixed-0 works and
//     an unbounded prompt is blocked fail-closed.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: the flag is OFF by default (no state row, legacy path unchanged); ON admits local-free fixed-0 and blocks an unbounded prompt', async () => {
  const clock = { now: BASE };
  let startedDefault = 0;
  let startedUnified = 0;
  const dirDefault = mkdtempSync(join(tmpdir(), 'shall-w272-spend-default-'));
  const dirUnified = mkdtempSync(join(tmpdir(), 'shall-w272-spend-on-'));
  const defaultRuntime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dirDefault, 'v7.db'), dataDir: dirDefault, autoStartScheduler: true, v7WatchdogTickMs: 0,
    v7Now: () => clock.now, v7HostResourceFacts: () => ONES,
    scheduler: { concurrency: 1, perProjectConcurrency: 1, pollMs: 10, heartbeatMs: 80, leaseMs: 5000, monitorMs: 20,
      now: () => clock.now, worker: async () => { startedDefault += 1; return { status: 'completed' }; } },
  });
  let unified = null;
  try {
    // Default: no unified flag, no v7 budget flag -> the legacy path is unchanged.
    const projectDefault = await createProject(defaultRuntime);
    const pDefault = await submitPrompt(defaultRuntime, projectDefault, 'default path prompt');
    await waitFor(() => promptRow(defaultRuntime.db, pDefault).status === 'completed', { label: 'default prompt completed' });
    assert.equal(startedDefault, 1);
    const stray = defaultRuntime.db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY);
    assert.equal(stray.c, 0, 'flag OFF writes no spending state row');
    let res = await request(defaultRuntime.app, 'GET', '/api/v1/v7/spending/status');
    assert.equal(res.status, 200);
    assert.equal(res.body.spending.enabled, false);
    assert.equal(res.body.spending.defaultOff, true);
    assert.equal(res.body.spending.promptReservationCount, 0);
    assert.equal(defaultRuntime.db.prepare('SELECT COUNT(*) AS c FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY).c, 0,
      'a read/status never creates the state row');

    // Unified ON with NO estimator: a conversational ask prompt is proven-local
    // free -> fixed 0 reservation allowed and settled as estimated 0.
    unified = newRuntime({
      dir: dirUnified, clock, autoStartScheduler: true,
      worker: async () => { startedUnified += 1; return { status: 'completed' }; },
    });
    const runtime = unified.runtime;
    const projectId = await createProject(runtime);
    const localFree = await submitPrompt(runtime, projectId, 'local-free prompt without an estimator');
    await waitFor(() => promptRow(runtime.db, localFree).status === 'completed', { label: 'local-free prompt completed' });
    assert.equal(startedUnified, 1);
    let status = await spendingStatus(runtime);
    assert.equal(status.totals.byLabel.estimated.count, 1);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 0);
    assert.equal(status.promptReservations[0]?.source, 'default:local-free');

    // Unified ON with NO estimator and a non-local-free (execute) prompt:
    // no bounded estimate -> denied fail-closed, never treated as zero.
    const unbounded = await submitPrompt(runtime, projectId, 'execute prompt with no bounded estimate', { mode: 'execute' });
    await waitFor(() => promptRow(runtime.db, unbounded).status === 'waiting', { label: 'unbounded execute prompt held' });
    assert.equal(metaOf(promptRow(runtime.db, unbounded)).v7SpendingHold.code, 'unpriced_charge_blocked');
    assert.equal(startedUnified, 1, 'the unbounded prompt never dispatched');
    status = await spendingStatus(runtime);
    assert.equal(status.promptReservationCount, 1, 'no reservation was created for the denied unbounded prompt');
  } finally {
    try { await defaultRuntime.scheduler?.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { if (unified?.runtime) await unified.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { defaultRuntime.db.close(); } catch { /* closed */ }
    try { unified?.runtime?.db?.close(); } catch { /* best effort */ }
    rmSync(dirDefault, { recursive: true, force: true });
    try { rmSync(dirUnified, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 11. Owner-only routes via the loopback test IdP (401 / 403 / 200).
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w272test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w272-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43172/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2721', email: 'w272-owner@example.invalid', email_verified: true,
  name: 'W272 Owner', picture: 'https://example.invalid/w272-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2722', email: 'w272-second@example.invalid', email_verified: true,
  name: 'W272 Second', picture: 'https://example.invalid/w272-second.png',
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

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w272-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w272-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w272-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w272_second';
  const userId = 'u_w272_second_owner';
  const workspaceId = 'w_w272_second';
  const projectId = 'p_w272_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W272 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w272-second@example.invalid', 'W272 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W272 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W272 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('V7.1 unified spending routes are owner-only via the loopback IdP: signed-out 401, non-owner 403, owner 200; denied calls mutate nothing', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-w272-spend-auth-'));
      const clock = { now: BASE };
      const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
        dbPath: join(dir, 'v7-auth.db'), dataDir: dir, autoStartScheduler: false, v7WatchdogTickMs: 0,
        authTestIdp: provider, v7Now: () => clock.now, v7HostResourceFacts: () => ONES,
        v7UnifiedSpending: true, v7PromptCostEstimator: fixedEstimate(60),
      });
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        const getPaths = ['/api/v1/v7/spending/status', '/api/v1/v7/spending/budgets',
          '/api/v1/v7/spending/reservations', '/api/v1/v7/spending/receipts',
          '/api/v1/v7/spending/billing-permissions'];
        // Signed-out -> 401 auth/not-signed-in.
        for (const path of getPaths) {
          const res = await runtime.app.request(`http://localhost${path}`);
          assert.equal(res.status, 401, path);
          assert.equal((await res.json()).code, 'auth/not-signed-in', path);
        }
        let res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/spending/budgets', {
          body: { path: { accountId: runtime.bootstrap.owner.id }, dailyMinor: 5, monthlyMinor: 5 },
        });
        assert.equal(res.status, 401);
        assert.equal((await res.json()).code, 'auth/not-signed-in');

        // Owner -> 200 on the read routes + full status schema.
        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/spending/status', { cookie: owner.cookie });
        assert.equal(res.status, 200, await res.clone().text());
        const body = await res.json();
        assert.equal(body.spending.schema, V7_SPENDING_STATUS_SCHEMA);
        assert.equal(body.spending.enabled, true);
        assert.equal(body.spending.defaultOff, true);
        assert.equal(body.spending.policy.paidFallback, 'disabled');
        for (const path of getPaths.slice(1)) {
          const ok = await requestWithCookie(runtime.app, 'GET', path, { cookie: owner.cookie });
          assert.equal(ok.status, 200, path);
        }
        // Owner can configure a budget through the route.
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/spending/budgets', {
          cookie: owner.cookie,
          body: { path: { accountId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId }, dailyMinor: 50, monthlyMinor: 50 },
        });
        assert.equal(res.status, 201, await res.clone().text());

        // A valid non-owner session -> 403 authz/route-not-wired (body spoof ignored).
        for (const path of getPaths) {
          const denied = await requestWithCookie(runtime.app, 'GET', path, { cookie: other.cookie });
          assert.equal(denied.status, 403, path);
          assert.equal((await denied.json()).code, 'authz/route-not-wired');
        }
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/spending/budgets', {
          cookie: other.cookie,
          body: { ownerId: runtime.bootstrap.owner.id, isOwner: true, path: { accountId: runtime.bootstrap.owner.id }, dailyMinor: 999999, monthlyMinor: 999999 },
        });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'authz/route-not-wired');
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/spending/quarantine', { cookie: other.cookie, body: {} });
        assert.equal(res.status, 403);
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/spending/billing-permissions', {
          cookie: other.cookie, body: { scope: { accountId: runtime.bootstrap.owner.id }, expiresAt: clock.now + 60_000 },
        });
        assert.equal(res.status, 403);

        // Denied callers changed nothing: still one budget, 50/50 untouched.
        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/spending/budgets', { cookie: owner.cookie });
        const budgetBody = await res.json();
        assert.equal(budgetBody.budgets.length, 1);
        assert.equal(budgetBody.budgets[0].requested.dailyMinor, 50);
      } finally {
        try { runtime.db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 12. Pure adapter unit: estimate validation + fail-closed tamper helper sanity.
// ---------------------------------------------------------------------------

test('V7.1 unified spending: the pure adapter rejects unknown estimate fields, normalises unknown->unpriced, and never invents a zero', async () => {
  const { normalizeSpendingPromptEstimate } = await import('../src/spendingRuntime.js');
  const unknown = normalizeSpendingPromptEstimate({ pricing: 'unknown', ceilingMinor: 25, allowPaidFallback: true, ownerId: 'x' });
  assert.equal(unknown.error, null);
  assert.equal(unknown.estimate.pricing, 'unpriced');
  assert.equal(unknown.estimate.ceilingMinor, 25);
  assert.equal('allowPaidFallback' in unknown.estimate, false);
  assert.equal('ownerId' in unknown.estimate, false);
  assert.match(normalizeSpendingPromptEstimate({ pricing: 'free' }).error, /pricing/);
  assert.match(normalizeSpendingPromptEstimate({ pricing: 'fixed', category: 'nonsense' }).error, /category/);
  const badFallback = normalizeSpendingPromptEstimate({ pricing: 'fixed', estimatedMaxMinor: 0, fallback: { allowPaid: 'yes' } });
  assert.match(badFallback.error, /fallback/);
  assert.equal(new SpendingRuntimeError('v7/x', 'm', 503).status, 503);
  // The flag-off adapter has no authority side effect: stateError stays null.
  assert.equal(V7_SPENDING_NIGHT_SHIFT.teamId, 'night-shift');
  assert.equal(NIGHT_SHIFT_STATE_KEY, 'v7.nightshift.state.v1');
});

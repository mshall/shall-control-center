// V7.1 P0-04 re-baseline — ONE effective spending authority when
// SHALL_V7_UNIFIED_SPENDING=1.
//
// The architecture reassessment found two stateful budget authorities: the
// legacy /api/v1/v7/budget/* routes wrote v7.runtime.state.v1 budgetLedger
// while the prompt gate used v7.spending.state.v1 spendingAuthority. These
// tests prove the legacy config/read routes now read/write the ONE unified
// authority, that nothing can be stored in the legacy ledger as an unenforced
// second cap, and that pre-existing legacy caps fail closed rather than being
// silently bypassed.
//
// Every runtime uses a temp SQLite FILE through all 70 migrations, a temp
// dataDir, a fake clock, the real DurablePromptScheduler with an injected
// deterministic local worker (no provider/network/paid call).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';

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
  worker = null, scheduler = {}, unified = true, extra = {},
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-w286-authority-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'v7-single-authority.db');
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: effectiveDbPath,
    dataDir: effectiveDir,
    autoStartScheduler,
    v7WatchdogTickMs: 0,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ONES,
    v7UnifiedSpending: unified,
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

async function createProject(runtime, name = 'W286 Single Authority Project') {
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

function fixedEstimate(estimatedMaxMinor, extra = {}) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'w286-test', ...extra,
  });
}

function legacyLimitBody(runtime, extra = {}) {
  return { scope: 'account', scopeId: runtime.bootstrap.owner.id, dailyMinor: 50, monthlyMinor: 50, ...extra };
}

async function setLegacyLimit(runtime, body) {
  const res = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', body);
  assert.equal(res.status, 201, `legacy limit set failed: ${JSON.stringify(res.body)}`);
  return res.body;
}

// ---------------------------------------------------------------------------
// 1. Flag OFF: the legacy routes + legacy ledger are unchanged.
// ---------------------------------------------------------------------------

test('V7 single spending authority: flag OFF keeps the legacy budget routes + ledger unchanged and writes no unified state', async () => {
  const clock = { now: BASE };
  let calls = 0;
  const ctx = newRuntime({
    clock, unified: false, autoStartScheduler: true,
    worker: async () => { calls += 1; return { status: 'completed' }; },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const created = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'account', scopeId: runtime.bootstrap.owner.id, dailyMinor: 100, monthlyMinor: 100,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.limit.dailyMinor, 100, 'legacy limit is stored in the legacy ledger');
    assert.equal(created.body.authority, undefined, 'no unified marker when the flag is OFF');
    assert.equal(created.body.limit.authority, undefined);

    const limits = await request(runtime.app, 'GET', '/api/v1/v7/budget/limits');
    assert.equal(limits.status, 200);
    assert.equal(limits.body.authority, undefined);
    assert.equal(limits.body.limits.length, 1);
    assert.equal(limits.body.limits[0].dailyMinor, 100);

    // The legacy ledger owns the limit; the unified authority is not involved.
    assert.equal(runtime.v7Runtime.budget.limits().limits.length, 1, 'legacy ledger kept the limit');
    assert.equal(runtime.v7Spending.listBudgets().length, 0, 'unified authority has no cap while OFF');
    assert.equal(
      runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY),
      undefined,
      'flag OFF never writes v7.spending.state.v1',
    );

    // Default legacy path (no SHALL_V7_BUDGET_ENFORCEMENT): the prompt is not held.
    const promptId = await submitPrompt(runtime, projectId, 'flag off legacy path');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'legacy prompt completed' });
    assert.equal(calls, 1);
    assert.equal(metaOf(promptRow(runtime.db, promptId)).v7SpendingHold, undefined);
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

test('V7 single spending authority: flag OFF + SHALL_V7_BUDGET_ENFORCEMENT still uses the legacy hold (v7BudgetHold)', async () => {
  const clock = { now: BASE };
  let calls = 0;
  const ctx = newRuntime({
    clock, unified: false, autoStartScheduler: true,
    worker: async () => { calls += 1; return { status: 'completed' }; },
    extra: { v7BudgetEnforcement: true, v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setLegacyLimit(runtime, legacyLimitBody(runtime, { dailyMinor: 50, monthlyMinor: 50 }));
    const promptId = await submitPrompt(runtime, projectId, 'legacy gate still holds over-cap work');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'waiting', { label: 'legacy-held prompt' });
    const meta = metaOf(promptRow(runtime.db, promptId));
    assert.equal(meta.v7BudgetHold?.code, 'budget_exceeded', 'legacy hold marker is the one used when unified is OFF');
    assert.equal(meta.v7SpendingHold, undefined);
    assert.equal(calls, 0);
    assert.equal(runtime.v7Spending.listBudgets().length, 0, 'nothing was written to the unified authority');
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 2. Flag ON: a cap set through the LEGACY route is the one enforced cap.
// ---------------------------------------------------------------------------

test('V7 single spending authority: ON a cap set through the LEGACY /v7/budget/limits route blocks an over-cap prompt with no worker dispatch', async () => {
  const clock = { now: BASE };
  let calls = 0;
  const ctx = newRuntime({
    clock, autoStartScheduler: true,
    worker: async () => { calls += 1; return { status: 'completed' }; },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const created = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      ...legacyLimitBody(runtime), label: 'legacy-configured cap',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(created.body.authority, 'unified');
    const limit = created.body.limit;
    assert.equal(limit.authority, 'unified');
    assert.equal(limit.dailyMinor, 50, 'legacy-shaped field reports the enforced effective cap');
    assert.equal(limit.effective.dailyMinor, 50);
    assert.deepEqual(limit.budgetPath, { accountId: runtime.bootstrap.owner.id });
    assert.equal(limit.scope, 'account');
    assert.equal(limit.scopeId, runtime.bootstrap.owner.id);

    // The ONE unified authority owns the cap; nothing went into v7.runtime.state.v1.
    assert.deepEqual(runtime.v7Runtime.budget.limits().limits, [], 'no second cap stored in the legacy ledger');
    const status = await spendingStatus(runtime);
    assert.equal(status.budgets.length, 1);
    assert.equal(status.budgets[0].id, limit.id);
    assert.deepEqual(status.budgets[0].path, { accountId: runtime.bootstrap.owner.id });
    assert.equal(status.budgets[0].requested.dailyMinor, 50);

    // Prompt estimate 60 > cap 50 -> waiting hold, the worker never runs.
    const promptId = await submitPrompt(runtime, projectId, 'cap set via the legacy route must hold this prompt');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'waiting', { label: 'prompt held by the legacy-configured cap' });
    const hold = metaOf(promptRow(runtime.db, promptId)).v7SpendingHold;
    assert.equal(hold?.code, 'budget_exceeded');
    assert.equal(calls, 0, 'the unified gate held the prompt before any worker dispatch');
    assert.equal(promptRow(runtime.db, promptId).attempts, 1);
    const after = await spendingStatus(runtime);
    assert.equal(after.promptReservationCount, 0, 'a denied claim creates no reservation');
    assert.equal(after.operations.callCount, 0);

    // GET /budget/limits + GET /budget + GET /status report the unified state.
    const limits = await request(runtime.app, 'GET', '/api/v1/v7/budget/limits');
    assert.equal(limits.status, 200);
    assert.equal(limits.body.authority, 'unified');
    assert.equal(limits.body.limits.length, 1);
    assert.equal(limits.body.limits[0].id, limit.id);
    assert.equal(limits.body.limits[0].dailyMinor, 50);
    assert.equal(limits.body.unmigratedLegacyLimits, undefined);

    const budget = await request(runtime.app, 'GET', '/api/v1/v7/budget');
    assert.equal(budget.status, 200);
    assert.equal(budget.body.authority, 'unified');
    assert.equal(budget.body.budget.authority, 'unified');
    assert.equal(budget.body.budget.limits.length, 1);
    assert.equal(budget.body.budget.snapshot.budgets.length, 1);
    assert.equal(budget.body.budget.snapshot.totals.byLabel.estimated.count, 0);

    const v7status = await request(runtime.app, 'GET', '/api/v1/v7/status');
    assert.equal(v7status.status, 200, JSON.stringify(v7status.body));
    assert.equal(v7status.body.budget.authority, 'unified');
    assert.equal(v7status.body.budget.limitCount, 1);
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 3. Workspace/project limits translate to hierarchy nodes: effective min.
// ---------------------------------------------------------------------------

test('V7 single spending authority: legacy workspace/project limits become hierarchy nodes whose effective cap is the min (a child can never widen its parent)', async () => {
  const clock = { now: BASE };
  let calls = 0;
  const ctx = newRuntime({
    clock, autoStartScheduler: true,
    worker: async () => { calls += 1; return { status: 'completed' }; },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime, 'W286 Effective Min Project');
    const ownerId = runtime.bootstrap.owner.id;
    const workspaceId = runtime.bootstrap.workspaceId;

    const ws = await setLegacyLimit(runtime, {
      scope: 'workspace', scopeId: workspaceId, dailyMinor: 50, monthlyMinor: 50, label: 'workspace min',
    });
    assert.deepEqual(ws.limit.budgetPath, { accountId: ownerId, workspaceId });
    assert.equal(ws.limit.effective.dailyMinor, 50);

    const projectLimit = await setLegacyLimit(runtime, {
      scope: 'project', scopeId: projectId, dailyMinor: 200, monthlyMinor: 200, label: 'project request',
    });
    assert.deepEqual(projectLimit.limit.budgetPath, { accountId: ownerId, workspaceId, projectId });
    assert.equal(projectLimit.limit.requested.dailyMinor, 200);
    assert.equal(projectLimit.limit.effective.dailyMinor, 50, 'the ancestor min is the effective cap');
    assert.equal(projectLimit.limit.dailyMinor, 50, 'the flat legacy field reports the enforced min, not the wider request');
    assert.equal(projectLimit.limit.clamped, true);
    assert.ok(projectLimit.limit.clampedMetrics.includes('dailyMinor'));

    const limits = await request(runtime.app, 'GET', '/api/v1/v7/budget/limits');
    assert.equal(limits.body.limits.length, 2);
    const projectView = limits.body.limits.find((entry) => entry.id === projectLimit.limit.id);
    assert.equal(projectView.dailyMinor, 50);
    assert.equal(projectView.requested.dailyMinor, 200);
    assert.equal(projectView.clamped, true);

    // Estimate 60 > effective 50 -> held.
    const promptId = await submitPrompt(runtime, projectId, 'workspace min clamps the project request');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'waiting', { label: 'prompt held at the effective min' });
    assert.equal(metaOf(promptRow(runtime.db, promptId)).v7SpendingHold?.code, 'budget_exceeded');
    assert.equal(calls, 0);

    // Lower the workspace node via the legacy route (same id): effective becomes 30.
    const lowered = await setLegacyLimit(runtime, {
      id: ws.limit.id, scope: 'workspace', scopeId: workspaceId, dailyMinor: 30, monthlyMinor: 30,
    });
    assert.equal(lowered.limit.id, ws.limit.id);
    assert.equal(lowered.limit.dailyMinor, 30);
    let now = await request(runtime.app, 'GET', '/api/v1/v7/budget/limits');
    let projectNow = now.body.limits.find((entry) => entry.id === projectLimit.limit.id);
    assert.equal(projectNow.dailyMinor, 30, 'the lowered ancestor min is reflected immediately');
    assert.equal(projectNow.requested.dailyMinor, 200);

    // Raise the workspace node to 200: the project effective becomes its own 200
    // and the budget-held prompt is promoted and completes once.
    const raised = await setLegacyLimit(runtime, {
      id: ws.limit.id, scope: 'workspace', scopeId: workspaceId, dailyMinor: 200, monthlyMinor: 200,
    });
    assert.equal(raised.limit.dailyMinor, 200);
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'prompt promoted after the legacy cap was raised' });
    assert.equal(calls, 1, 'exactly one dispatch after promotion');

    now = await request(runtime.app, 'GET', '/api/v1/v7/budget/limits');
    projectNow = now.body.limits.find((entry) => entry.id === projectLimit.limit.id);
    assert.equal(projectNow.effective.dailyMinor, 200);
    assert.equal(projectNow.clamped, false);

    const status = await spendingStatus(runtime);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(status.operations.callCount, 1);
    assert.equal(status.promptReservationCount, 1);

    // The legacy /budget report reads the same unified totals.
    const budget = await request(runtime.app, 'GET', '/api/v1/v7/budget');
    assert.equal(budget.status, 200);
    assert.equal(budget.body.budget.snapshot.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(budget.body.budget.snapshot.totals.amountMinor, 60);
    assert.equal(budget.body.budget.snapshot.scopes.flatMap((scope) => scope.limits).every((entry) => !String(entry.id).startsWith('limit-')), true,
      'snapshot limit facts are reported under the unified budget ids, not raw legacy ledger ids');
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 4. Lowering the cap blocks a queued prompt and a retry attempt.
// ---------------------------------------------------------------------------

test('V7 single spending authority: lowering the cap through the legacy route blocks a queued prompt at its claim', async () => {
  const clock = { now: BASE };
  let calls = 0;
  const ctx = newRuntime({
    clock, autoStartScheduler: false,
    worker: async () => { calls += 1; return { status: 'completed' }; },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const created = await setLegacyLimit(runtime, { ...legacyLimitBody(runtime), dailyMinor: 100, monthlyMinor: 100 });
    const limitId = created.limit.id;
    const promptId = await submitPrompt(runtime, projectId, 'queued before the cap is lowered');
    assert.equal(promptRow(runtime.db, promptId).status, 'queued', 'scheduler is stopped, prompt waits queued');

    // Lower the same unified budget node through the legacy route.
    const lowered = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      id: limitId, scope: 'account', scopeId: runtime.bootstrap.owner.id, dailyMinor: 10, monthlyMinor: 10,
    });
    assert.equal(lowered.status, 201, JSON.stringify(lowered.body));
    assert.equal(lowered.body.limit.id, limitId);
    assert.equal(lowered.body.limit.dailyMinor, 10);

    runtime.scheduler.start();
    await waitFor(() => promptRow(runtime.db, promptId).status === 'waiting', { label: 'queued prompt held at the lowered cap' });
    assert.equal(metaOf(promptRow(runtime.db, promptId)).v7SpendingHold?.code, 'budget_exceeded');
    assert.equal(calls, 0, 'the queued prompt was never dispatched');
    const status = await spendingStatus(runtime);
    assert.equal(status.budgets[0].requested.dailyMinor, 10);
    assert.equal(status.promptReservationCount, 0);
    assert.equal(status.operations.callCount, 0);
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

test('V7 single spending authority: lowering the cap through the legacy route blocks the retry attempt', async () => {
  const clock = { now: BASE };
  let calls = 0;
  const ctx = newRuntime({
    clock, autoStartScheduler: true,
    worker: async () => {
      calls += 1;
      return calls === 1 ? { status: 'failed', error: 'first attempt failed' } : { status: 'completed' };
    },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const created = await setLegacyLimit(runtime, { ...legacyLimitBody(runtime), dailyMinor: 100, monthlyMinor: 100 });
    const promptId = await submitPrompt(runtime, projectId, 'retry after the cap is lowered');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'failed', { label: 'first attempt failed' });
    assert.equal(calls, 1);
    let status = await spendingStatus(runtime);
    assert.equal(status.totals.entryCount, 0, 'the failed attempt released its hold and invented no usage');
    assert.equal(status.promptReservations[0].status, 'released');

    // Lower the cap below the estimate before retrying.
    const lowered = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      id: created.limit.id, scope: 'account', scopeId: runtime.bootstrap.owner.id, dailyMinor: 10, monthlyMinor: 10,
    });
    assert.equal(lowered.status, 201, JSON.stringify(lowered.body));

    const retry = await request(runtime.app, 'POST', `/api/v1/prompts/${promptId}/retry`, { projectId });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    await waitFor(() => promptRow(runtime.db, promptId).status === 'waiting' && promptRow(runtime.db, promptId).attempts === 2,
      { label: 'retry attempt held at the lowered cap' });
    assert.equal(metaOf(promptRow(runtime.db, promptId)).v7SpendingHold?.code, 'budget_exceeded');
    assert.equal(calls, 1, 'the retry never reached the worker');
    status = await spendingStatus(runtime);
    assert.equal(status.promptReservationCount, 1, 'only the released attempt-1 reservation exists');
    assert.equal(status.promptReservations[0].status, 'released');
    assert.equal(status.operations.callCount, 1, 'no attempt-2 reservation was made while over cap');
    assert.equal(status.totals.estimatedMinor ?? 0, 0);
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 5. Night Shift shares the SAME legacy-configured cap.
// ---------------------------------------------------------------------------

const OPEN_WINDOW = Object.freeze({ timezone: 'UTC', startLocal: '00:00', endLocal: '23:59' });
const NS_SESSION_ID = 'w286-night-1';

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

test('V7 single spending authority: a cap set through the LEGACY route is the same cap Night Shift and normal prompts share', async () => {
  const clock = { now: BASE };
  let nsWorkerRuns = 0;
  let normalWorkerRuns = 0;
  const estimator = (run) => {
    let meta = {};
    try { meta = JSON.parse(run.metadata_json ?? '{}'); } catch { meta = {}; }
    if (meta?.nightShift) return null; // fall through to the owner-confirmed task bound (50)
    return { pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0, category: 'prompt', source: 'w286-test' };
  };
  const ctx = newRuntime({
    clock, autoStartScheduler: false,
    worker: async (run) => {
      let meta = {};
      try { meta = JSON.parse(run.metadata_json ?? '{}'); } catch { meta = {}; }
      if (meta?.nightShift) nsWorkerRuns += 1; else normalWorkerRuns += 1;
      return { status: 'completed' };
    },
    extra: {
      v7PromptCostEstimator: estimator,
      v7NightShiftHostReadiness: () => ({
        checkedAt: iso(clock.now), hostId: 'w286-test-host',
        checks: ['awake', 'power', 'disk', 'runtime'].map((name) => ({ name, ok: true })),
      }),
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    // Shared parent cap 80 configured through the LEGACY route.
    const legacyParent = await setLegacyLimit(runtime, {
      ...legacyLimitBody(runtime), dailyMinor: 80, monthlyMinor: 80, label: 'legacy shared parent cap',
    });
    assert.equal(legacyParent.authority, 'unified');
    assert.deepEqual(legacyParent.limit.budgetPath, { accountId: runtime.bootstrap.owner.id });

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
    assert.equal(status.budgets.length, 2, 'legacy-configured parent node + one overnight_session budget node');
    const parentNode = status.budgets.find((entry) => entry.id === legacyParent.limit.id);
    assert.ok(parentNode, 'the legacy-configured account cap became the unified parent budget');
    assert.deepEqual(parentNode.path, { accountId: runtime.bootstrap.owner.id });
    const sessionNode = status.budgets.find((entry) => entry.path?.overnightSessionId === NS_SESSION_ID);
    assert.ok(sessionNode, 'the Night Shift session maxSpendMinor is a hierarchy node under the same parent');
    assert.equal(sessionNode.requested.dailyMinor, 100);
    assert.equal(sessionNode.effective.dailyMinor, 80, 'the legacy-configured parent clamps the session cap');
    assert.ok(sessionNode.clampedMetrics.includes('dailyMinor'));
    assert.equal(sessionNode.parentId, legacyParent.limit.id, 'the session node descends from the LEGACY-configured cap node');
    assert.equal(status.promptReservationCount, 1, 'exactly ONE authority hold for the NS prompt attempt');
    assert.equal(status.promptReservations[0].channel, 'night_shift');
    assert.equal(status.operations.callCount, 1);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 50);

    // A normal prompt shares the same cap: 50 used + 60 estimate > 80.
    const normalId = await submitPrompt(runtime, projectId, 'normal prompt shares the legacy-configured cap');
    await waitFor(() => promptRow(runtime.db, normalId).status === 'waiting', { label: 'normal prompt held by the shared cap' });
    assert.equal(metaOf(promptRow(runtime.db, normalId)).v7SpendingHold?.code, 'budget_exceeded');
    assert.equal(normalWorkerRuns, 0, 'the held normal prompt never reached the worker');

    // Raise the same legacy-configured cap to 200 -> the session node is capped by
    // its own requested 100 and the held normal prompt completes (50 + 60 = 110).
    await setLegacyLimit(runtime, {
      id: legacyParent.limit.id, ...legacyLimitBody(runtime), dailyMinor: 200, monthlyMinor: 200,
    });
    await waitFor(() => promptRow(runtime.db, normalId).status === 'completed', { label: 'normal prompt completed after the legacy cap was raised' });
    assert.equal(normalWorkerRuns, 1);
    status = await spendingStatus(runtime);
    const raisedSession = status.budgets.find((entry) => entry.path?.overnightSessionId === NS_SESSION_ID);
    assert.equal(raisedSession.effective.dailyMinor, 100, 'raising the parent restores the session cap, never above it');
    assert.equal(raisedSession.clampedMetrics.includes('dailyMinor'), false);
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
// 6. Tampered unified state: legacy routes + prompt gate fail closed (503).
// ---------------------------------------------------------------------------

test('V7 single spending authority: a tampered unified state returns 503 through the legacy budget routes and holds the prompt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w286-tamper-'));
  const clock = { now: BASE };
  let ctxA = null;
  let ctxB = null;
  let calls = 0;
  try {
    ctxA = newRuntime({ dir, clock, autoStartScheduler: false, extra: { v7PromptCostEstimator: fixedEstimate(60) } });
    const projectId = await createProject(ctxA.runtime);
    const created = await setLegacyLimit(ctxA.runtime, legacyLimitBody(ctxA.runtime));
    assert.equal(created.authority, 'unified');
    const rawRow = ctxA.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY);
    assert.ok(rawRow, 'the legacy-configured cap persisted in the unified state row');
    const envelope = JSON.parse(rawRow.value_json);
    const state = JSON.parse(envelope.payload.authority);
    assert.equal(state.budgets.length, 1);
    // Tamper the cap amount, keep the old digest.
    state.budgets[0].dailyMinor = 9999;
    const tampered = JSON.parse(JSON.stringify(envelope));
    tampered.payload.authority = JSON.stringify(state);
    ctxA.runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(tampered), V7_SPENDING_STATE_KEY);
    ctxA.runtime.db.close();
    ctxA.runtime = null;

    ctxB = newRuntime({
      dir, dbPath: ctxA.dbPath, clock, autoStartScheduler: true,
      worker: async () => { calls += 1; return { status: 'completed' }; },
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    const budget = await request(ctxB.runtime.app, 'GET', '/api/v1/v7/budget');
    assert.equal(budget.status, 503, JSON.stringify(budget.body));
    assert.equal(budget.body.code, 'v7/spending-state-unreadable');
    const limits = await request(ctxB.runtime.app, 'GET', '/api/v1/v7/budget/limits');
    assert.equal(limits.status, 503);
    assert.equal(limits.body.code, 'v7/spending-state-unreadable');
    const write = await request(ctxB.runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      ...legacyLimitBody(ctxB.runtime), dailyMinor: 10, monthlyMinor: 10,
    });
    assert.equal(write.status, 503, 'a legacy config write must not accept or rewrite tampered state');
    assert.equal(write.body.code, 'v7/spending-state-unreadable');
    const statusRoute = await request(ctxB.runtime.app, 'GET', '/api/v1/v7/status');
    assert.equal(statusRoute.status, 503, 'the unified status report fails closed too');

    const promptId = await submitPrompt(ctxB.runtime, projectId, 'must not dispatch on tampered unified state');
    await waitFor(() => promptRow(ctxB.runtime.db, promptId).status === 'waiting', { label: 'prompt held under tampered state' });
    assert.equal(metaOf(promptRow(ctxB.runtime.db, promptId)).v7SpendingHold?.code, 'v7/spending-state-unreadable');
    assert.equal(calls, 0, 'no worker dispatch on tampered state');
    const after = JSON.parse(ctxB.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY).value_json);
    assert.equal(after.digest.hex, tampered.digest.hex, 'the tampered row is left as found, never silently rewritten');
  } finally {
    try { if (ctxB?.runtime) await ctxB.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { ctxB?.runtime?.db?.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. Persistence across restart: the legacy-configured cap survives as unified.
// ---------------------------------------------------------------------------

test('V7 single spending authority: a cap configured through the legacy route persists across a restart as the unified budget (and its usage counts)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w286-restart-'));
  const clock = { now: BASE };
  let calls = 0;
  let ctxA = null;
  let ctxB = null;
  try {
    ctxA = newRuntime({ dir, clock, autoStartScheduler: false, extra: { v7PromptCostEstimator: fixedEstimate(60) } });
    const projectId = await createProject(ctxA.runtime);
    const created = await setLegacyLimit(ctxA.runtime, { ...legacyLimitBody(ctxA.runtime), dailyMinor: 100, monthlyMinor: 100 });
    const limitId = created.limit.id;
    assert.equal(ctxA.runtime.v7Runtime.budget.limits().limits.length, 0);
    ctxA.runtime.db.close();
    ctxA.runtime = null;

    ctxB = newRuntime({
      dir, dbPath: ctxA.dbPath, clock, autoStartScheduler: true,
      worker: async () => { calls += 1; return { status: 'completed' }; },
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    const limits = await request(ctxB.runtime.app, 'GET', '/api/v1/v7/budget/limits');
    assert.equal(limits.status, 200);
    assert.equal(limits.body.authority, 'unified');
    assert.equal(limits.body.limits.length, 1);
    assert.equal(limits.body.limits[0].id, limitId);
    assert.equal(limits.body.limits[0].requested.dailyMinor, 100);
    assert.equal(ctxB.runtime.v7Runtime.budget.limits().limits.length, 0, 'still no legacy ledger cap after restart');
    assert.equal(ctxB.runtime.v7Spending.listBudgets().length, 1);

    // First prompt (60) fits and completes; the persisted cap + usage hold the second (60 + 60 > 100).
    const first = await submitPrompt(ctxB.runtime, projectId, 'first prompt after restart');
    await waitFor(() => promptRow(ctxB.runtime.db, first).status === 'completed', { label: 'first prompt completed after restart' });
    assert.equal(calls, 1);
    const second = await submitPrompt(ctxB.runtime, projectId, 'second prompt exceeds the persisted cap');
    await waitFor(() => promptRow(ctxB.runtime.db, second).status === 'waiting', { label: 'second prompt held by the persisted cap' });
    assert.equal(metaOf(promptRow(ctxB.runtime.db, second)).v7SpendingHold?.code, 'budget_exceeded');
    assert.equal(calls, 1, 'second prompt never dispatched');

    const status = await spendingStatus(ctxB.runtime);
    assert.equal(status.promptReservationCount, 1);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(status.budgets.length, 1);
    assert.equal(status.budgets[0].id, limitId);
  } finally {
    try { if (ctxB?.runtime) await ctxB.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { ctxA?.runtime?.db?.close(); } catch { /* closed */ }
    try { ctxB?.runtime?.db?.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 8. Both SHALL_V7_UNIFIED_SPENDING and SHALL_V7_BUDGET_ENFORCEMENT ON:
//    exactly one reservation/hold, never two.
// ---------------------------------------------------------------------------

test('V7 single spending authority: with both spending flags ON there is exactly ONE hold/reservation — the legacy ledger never reserves', async () => {
  const clock = { now: BASE };
  let calls = 0;
  const ctx = newRuntime({
    clock, autoStartScheduler: true,
    worker: async () => { calls += 1; return { status: 'completed' }; },
    extra: { v7BudgetEnforcement: true, v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const created = await setLegacyLimit(runtime, { ...legacyLimitBody(runtime), dailyMinor: 50, monthlyMinor: 50 });
    assert.equal(created.authority, 'unified');
    assert.equal(runtime.v7Runtime.budget.limits().limits.length, 0, 'no second cap in the legacy ledger');

    const promptId = await submitPrompt(runtime, projectId, 'both flags on: cap configured via legacy route');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'waiting', { label: 'held prompt with both flags ON' });
    let meta = metaOf(promptRow(runtime.db, promptId));
    assert.equal(meta.v7SpendingHold?.code, 'budget_exceeded', 'the unified hold marker is used');
    assert.equal(meta.v7BudgetHold, undefined, 'the legacy gate is disabled when unified is ON — no second hold marker');
    assert.equal(calls, 0);
    assert.equal(runtime.v7Runtime.budget.outstanding().outstanding.length, 0, 'the legacy ledger holds nothing');
    assert.equal(runtime.v7Runtime.enforcementStatus().budget.promptReservationCount, 0, 'the legacy gate recorded no reservation');
    assert.equal((await spendingStatus(runtime)).operations.callCount, 0);

    // Raise the cap via the legacy route -> the same prompt completes with ONE reservation.
    await setLegacyLimit(runtime, { id: created.limit.id, ...legacyLimitBody(runtime), dailyMinor: 100, monthlyMinor: 100 });
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'prompt completed after raising the cap' });
    assert.equal(calls, 1);
    meta = metaOf(promptRow(runtime.db, promptId));
    assert.equal(meta.v7BudgetHold, undefined);
    const status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 1, 'exactly one authority call for the attempt');
    assert.equal(status.promptReservationCount, 1);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(runtime.v7Runtime.ledger.listReservations().length, 0, 'the legacy ledger never reserved');
    assert.equal(runtime.v7Runtime.ledger.usageEntries().length, 0, 'the legacy ledger has no usage');
    assert.equal(runtime.v7Runtime.enforcementStatus().budget.promptReservationCount, 0);
    assert.equal(promptRow(runtime.db, promptId).attempts, 2,
      'one denied claim (attempt 1, held) then one funded claim (attempt 2) — still ONE reservation');
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 9. Legacy hold-model mutations are refused with actionable codes; reads are
//    unified; unmappable flat scopes are refused and nothing is stored.
// ---------------------------------------------------------------------------

test('V7 single spending authority: legacy hold-model mutations are refused with 409 v7/budget-authority-unified, unmappable scopes with 400, reads stay unified', async () => {
  const clock = { now: BASE };
  const ctx = newRuntime({ clock, autoStartScheduler: false, extra: { v7PromptCostEstimator: fixedEstimate(60) } });
  try {
    const { runtime } = ctx;
    await createProject(runtime);
    const created = await setLegacyLimit(runtime, { ...legacyLimitBody(runtime), dailyMinor: 100, monthlyMinor: 100 });
    const limitId = created.limit.id;
    const revisionBefore = (await spendingStatus(runtime)).revision;

    const refused = [
      ['POST', '/api/v1/v7/budget/preflight', {}],
      ['POST', '/api/v1/v7/budget/reservations', { scope: { accountId: runtime.bootstrap.owner.id }, estimatedMaxMinor: 10 }],
      ['POST', '/api/v1/v7/budget/reservations/res-1/reconcile', { actual: { amountMinor: 1 } }],
      ['POST', '/api/v1/v7/budget/reservations/res-1/release', { reason: 'x' }],
      ['POST', '/api/v1/v7/budget/quarantine', {}],
      ['POST', '/api/v1/v7/budget/unknown/usage-1/resolve', { kind: 'measured', amountMinor: 1 }],
      ['POST', '/api/v1/v7/budget/unattended-profiles', { id: 'p1', additionalPaidLimitMinor: 10 }],
      ['POST', '/api/v1/v7/budget/billing-permissions', { scope: 'account', scopeId: runtime.bootstrap.owner.id, expiresAt: iso(BASE + 60000) }],
      ['POST', '/api/v1/v7/budget/billing-permissions/perm-1/revoke', {}],
    ];
    for (const [method, path, body] of refused) {
      const res = await request(runtime.app, method, path, body);
      assert.equal(res.status, 409, `${method} ${path} must be refused: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, 'v7/budget-authority-unified', `${method} ${path} code`);
      assert.equal(res.body.authority, 'unified');
      assert.equal(typeof res.body.error, 'string');
      assert.match(res.body.error, /SHALL_V7_UNIFIED_SPENDING=1/);
    }
    // The quarantine/unknown rejection points at the unified route.
    const q = await request(runtime.app, 'POST', '/api/v1/v7/budget/quarantine', {});
    assert.equal(q.body.use, 'POST /api/v1/v7/spending/quarantine');

    // Delete of a unified budget is refused (no delete operation in the pure authority).
    for (const path of [`/api/v1/v7/budget/limits/${limitId}`, `/api/v1/v7/budget/limits/${limitId}/remove`]) {
      const del = await request(runtime.app, path.endsWith('/remove') ? 'POST' : 'DELETE', path, path.endsWith('/remove') ? {} : undefined);
      assert.equal(del.status, 409, JSON.stringify(del.body));
      assert.equal(del.body.code, 'v7/budget-legacy-remove-unsupported');
      assert.equal(del.body.use, 'POST /api/v1/v7/spending/budgets');
    }

    // Deeper flat legacy scopes cannot be placed in the strict unified hierarchy.
    for (const [scope, scopeId] of [['team', 'team-x'], ['overnight_session', 'sess-x']]) {
      const res = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
        scope, scopeId, dailyMinor: 10, monthlyMinor: 10,
      });
      assert.equal(res.status, 400, JSON.stringify(res.body));
      assert.equal(res.body.code, 'v7/budget-legacy-scope-unsupported');
      assert.match(res.body.error, /spending\/budgets/);
    }

    // Nothing was written by any refused call; reads stay on the unified state.
    const status = await spendingStatus(runtime);
    assert.equal(status.revision, revisionBefore, 'refused legacy mutations changed nothing');
    assert.equal(status.budgets.length, 1);
    assert.equal(runtime.v7Runtime.budget.limits().limits.length, 0, 'legacy ledger has no limits');
    assert.equal(runtime.v7Runtime.budget.outstanding().outstanding.length, 0);
    assert.equal(runtime.v7Runtime.ledger.listUnattendedProfiles().some((profile) => profile.id === 'p1'), false,
      'the refused legacy unattended profile was not created');
    assert.equal(runtime.v7Runtime.ledger.listBillingPermissions().length, 0);

    const outstanding = await request(runtime.app, 'GET', '/api/v1/v7/budget/outstanding');
    assert.equal(outstanding.status, 200);
    assert.equal(outstanding.body.authority, 'unified');
    assert.deepEqual(outstanding.body.outstanding, []);
  } finally {
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 300 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 10. Pre-existing legacy limits are NOT silently bypassed: the claim fails
//     closed with an actionable code until the owner removes them.
// ---------------------------------------------------------------------------

test('V7 single spending authority: a pre-existing legacy-ledger cap fails closed at claim (legacy_budget_limit_unmigrated) until removed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w286-unmigrated-'));
  const clock = { now: BASE };
  let calls = 0;
  let ctxA = null;
  let ctxB = null;
  try {
    // Configure a cap while unified is OFF -> it lives only in the legacy ledger.
    ctxA = newRuntime({ dir, clock, unified: false, autoStartScheduler: false, extra: { v7PromptCostEstimator: fixedEstimate(60) } });
    const projectId = await createProject(ctxA.runtime);
    const legacyCreated = await request(ctxA.runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'account', scopeId: ctxA.runtime.bootstrap.owner.id, dailyMinor: 50, monthlyMinor: 50,
    });
    assert.equal(legacyCreated.status, 201, JSON.stringify(legacyCreated.body));
    const legacyId = legacyCreated.body.limit.id;
    assert.equal(ctxA.runtime.v7Runtime.budget.limits().limits.length, 1);
    ctxA.runtime.db.close();
    ctxA.runtime = null;

    // Boot the same DB with unified ON: the legacy cap was never imported, so
    // the unified claim must fail closed rather than bypass it.
    ctxB = newRuntime({
      dir, dbPath: ctxA.dbPath, clock, autoStartScheduler: true,
      worker: async () => { calls += 1; return { status: 'completed' }; },
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    assert.equal(ctxB.runtime.v7Runtime.budget.limits().limits.length, 1, 'the pre-existing legacy cap is still stored');
    const listed = await request(ctxB.runtime.app, 'GET', '/api/v1/v7/budget/limits');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.authority, 'unified');
    assert.equal(listed.body.limits.length, 0, 'unified budgets are empty (no silent migration)');
    assert.equal(listed.body.unmigratedLegacyLimits?.length, 1, 'the unmigrated legacy cap is visible, not hidden');
    assert.equal(listed.body.unmigratedLegacyLimits[0].id, legacyId);
    const budget = await request(ctxB.runtime.app, 'GET', '/api/v1/v7/budget');
    assert.equal(budget.body.budget.unmigratedLegacyLimits?.count, 1);
    assert.equal(budget.body.budget.unmigratedLegacyLimits?.code, 'legacy_budget_limit_unmigrated');

    const promptId = await submitPrompt(ctxB.runtime, projectId, 'must not bypass a pre-existing legacy cap');
    await waitFor(() => promptRow(ctxB.runtime.db, promptId).status === 'waiting', { label: 'prompt held by the unmigrated-legacy-cap guard' });
    assert.equal(metaOf(promptRow(ctxB.runtime.db, promptId)).v7SpendingHold?.code, 'legacy_budget_limit_unmigrated');
    assert.equal(calls, 0, 'the prompt never dispatched while an unmigrated legacy cap exists');
    assert.equal((await spendingStatus(ctxB.runtime)).promptReservationCount, 0);

    // Removing the legacy-ledger limit (removal only reduces a cap; the unified
    // state is untouched) releases the guard and the same prompt completes.
    const removed = await request(ctxB.runtime.app, 'DELETE', `/api/v1/v7/budget/limits/${legacyId}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.removed, true);
    assert.equal(removed.body.authority, 'legacy');
    assert.equal(ctxB.runtime.v7Runtime.budget.limits().limits.length, 0);
    await waitFor(() => promptRow(ctxB.runtime.db, promptId).status === 'completed', { label: 'prompt promoted after the legacy cap was removed' });
    assert.equal(calls, 1);
    assert.equal((await spendingStatus(ctxB.runtime)).budgets.length, 0, 'no cap exists in the unified authority — the prompt ran unbounded after explicit removal');

    const listedAfter = await request(ctxB.runtime.app, 'GET', '/api/v1/v7/budget/limits');
    assert.equal(listedAfter.body.unmigratedLegacyLimits, undefined);
  } finally {
    try { if (ctxB?.runtime) await ctxB.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { ctxA?.runtime?.db?.close(); } catch { /* closed */ }
    try { ctxB?.runtime?.db?.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 11. Readiness budget observation reflects the unified authority when ON.
// ---------------------------------------------------------------------------

test('V7 single spending authority: readiness observes the unified outstanding reservation (spending_reservation), not the legacy ledger, when ON', async () => {
  const clock = { now: BASE };
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  let started = 0;
  const ctx = newRuntime({
    clock, autoStartScheduler: true,
    worker: async () => { started += 1; await gate; return { status: 'completed' }; },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const created = await setLegacyLimit(runtime, { ...legacyLimitBody(runtime), dailyMinor: 100, monthlyMinor: 100 });
    assert.equal(created.authority, 'unified');
    const promptId = await submitPrompt(runtime, projectId, 'readiness shows the unified outstanding reservation');
    await waitFor(() => started === 1, { label: 'worker claimed the prompt (unified reservation exists)' });
    const status = await spendingStatus(runtime);
    assert.equal(status.outstandingCalls.length, 1);
    const reservationId = status.outstandingCalls[0].reservationId;

    const res = await request(runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const readiness = res.body.readiness;
    const active = Array.isArray(readiness.activeLeases) ? readiness.activeLeases : [];
    assert.ok(active.some((lease) => lease.kind === 'spending_reservation' && lease.id === `spending:${reservationId}`),
      'readiness leases include the unified outstanding reservation');
    assert.equal(active.some((lease) => lease.kind === 'budget_reservation'), false,
      'the legacy ledger is not the budget observation while unified is ON');
    const leasesCheck = (readiness.checks ?? []).find((check) => check.id === 'leases');
    assert.notEqual(leasesCheck?.status, 'Disabled');
  } finally {
    release?.(undefined);
    try { await ctx.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeCtx(ctx);
  }
});

// V7.1 P0-04 / SW-377 — direct POST /api/v1/execute/:workItemId must use the
// ONE unified SpendingAuthority when SHALL_V7_UNIFIED_SPENDING is on: reserve
// before the provider runner, settle measured on success, release on failure,
// deny with zero runner calls/effects at the cap and emit content-free audit
// rows. With the flag OFF the legacy direct-execute flow is unchanged.
//
// Temp-only fixtures: a fresh mkdtemp dataDir + SQLite file through all
// migrations, fixed clock, injected deterministic estimator/actual/runner. No
// provider, model, paid API or real user data is touched.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { createExecutionContext } from '../../../packages/shall-execute/src/context.js';
import { EGRESS_OUTBOUND_CHANNELS } from '../../../packages/shall-product/src/egressPolicy.js';

const BASE = Date.parse('2026-12-23T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ONES = Object.freeze({});

const FLAG_ENV = Object.freeze({
  SHALL_V7_UNIFIED_SPENDING: undefined,
  SHALL_V7_BUDGET_ENFORCEMENT: undefined,
  SHALL_V7_BOUNDARY_FACADE: undefined,
  SHALL_V7_EXECUTION_POLICY: undefined,
  SHALL_V7_EGRESS_ENFORCEMENT: undefined,
  SHALL_V7_HARDWARE_ENFORCEMENT: undefined,
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: undefined,
  SHALL_API_TOKEN: undefined,
});

// Node's test bootstraps tests sequentially in one process; clear ambient
// flags for the whole file and restore afterwards.
const savedEnv = {};
for (const key of Object.keys(FLAG_ENV)) savedEnv[key] = process.env[key];
for (const key of Object.keys(FLAG_ENV)) delete process.env[key];
process.on('exit', () => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
});

async function request(app, method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) {
    init.headers['content-type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { res, status: res.status, body: json };
}

function fixedEstimate(estimatedMaxMinor, extra = {}) {
  return () => ({
    pricing: 'fixed', estimatedMaxMinor, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
    category: 'prompt', source: 'sw377-test', ...extra,
  });
}

function newRuntime({
  dir = null, dbPath = null, clock = { now: BASE }, unified = true, facade = false,
  estimator = fixedEstimate(60), actual = null, executionRunner = null, extra = {},
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-sw377-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'sw377.db');
  const runtime = createApp({
    dbPath: effectiveDbPath, dataDir: effectiveDir, autoStartScheduler: false, v7WatchdogTickMs: 0,
    v7Now: () => clock.now, v7HostResourceFacts: () => ONES,
    v7UnifiedSpending: unified, v7BudgetEnforcement: false, v7BoundaryFacade: facade,
    v7ExecutionPolicy: false, v7EgressEnforcement: false, v7HardwareEnforcement: false,
    v7WatchdogAdmissionBlock: false,
    ...(facade ? { v7EgressRegion: 'test-region' } : {}),
    ...(estimator ? { v7PromptCostEstimator: estimator } : {}),
    ...(actual ? { v7PromptCostActual: actual } : {}),
    ...(executionRunner ? { executionRunner } : {}),
    ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: effectiveDbPath, clock };
}

function closeCtx(ctx) {
  try { ctx?.runtime?.db?.close(); } catch { /* closed */ }
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function createProject(runtime, name = 'SW377 direct execute project') {
  const res = await request(runtime.app, 'POST', '/api/v1/projects', {
    name, workspaceId: runtime.bootstrap.workspaceId,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.project.id;
}

async function setBudget(runtime, dailyMinor, monthlyMinor = dailyMinor) {
  const res = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', {
    path: { accountId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId },
    dailyMinor, monthlyMinor,
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.budget;
}

async function spendingStatus(runtime) {
  const res = await request(runtime.app, 'GET', '/api/v1/v7/spending/status');
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body.spending;
}

function auditRows(runtime, action) {
  return runtime.db.prepare('SELECT payload_json FROM audit_events WHERE action = ? ORDER BY rowid').all(action)
    .map((row) => JSON.parse(row.payload_json));
}

async function seedWorkItem(runtime, projectId, promptText) {
  const initiative = await request(runtime.app, 'POST', '/api/v1/initiatives', { projectId, promptText });
  assert.equal(initiative.status, 201, JSON.stringify(initiative.body));
  return initiative.body.id;
}

function seedRepo(runtime, projectId) {
  const repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'shall-sw377-repo-')));
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'sw377@example.invalid'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'SW377 Test'], { cwd: repoDir });
  writeFileSync(join(repoDir, 'README.md'), '# sw377 fixture\n');
  execFileSync('git', ['add', 'README.md'], { cwd: repoDir });
  execFileSync('git', ['commit', '-qm', 'sw377 fixture'], { cwd: repoDir });
  const repoId = `repo_sw377_${Math.random().toString(36).slice(2, 10)}`;
  runtime.db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
    VALUES (?, ?, 'local', 'sw377 fixture', 'local://sw377', 'main', ?)`).run(repoId, projectId, repoDir);
  runtime.db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();
  return repoDir;
}

function repoCleanup(repoDir) {
  try { if (repoDir) rmSync(repoDir, { recursive: true, force: true }); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// 1. Unified ON (facade OFF): cap denial has zero runner/context/checkpoint
//    effects, keeps budget state unchanged and audits the denial content-free.
// ---------------------------------------------------------------------------

test('SW-377 direct execute: with unified spending ON a 1-minor cap denies before the runner with zero effects and a content-free spending audit row', async () => {
  const clock = { now: BASE };
  const calls = [];
  const CANARY = 'SW377-DENY-CANARY private work item description';
  const ctx = newRuntime({
    clock, estimator: fixedEstimate(60),
    executionRunner: async () => { calls.push(1); return { output: 'must not run', exitCode: 0, durationMs: 1 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, 1, 1);
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, CANARY);

    const res = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'budget_exceeded', JSON.stringify(res.body));
    assert.equal(res.body.status, 'blocked');
    assert.equal(calls.length, 0, 'the provider runner is never called');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM checkpoints').get().c, 0, 'no checkpoint row');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM execution_contexts').get().c, 0, 'no execution context row');
    assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action = 'execution.dispatched'").get().c, 0);

    const status = await spendingStatus(runtime);
    assert.equal(status.enabled, true);
    assert.equal(status.operations.callCount, 0, 'a denied reserve commits no authority call');
    assert.equal(status.operations.receiptCount, 0);
    assert.equal(status.promptReservationCount, 0);
    assert.equal(status.executionReservationCount, 0);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 0);
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 1);
    const reservations = await request(runtime.app, 'GET', '/api/v1/v7/spending/reservations');
    assert.equal(reservations.status, 200);
    assert.equal(reservations.body.reservations.length, 0);

    const blocked = auditRows(runtime, 'v7.admission_blocked').filter((payload) => payload.kind === 'spending');
    assert.ok(blocked.length >= 1, 'the unified spending denial is written to audit_events');
    for (const payload of blocked) {
      assert.equal(payload.code, 'budget_exceeded');
      assert.equal(payload.workItemId, workItemId);
      assert.equal(payload.projectId, projectId);
      assert.equal(payload.amountMinor, 60);
      assert.ok('reservationId' in payload, 'reservationId field is present');
    }
    const allAudit = JSON.stringify(runtime.db.prepare('SELECT payload_json FROM audit_events').all());
    assert.equal(allAudit.includes(CANARY), false, 'the audit payload is content-free');
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 2. Unified ON: reserve before dispatch, settle at the measured actual,
//    reflect it in budget/receipt/reservation/audit, refuse a settled replay.
// ---------------------------------------------------------------------------

test('SW-377 direct execute: reserves before the runner, settles once at the measured actual (released hold unused) and a settled execution-id replay never runs or charges again', async () => {
  const clock = { now: BASE };
  const calls = [];
  let actualCalls = 0;
  const ctx = newRuntime({
    clock, estimator: fixedEstimate(60),
    actual: () => { actualCalls += 1; return { kind: 'measured', amountMinor: 25, tokens: 7, timeMs: 11 }; },
    executionRunner: async () => { calls.push(1); return { output: 'measured direct output', exitCode: 0, durationMs: 5 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, 200, 200);
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 measured direct work item');

    const res = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.status, 'completed');
    assert.equal(calls.length, 1, 'runner invoked exactly once');
    assert.equal(actualCalls, 1, 'the actual seam was consulted once');
    assert.equal(typeof res.body.executionId, 'string');
    const executionId = res.body.executionId;
    assert.equal(res.body.spending?.kind, 'measured');
    assert.equal(res.body.spending?.amountMinor, 25);

    const status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 1);
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.promptReservationCount, 0);
    assert.equal(status.executionReservationCount, 1);
    assert.equal(status.outstandingExecutionReservationCount, 0);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 25, 'budget usage reflects the actual, not the 60 estimate');
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 175);
    assert.equal(status.outstanding.amountMinor, 0);
    const record = status.executionReservations.find((entry) => entry.executionId === executionId);
    assert.ok(record, 'the direct execution reservation is listed');
    assert.equal(record.status, 'settled');
    assert.equal(record.workItemId, workItemId);
    assert.equal(record.projectId, projectId);
    assert.equal(record.receiptId, res.body.spending.receiptId);

    const reservations = await request(runtime.app, 'GET', '/api/v1/v7/spending/reservations');
    assert.equal(reservations.status, 200);
    const reservation = reservations.body.reservations.find((entry) => entry.id === record.reservationId);
    assert.ok(reservation);
    assert.equal(reservation.status, 'settled');
    assert.equal(reservation.executionId, executionId);
    assert.equal(reservation.workItemId, workItemId);
    assert.equal(reservation.promptRunId, null);
    assert.equal(reservation.reserved.amountMinor, 60, 'the bounded maximum was held before dispatch');
    assert.equal(reservations.body.executionReservations.length, 1);

    const receipts = await request(runtime.app, 'GET', '/api/v1/v7/spending/receipts');
    assert.equal(receipts.status, 200);
    const receipt = receipts.body.receipts.find((entry) => entry.reservationId === record.reservationId);
    assert.ok(receipt);
    assert.equal(receipt.kind, 'measured');
    assert.equal(receipt.amountMinor, 25);
    assert.equal(receipt.released.amountMinor, 35);
    assert.equal(receipt.channel, 'manual');
    assert.equal(receipt.category, 'prompt');
    assert.equal(receipt.operationId, `execution:${executionId}`);

    const reservedAudit = auditRows(runtime, 'v7.spending.reserved').filter((payload) => payload.executionId === executionId);
    assert.equal(reservedAudit.length, 1);
    assert.equal(reservedAudit[0].reservationId, record.reservationId);
    assert.equal(reservedAudit[0].amountMinor, 60);
    const settledAudit = auditRows(runtime, 'v7.spending.settled').filter((payload) => payload.executionId === executionId);
    assert.equal(settledAudit.length, 1);
    assert.equal(settledAudit[0].code, 'measured');
    assert.equal(settledAudit[0].amountMinor, 25);
    assert.equal(settledAudit[0].receiptId, res.body.spending.receiptId);

    // Replay the exact same execution identity: refused, no runner, no extra charge.
    const replayCtx = createExecutionContext(runtime.db, {
      projectId, executionId, mode: 'execute',
    }, { ownerId: runtime.bootstrap.owner.id });
    const replay = await runtime.executor.dispatch({
      workItemId, provider: 'codex', category: 'B', context: replayCtx, environmentMode: 'legacy', directExecute: true,
    });
    assert.equal(replay.status, 'blocked');
    assert.equal(replay.code, 'spending_already_settled');
    assert.equal(calls.length, 1, 'replay never invokes the runner');
    const afterReplay = await spendingStatus(runtime);
    assert.equal(afterReplay.operations.callCount, 1);
    assert.equal(afterReplay.operations.receiptCount, 1);
    assert.equal(afterReplay.budgets[0].windows.daily.amountMinor.used, 25);

    // Restart persistence: the settled execution mapping and its replay
    // refusal survive reloading the sha256 state envelope from SQLite.
    runtime.db.close();
    const reopened = newRuntime({
      dir: ctx.dir, dbPath: ctx.dbPath, clock, estimator: fixedEstimate(60),
      executionRunner: async () => { calls.push(1); return { output: 'must not run after restart', exitCode: 0, durationMs: 1 }; },
    });
    ctx.runtime = reopened.runtime;
    const restarted = await spendingStatus(reopened.runtime);
    assert.equal(restarted.executionReservationCount, 1, 'the execution reservation mapping reloads from the persisted state');
    assert.equal(restarted.executionReservations[0].status, 'settled');
    assert.equal(restarted.executionReservations[0].executionId, executionId);
    assert.equal(restarted.budgets[0].windows.daily.amountMinor.used, 25);
    const restartCtx = createExecutionContext(reopened.runtime.db, {
      projectId, executionId, mode: 'execute',
    }, { ownerId: reopened.runtime.bootstrap.owner.id });
    const afterRestart = await reopened.runtime.executor.dispatch({
      workItemId, provider: 'codex', category: 'B', context: restartCtx, environmentMode: 'legacy', directExecute: true,
    });
    assert.equal(afterRestart.status, 'blocked');
    assert.equal(afterRestart.code, 'spending_already_settled');
    assert.equal(calls.length, 1, 'a replay after restart never invokes the runner');
    const afterRestartStatus = await spendingStatus(reopened.runtime);
    assert.equal(afterRestartStatus.operations.callCount, 1);
    assert.equal(afterRestartStatus.operations.receiptCount, 1);
    assert.equal(afterRestartStatus.budgets[0].windows.daily.amountMinor.used, 25);
    const allAudit = JSON.stringify(reopened.runtime.db.prepare('SELECT payload_json FROM audit_events').all());
    assert.equal(allAudit.includes('SW377 measured direct work item'), false, 'audit rows stay content-free');
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 3. Failed runner releases the entire hold (no invented usage) and its
//    released execution identity is refused on replay.
// ---------------------------------------------------------------------------

test('SW-377 direct execute: a failed runner releases the whole reservation without inventing usage, and replaying that identity is refused with zero runner calls', async () => {
  const clock = { now: BASE };
  const calls = [];
  const ctx = newRuntime({
    clock, estimator: fixedEstimate(60),
    executionRunner: async () => { calls.push(1); return { output: 'boom', exitCode: 1, durationMs: 2 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, 200, 200);
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 failed direct work item');

    const res = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(res.status, 500, JSON.stringify(res.body));
    assert.equal(res.body.status, 'failed');
    assert.equal(calls.length, 1);
    const executionId = res.body.executionId;

    const status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 1, 'one reservation call happened');
    assert.equal(status.operations.receiptCount, 0, 'a failed execution writes no settlement receipt');
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 0, 'no invented usage for a failed run');
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 200);
    assert.equal(status.outstanding.amountMinor, 0, 'the whole hold is released');
    const record = status.executionReservations.find((entry) => entry.executionId === executionId);
    assert.equal(record.status, 'released');
    assert.equal(status.executionReservations.length, 1);
    assert.equal(status.promptReservationCount, 0);
    const reservation = (await request(runtime.app, 'GET', '/api/v1/v7/spending/reservations')).body.reservations
      .find((entry) => entry.id === record.reservationId);
    assert.equal(reservation.status, 'released');
    const releasedAudit = auditRows(runtime, 'v7.spending.released').filter((payload) => payload.executionId === executionId);
    assert.equal(releasedAudit.length, 1);
    assert.equal(releasedAudit[0].amountMinor, 0);
    assert.equal(releasedAudit[0].reservedAmountMinor, 60);

    const replayCtx = createExecutionContext(runtime.db, {
      projectId, executionId, mode: 'execute',
    }, { ownerId: runtime.bootstrap.owner.id });
    const replay = await runtime.executor.dispatch({
      workItemId, provider: 'codex', category: 'B', context: replayCtx, environmentMode: 'legacy', directExecute: true,
    });
    assert.equal(replay.status, 'blocked');
    assert.equal(replay.code, 'spending_already_settled');
    assert.equal(calls.length, 1, 'the released execution identity is never dispatched twice');
    const after = await spendingStatus(runtime);
    assert.equal(after.operations.callCount, 1);
    assert.equal(after.operations.receiptCount, 0);
    assert.equal(after.budgets[0].windows.daily.amountMinor.used, 0);
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 4. Concurrent same-context dispatch is refused in flight; exactly one runner
//    call and one settlement (conservative estimate when no actual seam).
// ---------------------------------------------------------------------------

test('SW-377 direct execute: a concurrent dispatch of the same execution context is refused in flight; exactly one runner call and one estimated settlement', async () => {
  const clock = { now: BASE };
  const calls = [];
  let release;
  let entered;
  const enteredPromise = new Promise((resolve) => { entered = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const ctx = newRuntime({
    clock, estimator: fixedEstimate(60),
    executionRunner: async () => { calls.push(1); entered(); await gate; return { output: 'late', exitCode: 0, durationMs: 10 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, 200, 200);
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 in-flight direct work item');
    const executionContext = createExecutionContext(runtime.db, { projectId, mode: 'execute' }, { ownerId: runtime.bootstrap.owner.id });

    const first = runtime.executor.dispatch({
      workItemId, provider: 'codex', category: 'B', context: executionContext, environmentMode: 'legacy', directExecute: true,
    });
    await enteredPromise;
    const second = await runtime.executor.dispatch({
      workItemId, provider: 'codex', category: 'B', context: executionContext, environmentMode: 'legacy', directExecute: true,
    });
    assert.equal(second.status, 'blocked');
    assert.equal(second.code, 'spending_already_in_flight');
    assert.equal(calls.length, 1, 'the in-flight replay never invokes the runner');
    release();
    const firstResult = await first;
    assert.equal(firstResult.status, 'completed', JSON.stringify(firstResult));
    assert.equal(calls.length, 1);

    const status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 1);
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 60, 'without an actual seam the reserved estimate is the conservative settlement');
    assert.equal(status.executionReservations.length, 1);
    assert.equal(status.executionReservations[0].status, 'settled');
    assert.equal(status.executionReservations[0].reconcileSource, 'reserved-estimate');

    const third = await runtime.executor.dispatch({
      workItemId, provider: 'codex', category: 'B', context: executionContext, environmentMode: 'legacy', directExecute: true,
    });
    assert.equal(third.status, 'blocked');
    assert.equal(third.code, 'spending_already_settled');
    assert.equal(calls.length, 1, 'a late replay after settlement is refused');
  } finally {
    try { release?.(); } catch { /* ignore */ }
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 5. Facade ON: authorizeDirectExecute reserves (deny at cap before dispatch)
//    and the executor reuses/settles that same reservation exactly once.
// ---------------------------------------------------------------------------

test('SW-377 direct execute (facade ON): the boundary reserve denies a 1-minor cap before executor.dispatch with zero effects', async () => {
  const clock = { now: BASE };
  const calls = [];
  const ctx = newRuntime({
    clock, facade: true, estimator: fixedEstimate(60),
    executionRunner: async () => { calls.push(1); return { output: 'must not run', exitCode: 0, durationMs: 1 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, 1, 1);
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 facade cap denial work item');

    const res = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'budget_exceeded');
    assert.equal(res.body.promptCreated, false);
    assert.equal(calls.length, 0);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM checkpoints').get().c, 0);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM execution_contexts').get().c, 0);
    assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action = 'execution.dispatched'").get().c, 0);
    const status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 0);
    assert.equal(status.operations.receiptCount, 0);
    assert.equal(status.executionReservationCount, 0);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 0);
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 1);
    const blocked = auditRows(runtime, 'v7.admission_blocked').filter((payload) => payload.kind === 'spending');
    assert.ok(blocked.length >= 1, 'facade-path unified denial is audited');
    assert.equal(blocked[0].workItemId, workItemId);
    assert.equal(blocked[0].projectId, projectId);
    assert.equal(blocked[0].amountMinor, 60);
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

test('SW-377 direct execute (facade ON): authorizeDirectExecute reserves once, the executor reuses it and settles measured once, and a settled facade replay is refused', async () => {
  const clock = { now: BASE };
  const calls = [];
  let actualCalls = 0;
  const ctx = newRuntime({
    clock, facade: true, estimator: fixedEstimate(60),
    actual: () => { actualCalls += 1; return { kind: 'measured', amountMinor: 25 }; },
    executionRunner: async () => { calls.push(1); return { output: 'facade direct output', exitCode: 0, durationMs: 3 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, 200, 200);
    const egressPolicy = await request(runtime.app, 'POST', '/api/v1/v7/egress/policy', {
      localOnly: false,
      allowedDestinations: [{
        providerId: 'provider_cli:codex', region: 'test-region',
        maxClassification: 'highly_confidential', channels: [...EGRESS_OUTBOUND_CHANNELS],
      }],
    });
    assert.equal(egressPolicy.status, 200, JSON.stringify(egressPolicy.body));
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 facade measured direct work item');

    // Egress enforcement is active with the facade: the first attempt is denied
    // by the egress approval gate (its spending hold is released without
    // invented usage). The owner approves the exact ledger operation digest and
    // the same work item then runs once.
    const first = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(first.status, 403, JSON.stringify(first.body));
    assert.equal(first.body.code, 'deny_approval_required');
    assert.equal(calls.length, 0, 'the egress-denied attempt never reaches the provider runner');
    assert.equal(first.body.spending?.released, true, 'the egress-denied attempt releases its spending hold');
    const before = await spendingStatus(runtime);
    assert.equal(before.executionReservationCount, 1);
    assert.equal(before.executionReservations[0].status, 'released');
    assert.equal(before.budgets[0].windows.daily.amountMinor.used, 0);
    assert.equal(before.operations.receiptCount, 0);
    const ledger = await request(runtime.app, 'GET', '/api/v1/v7/egress/ledger?limit=500');
    assert.equal(ledger.status, 200);
    const entry = ledger.body.entries.filter((item) => item.operationId === `work-item:${workItemId}`).at(-1) ?? null;
    assert.ok(entry, 'the egress ledger records the denied direct-execute operation');
    const approval = await request(runtime.app, 'POST', '/api/v1/v7/egress/approvals', {
      operationDigest: entry.operationDigest, classification: entry.classification,
      destination: entry.destination, channels: ['dispatch', 'retry'],
      basis: 'owner_explicit_authorization', expiresAt: new Date(clock.now + 3600_000).toISOString(),
    });
    assert.equal(approval.status, 201, JSON.stringify(approval.body));

    const res = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.status, 'completed');
    assert.equal(calls.length, 1);
    assert.equal(actualCalls, 1);
    const executionId = res.body.executionId;

    const status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 2, 'one released egress-denied hold + one facade/executor shared hold');
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.executionReservationCount, 2);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 25);
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 175);
    const record = status.executionReservations.find((entry) => entry.executionId === executionId);
    assert.equal(record.status, 'settled');
    assert.equal(record.reservationId, res.body.spending.reservationId);
    assert.equal(res.body.spending.kind, 'measured');

    const item = runtime.db.prepare('SELECT * FROM work_items WHERE id = ?').get(workItemId);
    const replayCtx = createExecutionContext(runtime.db, {
      projectId, executionId, mode: 'execute',
    }, { ownerId: runtime.bootstrap.owner.id });
    const replay = runtime.v7Boundary.authorizeDirectExecute({
      workItem: item, ctx: replayCtx, provider: 'codex', body: {}, userId: runtime.bootstrap.owner.id,
    });
    assert.equal(replay.allowed, false);
    assert.equal(replay.code, 'spending_already_settled');
    assert.equal(calls.length, 1, 'the settled facade replay never reaches the runner');
    const after = await spendingStatus(runtime);
    assert.equal(after.operations.callCount, 2);
    assert.equal(after.operations.receiptCount, 1);
    assert.equal(after.budgets[0].windows.daily.amountMinor.used, 25);
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 6. No trusted estimate: fail closed (unpriced_charge_blocked), zero effects.
// ---------------------------------------------------------------------------

test('SW-377 direct execute: with unified spending ON and no bounded server-side estimate the dispatch fails closed as unpriced_charge_blocked with zero runner calls', async () => {
  const clock = { now: BASE };
  const calls = [];
  const ctx = newRuntime({
    clock, estimator: null, facade: false,
    executionRunner: async () => { calls.push(1); return { output: 'must not run', exitCode: 0, durationMs: 1 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, 200, 200);
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 unpriced direct work item');

    const res = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'unpriced_charge_blocked', JSON.stringify(res.body));
    assert.equal(calls.length, 0);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM checkpoints').get().c, 0);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM execution_contexts').get().c, 0);
    const status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 0);
    assert.equal(status.operations.receiptCount, 0);
    assert.equal(status.executionReservationCount, 0);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 0);
    const blocked = auditRows(runtime, 'v7.admission_blocked').filter((payload) => payload.kind === 'spending');
    assert.ok(blocked.some((payload) => payload.code === 'unpriced_charge_blocked'));
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 7. Expired -> quarantine (unknown, never zero) blocks new executions until
//    the owner resolves; a quarantined execution identity cannot replay.
// ---------------------------------------------------------------------------

test('SW-377 direct execute: an outstanding reservation expires, quarantines to unknown (null, never zero), blocks a new direct execution until owner resolve, and the quarantined identity is refused', async () => {
  const clock = { now: BASE };
  const calls = [];
  const ctx = newRuntime({
    clock, estimator: fixedEstimate(60),
    executionRunner: async () => { calls.push(1); return { output: 'after resolve', exitCode: 0, durationMs: 1 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    await setBudget(runtime, 200, 200);
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 quarantine direct work item');
    const executionId = 'exec_sw377_expired';

    const reserved = runtime.v7Spending.reserveDirectExecute({ workItemId, executionId, provider: 'codex' });
    assert.equal(reserved.allowed, true, JSON.stringify(reserved));
    const firstReservationId = reserved.reservationId;
    let status = await spendingStatus(runtime);
    assert.equal(status.outstandingCalls.length, 1);
    assert.equal(status.outstandingCalls[0].expired, false);
    assert.equal(status.executionReservations[0].status, 'reserved');
    const reservedBefore = JSON.stringify(runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY));

    clock.now += 7 * DAY + 60_000;
    status = await spendingStatus(runtime);
    assert.equal(status.outstandingCalls.length, 1);
    assert.equal(status.outstandingCalls[0].expired, true, 'the direct reservation carries the same 7-day expiry semantics');
    assert.equal(status.outstandingCalls[0].reservationId, firstReservationId);
    assert.equal(JSON.stringify(runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY)), reservedBefore,
      'a read at expiry does not rewrite the state');

    const quarantine = await request(runtime.app, 'POST', '/api/v1/v7/spending/quarantine', {});
    assert.equal(quarantine.status, 200, JSON.stringify(quarantine.body));
    assert.equal(quarantine.body.quarantine.quarantinedCount, 1);
    status = await spendingStatus(runtime);
    assert.equal(status.complete, false);
    assert.equal(status.outstanding.amountMinor, 0);
    assert.equal(status.unresolvedCosts.length, 1);
    assert.equal(status.unresolvedCosts[0].label, 'unknown');
    assert.equal(status.unresolvedCosts[0].amountMinor, null, 'unknown cost is never zero');
    assert.equal(status.executionReservations[0].status, 'quarantined');

    const quarantinedReplay = runtime.v7Spending.reserveDirectExecute({ workItemId, executionId, provider: 'codex' });
    assert.equal(quarantinedReplay.allowed, false);
    assert.equal(quarantinedReplay.code, 'spending_already_settled');
    assert.equal(quarantinedReplay.reservationStatus, 'quarantined');

    const denied = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'unresolved_unknown_cost', JSON.stringify(denied.body));
    assert.equal(calls.length, 0, 'unknown cost blocks new direct execution before the runner');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM checkpoints').get().c, 0);
    const blocked = auditRows(runtime, 'v7.admission_blocked').filter((payload) => payload.kind === 'spending');
    assert.ok(blocked.some((payload) => payload.code === 'unresolved_unknown_cost'));

    const usageId = status.unresolvedCosts[0].usageId;
    const resolved = await request(runtime.app, 'POST', `/api/v1/v7/spending/unknown/${usageId}/resolve`, {
      kind: 'measured', amountMinor: 12,
    });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    status = await spendingStatus(runtime);
    assert.equal(status.complete, true);
    assert.equal(status.unresolvedCosts.length, 0);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 12);

    const allowedAgain = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(allowedAgain.status, 200, JSON.stringify(allowedAgain.body));
    assert.equal(allowedAgain.body.status, 'completed');
    assert.equal(calls.length, 1);
    assert.notEqual(allowedAgain.body.executionId, executionId);
    status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 2, 'one quarantined + one fresh reservation');
    assert.equal(status.operations.receiptCount, 3, 'quarantine receipt + owner resolution receipt + one fresh settlement receipt');
    const receiptList = (await request(runtime.app, 'GET', '/api/v1/v7/spending/receipts')).body.receipts;
    assert.ok(receiptList.some((entry) => entry.settlement === 'quarantine'), 'the quarantine is receipted as unknown');
    assert.ok(receiptList.some((entry) => entry.settlement === 'unknown_resolution' && entry.amountMinor === 12), 'the owner resolution records the measured 12');
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 72, '12 resolved actual + 60 conservative estimate');
    assert.equal(status.outstanding.amountMinor, 0);
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 8. Pre-existing legacy budget limits fail closed for direct execute when
//    unified turns ON until the owner removes them (same guard as prompts).
// ---------------------------------------------------------------------------

test('SW-377 direct execute: a pre-existing legacy budget limit fails closed with legacy_budget_limit_unmigrated when unified turns ON, and removal allows one guarded dispatch', async () => {
  const clock = { now: BASE };
  const calls = [];
  const legacy = newRuntime({
    clock, unified: false, facade: false, estimator: null,
    executionRunner: async () => { calls.push(1); return { output: 'unused', exitCode: 0, durationMs: 1 }; },
  });
  let reopened = null;
  let repoDir = null;
  try {
    let runtime = legacy.runtime;
    const projectId = await createProject(runtime);
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 legacy guard direct work item');
    const limit = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'account', scopeId: runtime.bootstrap.owner.id, dailyMinor: 50, monthlyMinor: 50,
    });
    assert.equal(limit.status, 201, JSON.stringify(limit.body));
    const limitId = limit.body.limit.id;
    assert.equal(runtime.v7Runtime.budget.limits().limits.length, 1);
    runtime.db.close();
    legacy.runtime = null;

    reopened = newRuntime({
      dir: legacy.dir, dbPath: legacy.dbPath, clock, unified: true, facade: false,
      estimator: fixedEstimate(60),
      executionRunner: async () => { calls.push(1); return { output: 'after removal', exitCode: 0, durationMs: 1 }; },
    });
    runtime = reopened.runtime;
    const denied = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(denied.status, 403, JSON.stringify(denied.body));
    assert.equal(denied.body.code, 'legacy_budget_limit_unmigrated', JSON.stringify(denied.body));
    assert.equal(calls.length, 0, 'an unmigrated legacy cap blocks the direct execution before the runner');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM checkpoints').get().c, 0);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM execution_contexts').get().c, 0);
    const blocked = auditRows(runtime, 'v7.admission_blocked').filter((payload) => payload.kind === 'spending');
    assert.ok(blocked.some((payload) => payload.code === 'legacy_budget_limit_unmigrated'));
    assert.equal((await spendingStatus(runtime)).executionReservationCount, 0);

    const removed = await request(runtime.app, 'DELETE', `/api/v1/v7/budget/limits/${limitId}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    const allowed = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(allowed.status, 200, JSON.stringify(allowed.body));
    assert.equal(allowed.body.status, 'completed');
    assert.equal(calls.length, 1);
    const status = await spendingStatus(runtime);
    assert.equal(status.executionReservationCount, 1);
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.budgets.length, 0, 'the legacy cap was removed and no unified budget was created');
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60);
  } finally {
    try { legacy?.runtime?.db?.close(); } catch { /* closed */ }
    try { reopened?.runtime?.db?.close(); } catch { /* closed */ }
    try { if (legacy?.dir) rmSync(legacy.dir, { recursive: true, force: true }); } catch { /* ignore */ }
    repoCleanup(repoDir);
  }
});

// ---------------------------------------------------------------------------
// 9. Flag OFF: the legacy direct-execute path is unchanged and creates no
//    unified state, reservation or spending audit.
// ---------------------------------------------------------------------------

test('SW-377 direct execute: with unified spending OFF the legacy path still dispatches once and creates no unified state row, reservation or spending audit', async () => {
  const clock = { now: BASE };
  const calls = [];
  const ctx = newRuntime({
    clock, unified: false, facade: false, estimator: null,
    executionRunner: async () => { calls.push(1); return { output: 'legacy direct output', exitCode: 0, durationMs: 1 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    assert.equal(runtime.v7Spending.enabled, false);
    const projectId = await createProject(runtime);
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 legacy off direct work item');

    const res = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.status, 'completed');
    assert.equal(calls.length, 1);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY).c, 0,
      'flag OFF leaves the unified state row absent');
    assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action LIKE 'v7.spending.%'").get().c, 0,
      'flag OFF writes no unified spending audit');
    const blocked = runtime.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'v7.admission_blocked'").all()
      .filter((row) => { try { return JSON.parse(row.payload_json).kind === 'spending'; } catch { return false; } });
    assert.equal(blocked.length, 0);
    assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action = 'execution.dispatched'").get().c, 1);
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

// ---------------------------------------------------------------------------
// W374-D1 — direct execute must use the same stop-control ledger as prompts:
// admission by work-item project/workspace/account/agent scope, task
// registration + cooperative cancel, real outcome, resume.
// ---------------------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check, { timeoutMs = 8000, intervalMs = 10, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try { last = await check(); if (last) return last; } catch (error) { last = error; }
    await sleep(intervalMs);
  }
  throw new Error(`timed out waiting for ${label} (last=${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

async function resumeStopControl(runtime, clock) {
  const preview = await request(runtime.app, 'POST', '/api/v1/v7/stop-control/preview-resume', {});
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(preview.body.allowed, true, JSON.stringify(preview.body.blockers));
  const resumed = await request(runtime.app, 'POST', '/api/v1/v7/stop-control/resume', {
    confirm: true,
    reauthorization: { id: 'sw377-reauthorization', grantedAt: clock.now, digest: preview.body.resumeToken },
  });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.equal(resumed.body.resumed, true, JSON.stringify(resumed.body));
  return resumed;
}

test('W374-D1 direct execute: a project-scoped pause blocks admission with stop/claim-revoked before any effect (another project is unaffected) and a fresh-digest resume restores execution', async () => {
  const clock = { now: BASE };
  const calls = [];
  const ctx = newRuntime({
    clock, unified: false, facade: false, estimator: null,
    executionRunner: async () => { calls.push(1); return { output: 'stop control ok', exitCode: 0, durationMs: 1 }; },
  });
  const repoDirs = [];
  try {
    const { runtime } = ctx;
    const projectA = await createProject(runtime, 'SW377 stop project A');
    const projectB = await createProject(runtime, 'SW377 stop project B');
    repoDirs.push(seedRepo(runtime, projectA), seedRepo(runtime, projectB));
    const workItemA = await seedWorkItem(runtime, projectA, 'SW377 paused direct work item A');
    const workItemB = await seedWorkItem(runtime, projectB, 'SW377 unaffected direct work item B');

    const stop = await request(runtime.app, 'POST', '/api/v1/v7/stop-control/request', {
      kind: 'pause', scope: { type: 'project', id: projectA }, reason: 'SW377 operator pause',
    });
    assert.equal(stop.status, 201, JSON.stringify(stop.body));
    assert.equal(stop.body.barrier.kind, 'pause');
    const stoppedView = await request(runtime.app, 'GET', '/api/v1/v7/stop-control/status');
    assert.ok(stoppedView.body.activeBarrierIds.includes(stop.body.barrierId));

    const blocked = await request(runtime.app, 'POST', `/api/v1/execute/${workItemA}`, { projectId: projectA });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal(blocked.body.code, 'stop/claim-revoked', JSON.stringify(blocked.body));
    assert.equal(blocked.body.barrierKind, 'pause');
    assert.ok(blocked.body.barrierIds.includes(stop.body.barrierId));
    assert.equal(calls.length, 0, 'a paused direct execution never invokes the runner');
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM execution_contexts').get().c, 0);
    assert.equal(runtime.db.prepare('SELECT COUNT(*) c FROM checkpoints').get().c, 0);
    assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action = 'execution.dispatched'").get().c, 0);

    const other = await request(runtime.app, 'POST', `/api/v1/execute/${workItemB}`, { projectId: projectB });
    assert.equal(other.status, 200, JSON.stringify(other.body));
    assert.equal(calls.length, 1, 'a project-scoped pause leaves another project unaffected');

    const resumed = await resumeStopControl(runtime, clock);
    assert.ok(resumed.body.releasedBarrierIds.includes(stop.body.barrierId));
    const after = await request(runtime.app, 'POST', `/api/v1/execute/${workItemA}`, { projectId: projectA });
    assert.equal(after.status, 200, JSON.stringify(after.body));
    assert.equal(calls.length, 2, 'resume restores direct execution');
  } finally {
    closeCtx(ctx);
    for (const repoDir of repoDirs) repoCleanup(repoDir);
  }
});

test('W374-D1 direct execute: drain/workspace, pause/account and agent scopes all block admission (claim scope from the work item and execution context) until resume', async () => {
  const clock = { now: BASE };
  const calls = [];
  const ctx = newRuntime({
    clock, unified: false, facade: false, estimator: null,
    executionRunner: async () => { calls.push(1); return { output: 'scoped stop ok', exitCode: 0, durationMs: 1 }; },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime, 'SW377 stop scope project');
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 scoped stop direct work item');
    const scope = runtime.v7StopControl.directExecutionScope(projectId, null);
    assert.equal(scope.projectId, projectId);
    assert.equal(scope.workspaceId, runtime.bootstrap.workspaceId);
    assert.ok(typeof scope.accountId === 'string' && scope.accountId, 'direct-execute claim scope carries the owner account id');
    const agentId = 'agent_sw377_stop';
    const orgId = runtime.db.prepare('SELECT w.org_id FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE p.id = ?').get(projectId).org_id;
    runtime.db.prepare('INSERT INTO agent_definitions (id, org_id, name, role) VALUES (?, ?, ?, ?)')
      .run(agentId, orgId, 'SW377 stop agent', 'worker');

    for (const [kind, barrierScope, body] of [
      ['drain', { type: 'workspace', id: scope.workspaceId }, { projectId }],
      ['pause', { type: 'account', id: scope.accountId }, { projectId }],
      ['pause', { type: 'agent', id: agentId }, { projectId, agentId }],
    ]) {
      const stop = await request(runtime.app, 'POST', '/api/v1/v7/stop-control/request', {
        kind, scope: barrierScope, reason: `SW377 ${kind} ${barrierScope.type}`,
      });
      assert.equal(stop.status, 201, JSON.stringify(stop.body));
      assert.equal(stop.body.barrier.kind, kind);
      const blocked = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, body);
      assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
      assert.equal(blocked.body.code, 'stop/claim-revoked', JSON.stringify(blocked.body));
      assert.equal(blocked.body.barrierKind, kind);
      assert.ok(blocked.body.barrierIds.includes(stop.body.barrierId), `${barrierScope.type} barrier id is reported`);
      assert.equal(calls.length, 0, `${barrierScope.type} barrier blocks before the runner`);
      await resumeStopControl(runtime, clock);
    }

    const after = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(after.status, 200, JSON.stringify(after.body));
    assert.equal(calls.length, 1, 'after all scoped barriers are resumed the direct execution runs once');
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

test('W374-D1 direct execute: emergency cancels an in-flight direct execution cooperatively (registered task, acknowledged signal, cancelled outcome) and resume permits a later run', async () => {
  const clock = { now: BASE };
  const calls = [];
  const ctx = newRuntime({
    clock, unified: false, facade: false, estimator: null,
    executionRunner: async (args) => {
      calls.push(args);
      if (calls.length > 1) return { output: 'after resume', exitCode: 0, durationMs: 1 };
      return await new Promise((resolve) => {
        const finish = () => resolve({ output: 'cancelled cooperatively', exitCode: 130, durationMs: 5, cancelled: true });
        if (args.signal?.aborted) { finish(); return; }
        args.signal?.addEventListener('abort', finish, { once: true });
      });
    },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime, 'SW377 emergency direct project');
    repoDir = seedRepo(runtime, projectId);
    const workItemId = await seedWorkItem(runtime, projectId, 'SW377 emergency in-flight direct work item');

    const running = request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    await waitFor(() => calls.length === 1, { label: 'direct runner started' });
    const executionId = calls[0].context.executionId;
    const taskId = `execution:${executionId}`;
    const activeView = await request(runtime.app, 'GET', '/api/v1/v7/stop-control/status');
    assert.ok(activeView.body.unresolvedTaskIds.includes(taskId), 'the in-flight direct execution is a registered stop-control task');

    const emergency = await request(runtime.app, 'POST', '/api/v1/v7/stop-control/request', {
      kind: 'emergency', reason: 'SW377 emergency stop direct execute',
    });
    assert.equal(emergency.status, 201, JSON.stringify(emergency.body));
    assert.equal(emergency.body.barrier.kind, 'emergency');
    const signal = emergency.body.signals.find((entry) => entry.taskId === taskId);
    assert.ok(signal, 'the emergency emitted a cooperative cancel signal for the direct-execution task');
    assert.equal(signal.ackState, 'acknowledged', 'the live AbortController transport acknowledged the signal');

    const result = await running;
    assert.equal(result.body.status, 'cancelled', JSON.stringify(result.body));
    assert.equal(result.status, 409, 'a cooperatively cancelled direct execution is not reported as a server error');
    assert.equal(calls[0].signal.aborted, true, 'the runner received the aborted AbortSignal');
    assert.equal(calls.length, 1, 'cancellation never starts a second runner call');

    const stoppedView = await request(runtime.app, 'GET', '/api/v1/v7/stop-control/status');
    assert.equal(stoppedView.body.display, 'stopped');
    assert.equal(stoppedView.body.tasks.active, 0);
    assert.equal(stoppedView.body.tasks.cancelled, 1, 'the real cancelled outcome is reported to the ledger');

    const blocked = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal(blocked.body.code, 'stop/claim-revoked');
    assert.equal(blocked.body.barrierKind, 'emergency');

    await resumeStopControl(runtime, clock);
    const after = await request(runtime.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(after.status, 200, JSON.stringify(after.body));
    assert.equal(calls.length, 2, 'resume lets a later direct execution run again');
  } finally {
    closeCtx(ctx);
    repoCleanup(repoDir);
  }
});

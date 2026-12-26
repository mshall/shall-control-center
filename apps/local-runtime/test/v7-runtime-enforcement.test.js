// V7 runtime claim-time enforcement (w219) — C1 budget reservations, C2
// hardware effective concurrency, B4 advisory escalation admission hold.
//
// Every runtime uses a temp SQLite FILE through all 70 migrations, a fake v7
// clock, injected host facts and a fake scheduler worker. No provider, paid
// API, real host probe, or real Ollama call is made. Default (no opt-in flag)
// scheduling behavior is asserted to be unchanged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_RUNTIME_STATE_KEY } from '../src/v7Runtime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-06-01T00:00:00Z');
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

async function waitFor(check, { timeoutMs = 5000, intervalMs = 15, label = 'condition' } = {}) {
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

// Complete required hardware facts for the C2 evaluator (balanced profile cap 2).
const HW_FACTS = Object.freeze({
  cpuCount: 8, loadAverage1m: 1.2,
  totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
  memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
  thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
  power: { onAc: true }, battery: { present: false },
});

function newRuntime({
  dir = null, dbPath = null, now = BASE, hostFacts = () => ({}), ...extra
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-v7-enforcement-'));
  const clock = { now };
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: dbPath ?? join(effectiveDir, 'v7.db'),
    dataDir: effectiveDir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7WatchdogTickMs: 0,
    v7HostResourceFacts: hostFacts,
    ...extra,
  });
  return { runtime, dir: effectiveDir, dbPath: dbPath ?? join(effectiveDir, 'v7.db'), clock };
}

function closeRuntime(ctx) {
  try { ctx?.runtime?.db?.close(); } catch { /* already closed */ }
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

async function createProject(runtime, name = 'V7 Enforcement Project') {
  const res = await request(runtime.app, 'POST', '/api/v1/projects', {
    name, workspaceId: runtime.bootstrap.workspaceId,
  });
  assert.equal(res.status, 201, `project create failed: ${JSON.stringify(res.body)}`);
  return res.body.project.id;
}

async function submitPrompt(runtime, projectId, promptText, extra = {}) {
  const res = await request(runtime.app, 'POST', '/api/v1/prompts', { projectId, promptText, ...extra });
  assert.equal(res.status, 201, `prompt create failed: ${JSON.stringify(res.body)}`);
  return res.body.id ?? res.body.prompt?.id;
}

function cronPassedCount(db, status) {
  return db.prepare('SELECT COUNT(*) AS c FROM prompt_runs WHERE status = ?').get(status).c;
}

function promptRow(db, id) {
  return db.prepare('SELECT * FROM prompt_runs WHERE id = ?').get(id);
}

function metaOf(row) {
  try { return JSON.parse(row?.metadata_json ?? '{}') ?? {}; } catch { return {}; }
}

// ---------------------------------------------------------------------------
// 1. C2 hardware enforcement in the real DurablePromptScheduler claim loop.
// ---------------------------------------------------------------------------

test('V7 enforcement: hardware effective cap limits concurrent real scheduler claims and restores configured concurrency', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-enf-hw-'));
  const clock = { now: BASE };
  let active = 0; let maxActive = 0; let started = 0; let finished = 0; let releaseAll = false;
  const waiters = [];
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dir, 'v7.db'), dataDir: dir,
    autoStartScheduler: true, v7WatchdogTickMs: 0,
    v7Now: () => clock.now, v7HostResourceFacts: () => HW_FACTS,
    v7HardwareEnforcement: true,
    scheduler: {
      concurrency: 4, perProjectConcurrency: 4, pollMs: 15, heartbeatMs: 40, leaseMs: 1000, monitorMs: 20,
      worker: async () => {
        started += 1; active += 1; maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => { if (releaseAll) resolve(); else waiters.push(resolve); });
        active -= 1; finished += 1;
        return { status: 'completed' };
      },
    },
  });
  try {
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, 70, 'temp SQLite runs all 70 migrations');
    const projectId = await createProject(runtime);
    for (let i = 0; i < 5; i += 1) await submitPrompt(runtime, projectId, `hardware cap prompt ${i}`);

    await waitFor(() => started >= 2, { label: 'two hardware-capped claims' });
    await sleep(100);
    assert.equal(maxActive, 2, 'hardware cap (balanced=2) must cap the scheduler configured at 4');
    assert.equal(started, 2);
    assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'running'").get().c, 2);
    assert.equal(runtime.scheduler.concurrency, 4, 'configured scheduler concurrency is restored after a gated tick');

    let diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.status, 200, JSON.stringify(diag.body));
    assert.equal(diag.body.enforcement.schema, 'shall.v7Enforcement.status.v1');
    assert.equal(diag.body.enforcement.enabled.hardware, true);
    assert.equal(diag.body.enforcement.hardware.gate.allowed, true);
    assert.equal(diag.body.enforcement.hardware.gate.cap, 2);
    assert.equal(diag.body.enforcement.hardware.gate.configuredConcurrency, 4);
    assert.equal(diag.body.enforcement.hardware.gate.hardwareMaxConcurrency, 2);
    assert.equal(diag.body.enforcement.hardware.gate.failSafe, false);
    assert.equal(diag.body.enforcement.scheduler.configuredConcurrency, 4);

    // One slot frees -> exactly one more claim, never more than the hardware cap.
    waiters.shift()();
    await waitFor(() => started >= 3, { label: 'third claim after a slot frees' });
    await sleep(100);
    assert.equal(maxActive, 2);
    assert.ok(active <= 2);
    assert.equal(runtime.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE status = 'running'").get().c, 2);

    releaseAll = true;
    for (const resolve of waiters.splice(0)) resolve();
    await waitFor(() => finished >= 5, { timeoutMs: 6000, label: 'all prompts finished' });
    assert.equal(cronPassedCount(runtime.db, 'completed'), 5);
    assert.equal(maxActive, 2);

    // Existing routes used by w220 keep their shapes.
    for (const path of ['/api/v1/v7/status', '/api/v1/v7/budget', '/api/v1/v7/hardware', '/api/v1/v7/watchdog']) {
      const res = await request(runtime.app, 'GET', path);
      assert.equal(res.status, 200, path);
    }
    const status = await request(runtime.app, 'GET', '/api/v1/v7/status');
    assert.equal(status.body.ok, true);
    assert.ok(status.body.hardware.profile);
  } finally {
    try { await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { runtime.db.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('V7 enforcement: missing hardware facts fail safe to zero claims with a reason and recover after sustained facts', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-enf-failsafe-'));
  const clock = { now: BASE };
  const facts = { current: {} };
  let started = 0;
  let release = null;
  const workerGate = new Promise((resolve) => { release = resolve; });
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dir, 'v7.db'), dataDir: dir,
    autoStartScheduler: true, v7WatchdogTickMs: 0,
    v7Now: () => clock.now, v7HostResourceFacts: () => facts.current,
    v7HardwareEnforcement: true,
    scheduler: {
      concurrency: 3, perProjectConcurrency: 3, pollMs: 15, heartbeatMs: 80, leaseMs: 2000, monitorMs: 20,
      worker: async () => { started += 1; await workerGate; return { status: 'completed' }; },
    },
  });
  try {
    const projectId = await createProject(runtime);
    const promptId = await submitPrompt(runtime, projectId, 'blocked while host facts are missing');
    await sleep(150);
    assert.equal(started, 0, 'fail-safe hardware facts must not admit a claim');
    assert.equal(promptRow(runtime.db, promptId).status, 'queued');

    let diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.status, 200);
    assert.equal(diag.body.enforcement.hardware.gate.allowed, false);
    assert.equal(diag.body.enforcement.hardware.gate.cap, 0);
    assert.equal(diag.body.enforcement.hardware.gate.code, 'hardware_facts_incomplete');
    assert.equal(diag.body.enforcement.hardware.gate.failSafe, true);
    assert.ok(diag.body.enforcement.hardware.gate.missingRequiredMetrics.includes('cpu'));
    assert.ok(diag.body.enforcement.hardware.gate.reason.includes('fail-safe'));

    const blockedEvents = runtime.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'v7.admission_blocked' ORDER BY rowid DESC").all();
    assert.ok(blockedEvents.length >= 1, 'blocked admission is recorded durably');
    const payload = JSON.parse(blockedEvents[0].payload_json);
    assert.equal(payload.kind, 'hardware');
    assert.equal(payload.code, 'hardware_facts_incomplete');
    assert.equal(payload.cap, 0);

    // Facts become complete; recovery hysteresis holds the cap until the
    // sustained-improvement window elapses (existing C2 evaluator behavior).
    facts.current = HW_FACTS;
    await waitFor(() => {
      const gate = runtime.v7Runtime.enforcementStatus().hardware.gate;
      return gate && gate.allowed === false && gate.failSafe === false;
    }, { timeoutMs: 3000, label: 'pending hardware recovery registered' });
    assert.equal(started, 0, 'pending recovery still blocks new claims');
    clock.now += 121_000;
    await waitFor(() => started >= 1, { timeoutMs: 4000, label: 'recovered hardware claim' });
    release();
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'prompt completed' });
    diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.body.enforcement.hardware.gate.allowed, true);
    assert.ok(diag.body.enforcement.hardware.gate.cap >= 1);
  } finally {
    try { await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { runtime.db.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 2. C1 budget reservation enforcement before dispatch.
// ---------------------------------------------------------------------------

function gatedWorker() {
  const state = {
    dispatched: [], pending: new Map(),
    resolve(runId, outcome) {
      const pending = state.pending.get(runId);
      assert.ok(pending, `no pending worker for ${runId}`);
      state.pending.delete(runId);
      pending.resolve(outcome);
    },
    async worker(run, ctx) {
      state.dispatched.push({ id: run.id, text: run.prompt_text });
      return await new Promise((resolve) => {
        const entry = { resolve };
        state.pending.set(run.id, entry);
        const onAbort = () => { state.pending.delete(run.id); resolve({ status: 'cancelled', error: 'cancelled by owner' }); };
        if (ctx?.signal?.aborted) onAbort();
        else ctx?.signal?.addEventListener('abort', onAbort, { once: true });
      });
    },
  };
  return state;
}

test('V7 enforcement: explicit budget cap blocks at cap, reserve/reconcile is atomic and idempotent; promotion resumes after headroom frees', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-enf-budget-'));
  const clock = { now: BASE };
  const workers = gatedWorker();
  const estimator = (run) => {
    if (run.prompt_text.includes('LOCAL_FREE')) return null; // default local-free (fixed 0)
    if (run.prompt_text.includes('UNPRICED')) return null; // execute mode: no estimate
    return { pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 10, estimatedMaxTimeMs: 50, source: 'test-fixed-estimate' };
  };
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dir, 'v7.db'), dataDir: dir,
    autoStartScheduler: true, v7WatchdogTickMs: 0,
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    v7BudgetEnforcement: true, v7PromptCostEstimator: estimator,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 2, pollMs: 15, heartbeatMs: 60, leaseMs: 2000, monitorMs: 20,
      worker: workers.worker,
    },
  });
  try {
    const projectId = await createProject(runtime);
    const limitRes = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, dailyMinor: 100,
    });
    assert.equal(limitRes.status, 201, JSON.stringify(limitRes.body));
    const limitId = limitRes.body.limit.id;

    const p1 = await submitPrompt(runtime, projectId, 'budget prompt one');
    const p2 = await submitPrompt(runtime, projectId, 'budget prompt two');
    const p3 = await submitPrompt(runtime, projectId, 'budget prompt three');

    await waitFor(() => workers.dispatched.length === 1, { label: 'one funded prompt dispatches' });
    await waitFor(() => promptRow(runtime.db, p2).status === 'waiting' && promptRow(runtime.db, p3).status === 'waiting', { label: 'capped prompts held' });
    await sleep(80);
    assert.equal(workers.dispatched.length, 1, 'at 60 of a 100 cap a second 60 reservation must not dispatch');
    const p1id = workers.dispatched[0].id;
    assert.equal(p1id, p1);
    assert.equal(promptRow(runtime.db, p2).status, 'waiting');
    assert.equal(metaOf(promptRow(runtime.db, p2)).v7BudgetHold.code, 'budget_exceeded');
    const view2 = await request(runtime.app, 'GET', `/api/v1/prompts/${p2}?projectId=${projectId}`);
    assert.equal(view2.status, 200);
    assert.ok(view2.body.blockedReasons.some((entry) => entry.budgetHold === true), 'budget hold is a visible blockedReason');

    let ledger = runtime.v7Runtime.ledger;
    let reservationsForP1 = ledger.listReservations().filter((entry) => entry.note === `v7:prompt:${p1id}`);
    assert.equal(reservationsForP1.length, 1, 'one atomic reservation for the dispatched prompt');
    assert.equal(reservationsForP1[0].status, 'reserved');
    assert.deepEqual(reservationsForP1[0].reserved, { amountMinor: 60, tokens: 10, timeMs: 50 });
    assert.equal(ledger.listReservations().length, 1, 'capped prompts did not reserve anything');

    // Idempotent: asking again for a running prompt reuses the hold, never doubles it.
    const again = runtime.v7Runtime.reservePromptBudget(promptRow(runtime.db, p1id));
    assert.equal(again.allowed, true);
    assert.equal(again.idempotent, true);
    assert.equal(again.reservationId, reservationsForP1[0].id);
    const concurrent = await Promise.all([
      Promise.resolve(runtime.v7Runtime.reservePromptBudget(p1id)),
      Promise.resolve(runtime.v7Runtime.reservePromptBudget(p1id)),
    ]);
    assert.equal(concurrent[0].reservationId, reservationsForP1[0].id);
    assert.equal(concurrent[1].reservationId, reservationsForP1[0].id);
    assert.equal(ledger.listReservations().length, 1, 'retries never create a second reservation');

    let diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.body.enforcement.enabled.budget, true);
    assert.equal(diag.body.enforcement.budget.outstandingPromptReservations.length, 1);
    assert.equal(diag.body.enforcement.budget.outstandingPromptReservations[0].reservationId, reservationsForP1[0].id);
    assert.equal(diag.body.enforcement.budget.budgetHeldCount, 2);
    assert.ok(diag.body.enforcement.budget.budgetHeldPromptIds.includes(p2));
    assert.ok(diag.body.enforcement.budget.budgetHeldPromptIds.includes(p3));

    // Complete p1 -> reconcile the reserved estimate (60 estimated usage).
    workers.resolve(p1id, { status: 'completed' });
    await waitFor(() => promptRow(runtime.db, p1id).status === 'completed', { label: 'p1 completed' });
    const usageAfterP1 = ledger.usageEntries().filter((entry) => entry.reservationId === reservationsForP1[0].id);
    assert.equal(usageAfterP1.length, 1);
    assert.equal(usageAfterP1[0].kind, 'estimated');
    assert.equal(usageAfterP1[0].amountMinor, 60);
    assert.equal(ledger.snapshot({ at: clock.now }).totals.estimatedMinor, 60);
    await sleep(80);
    assert.equal(workers.dispatched.length, 1, 'still at cap: 60 used + 60 requested > 100');
    assert.equal(promptRow(runtime.db, p2).status, 'waiting');
    assert.equal(promptRow(runtime.db, p3).status, 'waiting');

    // Raise the cap to exactly 120 -> one held prompt is promoted and dispatched.
    let res = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      id: limitId, scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, dailyMinor: 120,
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    await waitFor(() => workers.dispatched.length === 2, { label: 'one held prompt promoted after limit raise' });
    const p2id = workers.dispatched[1].id;
    assert.equal(p2id, p2);
    await waitFor(() => promptRow(runtime.db, p3).status === 'waiting', { label: 'third prompt stays held at the exact cap' });
    assert.equal(metaOf(promptRow(runtime.db, p3)).v7BudgetHold.code, 'budget_exceeded');
    assert.equal(ledger.listReservations({ status: 'reserved' }).length, 1);

    // Complete p2 -> usage 120, exact cap; p3 stays held.
    workers.resolve(p2id, { status: 'completed' });
    await waitFor(() => promptRow(runtime.db, p2id).status === 'completed', { label: 'p2 completed' });
    await sleep(80);
    assert.equal(ledger.snapshot({ at: clock.now }).totals.estimatedMinor, 120);
    assert.equal(workers.dispatched.length, 2, 'explicit cap blocks the third dispatch at 120/120');
    assert.equal(promptRow(runtime.db, p3).status, 'waiting');

    // A local, genuinely free prompt is allowed even at the exact cap (zero cost).
    const localFree = await submitPrompt(runtime, projectId, 'LOCAL_FREE request at exact cap');
    await waitFor(() => workers.dispatched.length === 3, { label: 'local free prompt dispatches at cap' });
    assert.equal(workers.dispatched[2].id, localFree);
    workers.resolve(localFree, { status: 'completed' });
    await waitFor(() => promptRow(runtime.db, localFree).status === 'completed', { label: 'local free completed' });
    const freeEntries = ledger.usageEntries().filter((entry) => entry.reservationId && entry.amountMinor === 0 && entry.kind === 'estimated');
    assert.ok(freeEntries.length >= 1, 'local free is reserved at fixed 0, never guessed from a paid price');
    assert.equal(ledger.snapshot({ at: clock.now }).totals.estimatedMinor, 120, 'free prompt added zero spend');

    // An execute prompt with no bounded estimate is blocked (unknown is never zero),
    // even with headroom available.
    res = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      id: limitId, scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, dailyMinor: 400,
    });
    assert.equal(res.status, 201);
    // p3 is promoted at 400 and claims a slot; give it a worker resolution later.
    await waitFor(() => workers.dispatched.length === 4, { label: 'p3 promoted after cap raise' });
    assert.equal(workers.dispatched[3].id, p3);
    workers.resolve(p3, { status: 'completed' });
    await waitFor(() => promptRow(runtime.db, p3).status === 'completed', { label: 'p3 completed' });

    const unpriced = await submitPrompt(runtime, projectId, 'UNPRICED execute work', { mode: 'execute' });
    await waitFor(() => promptRow(runtime.db, unpriced).status === 'waiting', { label: 'unpriced execute prompt held' });
    await sleep(80);
    assert.equal(workers.dispatched.length, 4, 'no bounded estimate -> no dispatch');
    const unpricedMeta = metaOf(promptRow(runtime.db, unpriced));
    assert.equal(unpricedMeta.v7BudgetHold.code, 'budget_estimate_unavailable');
    const unpricedReservations = ledger.listReservations().filter((entry) => entry.note === `v7:prompt:${unpriced}`);
    assert.equal(unpricedReservations.length, 0, 'an unpriced prompt never reserves a guessed zero');
    diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.body.enforcement.budget.lastGate.code, 'budget_estimate_unavailable');
    assert.ok(ledger.listReservations().length >= 3);
  } finally {
    try { await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { runtime.db.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('V7 enforcement: failed/cancelled/aborted prompts release their hold; paid permission and explicit variable ceiling gate dispatch', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-enf-release-'));
  const clock = { now: BASE };
  const workers = gatedWorker();
  const estimator = (run) => {
    const text = run.prompt_text;
    if (text.includes('PAID_REQUEST')) return { pricing: 'fixed', estimatedMaxMinor: 25, source: 'paid-api-estimate', usesPaidApi: true };
    if (text.includes('UNBOUNDED')) return { pricing: 'unknown', source: 'variable-without-ceiling' };
    if (text.includes('CEILING_REQUEST')) return { pricing: 'unknown', ceilingMinor: 50, source: 'variable-with-ceiling' };
    return { pricing: 'fixed', estimatedMaxMinor: 40, estimatedMaxTokens: 5, estimatedMaxTimeMs: 10, source: 'fixed-estimate' };
  };
  const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
    dbPath: join(dir, 'v7.db'), dataDir: dir,
    autoStartScheduler: true, v7WatchdogTickMs: 0,
    v7Now: () => clock.now, v7HostResourceFacts: () => ({}),
    v7BudgetEnforcement: true, v7PromptCostEstimator: estimator,
    scheduler: {
      concurrency: 1, perProjectConcurrency: 1, pollMs: 15, heartbeatMs: 60, leaseMs: 2000, monitorMs: 20,
      worker: workers.worker,
    },
  });
  try {
    const projectId = await createProject(runtime);
    const limitRes = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, dailyMinor: 100,
    });
    assert.equal(limitRes.status, 201);
    const limitId = limitRes.body.limit.id;
    const ledger = runtime.v7Runtime.ledger;

    // Failure -> whole hold released, no invented usage.
    const failing = await submitPrompt(runtime, projectId, 'FAIL_REQUEST');
    await waitFor(() => workers.dispatched.length === 1, { label: 'failing prompt dispatched' });
    assert.equal(workers.dispatched[0].id, failing);
    workers.resolve(failing, { status: 'failed', error: 'simulated upstream failure' });
    await waitFor(() => promptRow(runtime.db, failing).status === 'failed', { label: 'failing prompt failed' });
    assert.equal(ledger.listReservations().filter((entry) => entry.note === `v7:prompt:${failing}`)[0].status, 'released');
    assert.equal(ledger.snapshot({ at: clock.now }).outstanding.amountMinor, 0);
    assert.equal(ledger.snapshot({ at: clock.now }).totals.entryCount, 0, 'a failure releases instead of inventing usage');
    let diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.body.enforcement.budget.outstandingPromptReservations.length, 0);

    // Cancellation of a running prompt -> coordinator abort -> release.
    const cancelling = await submitPrompt(runtime, projectId, 'CANCEL_REQUEST');
    await waitFor(() => workers.dispatched.length === 2 && workers.dispatched[1].id === cancelling, { label: 'cancel prompt dispatched' });
    const cancelRes = await request(runtime.app, 'POST', `/api/v1/prompts/${cancelling}/cancel`, { projectId, reason: 'test owner cancel' });
    assert.ok([200, 202].includes(cancelRes.status), JSON.stringify(cancelRes.body));
    await waitFor(() => promptRow(runtime.db, cancelling).status === 'cancelled', { label: 'cancel prompt cancelled' });
    assert.equal(ledger.listReservations().find((entry) => entry.note === `v7:prompt:${cancelling}`).status, 'released');
    assert.equal(ledger.snapshot({ at: clock.now }).outstanding.amountMinor, 0);
    assert.equal(ledger.snapshot({ at: clock.now }).totals.entryCount, 0);

    // Paid API without billing permission -> denied (not silently free).
    const paid = await submitPrompt(runtime, projectId, 'PAID_REQUEST');
    await waitFor(() => promptRow(runtime.db, paid).status === 'waiting', { label: 'paid prompt permission hold' });
    assert.equal(workers.dispatched.length, 2, 'paid prompt never dispatches without permission');
    assert.equal(metaOf(promptRow(runtime.db, paid)).v7BudgetHold.code, 'paid_api_permission_required');
    diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.body.enforcement.budget.lastGate.code, 'paid_api_permission_required');

    // Explicit, scoped, expiring owner grant -> the held prompt is promoted.
    const permission = await request(runtime.app, 'POST', '/api/v1/v7/budget/billing-permissions', {
      scope: { workspaceId: runtime.bootstrap.workspaceId }, expiresAt: clock.now + 3_600_000,
      note: 'w219 test paid permission', grantedBy: 'attacker', ownerId: 'attacker',
    });
    assert.equal(permission.status, 201, JSON.stringify(permission.body));
    assert.notEqual(permission.body.billingPermission.grantedBy, 'attacker');
    await waitFor(() => workers.dispatched.length === 3, { label: 'paid prompt promoted after permission grant' });
    assert.equal(workers.dispatched[2].id, paid);
    workers.resolve(paid, { status: 'completed' });
    await waitFor(() => promptRow(runtime.db, paid).status === 'completed', { label: 'paid prompt completed' });
    assert.equal(ledger.snapshot({ at: clock.now }).totals.estimatedMinor, 25);

    // Variable/unknown pricing without a ceiling is refused.
    const unbounded = await submitPrompt(runtime, projectId, 'UNBOUNDED_REQUEST');
    await waitFor(() => promptRow(runtime.db, unbounded).status === 'waiting', { label: 'unbounded variable prompt held' });
    assert.equal(metaOf(promptRow(runtime.db, unbounded)).v7BudgetHold.code, 'specific_ceiling_required');
    assert.equal(workers.dispatched.length, 3);
    diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.body.enforcement.budget.lastGate.requiresCeiling, true);

    // An explicit ceiling bounds the variable charge and is what gets reserved.
    const ceiling = await submitPrompt(runtime, projectId, 'CEILING_REQUEST');
    await waitFor(() => workers.dispatched.length === 4, { label: 'explicit-ceiling prompt dispatched' });
    assert.equal(workers.dispatched[3].id, ceiling);
    const ceilingReservation = ledger.listReservations().find((entry) => entry.note === `v7:prompt:${ceiling}`);
    assert.deepEqual(ceilingReservation.reserved, { amountMinor: 50, tokens: 0, timeMs: 0 });
    assert.equal(ceilingReservation.pricing, 'unknown');
    workers.resolve(ceiling, { status: 'completed' });
    await waitFor(() => promptRow(runtime.db, ceiling).status === 'completed', { label: 'ceiling prompt completed' });
    assert.equal(ledger.snapshot({ at: clock.now }).totals.estimatedMinor, 75);

    // Headroom remains at 100-75=25 only; keep limit intact for the next test.
    assert.equal(ledger.listLimits()[0].id, limitId);
  } finally {
    try { await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { runtime.db.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('V7 enforcement: a measured actual seam reconciles (with explicit overrun) and a thrown worker releases its hold', async () => {
  const clock = { now: BASE };
  let dispatchedActual = null;
  let actualGate = null;
  let throwDispatched = false;
  const ctx = newRuntime({
    now: BASE,
    v7BudgetEnforcement: true,
    v7PromptCostEstimator: () => ({ pricing: 'fixed', estimatedMaxMinor: 40, estimatedMaxTokens: 5, estimatedMaxTimeMs: 10, source: 'measured-seam-estimate' }),
    v7PromptCostActual: (_run, outcome) => {
      if (outcome?.status !== 'completed') return null;
      return { amountMinor: 45, tokens: 3, timeMs: 7, kind: 'measured' };
    },
    autoStartScheduler: true,
    scheduler: {
      concurrency: 1, perProjectConcurrency: 1, pollMs: 15, heartbeatMs: 60, leaseMs: 2000, monitorMs: 20,
      worker: async (run) => {
        if (run.prompt_text.includes('THROW')) { throwDispatched = true; throw new Error('simulated worker failure'); }
        dispatchedActual = run.id;
        return await new Promise((resolve) => { actualGate = resolve; });
      },
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const limitRes = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, dailyMinor: 100,
    });
    assert.equal(limitRes.status, 201);
    const ledger = runtime.v7Runtime.ledger;

    const actualPrompt = await submitPrompt(runtime, projectId, 'ACTUAL_MEASURED completion');
    await waitFor(() => actualGate !== null, { label: 'measured-actual prompt dispatched' });
    actualGate({ status: 'completed' });
    await waitFor(() => promptRow(runtime.db, actualPrompt).status === 'completed', { label: 'measured prompt completed' });
    const usage = ledger.usageEntries();
    assert.equal(usage.length, 1);
    assert.equal(usage[0].kind, 'measured');
    assert.equal(usage[0].amountMinor, 45);
    assert.equal(usage[0].tokens, 3);
    assert.equal(usage[0].timeMs, 7);
    assert.equal(usage[0].reservationId, ledger.listReservations()[0].id);
    assert.equal(ledger.listReservations()[0].status, 'settled');
    // 45 is above the 40 reservation: the truth is recorded, never clamped.
    assert.equal(usage[0].overrun.amountMinor, 5);
    const diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.body.enforcement.budget.recentPromptReservations[0].reconcileKind, 'measured');
    assert.equal(ledger.snapshot({ at: clock.now }).totals.measuredMinor, 45);

    // A worker that throws is a failed dispatch: release the hold, then let
    // the scheduler record its normal failed outcome.
    const throwPrompt = await submitPrompt(runtime, projectId, 'THROW worker failure');
    await waitFor(() => promptRow(runtime.db, throwPrompt).status === 'failed', { label: 'throwing worker failed' });
    assert.equal(throwDispatched, true);
    const throwReservation = ledger.listReservations().find((entry) => entry.note === `v7:prompt:${throwPrompt}`);
    assert.equal(throwReservation.status, 'released');
    assert.equal(ledger.usageEntries().length, 1, 'thrown failure adds no invented usage');
    assert.equal(ledger.snapshot({ at: clock.now }).outstanding.amountMinor, 0);
  } finally {
    try { await ctx.runtime?.scheduler?.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 3. Restart / crash reconciliation through the existing KV + ledger state.
// ---------------------------------------------------------------------------

test('V7 enforcement: an outstanding prompt reservation survives a crash restart, is reused (no double-reserve) and reconciles', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-enf-restart-'));
  const clock = { now: BASE };
  const estimator = () => ({ pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 7, estimatedMaxTimeMs: 9, source: 'restart-estimate' });
  let startedA = 0;
  let neverResolve = null;
  const held = new Promise((resolve) => { neverResolve = resolve; });
  const schedulerA = {
    concurrency: 1, perProjectConcurrency: 1, pollMs: 15, heartbeatMs: 40, leaseMs: 200, monitorMs: 20,
    now: () => clock.now,
    worker: async () => { startedA += 1; await held; return { status: 'completed' }; },
  };
  let ctxA = null;
  let ctxB = null;
  try {
    ctxA = newRuntime({
      dir, now: BASE, hostFacts: () => ({}),
      v7BudgetEnforcement: true, v7PromptCostEstimator: estimator,
      autoStartScheduler: true, scheduler: schedulerA,
    });
    const projectId = await createProject(ctxA.runtime);
    const limitRes = await request(ctxA.runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'workspace', scopeId: ctxA.runtime.bootstrap.workspaceId, dailyMinor: 120,
    });
    assert.equal(limitRes.status, 201);
    const promptId = await submitPrompt(ctxA.runtime, projectId, 'reservation must survive crash restart');
    await waitFor(() => startedA === 1, { label: 'runtime A claimed the prompt' });
    await waitFor(() => ctxA.runtime.v7Runtime.enforcementStatus().budget.outstandingPromptReservations.length === 1, { label: 'reservation persisted' });
    const before = ctxA.runtime.v7Runtime.enforcementStatus();
    const reservation = before.budget.outstandingPromptReservations[0];
    assert.equal(reservation.runId, promptId);
    assert.equal(before.budget.promptReservationCount, 1);
    const stored = JSON.parse(ctxA.runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
    assert.equal(stored.enforcement.promptReservations[promptId].reservationId, reservation.reservationId);

    // Simulate a process crash: stop all timers/lease heartbeats but never settle
    // the worker outcome, then close the DB. The durable row is left `running`
    // with its expired lease and the KV ledger row still holds the reservation.
    const oldScheduler = ctxA.runtime.scheduler;
    oldScheduler.stopping = true; oldScheduler.started = false;
    if (oldScheduler.timer) { clearTimeout(oldScheduler.timer); oldScheduler.timer = null; }
    for (const entry of oldScheduler.active.values()) {
      clearInterval(entry.heartbeatTimer); clearInterval(entry.monitorTimer);
    }
    ctxA.runtime.db.close();
    ctxA.runtime = null; // mark closed so closeRuntime does not throw/cleanup early

    clock.now += 1000; // lease (200ms) expired; recovery must requeue the row
    ctxB = newRuntime({
      dir, dbPath: ctxA.dbPath, now: clock.now, hostFacts: () => ({}),
      v7BudgetEnforcement: true, v7PromptCostEstimator: estimator,
      autoStartScheduler: true,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 15, heartbeatMs: 40, leaseMs: 200, monitorMs: 20,
        now: () => clock.now,
        worker: async () => ({ status: 'completed' }),
      },
    });
    await waitFor(() => promptRow(ctxB.runtime.db, promptId).status === 'completed', { timeoutMs: 5000, label: 'recovered prompt completed' });
    const runtimeB = ctxB.runtime;
    const ledger = runtimeB.v7Runtime.ledger;
    const reservations = ledger.listReservations().filter((entry) => entry.note === `v7:prompt:${promptId}`);
    assert.equal(reservations.length, 1, 'restart reuses the single durable reservation, never a second one');
    assert.equal(reservations[0].id, reservation.reservationId);
    assert.equal(reservations[0].status, 'settled');
    assert.equal(ledger.snapshot({ at: clock.now }).totals.estimatedMinor, 60);
    assert.equal(ledger.snapshot({ at: clock.now }).outstanding.amountMinor, 0);
    assert.equal(ledger.listLimits().length, 1);
    assert.equal(ledger.listLimits()[0].dailyMinor, 120);
    assert.equal(runtimeB.db.prepare('SELECT attempts FROM prompt_runs WHERE id = ?').get(promptId).attempts, 2, 'lease recovery re-claimed the same run');
    const diag = await request(runtimeB.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.body.enforcement.budget.outstandingPromptReservations.length, 0);
    assert.equal(diag.body.enforcement.budget.recentPromptReservations[0].status, 'reconciled');
    assert.equal(diag.body.enforcement.budget.recentPromptReservations[0].reservationId, reservation.reservationId);
  } finally {
    try { if (ctxA?.runtime) await ctxA.runtime.scheduler.stop({ timeoutMs: 200 }); } catch { /* already closed */ }
    try { if (ctxB?.runtime) await ctxB.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { ctxA?.runtime?.db?.close(); } catch { /* closed above */ }
    try { ctxB?.runtime?.db?.close(); } catch { /* best effort */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

test('V7 enforcement: graceful scheduler stop keeps the reservation for the restart re-claim (same id, no double reserve)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v7-enf-graceful-'));
  const clock = { now: BASE };
  const workers = gatedWorker();
  const estimator = () => ({ pricing: 'fixed', estimatedMaxMinor: 60, estimatedMaxTokens: 4, estimatedMaxTimeMs: 6, source: 'graceful-restart-estimate' });
  let ctxA = null;
  let ctxB = null;
  try {
    ctxA = newRuntime({
      dir, now: BASE, v7BudgetEnforcement: true, v7PromptCostEstimator: estimator,
      autoStartScheduler: true,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 15, heartbeatMs: 50, leaseMs: 2000, monitorMs: 20,
        worker: workers.worker,
      },
    });
    const projectId = await createProject(ctxA.runtime);
    const limitRes = await request(ctxA.runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'workspace', scopeId: ctxA.runtime.bootstrap.workspaceId, dailyMinor: 120,
    });
    assert.equal(limitRes.status, 201);
    const promptId = await submitPrompt(ctxA.runtime, projectId, 'graceful shutdown keeps the hold');
    await waitFor(() => workers.dispatched.length === 1, { label: 'graceful prompt dispatched' });
    const outstanding = ctxA.runtime.v7Runtime.enforcementStatus().budget.outstandingPromptReservations;
    assert.equal(outstanding.length, 1);
    assert.equal(outstanding[0].runId, promptId);
    const reservationId = outstanding[0].reservationId;

    // Graceful scheduler stop aborts with reason 'shutdown' and returns the row to queued.
    await ctxA.runtime.scheduler.stop({ timeoutMs: 2000 });
    await waitFor(() => promptRow(ctxA.runtime.db, promptId).status === 'queued', { label: 'graceful stop requeued the run' });
    const ledgerA = ctxA.runtime.v7Runtime.ledger;
    assert.equal(ledgerA.listReservations().length, 1);
    assert.equal(ledgerA.listReservations()[0].status, 'reserved', 'graceful shutdown keeps (does not release) the hold');
    assert.equal(ledgerA.usageEntries().length, 0);

    ctxA.runtime.db.close();
    const dbPath = ctxA.dbPath;
    ctxA.runtime = null;

    ctxB = newRuntime({
      dir, dbPath, now: clock.now, v7BudgetEnforcement: true, v7PromptCostEstimator: estimator,
      autoStartScheduler: true,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 15, heartbeatMs: 50, leaseMs: 2000, monitorMs: 20,
        worker: async () => ({ status: 'completed' }),
      },
    });
    await waitFor(() => promptRow(ctxB.runtime.db, promptId).status === 'completed', { label: 'graceful-restart prompt completed' });
    const ledgerB = ctxB.runtime.v7Runtime.ledger;
    const reservations = ledgerB.listReservations().filter((entry) => entry.note === `v7:prompt:${promptId}`);
    assert.equal(reservations.length, 1, 'restart reuses the held reservation');
    assert.equal(reservations[0].id, reservationId);
    assert.equal(reservations[0].status, 'settled');
    assert.equal(ledgerB.usageEntries().length, 1);
    assert.equal(ledgerB.usageEntries()[0].amountMinor, 60);
    assert.equal(ledgerB.usageEntries()[0].kind, 'estimated');
    assert.equal(ledgerB.snapshot({ at: clock.now }).outstanding.amountMinor, 0);
    assert.equal(ctxB.runtime.db.prepare('SELECT attempts FROM prompt_runs WHERE id = ?').get(promptId).attempts, 2);
  } finally {
    try { if (ctxA?.runtime) await ctxA.runtime.scheduler.stop({ timeoutMs: 300 }); } catch { /* already stopped */ }
    try { if (ctxB?.runtime) await ctxB.runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { ctxA?.runtime?.db?.close(); } catch { /* closed above */ }
    try { ctxB?.runtime?.db?.close(); } catch { /* best effort */ }
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 4. Default behavior unchanged + no configured limits allowed.
// ---------------------------------------------------------------------------

test('V7 enforcement: default (no flags) scheduling is unchanged even with fail-safe hardware and a tiny budget limit', async () => {
  const clock = { now: BASE };
  let started = 0;
  const ctx = newRuntime({
    now: BASE,
    hostFacts: () => ({}), // hardware evaluator would fail safe if it were enforced
    autoStartScheduler: true,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 2, pollMs: 15, heartbeatMs: 60, leaseMs: 2000, monitorMs: 20,
      worker: async () => { started += 1; return { status: 'completed' }; },
    },
  });
  let enforceOn = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const limitRes = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'workspace', scopeId: runtime.bootstrap.workspaceId, dailyMinor: 1,
    });
    assert.equal(limitRes.status, 201);
    const promptId = await submitPrompt(runtime, projectId, 'default path must still dispatch');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'default prompt completed' });
    assert.equal(started, 1);
    assert.equal(runtime.v7Runtime.ledger.listReservations().length, 0, 'default path creates no reservation');
    assert.equal(runtime.v7Runtime.ledger.usageEntries().length, 0);
    const diag = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
    assert.equal(diag.status, 200);
    assert.deepEqual(diag.body.enforcement.enabled, { hardware: false, budget: false, watchdogAdmissionBlock: false });
    assert.equal(diag.body.enforcement.budget.outstandingPromptReservations.length, 0);
    assert.equal(runtime.scheduler.concurrency, 2);
    // The advisory hardware route still reports fail-safe without blocking claims.
    const hw = await request(runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(hw.status, 200);
    assert.equal(hw.body.hardware.failSafe.active, true);

    // With budget enforcement ON but no configured limit, the same dispatch is
    // still allowed without an estimate (default/no-config path stays open).
    const ctx2 = newRuntime({
      now: BASE,
      v7BudgetEnforcement: true,
      scheduler: {
        concurrency: 1, perProjectConcurrency: 1, pollMs: 15, heartbeatMs: 60, leaseMs: 2000, monitorMs: 20,
        worker: async () => { started += 1; return { status: 'completed' }; },
      },
      autoStartScheduler: true,
    });
    enforceOn = ctx2;
    const project2 = await createProject(ctx2.runtime);
    const p2 = await submitPrompt(ctx2.runtime, project2, 'no limits configured remains allowed', { mode: 'execute' });
    await waitFor(() => promptRow(ctx2.runtime.db, p2).status === 'completed', { label: 'no-limit prompt completed' });
    assert.equal(ctx2.runtime.v7Runtime.ledger.listLimits().length, 0);
    assert.equal(ctx2.runtime.v7Runtime.ledger.listReservations().length, 0, 'no limits + no estimate: allowed without a hold');
  } finally {
    try { await ctx.runtime?.scheduler?.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    try { await enforceOn?.runtime?.scheduler?.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeRuntime(ctx);
    closeRuntime(enforceOn);
  }
});

// ---------------------------------------------------------------------------
// 5. B4 watchdog escalation admission hold (no kill/reassign).
// ---------------------------------------------------------------------------

test('V7 enforcement: watchdog escalation blocks admission only (no kill/reassign); owner acknowledgement allows retry', async () => {
  let started = 0;
  const ctx = newRuntime({
    now: BASE,
    v7WatchdogAdmissionBlock: true,
    autoStartScheduler: false,
    scheduler: {
      concurrency: 1, perProjectConcurrency: 1, pollMs: 15, heartbeatMs: 60, leaseMs: 2000, monitorMs: 20,
      worker: async () => { started += 1; return { status: 'completed' }; },
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const promptId = await submitPrompt(runtime, projectId, 'stalled token budget - watchdog escalate fixture');
    assert.equal(promptRow(runtime.db, promptId).status, 'queued');

    // Token cap -> deterministic 'escalate' decision for this run.
    const observed = await request(runtime.app, 'POST', '/api/v1/v7/watchdog/observations', {
      seq: 1, at: BASE, runId: promptId, provider: 'local-runtime',
      tokensUsed: 250_000, progressTokens: 1, sideEffectState: 'none', reassignAllowed: false,
    });
    assert.equal(observed.status, 200, JSON.stringify(observed.body));
    assert.equal(observed.body.decision.action, 'escalate');
    assert.equal(observed.body.decision.condition, 'token_cap_exceeded');
    const escalatedAudit = runtime.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'v7.watchdog_escalated'").get().c;
    assert.ok(escalatedAudit >= 1, 'escalation is durably recorded');
    const escalations = runtime.v7Runtime.enforcementStatus().watchdog;
    assert.equal(escalations.admissionBlockEnabled, true);
    assert.equal(escalations.advisoryOnly, true);
    assert.ok(escalations.escalationEvents[promptId]);

    runtime.scheduler.start();
    await waitFor(() => promptRow(runtime.db, promptId).status === 'blocked', { label: 'watchdog admission block outcome' });
    assert.equal(started, 0, 'escalated prompt is admitted-blocked, never dispatched');
    const blockedRow = promptRow(runtime.db, promptId);
    assert.equal(blockedRow.cancel_requested, 0, 'no kill/cancel is sent');
    assert.match(blockedRow.error, /watchdog admission blocked/);
    const wd = runtime.v7Runtime.watchdogStatus();
    const run = wd.runs.find((entry) => entry.runId === promptId);
    assert.ok(run);
    assert.equal(run.reassignmentsUsed, 0, 'no automatic reassignment');
    assert.equal(run.retriesUsed, 0, 'no automatic retry');
    const blockAudit = runtime.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'v7.admission_blocked' ORDER BY rowid DESC").all()
      .map((row) => JSON.parse(row.payload_json)).find((payload) => payload.kind === 'watchdog' && payload.runId === promptId);
    assert.ok(blockAudit, 'watchdog admission block is recorded');

    // Owner ack (not a kill): clears the escalation until watchdog escalates again.
    const ack = await request(runtime.app, 'POST', `/api/v1/v7/watchdog/prompt-runs/${promptId}/ack-escalation`);
    assert.equal(ack.status, 200, JSON.stringify(ack.body));
    assert.equal(ack.body.acknowledgement.runId, promptId);
    assert.ok(Number.isInteger(ack.body.acknowledgement.acknowledgedSeq));

    const retry = await request(runtime.app, 'POST', `/api/v1/prompts/${promptId}/retry`, { projectId });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'acknowledged prompt retried and completed' });
    assert.equal(started, 1);
    assert.equal(promptRow(runtime.db, promptId).cancel_requested, 0);
  } finally {
    try { await ctx.runtime?.scheduler?.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
    closeRuntime(ctx);
  }
});

// ---------------------------------------------------------------------------
// 6. Owner-only new enforcement routes over the loopback IdP.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w219test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w219-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43167/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2191', email: 'w219-owner@example.invalid', email_verified: true,
  name: 'W219 Owner', picture: 'https://example.invalid/w219-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2192', email: 'w219-second@example.invalid', email_verified: true,
  name: 'W219 Second', picture: 'https://example.invalid/w219-second.png',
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
      verifiedAt: new Date().toISOString(), method: 'w219-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w219-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w219-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w219_second';
  const userId = 'u_w219_second_owner';
  const workspaceId = 'w_w219_second';
  const projectId = 'p_w219_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)').run(orgId, owner.tenant_id, 'W219 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w219-second@example.invalid', 'W219 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W219 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W219 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('V7 enforcement diagnostics route is owner-only via loopback IdP (401 signed-out, 403 non-owner, owner 200)', async () => {
  const provider = await startIdp();
  try {
    await withAuthEnv({
      SHALL_GOOGLE_CLIENT_ID: provider.clientId, SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI, SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-v7-enf-auth-'));
      const runtime = createApp({ localAIAdmissionMode: 'off', /* W876: this suite drives a stubbed worker / non-local gates; local-AI admission out of scope */
        dbPath: join(dir, 'v7-auth.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => BASE, v7HostResourceFacts: () => ({}),
        v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
      });
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        // Signed-out -> 401 on every V7 route used by w220 plus the new ones.
        for (const path of ['/api/v1/v7/status', '/api/v1/v7/budget', '/api/v1/v7/hardware', '/api/v1/v7/watchdog', '/api/v1/v7/enforcement']) {
          const res = await runtime.app.request(`http://localhost${path}`);
          assert.equal(res.status, 401, path);
          assert.equal((await res.json()).code, 'auth/not-signed-in', path);
        }
        let res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/watchdog/prompt-runs/x/ack-escalation', {});
        assert.equal(res.status, 401);
        assert.equal((await res.json()).code, 'auth/not-signed-in');

        // Owner -> 200 and the full enforcement diagnostics shape.
        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/enforcement', { cookie: owner.cookie });
        assert.equal(res.status, 200, await res.clone().text());
        const body = await res.json();
        assert.equal(body.enforcement.schema, 'shall.v7Enforcement.status.v1');
        assert.deepEqual(body.enforcement.enabled, { hardware: true, budget: true, watchdogAdmissionBlock: true });
        assert.equal(body.enforcement.policy.defaultOff, true);
        assert.equal(body.enforcement.policy.neverKills, true);
        assert.equal(body.enforcement.policy.neverReassigns, true);
        for (const path of ['/api/v1/v7/status', '/api/v1/v7/budget', '/api/v1/v7/hardware', '/api/v1/v7/watchdog']) {
          const ok = await requestWithCookie(runtime.app, 'GET', path, { cookie: owner.cookie });
          assert.equal(ok.status, 200, path);
        }

        // A valid non-owner session -> 403 authz/route-not-wired, body spoof ignored.
        for (const path of ['/api/v1/v7/enforcement', '/api/v1/v7/status', '/api/v1/v7/budget']) {
          const denied = await requestWithCookie(runtime.app, 'GET', path, { cookie: other.cookie });
          assert.equal(denied.status, 403, path);
          assert.equal((await denied.json()).code, 'authz/route-not-wired');
        }
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/watchdog/prompt-runs/x/ack-escalation', {
          cookie: other.cookie, body: { ownerId: runtime.bootstrap.owner.id, isOwner: true },
        });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'authz/route-not-wired');
        // The denied ack did not mutate persisted enforcement state.
        const stored = JSON.parse(runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
        assert.deepEqual(stored.enforcement.watchdogAcks, {});
      } finally {
        try { runtime.db.close(); } catch { /* closed */ }
        rmSync(dir, { recursive: true, force: true });
      }
    });
  } finally {
    await provider.close();
  }
});

// V7.1 P0-04 unified spending authority — INDEPENDENT validation (SW-370).
//
// Read-only against production source. Every test builds a temp runtime from a
// fresh temp dataDir and a SQLite FILE through all 70 migrations, with a fixed
// clock, the real DurablePromptScheduler / HTTP routes and an injected
// deterministic worker. The auth test is the only one that opens a socket: the
// loopback test IdP on 127.0.0.1. No provider, model, paid API or real user
// data is touched.
//
// This file intentionally re-derives the expected contract from the docs and
// the observed public surfaces (HTTP responses, persisted state) rather than
// re-using the implementer's own helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_SPENDING_STATE_KEY } from '../src/spendingRuntime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const BASE = Date.parse('2026-12-23T00:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const ONES = Object.freeze({});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Flags this file relies on must not leak in from the developer shell.
const CLEAN_ENV = Object.freeze({
  SHALL_V7_UNIFIED_SPENDING: undefined,
  SHALL_V7_BUDGET_ENFORCEMENT: undefined,
  SHALL_V7_BOUNDARY_FACADE: undefined,
  SHALL_V7_EXECUTION_POLICY: undefined,
  SHALL_V7_EGRESS_ENFORCEMENT: undefined,
  SHALL_V7_HARDWARE_ENFORCEMENT: undefined,
  SHALL_V7_WATCHDOG_ADMISSION_BLOCK: undefined,
  SHALL_GOOGLE_CLIENT_ID: undefined, SHALL_GOOGLE_CLIENT_SECRET: undefined,
  SHALL_GOOGLE_REDIRECT_URI: undefined, SHALL_AUTH_TEST_IDP: undefined,
  SHALL_AUTH_TEST_DATA: undefined, SHALL_AUTH_COOKIE_SECURE: undefined,
  SHALL_TEST_ONLY_IDP: undefined, SHALL_API_TOKEN: undefined,
  SHALL_OWNER_EMAIL: undefined, SHALL_OWNER_NAME: undefined,
});

async function withEnv(overrides, run) {
  const keys = new Set([...Object.keys(CLEAN_ENV), ...Object.keys(overrides)]);
  const saved = {};
  for (const key of keys) saved[key] = process.env[key];
  try {
    for (const key of keys) {
      const value = Object.prototype.hasOwnProperty.call(overrides, key) ? overrides[key] : CLEAN_ENV[key];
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

async function waitFor(check, { timeoutMs = 8000, intervalMs = 12, label = 'condition' } = {}) {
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
  worker = null, scheduler = {}, unified = true, useEnvFlags = false, extra = {},
} = {}) {
  const effectiveDir = dir ?? mkdtempSync(join(tmpdir(), 'shall-w370-independent-'));
  const effectiveDbPath = dbPath ?? join(effectiveDir, 'v7-independent-spending.db');
  const options = {
    localAIAdmissionMode: 'off', // W876: this suite drives a stubbed worker / spending gates; local-AI admission out of scope
    dbPath: effectiveDbPath,
    dataDir: effectiveDir,
    autoStartScheduler,
    v7WatchdogTickMs: 0,
    v7Now: () => clock.now,
    v7HostResourceFacts: () => ONES,
    scheduler: {
      concurrency: 2, perProjectConcurrency: 2, pollMs: 10,
      heartbeatMs: 80, leaseMs: 5000, monitorMs: 20,
      now: () => clock.now,
      ...(worker ? { worker } : {}),
      ...scheduler,
    },
    ...(useEnvFlags ? {} : {
      v7UnifiedSpending: unified,
      v7BudgetEnforcement: false,
      v7BoundaryFacade: false,
      v7ExecutionPolicy: false,
      v7EgressEnforcement: false,
      v7HardwareEnforcement: false,
      v7WatchdogAdmissionBlock: false,
    }),
    ...extra,
  };
  const runtime = createApp(options);
  return { runtime, dir: effectiveDir, dbPath: effectiveDbPath, clock };
}

function closeCtx(ctx, { keepDir = false } = {}) {
  try { ctx?.runtime?.db?.close(); } catch { /* closed */ }
  if (!keepDir) {
    try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

async function stopSchedulerAbove(ctx) {
  try { await ctx?.runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* best effort */ }
}

async function createProject(runtime, name = 'W370 Independent Spending Project') {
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
    category: 'prompt', source: 'w370-independent-test', ...extra,
  });
}

function spendingStateRow(runtime) {
  return runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_SPENDING_STATE_KEY);
}

function legacyLimitBody(runtime, extra = {}) {
  return { scope: 'account', scopeId: runtime.bootstrap.owner.id, dailyMinor: 50, monthlyMinor: 50, ...extra };
}

const accountBudget = (runtime, extra = {}) => ({
  path: { accountId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId },
  ...extra,
});

// ---------------------------------------------------------------------------
// 1. SHALL_V7_UNIFIED_SPENDING env ON/OFF baseline.
// ---------------------------------------------------------------------------

test('W370 independent: env SHALL_V7_UNIFIED_SPENDING unset keeps the legacy ledger and writes no unified state; =1 routes legacy limits into the unified authority', async () => {
  await withEnv({}, async () => {
    const clock = { now: BASE };
    let ctx = newRuntime({ clock, autoStartScheduler: false, useEnvFlags: true });
    try {
      const { runtime } = ctx;
      assert.equal(runtime.v7Spending.enabled, false, 'flag OFF by default');
      const projectId = await createProject(runtime);
      assert.ok(projectId);

      const created = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', legacyLimitBody(runtime));
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert.equal(created.body.authority, undefined, 'legacy response has no unified marker while OFF');
      assert.equal(created.body.limit.authority, undefined);
      assert.equal(created.body.limit.dailyMinor, 50);

      assert.equal(runtime.v7Runtime.budget.limits().limits.length, 1, 'legacy ledger owns the limit');
      assert.equal(runtime.v7Spending.listBudgets().length, 0, 'unified authority has no budget while OFF');
      assert.equal(spendingStateRow(runtime), undefined, 'no v7.spending.state.v1 row is written while OFF');
      const listed = await request(runtime.app, 'GET', '/api/v1/v7/budget/limits');
      assert.equal(listed.status, 200);
      assert.equal(listed.body.authority, undefined);
      assert.equal(listed.body.limits.length, 1);
    } finally {
      closeCtx(ctx);
    }

    await withEnv({ SHALL_V7_UNIFIED_SPENDING: '1' }, async () => {
      ctx = newRuntime({ clock, autoStartScheduler: false, useEnvFlags: true });
      try {
        const { runtime } = ctx;
        assert.equal(runtime.v7Spending.enabled, true, '=1 activates the unified authority through createApp default');
        const projectId = await createProject(runtime);
        assert.ok(projectId);
        const created = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', legacyLimitBody(runtime, {
          dailyMinor: 70, monthlyMinor: 70,
        }));
        assert.equal(created.status, 201, JSON.stringify(created.body));
        assert.equal(created.body.authority, 'unified');
        assert.equal(created.body.limit.authority, 'unified');
        assert.deepEqual(created.body.limit.budgetPath, { accountId: runtime.bootstrap.owner.id });
        assert.equal(runtime.v7Runtime.budget.limits().limits.length, 0, 'the legacy ledger is not written while ON');
        const listed = await request(runtime.app, 'GET', '/api/v1/v7/budget/limits');
        assert.equal(listed.status, 200);
        assert.equal(listed.body.authority, 'unified');
        assert.equal(listed.body.mode, 'unified-spending');
        assert.equal(listed.body.limits.length, 1);
        assert.equal(runtime.v7Spending.listBudgets().length, 1);
      } finally {
        closeCtx(ctx);
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 2. Legacy config/read routes project into the ONE unified authority.
// ---------------------------------------------------------------------------

test('W370 independent: legacy budget routes project/write the unified authority — hierarchy min clamp, same-id update, invalid scopes rejected, unified ids not deletable', async () => {
  const clock = { now: BASE };
  let workerCalls = 0;
  const ctx = newRuntime({
    clock, autoStartScheduler: false,
    worker: async () => { workerCalls += 1; return { status: 'completed' }; },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const ownerId = runtime.bootstrap.owner.id;
    const workspaceId = runtime.bootstrap.workspaceId;

    const account = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'account', scopeId: ownerId, dailyMinor: 1000, monthlyMinor: 1000, label: 'w370 account',
    });
    assert.equal(account.status, 201, JSON.stringify(account.body));
    assert.equal(account.body.authority, 'unified');
    assert.equal(account.body.limit.scope, 'account');
    assert.equal(account.body.limit.scopeId, ownerId);
    assert.deepEqual(account.body.limit.budgetPath, { accountId: ownerId });
    assert.equal(account.body.limit.requested.dailyMinor, 1000);
    assert.equal(account.body.limit.effective.dailyMinor, 1000);
    assert.equal(runtime.v7Runtime.budget.limits().limits.length, 0);

    const workspace = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'workspace', scopeId: workspaceId, dailyMinor: 50, monthlyMinor: 50, label: 'w370 workspace',
    });
    assert.equal(workspace.status, 201, JSON.stringify(workspace.body));
    assert.deepEqual(workspace.body.limit.budgetPath, { accountId: ownerId, workspaceId });
    assert.equal(workspace.body.limit.effective.dailyMinor, 50);

    const project = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'project', scopeId: projectId, dailyMinor: 2000, monthlyMinor: 2000, label: 'w370 project request',
    });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    assert.deepEqual(project.body.limit.budgetPath, { accountId: ownerId, workspaceId, projectId });
    assert.equal(project.body.limit.requested.dailyMinor, 2000, 'the request is retained');
    assert.equal(project.body.limit.effective.dailyMinor, 50, 'the ancestor minimum is the effective cap');
    assert.equal(project.body.limit.dailyMinor, 50, 'legacy flat field reports the enforced value');
    assert.equal(project.body.limit.clamped, true);
    assert.ok(project.body.limit.clampedMetrics.includes('dailyMinor'));
    assert.equal(project.body.limit.parentId, workspace.body.limit.id, 'the project budget descends from the workspace budget');

    // Legacy reads are projections of the unified state (no legacy limits).
    const limits = await request(runtime.app, 'GET', '/api/v1/v7/budget/limits');
    assert.equal(limits.status, 200);
    assert.equal(limits.body.authority, 'unified');
    assert.equal(limits.body.limits.length, 3);
    assert.equal(limits.body.limits.find((entry) => entry.id === project.body.limit.id).dailyMinor, 50);
    assert.equal(limits.body.unmigratedLegacyLimits, undefined);
    const budget = await request(runtime.app, 'GET', '/api/v1/v7/budget');
    assert.equal(budget.status, 200);
    assert.equal(budget.body.authority, 'unified');
    assert.equal(budget.body.budget.authority, 'unified');
    assert.equal(budget.body.budget.limits.length, 3);
    assert.equal(budget.body.budget.snapshot.budgets.length, 3);
    const status = await request(runtime.app, 'GET', '/api/v1/v7/status');
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.budget.authority, 'unified');
    assert.equal(status.body.budget.limitCount, 3);

    // A same-id legacy update mutates the same unified node, re-clamping the child.
    const updated = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      id: workspace.body.limit.id, scope: 'workspace', scopeId: workspaceId, dailyMinor: 25, monthlyMinor: 25,
    });
    assert.equal(updated.status, 201, JSON.stringify(updated.body));
    assert.equal(updated.body.limit.id, workspace.body.limit.id, 'same unified budget id');
    const afterUpdate = await spendingStatus(runtime);
    assert.equal(afterUpdate.budgets.length, 3, 'update does not create a fourth budget');
    const projectAfter = afterUpdate.budgets.find((entry) => entry.id === project.body.limit.id);
    assert.equal(projectAfter.effective.dailyMinor, 25);
    assert.equal(projectAfter.requested.dailyMinor, 2000);
    assert.equal(projectAfter.clamped, true);

    // Unsupported / invalid legacy writes are refused without mutating state.
    const before = spendingStateRow(runtime).value_json;
    for (const body of [
      { scope: 'team', scopeId: 'team-x', dailyMinor: 1 },
      { scope: 'overnight_session', scopeId: 'sess-x', dailyMinor: 1 },
      { scope: 'account', scopeId: ownerId, dailyMinor: 1, unknownField: true },
      { scope: 'account', scopeId: ownerId },
    ]) {
      const bad = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', body);
      assert.equal(bad.status, 400, JSON.stringify(bad.body));
      assert.match(String(bad.body.code), /^v7\/budget-legacy-/);
    }
    assert.equal(spendingStateRow(runtime).value_json, before, 'refused legacy writes mutate nothing');

    // A unified budget cannot be removed through the legacy route.
    for (const method of ['DELETE', 'POST']) {
      const path = method === 'DELETE'
        ? `/api/v1/v7/budget/limits/${project.body.limit.id}`
        : `/api/v1/v7/budget/limits/${project.body.limit.id}/remove`;
      const removed = await request(runtime.app, method, path, method === 'POST' ? {} : undefined);
      assert.equal(removed.status, 409, JSON.stringify(removed.body));
      assert.equal(removed.body.code, 'v7/budget-legacy-remove-unsupported');
      assert.equal(removed.body.authority, 'unified');
    }
    assert.equal((await spendingStatus(runtime)).budgets.length, 3);

    // Outstanding reads are unified projections too.
    const outstanding = await request(runtime.app, 'GET', '/api/v1/v7/budget/outstanding');
    assert.equal(outstanding.status, 200);
    assert.equal(outstanding.body.authority, 'unified');
    assert.deepEqual(outstanding.body.outstanding, []);
    const outstanding2 = await request(runtime.app, 'GET', '/api/v1/v7/budget/reservations/outstanding');
    assert.equal(outstanding2.status, 200);
    assert.equal(outstanding2.body.authority, 'unified');
    assert.equal(runtime.v7Runtime.budget.limits().limits.length, 0, 'the legacy ledger still holds no limits');

    // The legacy-configured cap is the ONE cap the unified gate enforces:
    // effective 25 after the update, a 60 estimate is held with no dispatch.
    const promptId = await submitPrompt(runtime, projectId, 'W370 legacy-configured cap must hold this prompt');
    runtime.scheduler.start();
    await waitFor(() => promptRow(runtime.db, promptId).status === 'waiting', { label: 'prompt held by legacy-configured cap' });
    assert.equal(metaOf(promptRow(runtime.db, promptId)).v7SpendingHold?.code, 'budget_exceeded');
    assert.equal(workerCalls, 0);
    assert.equal((await spendingStatus(runtime)).operations.callCount, 0);
    // Raising the same legacy-configured workspace id promotes and completes it once.
    const raise = await request(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      id: workspace.body.limit.id, scope: 'workspace', scopeId: workspaceId, dailyMinor: 100, monthlyMinor: 100,
    });
    assert.equal(raise.status, 201, JSON.stringify(raise.body));
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'prompt completed after legacy cap raise' });
    assert.equal(workerCalls, 1);
    assert.equal(metaOf(promptRow(runtime.db, promptId)).v7SpendingHold, undefined, 'promotion cleared the stale hold marker');
    const finalStatus = await spendingStatus(runtime);
    assert.equal(finalStatus.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(finalStatus.operations.callCount, 1, 'the denied claim and the promoted claim made exactly one authority call');
    assert.equal(finalStatus.budgets.length, 3);
    assert.equal(finalStatus.budgets.find((entry) => entry.id === workspace.body.limit.id).effective.dailyMinor, 100);
  } finally {
    await stopSchedulerAbove(ctx);
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 3. Every legacy hold-model mutation is refused 409 and mutates nothing.
// ---------------------------------------------------------------------------

test('W370 independent: legacy hold-model routes (preflight/reserve/reconcile/release/quarantine/unknown/profile/billing) return 409 v7/budget-authority-unified without mutating state', async () => {
  const clock = { now: BASE };
  const ctx = newRuntime({ clock, autoStartScheduler: false });
  try {
    const { runtime } = ctx;
    const created = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(runtime, {
      dailyMinor: 100, monthlyMinor: 100,
    }));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const before = spendingStateRow(runtime).value_json;
    const statusBefore = await spendingStatus(runtime);

    const cases = [
      ['/api/v1/v7/budget/preflight', {
        scope: { accountId: runtime.bootstrap.owner.id }, estimatedMaxMinor: 10,
      }, { use: 'GET /api/v1/v7/spending/status' }],
      ['/api/v1/v7/budget/reservations', {
        scope: { accountId: runtime.bootstrap.owner.id }, estimatedMaxMinor: 10,
      }, { use: null }],
      ['/api/v1/v7/budget/reservations/res_w370/reconcile', { actual: { kind: 'measured', amountMinor: 1 } },
        { use: 'GET /api/v1/v7/spending/receipts' }],
      ['/api/v1/v7/budget/reservations/res_w370/release', { reason: 'w370 probe' },
        { use: 'GET /api/v1/v7/spending/receipts' }],
      ['/api/v1/v7/budget/quarantine', {}, { use: 'POST /api/v1/v7/spending/quarantine' }],
      ['/api/v1/v7/budget/unknown/usage_w370/resolve', { kind: 'measured', amountMinor: 1 },
        { use: 'POST /api/v1/v7/spending/unknown/:usageId/resolve' }],
      ['/api/v1/v7/budget/unattended-profiles', { id: 'w370-profile', additionalPaidLimitMinor: 1 },
        { use: 'POST /api/v1/v7/spending/unattended-profiles' }],
      ['/api/v1/v7/budget/billing-permissions', {
        scope: 'account', scopeId: runtime.bootstrap.owner.id, expiresAt: clock.now + 60_000,
      }, { use: 'POST /api/v1/v7/spending/billing-permissions' }],
      ['/api/v1/v7/budget/billing-permissions/bp_w370/revoke', {},
        { use: 'POST /api/v1/v7/spending/billing-permissions/:id/revoke' }],
    ];
    for (const [path, body, expect] of cases) {
      const res = await request(runtime.app, 'POST', path, body);
      assert.equal(res.status, 409, `${path}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, 'v7/budget-authority-unified', path);
      assert.equal(res.body.authority, 'unified', path);
      assert.match(String(res.body.route), /^POST \/api\/v1\/v7\/budget\//, `${path} route`);
      if (expect.use) assert.equal(res.body.use, expect.use, `${path} use pointer`);
      assert.equal(typeof res.body.error, 'string');
      assert.match(res.body.error, /no legacy ledger state was changed/);
    }

    assert.equal(spendingStateRow(runtime).value_json, before, 'all refused routes left the unified state untouched');
    const statusAfter = await spendingStatus(runtime);
    assert.equal(statusAfter.revision, statusBefore.revision);
    assert.equal(statusAfter.budgets.length, 1);
    assert.equal(runtime.v7Runtime.budget.limits().limits.length, 0, 'legacy ledger got no limit');
    assert.equal(runtime.v7Spending.listBillingPermissions().length, 0, 'no billing permission was granted');
    assert.equal(runtime.v7Spending.listUnattendedProfiles().some((entry) => entry.id === 'w370-profile'), false,
      'no legacy profile was written');
    assert.equal(runtime.v7Spending.listReservations().reservations.length, 0, 'no reservation was written');
  } finally {
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 4. Pre-existing legacy limits fail closed until removed (removal-only).
// ---------------------------------------------------------------------------

test('W370 independent: a pre-existing legacy ledger limit fails closed when unified turns ON (legacy_budget_limit_unmigrated, no reservation) until removal promotes the prompt once', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w370-unmigrated-'));
  const dbPath = join(dir, 'v7-unmigrated.db');
  const clock = { now: BASE };
  let ctxA = null;
  let ctxB = null;
  let workerCalls = 0;
  try {
    ctxA = newRuntime({ dir, dbPath, clock, autoStartScheduler: false, unified: false });
    const projectId = await createProject(ctxA.runtime);
    const limit = await request(ctxA.runtime.app, 'POST', '/api/v1/v7/budget/limits', {
      scope: 'account', scopeId: ctxA.runtime.bootstrap.owner.id, dailyMinor: 80, monthlyMinor: 80,
    });
    assert.equal(limit.status, 201, JSON.stringify(limit.body));
    assert.equal(limit.body.authority, undefined);
    assert.equal(ctxA.runtime.v7Runtime.budget.limits().limits.length, 1);
    ctxA.runtime.db.close();
    ctxA.runtime = null;

    ctxB = newRuntime({
      dir, dbPath, clock, autoStartScheduler: false,
      worker: async () => { workerCalls += 1; return { status: 'completed' }; },
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    const { runtime } = ctxB;
    const limits = await request(runtime.app, 'GET', '/api/v1/v7/budget/limits');
    assert.equal(limits.status, 200, JSON.stringify(limits.body));
    assert.equal(limits.body.authority, 'unified');
    assert.deepEqual(limits.body.limits, [], 'the legacy limit is NOT imported');
    assert.equal(limits.body.unmigratedLegacyLimits.length, 1);
    assert.equal(limits.body.unmigratedLegacyLimits[0].id, limit.body.limit.id);
    const budget = await request(runtime.app, 'GET', '/api/v1/v7/budget');
    assert.equal(budget.status, 200);
    assert.equal(budget.body.budget.unmigratedLegacyLimits.count, 1);
    assert.equal(budget.body.budget.unmigratedLegacyLimits.code, 'legacy_budget_limit_unmigrated');
    assert.equal((await spendingStatus(runtime)).budgets.length, 0);

    const promptId = await submitPrompt(runtime, projectId, 'w370 prompt must not pass an unmigrated legacy cap');
    runtime.scheduler.start();
    await waitFor(() => promptRow(runtime.db, promptId).status === 'waiting', { label: 'prompt held by unmigrated legacy limit' });
    const held = promptRow(runtime.db, promptId);
    assert.equal(metaOf(held).v7SpendingHold?.code, 'legacy_budget_limit_unmigrated');
    assert.match(metaOf(held).v7SpendingHold.message, /legacy v7 budget limit/);
    assert.equal(workerCalls, 0, 'no worker dispatch while a legacy cap is unmigrated');
    assert.equal((await spendingStatus(runtime)).promptReservationCount, 0, 'no unified reservation was made');
    assert.equal(runtime.v7Runtime.budget.limits().limits.length, 1, 'the legacy limit is left untouched');

    const removed = await request(runtime.app, 'DELETE', `/api/v1/v7/budget/limits/${limit.body.limit.id}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    assert.equal(removed.body.removed, true);
    assert.equal(removed.body.authority, 'legacy');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'prompt completed after legacy limit removal' });
    assert.equal(workerCalls, 1, 'the held prompt was promoted and dispatched exactly once');
    const after = await spendingStatus(runtime);
    assert.equal(after.budgets.length, 0, 'removal alone does not create a unified cap');
    assert.equal(after.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(runtime.v7Runtime.budget.limits().limits.length, 0);
    assert.equal(metaOf(promptRow(runtime.db, promptId)).v7SpendingHold, undefined);
  } finally {
    await stopSchedulerAbove(ctxB);
    try { ctxA?.runtime?.db?.close(); } catch { /* closed */ }
    closeCtx(ctxB);
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 5. Budget creation / validation / upsert via the real owner route.
// ---------------------------------------------------------------------------

test('W370 independent: POST /spending/budgets validates the hierarchy, upserts by path, clamps children and persists a sha256 envelope', async () => {
  const clock = { now: BASE };
  const ctx = newRuntime({ clock, autoStartScheduler: false });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    assert.equal(spendingStateRow(runtime), undefined, 'no state row before the first mutation');

    const invalid = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', {
      path: { workspaceId: runtime.bootstrap.workspaceId }, dailyMinor: 10,
    });
    assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
    assert.equal(runtime.v7Spending.listBudgets().length, 0);
    assert.equal(spendingStateRow(runtime), undefined, 'an invalid budget writes no state row');

    const created = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', {
      path: { accountId: runtime.bootstrap.owner.id }, dailyMinor: 100, monthlyMinor: 100, label: 'w370 account cap',
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const budget = created.body.budget;
    assert.equal(typeof budget.id, 'string');
    assert.equal(budget.requested.dailyMinor, 100);
    assert.equal(budget.effective.dailyMinor, 100);
    assert.equal(budget.clamped, false);
    let listed = await request(runtime.app, 'GET', '/api/v1/v7/spending/budgets');
    assert.equal(listed.status, 200);
    assert.equal(listed.body.budgets.length, 1);
    assert.equal(listed.body.currency, 'USD');

    const row = spendingStateRow(runtime);
    assert.ok(row, 'budget creation persisted the unified state');
    const envelope = JSON.parse(row.value_json);
    assert.equal(envelope.schema, 'shall.v7Spending.state.v1');
    assert.equal(envelope.digest.algorithm, 'sha256');
    assert.match(envelope.digest.hex, /^[0-9a-f]{64}$/);
    assert.ok(JSON.parse(envelope.payload.authority).budgets.length === 1);

    // Same path, same id: an upsert (not a new budget).
    const upsert = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', {
      path: { accountId: runtime.bootstrap.owner.id }, dailyMinor: 70, monthlyMinor: 70, label: 'w370 account cap',
    });
    assert.equal(upsert.status, 201, JSON.stringify(upsert.body));
    assert.equal(upsert.body.budget.id, budget.id, 'same path upserts the same id');
    assert.equal(upsert.body.budget.requested.dailyMinor, 70);
    assert.equal(runtime.v7Spending.listBudgets().length, 1);

    const child = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', {
      path: {
        accountId: runtime.bootstrap.owner.id,
        workspaceId: runtime.bootstrap.workspaceId,
        projectId,
      },
      dailyMinor: 500, monthlyMinor: 500, label: 'w370 project child',
    });
    assert.equal(child.status, 201, JSON.stringify(child.body));
    assert.equal(child.body.budget.requested.dailyMinor, 500);
    assert.equal(child.body.budget.effective.dailyMinor, 70, 'child cannot widen the account parent');
    assert.equal(child.body.budget.clamped, true);
    assert.ok(child.body.budget.clampedMetrics.includes('dailyMinor'));
    assert.equal(child.body.budget.parentId, budget.id);

    const status = await spendingStatus(runtime);
    assert.equal(status.enabled, true);
    assert.equal(status.flag, 'SHALL_V7_UNIFIED_SPENDING');
    assert.equal(status.budgets.length, 2);
    assert.equal(status.policy.unknownNeverZero, true);
    assert.equal(status.policy.paidFallback, 'disabled');

    const v7status = await request(runtime.app, 'GET', '/api/v1/v7/status');
    assert.equal(v7status.status, 200, JSON.stringify(v7status.body));
    assert.equal(v7status.body.budget.authority, 'unified');
    assert.equal(v7status.body.budget.limitCount, 2);
  } finally {
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 6. Reserve -> settle (measured) and release (failed) through real routes.
// ---------------------------------------------------------------------------

test('W370 independent: a prompt reserves before dispatch, settles at a measured actual with the unused hold released, and a failed prompt releases its whole hold', async () => {
  const clock = { now: BASE };
  let workerCalls = 0;
  const ctx = newRuntime({
    clock, autoStartScheduler: true,
    worker: async (run) => {
      workerCalls += 1;
      if (String(run.prompt_text).includes('W370FAIL')) return { status: 'failed', error: 'synthetic w370 failure' };
      return { status: 'completed' };
    },
    extra: {
      v7PromptCostEstimator: fixedEstimate(40),
      v7PromptCostActual: () => ({ kind: 'measured', amountMinor: 25, tokens: 7, timeMs: 11 }),
    },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const created = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(runtime, {
      dailyMinor: 100, monthlyMinor: 100,
    }));
    assert.equal(created.status, 201, JSON.stringify(created.body));

    const okId = await submitPrompt(runtime, projectId, 'W370 measured completion prompt');
    await waitFor(() => promptRow(runtime.db, okId).status === 'completed', { label: 'measured prompt completed' });
    assert.equal(workerCalls, 1);
    let status = await spendingStatus(runtime);
    assert.equal(status.outstandingPromptReservationCount, 0);
    assert.equal(status.operations.callCount, 1);
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.totals.byLabel.measured.count, 1);
    assert.equal(status.totals.byLabel.measured.amountMinor, 25, 'settles at measured actual, not the 40 estimate');
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 25);
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 75);

    let reservations = await request(runtime.app, 'GET', '/api/v1/v7/spending/reservations');
    assert.equal(reservations.status, 200);
    const okReservation = reservations.body.reservations.find((entry) => entry.promptRunId === okId);
    assert.ok(okReservation, 'reservation is linked to the prompt run');
    assert.equal(okReservation.status, 'settled');
    assert.equal(okReservation.reserved.amountMinor, 40, 'the 40 maximum was held before dispatch');
    assert.equal(reservations.body.promptReservations.find((entry) => entry.runId === okId).status, 'settled');

    let receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${okId}`);
    assert.equal(receipts.status, 200);
    assert.equal(receipts.body.receipts.length, 1);
    const receipt = receipts.body.receipts[0];
    assert.equal(receipt.settlement, 'reconcile');
    assert.equal(receipt.kind, 'measured');
    assert.equal(receipt.amountMinor, 25);
    assert.equal(receipt.released.amountMinor, 15, 'unused 15 minor released');
    assert.equal(receipt.capBreached, false);

    const failedId = await submitPrompt(runtime, projectId, 'W370FAIL prompt releases its hold');
    await waitFor(() => promptRow(runtime.db, failedId).status === 'failed', { label: 'failed prompt released' });
    assert.equal(workerCalls, 2);
    status = await spendingStatus(runtime);
    assert.equal(status.totals.byLabel.measured.amountMinor, 25, 'a failed attempt invents no usage');
    assert.equal(status.outstandingPromptReservationCount, 0);
    assert.equal(status.operations.callCount, 2, 'the failed attempt did reserve once');
    assert.equal(status.operations.receiptCount, 1, 'a release writes no settlement receipt');
    const failedRecord = status.promptReservations.find((entry) => entry.runId === failedId);
    assert.equal(failedRecord.status, 'released');
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 25, 'the whole hold was returned');
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 75);
    reservations = await request(runtime.app, 'GET', '/api/v1/v7/spending/reservations');
    assert.equal(reservations.body.reservations.find((entry) => entry.promptRunId === failedId).status, 'released');
    receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${failedId}`);
    assert.equal(receipts.body.receipts.length, 0);
  } finally {
    await stopSchedulerAbove(ctx);
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 7. Concurrent holds never overspend; the loser is denied with no reservation.
// ---------------------------------------------------------------------------

test('W370 independent: five concurrently claimed prompts with a 100 cap and 40 estimate allow only two simultaneous holds (80) — the rest are denied budget_exceeded and never dispatched', async () => {
  const clock = { now: BASE };
  let workerCalls = 0;
  let releaseWorkers = null;
  const gate = new Promise((resolve) => { releaseWorkers = resolve; });
  const ctx = newRuntime({
    clock, autoStartScheduler: false,
    worker: async () => { workerCalls += 1; await gate; return { status: 'completed' }; },
    scheduler: { concurrency: 5, perProjectConcurrency: 5 },
    extra: { v7PromptCostEstimator: fixedEstimate(40) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const created = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(runtime, {
      dailyMinor: 100, monthlyMinor: 100,
    }));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const ids = [];
    for (let index = 0; index < 5; index += 1) {
      ids.push(await submitPrompt(runtime, projectId, `W370 concurrent prompt ${index}`));
    }
    runtime.scheduler.start();
    await waitFor(() => {
      const rows = runtime.db.prepare('SELECT status FROM prompt_runs').all();
      return rows.filter((row) => row.status === 'running').length === 2
        && rows.filter((row) => row.status === 'waiting').length === 3;
    }, { label: 'two simultaneous holds and three denials' });
    assert.equal(workerCalls, 2, 'only the two reserved prompts reached the worker');
    let status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 2);
    assert.equal(status.outstandingPromptReservationCount, 2);
    assert.equal(status.outstandingPromptReservationCount * 40, 80);
    assert.ok(status.outstanding.amountMinor === 80 || status.outstanding.amountMinor === undefined,
      `outstanding total must not exceed the cap (got ${status.outstanding.amountMinor})`);
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 20, '80 of the 100 cap is held, never 120');
    for (const id of ids) {
      const row = promptRow(runtime.db, id);
      if (row.status === 'waiting') {
        assert.equal(metaOf(row).v7SpendingHold?.code, 'budget_exceeded');
        const receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${id}`);
        assert.equal(receipts.body.receipts.length, 0);
      }
    }

    releaseWorkers();
    await waitFor(() => {
      const rows = runtime.db.prepare('SELECT status FROM prompt_runs').all();
      return rows.filter((row) => row.status === 'completed').length === 2
        && rows.filter((row) => row.status === 'waiting').length === 3;
    }, { label: 'two prompts completed, three remain held' });
    assert.equal(workerCalls, 2, 'the held prompts were never dispatched after the completion');
    status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 2);
    assert.equal(status.operations.receiptCount, 2);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 80);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 80);
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 20);

    // An additional prompt is insufficient-budget denied with no reservation.
    const extraId = await submitPrompt(runtime, projectId, 'W370 insufficient budget');
    await waitFor(() => promptRow(runtime.db, extraId).status === 'waiting', { label: 'insufficient budget prompt held' });
    assert.equal(metaOf(promptRow(runtime.db, extraId)).v7SpendingHold?.code, 'budget_exceeded');
    assert.equal(workerCalls, 2);
    assert.equal((await spendingStatus(runtime)).operations.callCount, 2);
  } finally {
    releaseWorkers?.();
    await stopSchedulerAbove(ctx);
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 8. Permission / billing rules through the real owner routes.
// ---------------------------------------------------------------------------

test('W370 independent: paid prompts need an unexpired unrevoked billing permission (grant/revoke route), and unattended spends need an explicit profile instead of a zero default', async () => {
  const clock = { now: BASE };
  let workerCalls = 0;
  const estimator = (run) => {
    const text = String(run?.prompt_text ?? '');
    const base = {
      pricing: 'fixed', estimatedMaxMinor: 30, estimatedMaxTokens: 0, estimatedMaxTimeMs: 0,
      category: 'prompt', source: 'w370-permission-test',
    };
    if (text.includes('W370UNATTENDED')) return { ...base, unattended: true, usesPaidApi: false };
    return { ...base, usesPaidApi: text.includes('W370PAID') };
  };
  const ctx = newRuntime({
    clock, autoStartScheduler: true,
    worker: async () => { workerCalls += 1; return { status: 'completed' }; },
    extra: { v7PromptCostEstimator: estimator },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const budget = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(runtime, {
      dailyMinor: 1000, monthlyMinor: 1000,
    }));
    assert.equal(budget.status, 201, JSON.stringify(budget.body));

    // Paid API usage without a permission is held, no reservation, no worker.
    const noPermId = await submitPrompt(runtime, projectId, 'W370PAID needs an explicit permission');
    await waitFor(() => promptRow(runtime.db, noPermId).status === 'waiting', { label: 'paid prompt held without permission' });
    assert.equal(metaOf(promptRow(runtime.db, noPermId)).v7SpendingHold?.code, 'paid_api_permission_required');
    assert.equal(workerCalls, 0);
    assert.equal((await spendingStatus(runtime)).operations.callCount, 0);

    // Owner grants via the real route; grantedBy from the body is ignored.
    const expiresAt = clock.now + 60 * 60 * 1000;
    const grant = await request(runtime.app, 'POST', '/api/v1/v7/spending/billing-permissions', {
      scope: { accountId: runtime.bootstrap.owner.id }, expiresAt,
      note: 'w370 independent grant', grantedBy: 'W370-SPOOFED-ACTOR',
    });
    assert.equal(grant.status, 201, JSON.stringify(grant.body));
    const permission = grant.body.billingPermission;
    assert.equal(typeof permission.id, 'string');
    assert.notEqual(permission.grantedBy, 'W370-SPOOFED-ACTOR', 'a body grantedBy is never trusted');
    assert.equal(permission.revokedAt, null);
    assert.equal(permission.expiresAt, expiresAt);
    const listedPermissions = await request(runtime.app, 'GET', '/api/v1/v7/spending/billing-permissions');
    assert.equal(listedPermissions.status, 200);
    assert.equal(listedPermissions.body.billingPermissions.length, 1);

    // Granting promotes the held prompt; it completes once on the same permission.
    await waitFor(() => promptRow(runtime.db, noPermId).status === 'completed', { label: 'prompt completed after billing grant' });
    assert.equal(workerCalls, 1);
    let status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 1);
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 30);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 30);

    // Revocation is immediate and blocks new paid claims (no reservation).
    const revoked = await request(runtime.app, 'POST', `/api/v1/v7/spending/billing-permissions/${permission.id}/revoke`, {});
    assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
    assert.notEqual(revoked.body.billingPermission.revokedAt, null);
    const afterRevokeId = await submitPrompt(runtime, projectId, 'W370PAID after revoke');
    await waitFor(() => promptRow(runtime.db, afterRevokeId).status === 'waiting', { label: 'paid prompt held after revoke' });
    assert.equal(metaOf(promptRow(runtime.db, afterRevokeId)).v7SpendingHold?.code, 'paid_api_permission_required');
    assert.equal(workerCalls, 1);
    status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 1, 'the revoked attempt did not reserve');
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 30);
    // Cancel the revoked prompt so a later grant does not promote it again.
    const cancelledAfterRevoke = await request(runtime.app, 'POST', `/api/v1/prompts/${afterRevokeId}/cancel`, { projectId });
    assert.equal(cancelledAfterRevoke.status, 200, JSON.stringify(cancelledAfterRevoke.body));

    // Expiry: a permission is valid before expiresAt and invalid at/after it.
    const shortGrant = await request(runtime.app, 'POST', '/api/v1/v7/spending/billing-permissions', {
      scope: { accountId: runtime.bootstrap.owner.id }, expiresAt: clock.now + 10_000,
    });
    assert.equal(shortGrant.status, 201, JSON.stringify(shortGrant.body));
    const beforeExpiryId = await submitPrompt(runtime, projectId, 'W370PAID before expiry');
    await waitFor(() => promptRow(runtime.db, beforeExpiryId).status === 'completed', { label: 'paid prompt completed before expiry' });
    assert.equal(workerCalls, 2);
    clock.now += 10_001;
    const afterExpiryId = await submitPrompt(runtime, projectId, 'W370PAID after expiry');
    await waitFor(() => promptRow(runtime.db, afterExpiryId).status === 'waiting', { label: 'paid prompt held after expiry' });
    assert.equal(metaOf(promptRow(runtime.db, afterExpiryId)).v7SpendingHold?.code, 'paid_api_permission_required');
    assert.equal(workerCalls, 2);
    status = await spendingStatus(runtime);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 60);

    // Unattended default profile is zero: denied until the owner configures it.
    const unattendedId = await submitPrompt(runtime, projectId, 'W370UNATTENDED prompt');
    await waitFor(() => promptRow(runtime.db, unattendedId).status === 'waiting', { label: 'unattended prompt held at zero default' });
    assert.equal(metaOf(promptRow(runtime.db, unattendedId)).v7SpendingHold?.code, 'unattended_additional_paid_disabled');
    assert.equal(workerCalls, 2);
    const profile = await request(runtime.app, 'POST', '/api/v1/v7/spending/unattended-profiles', {
      id: 'default', additionalPaidLimitMinor: 100,
    });
    assert.equal(profile.status, 201, JSON.stringify(profile.body));
    await waitFor(() => promptRow(runtime.db, unattendedId).status === 'completed', { label: 'unattended prompt completed after profile grant' });
    assert.equal(workerCalls, 3);
    status = await spendingStatus(runtime);
    assert.equal(status.totals.byLabel.estimated.amountMinor, 90);
  } finally {
    await stopSchedulerAbove(ctx);
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 9. Pure authority idempotent replay + conflict; no second dispatch.
// ---------------------------------------------------------------------------

test('W370 independent: SpendingAuthority.reserve replay with the same identity returns the same reservation and shouldDispatch=false; a changed payload is idempotency_conflict', async () => {
  const clock = { now: BASE };
  const ctx = newRuntime({ clock, autoStartScheduler: false });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const budget = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(runtime, {
      dailyMinor: 500, monthlyMinor: 500,
    }));
    assert.equal(budget.status, 201, JSON.stringify(budget.body));
    const authority = runtime.v7Spending.authority;
    const requestBody = {
      scope: {
        accountId: runtime.bootstrap.owner.id,
        workspaceId: runtime.bootstrap.workspaceId,
        projectId,
      },
      call: {
        operationId: 'w370-independent-replay-op',
        idempotencyKey: 'w370-independent-replay-key',
        attempt: 1,
        channel: 'scheduler',
      },
      category: 'prompt',
      pricing: 'fixed',
      estimatedMaxMinor: 10,
      estimatedMaxTokens: 0,
      estimatedMaxTimeMs: 0,
      unattended: false,
      usesPaidApi: false,
      ttlMs: 60_000,
      note: 'w370 independent replay probe',
    };
    const first = authority.reserve(requestBody);
    assert.equal(first.allowed, true, JSON.stringify(first));
    assert.equal(first.duplicate, false);
    assert.equal(first.shouldDispatch, true);
    assert.equal(typeof first.reservationId, 'string');
    let snapshot = authority.snapshot({ at: clock.now });
    assert.equal(snapshot.operations.callCount, 1);

    const replay = authority.reserve({ ...requestBody });
    assert.equal(replay.allowed, true, JSON.stringify(replay));
    assert.equal(replay.duplicate, true);
    assert.equal(replay.idempotentReplay, true);
    assert.equal(replay.shouldDispatch, false, 'a replay must never be dispatched again');
    assert.equal(replay.reservationId, first.reservationId);
    snapshot = authority.snapshot({ at: clock.now });
    assert.equal(snapshot.operations.callCount, 1, 'no new authority call for an idempotent replay');
    assert.equal(snapshot.budgets[0].windows.daily.amountMinor.remaining, 490);

    const conflict = authority.reserve({ ...requestBody, estimatedMaxMinor: 11 });
    assert.equal(conflict.allowed, false, JSON.stringify(conflict));
    assert.equal(conflict.code, 'idempotency_conflict');
    assert.equal(conflict.duplicate, false);
    snapshot = authority.snapshot({ at: clock.now });
    assert.equal(snapshot.operations.callCount, 1);

    const reconciled = authority.reconcile(first.reservationId, { kind: 'measured', amountMinor: 5 });
    assert.equal(reconciled.reconciled, true);
    const replayAfterSettle = authority.reserve({ ...requestBody });
    assert.equal(replayAfterSettle.allowed, true);
    assert.equal(replayAfterSettle.duplicate, true);
    assert.equal(replayAfterSettle.shouldDispatch, false);
    assert.equal(replayAfterSettle.receipt.id, reconciled.receipt.id);
    snapshot = authority.snapshot({ at: clock.now });
    assert.equal(snapshot.operations.callCount, 1);
    assert.equal(snapshot.operations.receiptCount, 1);
  } finally {
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 10. Prompt-level same-attempt replay is refused; a real retry is a new attempt.
// ---------------------------------------------------------------------------

test('W370 independent: a released attempt cannot be re-reserved under the same identity (spending_already_settled); POST /prompts/:id/retry reserves a distinct attempt-2 identity', async () => {
  const clock = { now: BASE };
  let workerCalls = 0;
  const ctx = newRuntime({
    clock, autoStartScheduler: true,
    worker: async () => {
      workerCalls += 1;
      if (workerCalls === 1) return { status: 'failed', error: 'w370 first attempt failure' };
      return { status: 'completed' };
    },
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const budget = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(runtime, {
      dailyMinor: 120, monthlyMinor: 120,
    }));
    assert.equal(budget.status, 201, JSON.stringify(budget.body));

    const promptId = await submitPrompt(runtime, projectId, 'W370 failed attempt then retry');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'failed', { label: 'first attempt failed' });
    let status = await spendingStatus(runtime);
    assert.equal(workerCalls, 1);
    assert.equal(promptRow(runtime.db, promptId).attempts, 1);
    assert.equal(status.operations.callCount, 1);
    assert.equal(status.promptReservations.find((entry) => entry.runId === promptId).status, 'released');
    assert.equal(status.totals.entryCount, 0);

    const replay = runtime.v7Spending.reservePromptDispatch(promptRow(runtime.db, promptId));
    assert.equal(replay.allowed, false, JSON.stringify(replay));
    assert.equal(replay.code, 'spending_already_settled');
    status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 1, 'same-attempt replay created no new authority call');
    assert.equal(status.promptReservationCount, 1);

    const retry = await request(runtime.app, 'POST', `/api/v1/prompts/${promptId}/retry`, { projectId });
    assert.equal(retry.status, 200, JSON.stringify(retry.body));
    await waitFor(() => promptRow(runtime.db, promptId).status === 'completed', { label: 'attempt 2 completed' });
    assert.equal(workerCalls, 2);
    assert.equal(promptRow(runtime.db, promptId).attempts, 2);
    status = await spendingStatus(runtime);
    assert.equal(status.operations.callCount, 2);
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.promptReservationCount, 2);
    assert.deepEqual(status.promptReservations.map((entry) => entry.attempt).sort(), [1, 2]);
    const ids = status.promptReservations.map((entry) => entry.reservationId);
    assert.notEqual(ids[0], ids[1], 'the retry got its own reservation identity');
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60, 'only the successful attempt consumes usage');
    const receipts = await request(runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${promptId}`);
    assert.equal(receipts.body.receipts.length, 1);
    assert.equal(receipts.body.receipts[0].attempt, 2);
    assert.equal(receipts.body.receipts[0].category, 'retry');

    // Replaying the now-settled attempt 2 is refused too.
    const replay2 = runtime.v7Spending.reservePromptDispatch(promptRow(runtime.db, promptId));
    assert.equal(replay2.allowed, false);
    assert.equal(replay2.code, 'spending_already_settled');
    assert.equal((await spendingStatus(runtime)).operations.callCount, 2);
    assert.equal(workerCalls, 2);
  } finally {
    await stopSchedulerAbove(ctx);
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 11. Stale / expired reservation: expired reported, quarantine to unknown,
//     blocked until owner resolution; no silent zero.
// ---------------------------------------------------------------------------

test('W370 independent: an outstanding reservation past its 7-day TTL reports expired, quarantines to unknown (null, never zero), blocks a new paid reservation until the owner resolves it via route', async () => {
  const clock = { now: BASE };
  const ctx = newRuntime({
    clock, autoStartScheduler: false,
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const budget = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(runtime, {
      dailyMinor: 200, monthlyMinor: 200,
    }));
    assert.equal(budget.status, 201, JSON.stringify(budget.body));

    const staleId = await submitPrompt(runtime, projectId, 'W370 stale outstanding reservation');
    const reserved = runtime.v7Spending.reservePromptDispatch(promptRow(runtime.db, staleId));
    assert.equal(reserved.allowed, true, JSON.stringify(reserved));
    const reservationId = reserved.reservationId;
    let status = await spendingStatus(runtime);
    assert.equal(status.outstandingPromptReservationCount, 1);
    assert.equal(status.outstandingCalls.length, 1);
    assert.equal(status.outstandingCalls[0].expired, false);
    const legacyOutstanding = await request(runtime.app, 'GET', '/api/v1/v7/budget/outstanding');
    assert.equal(legacyOutstanding.status, 200);
    assert.equal(legacyOutstanding.body.authority, 'unified');
    assert.equal(legacyOutstanding.body.outstanding.length, 1);
    assert.equal(legacyOutstanding.body.outstanding[0].id, reservationId,
      'legacy outstanding is a projection of the same unified reservation');

    clock.now += 7 * DAY + 60_000; // the prompt reservation TTL has elapsed
    status = await spendingStatus(runtime);
    assert.equal(status.outstandingCalls.length, 1);
    assert.equal(status.outstandingCalls[0].expired, true, 'expiry is computed from the injected clock');
    assert.equal(status.outstandingCalls[0].reservationId, reservationId);
    assert.equal(status.outstandingCalls[0].ageMs >= 7 * DAY, true);

    // The adapter's reclaim path still reuses the outstanding (now expired) hold
    // until the owner acts — an idempotent replay, no new authority call.
    const replay = runtime.v7Spending.reservePromptDispatch(promptRow(runtime.db, staleId));
    assert.equal(replay.allowed, true);
    assert.equal(replay.reused, true);
    assert.equal(replay.idempotent, true);
    assert.equal(replay.reservationId, reservationId);
    assert.equal((await spendingStatus(runtime)).operations.callCount, 1);

    const quarantine = await request(runtime.app, 'POST', '/api/v1/v7/spending/quarantine', {});
    assert.equal(quarantine.status, 200, JSON.stringify(quarantine.body));
    assert.equal(quarantine.body.quarantine.quarantinedCount, 1);
    assert.equal(quarantine.body.quarantine.quarantined[0].reservationId, reservationId);

    status = await spendingStatus(runtime);
    assert.equal(status.outstandingPromptReservationCount, 0);
    assert.equal(status.outstandingCalls.length, 0);
    assert.equal(status.complete, false, 'an unknown cost makes the ledger incomplete');
    assert.equal(status.unresolvedCosts.length, 1);
    const unresolved = status.unresolvedCosts[0];
    assert.equal(unresolved.label, 'unknown');
    assert.equal(unresolved.amountMinor, null, 'unknown is never zero');
    assert.equal(unresolved.operationId, `prompt:${staleId}`);
    assert.equal(status.totals.byLabel.unknown.amountMinor, null);
    assert.equal(status.totals.unknownAmountMinor, null);

    // A new prompt cannot reserve while an unresolved unknown overlaps its scope.
    const blockedId = await submitPrompt(runtime, projectId, 'W370 blocked by unresolved unknown cost');
    const blocked = runtime.v7Spending.reservePromptDispatch(promptRow(runtime.db, blockedId));
    assert.equal(blocked.allowed, false, JSON.stringify(blocked));
    assert.equal(blocked.code, 'unresolved_unknown_cost');
    assert.equal((await spendingStatus(runtime)).operations.callCount, 1, 'a denial writes no authority call');

    const resolved = await request(runtime.app, 'POST', `/api/v1/v7/spending/unknown/${unresolved.usageId}/resolve`, {
      kind: 'measured', amountMinor: 12, note: 'w370 owner verified provider receipt',
    });
    assert.equal(resolved.status, 200, JSON.stringify(resolved.body));
    status = await spendingStatus(runtime);
    assert.equal(status.unresolvedCosts.length, 0);
    assert.equal(status.complete, true);
    assert.equal(status.totals.byLabel.measured.amountMinor, 12, 'resolution appends measured truth');

    const allowed = runtime.v7Spending.reservePromptDispatch(promptRow(runtime.db, blockedId));
    assert.equal(allowed.allowed, true, JSON.stringify(allowed));
    assert.equal(typeof allowed.reservationId, 'string');
    assert.notEqual(allowed.reservationId, reservationId, 'the new attempt gets a new reservation');
    const released = runtime.v7Spending.releasePromptDispatch(blockedId, { reason: 'w370 independent test cleanup' });
    assert.equal(released.ok, true);
    assert.equal(released.released, true);
  } finally {
    await stopSchedulerAbove(ctx);
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 12. Restart persistence + restart reuse of an outstanding reservation.
// ---------------------------------------------------------------------------

test('W370 independent: budgets, usage and an outstanding reservation survive a restart; the re-claim reuses the same reservation id (one authority call) and a second restart still shows settled usage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w370-restart-'));
  const dbPath = join(dir, 'v7-restart.db');
  const clock = { now: BASE };
  let ctxA = null;
  let ctxB = null;
  let ctxC = null;
  let workerCalls = 0;
  let projectId = null;
  let promptId = null;
  let reservationId = null;
  try {
    ctxA = newRuntime({
      dir, dbPath, clock, autoStartScheduler: false,
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    projectId = await createProject(ctxA.runtime);
    const budget = await request(ctxA.runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(ctxA.runtime, {
      dailyMinor: 100, monthlyMinor: 100,
    }));
    assert.equal(budget.status, 201, JSON.stringify(budget.body));
    promptId = await submitPrompt(ctxA.runtime, projectId, 'W370 reservation survives restart');
    const reserved = ctxA.runtime.v7Spending.reservePromptDispatch(promptRow(ctxA.runtime.db, promptId));
    assert.equal(reserved.allowed, true, JSON.stringify(reserved));
    reservationId = reserved.reservationId;
    const stateBefore = spendingStateRow(ctxA.runtime).value_json;
    assert.equal(ctxA.runtime.v7Spending.status().outstandingPromptReservationCount, 1);
    ctxA.runtime.db.close();
    ctxA.runtime = null;

    ctxB = newRuntime({
      dir, dbPath, clock, autoStartScheduler: false,
      worker: async () => { workerCalls += 1; return { status: 'completed' }; },
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    let status = await spendingStatus(ctxB.runtime);
    assert.equal(status.budgets.length, 1, 'budget reloaded');
    assert.equal(status.budgets[0].requested.dailyMinor, 100);
    assert.equal(status.outstandingPromptReservationCount, 1, 'outstanding hold reloaded');
    assert.equal(status.promptReservations[0].reservationId, reservationId);
    assert.equal(spendingStateRow(ctxB.runtime).value_json, stateBefore, 'restart did not mutate the state');

    await ctxB.runtime.scheduler.start();
    await waitFor(() => promptRow(ctxB.runtime.db, promptId).status === 'completed', { label: 'prompt completed after restart reclaim' });
    assert.equal(workerCalls, 1, 'one worker dispatch after restart');
    status = await spendingStatus(ctxB.runtime);
    assert.equal(status.operations.callCount, 1, 'the re-claim reused the persisted reservation, no second authority call');
    assert.equal(status.operations.receiptCount, 1);
    assert.equal(status.promptReservationCount, 1);
    assert.equal(status.promptReservations[0].reservationId, reservationId);
    assert.equal(status.promptReservations[0].status, 'settled');
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60);
    assert.equal(status.budgets[0].windows.daily.amountMinor.used, 60);
    assert.equal(status.budgets[0].windows.daily.amountMinor.remaining, 40);
    assert.equal(promptRow(ctxB.runtime.db, promptId).attempts, 1);
    await stopSchedulerAbove(ctxB);
    ctxB.runtime.db.close();
    ctxB.runtime = null;

    ctxC = newRuntime({ dir, dbPath, clock, autoStartScheduler: false });
    status = await spendingStatus(ctxC.runtime);
    assert.equal(status.budgets.length, 1, 'budget survives a second restart');
    assert.equal(status.totals.byLabel.estimated.amountMinor, 60, 'settled usage survives a second restart');
    assert.equal(status.promptReservationCount, 1);
    assert.equal(status.promptReservations[0].status, 'settled');
    const reservations = await request(ctxC.runtime.app, 'GET', '/api/v1/v7/spending/reservations');
    assert.equal(reservations.status, 200);
    assert.equal(reservations.body.reservations.length, 1);
    assert.equal(reservations.body.reservations[0].id, reservationId);
    const receipts = await request(ctxC.runtime.app, 'GET', `/api/v1/v7/spending/receipts?operationId=prompt:${promptId}`);
    assert.equal(receipts.status, 200);
    assert.equal(receipts.body.receipts.length, 1);
    assert.equal(receipts.body.receipts[0].amountMinor, 60);
  } finally {
    await stopSchedulerAbove(ctxA);
    await stopSchedulerAbove(ctxB);
    await stopSchedulerAbove(ctxC);
    try { ctxA?.runtime?.db?.close(); } catch { /* closed */ }
    try { ctxB?.runtime?.db?.close(); } catch { /* closed */ }
    closeCtx(ctxC);
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 13. Tamper-evident state fails closed on every spending + legacy route.
// ---------------------------------------------------------------------------

test('W370 independent: a tampered v7.spending.state.v1 (usage amount changed, old digest kept) makes every spending and legacy budget route 503, holds the prompt with v7/spending-state-unreadable and never rewrites the row', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w370-tamper-'));
  const dbPath = join(dir, 'v7-tamper.db');
  const clock = { now: BASE };
  let ctxA = null;
  let ctxB = null;
  let workerCalls = 0;
  try {
    ctxA = newRuntime({
      dir, dbPath, clock, autoStartScheduler: true,
      worker: async () => ({ status: 'completed' }),
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    const projectId = await createProject(ctxA.runtime);
    const budget = await request(ctxA.runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(ctxA.runtime, {
      dailyMinor: 100, monthlyMinor: 100,
    }));
    assert.equal(budget.status, 201, JSON.stringify(budget.body));
    const seeded = await submitPrompt(ctxA.runtime, projectId, 'W370 tamper seed prompt');
    await waitFor(() => promptRow(ctxA.runtime.db, seeded).status === 'completed', { label: 'tamper seed prompt completed' });
    await stopSchedulerAbove(ctxA);

    const envelope = JSON.parse(spendingStateRow(ctxA.runtime).value_json);
    const state = JSON.parse(envelope.payload.authority);
    assert.ok(state.ledger.usage.length >= 1, 'a settled usage entry exists to tamper');
    state.ledger.usage[0].amountMinor = 1; // change the truth, keep the old digest
    const tampered = JSON.parse(JSON.stringify(envelope));
    tampered.payload.authority = JSON.stringify(state);
    ctxA.runtime.db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?')
      .run(JSON.stringify(tampered), V7_SPENDING_STATE_KEY);
    const tamperedRaw = spendingStateRow(ctxA.runtime).value_json;
    ctxA.runtime.db.close();
    ctxA.runtime = null;

    ctxB = newRuntime({
      dir, dbPath, clock, autoStartScheduler: true,
      worker: async () => { workerCalls += 1; return { status: 'completed' }; },
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    const { runtime } = ctxB;
    const reads = [
      '/api/v1/v7/spending/status',
      '/api/v1/v7/spending/budgets',
      '/api/v1/v7/spending/reservations',
      '/api/v1/v7/spending/receipts',
      '/api/v1/v7/spending/billing-permissions',
      '/api/v1/v7/budget',
      '/api/v1/v7/budget/limits',
      '/api/v1/v7/budget/outstanding',
    ];
    for (const path of reads) {
      const res = await request(runtime.app, 'GET', path);
      assert.equal(res.status, 503, `${path}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, 'v7/spending-state-unreadable', path);
    }
    const writes = [
      ['/api/v1/v7/spending/budgets', accountBudget(runtime, { dailyMinor: 10, monthlyMinor: 10 })],
      ['/api/v1/v7/spending/quarantine', {}],
      ['/api/v1/v7/spending/billing-permissions', {
        scope: { accountId: runtime.bootstrap.owner.id }, expiresAt: clock.now + 60_000,
      }],
      ['/api/v1/v7/spending/unattended-profiles', { id: 'w370-tampered-profile' }],
      ['/api/v1/v7/spending/unknown/unknown_w370/resolve', { kind: 'measured', amountMinor: 1 }],
      ['/api/v1/v7/budget/limits', legacyLimitBody(runtime)],
    ];
    for (const [path, body] of writes) {
      const res = await request(runtime.app, 'POST', path, body);
      assert.equal(res.status, 503, `${path}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.code, 'v7/spending-state-unreadable', path);
    }
    const promptId = await submitPrompt(runtime, projectId, 'W370 prompt must not dispatch on tampered state');
    await waitFor(() => promptRow(runtime.db, promptId).status === 'waiting', { label: 'prompt held by tampered state' });
    assert.equal(metaOf(promptRow(runtime.db, promptId)).v7SpendingHold?.code, 'v7/spending-state-unreadable');
    assert.equal(workerCalls, 0, 'no worker dispatch on tampered state');
    assert.equal(spendingStateRow(runtime).value_json, tamperedRaw, 'the tampered row is left exactly as found');
  } finally {
    await stopSchedulerAbove(ctxA);
    await stopSchedulerAbove(ctxB);
    try { ctxA?.runtime?.db?.close(); } catch { /* closed */ }
    closeCtx(ctxB);
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 14. Direct POST /api/v1/execute/:workItemId reserves through the unified
//     SpendingAuthority. Fixed probe (SW-377): budget 1 blocks the normal
//     prompt path AND the direct execute path with zero runner calls/effects.
// ---------------------------------------------------------------------------

test('W370 FIXED (SW-377): with a 1-minor unified cap a normal prompt is held budget_exceeded and direct POST /api/v1/execute/:workItemId is denied with 0 runner calls, 0 reservations and no receipt', async () => {
  const clock = { now: BASE };
  const ctx = newRuntime({
    clock, autoStartScheduler: false,
    worker: async () => ({ status: 'completed' }),
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  let repoDir = null;
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime, 'W370 direct execute gap project');
    const budget = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(runtime, {
      dailyMinor: 1, monthlyMinor: 1,
    }));
    assert.equal(budget.status, 201, JSON.stringify(budget.body));

    // Control: the normal prompt path is held by the unified cap with no dispatch.
    const normalId = await submitPrompt(runtime, projectId, 'W370 normal prompt at the cap must be held');
    runtime.scheduler.start();
    await waitFor(() => promptRow(runtime.db, normalId).status === 'waiting', { label: 'normal prompt held by the 1-minor cap' });
    assert.equal(metaOf(promptRow(runtime.db, normalId)).v7SpendingHold?.code, 'budget_exceeded');
    await stopSchedulerAbove(ctx);

    // Direct execute: seed a work item, a repository and an eligible provider.
    const initiative = await request(runtime.app, 'POST', '/api/v1/initiatives', {
      projectId, promptText: 'W370 direct execute synthetic work item',
    });
    assert.equal(initiative.status, 201, JSON.stringify(initiative.body));
    const workItemId = initiative.body.id;
    repoDir = realpathSync(mkdtempSync(join(tmpdir(), 'shall-w370-repo-')));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.email', 'w370@example.invalid'], { cwd: repoDir });
    execFileSync('git', ['config', 'user.name', 'W370 Test'], { cwd: repoDir });
    writeFileSync(join(repoDir, 'README.md'), '# w370 fixture\n');
    execFileSync('git', ['add', 'README.md'], { cwd: repoDir });
    execFileSync('git', ['commit', '-qm', 'w370 fixture'], { cwd: repoDir });
    runtime.db.prepare(`INSERT INTO repositories (id, project_id, provider, name, url, default_branch, local_path)
      VALUES ('repo_w370_direct', ?, 'local', 'w370 fixture', 'local://w370', 'main', ?)`).run(projectId, repoDir);
    runtime.db.prepare("UPDATE providers SET auth_status='authenticated', eligibility_json='{\"unattendedEligible\":true}' WHERE kind='codex'").run();

    const executionCalls = [];
    // executionRunner was injected at createApp time, so create a second
    // runtime sharing the same DB is unnecessary: restart on the same temp DB
    // with the counting runner. The budget and held prompt persist.
    await ctx.runtime.scheduler.stop({ timeoutMs: 100 }).catch(() => {});
    ctx.runtime.db.close();
    ctx.runtime = null;
    const ctx2 = newRuntime({
      dir: ctx.dir, dbPath: ctx.dbPath, clock, autoStartScheduler: false,
      extra: {
        v7PromptCostEstimator: fixedEstimate(60),
        executionRunner: async (args) => {
          executionCalls.push(args);
          return { output: 'w370 direct execute synthetic output', exitCode: 0, durationMs: 1 };
        },
      },
    });
    ctx.runtime = ctx2.runtime;
    const runtime2 = ctx2.runtime;
    const before = await spendingStatus(runtime2);
    assert.equal(before.budgets.length, 1);
    assert.equal(before.budgets[0].requested.dailyMinor, 1);
    assert.equal(before.operations.callCount, 0, 'control: the held normal prompt made no authority call');

    const direct = await request(runtime2.app, 'POST', `/api/v1/execute/${workItemId}`, { projectId });
    assert.equal(direct.status, 403, JSON.stringify(direct.body));
    assert.equal(direct.body.code, 'budget_exceeded', JSON.stringify(direct.body));
    assert.equal(executionCalls.length, 0, 'the provider runner is NOT invoked with the 1-minor cap in force');

    const after = await spendingStatus(runtime2);
    assert.equal(after.operations.callCount, 0, 'the denied direct execute committed NO SpendingAuthority call/reservation');
    assert.equal(after.operations.receiptCount, 0, 'the denied direct execute wrote NO settlement receipt');
    assert.equal(after.promptReservationCount, 0, 'direct execute created NO prompt reservation');
    assert.equal(after.executionReservationCount, 0, 'the denied direct execute created NO execution reservation');
    assert.equal(after.budgets[0].windows.daily.amountMinor.used, 0, 'direct execute consumed 0 of the 1-minor cap');
    assert.equal(after.budgets[0].windows.daily.amountMinor.remaining, 1);
    const reservations = await request(runtime2.app, 'GET', '/api/v1/v7/spending/reservations');
    assert.equal(reservations.status, 200);
    assert.equal(reservations.body.reservations.length, 0);
    const dispatchAudit = runtime2.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action = 'execution.dispatched'").get().c;
    assert.equal(dispatchAudit, 0, 'the execution audit shows no provider dispatch for the denied direct execute');
    assert.equal(runtime2.db.prepare('SELECT COUNT(*) AS c FROM checkpoints').get().c, 0, 'no checkpoint row for the denied direct execute');
  } finally {
    await stopSchedulerAbove(ctx);
    try { ctx.runtime?.db?.close(); } catch { /* closed */ }
    try { rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* ignore */ }
    if (repoDir) {
      try { rmSync(repoDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
});

// ---------------------------------------------------------------------------
// 15. Audit surfaces stay content-free (no prompt text anywhere).
// ---------------------------------------------------------------------------

test('W370 independent: spending state, status, reservations, receipts, prompt steps and audit rows never contain the prompt text (content-free)', async () => {
  const clock = { now: BASE };
  const CANARY_A = 'W370-CANARY-A-9f31c2 customer contract launch secret';
  const CANARY_B = 'W370-CANARY-B-7d4ae8 over-cap private request text';
  const ctx = newRuntime({
    clock, autoStartScheduler: true,
    worker: async () => ({ status: 'completed' }),
    extra: { v7PromptCostEstimator: fixedEstimate(60) },
  });
  try {
    const { runtime } = ctx;
    const projectId = await createProject(runtime);
    const budget = await request(runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(runtime, {
      dailyMinor: 100, monthlyMinor: 100,
    }));
    assert.equal(budget.status, 201, JSON.stringify(budget.body));
    const okId = await submitPrompt(runtime, projectId, CANARY_A);
    await waitFor(() => promptRow(runtime.db, okId).status === 'completed', { label: 'canary prompt completed' });
    const heldId = await submitPrompt(runtime, projectId, CANARY_B);
    await waitFor(() => promptRow(runtime.db, heldId).status === 'waiting', { label: 'canary prompt held' });
    assert.equal(metaOf(promptRow(runtime.db, heldId)).v7SpendingHold?.code, 'budget_exceeded');

    const surfaces = {
      spendingState: spendingStateRow(runtime).value_json,
      auditEvents: JSON.stringify(runtime.db.prepare('SELECT payload_json FROM audit_events ORDER BY rowid').all()),
      steps: JSON.stringify(runtime.db.prepare('SELECT steps_json FROM prompt_runs ORDER BY rowid').all()),
      metadata: JSON.stringify(runtime.db.prepare('SELECT metadata_json FROM prompt_runs ORDER BY rowid').all()),
      status: JSON.stringify((await request(runtime.app, 'GET', '/api/v1/v7/spending/status')).body),
      reservations: JSON.stringify((await request(runtime.app, 'GET', '/api/v1/v7/spending/reservations')).body),
      receipts: JSON.stringify((await request(runtime.app, 'GET', '/api/v1/v7/spending/receipts')).body),
      budgets: JSON.stringify((await request(runtime.app, 'GET', '/api/v1/v7/spending/budgets')).body),
      legacyBudget: JSON.stringify((await request(runtime.app, 'GET', '/api/v1/v7/budget')).body),
      legacyLimits: JSON.stringify((await request(runtime.app, 'GET', '/api/v1/v7/budget/limits')).body),
    };
    for (const [name, surface] of Object.entries(surfaces)) {
      assert.equal(surface.includes(CANARY_A), false, `${name} must not contain canary A prompt text`);
      assert.equal(surface.includes(CANARY_B), false, `${name} must not contain canary B prompt text`);
    }
    // The hold step carries the code and reason only.
    const steps = JSON.parse(promptRow(runtime.db, heldId).steps_json || '[]');
    const hold = steps.find((step) => step.label === 'Spending hold');
    assert.ok(hold, 'the denied claim records a Spending hold step');
    assert.match(String(hold.detail), /budget_exceeded/);
    assert.equal(JSON.stringify(hold).includes('W370-CANARY'), false);
  } finally {
    await stopSchedulerAbove(ctx);
    closeCtx(ctx);
  }
});

// ---------------------------------------------------------------------------
// 16. Audit parity probe: the legacy gate and the unified spending gate both
//     write a content-free v7.admission_blocked audit row for a denial.
// ---------------------------------------------------------------------------

test('W370 FIXED (SW-377): a legacy budget denial and a unified spending denial each write a content-free v7.admission_blocked audit row', async () => {
  const clock = { now: BASE };
  const CANARY = 'W370-AUDIT-PROBE-CANARY-secret prompt text';
  let legacy = null;
  let unified = null;
  try {
    legacy = newRuntime({
      clock, autoStartScheduler: true, unified: false,
      worker: async () => ({ status: 'completed' }),
      extra: { v7BudgetEnforcement: true, v7PromptCostEstimator: fixedEstimate(60) },
    });
    let projectId = await createProject(legacy.runtime);
    let created = await request(legacy.runtime.app, 'POST', '/api/v1/v7/budget/limits', legacyLimitBody(legacy.runtime));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    let promptId = await submitPrompt(legacy.runtime, projectId, CANARY);
    await waitFor(() => promptRow(legacy.runtime.db, promptId).status === 'waiting', { label: 'legacy prompt held' });
    assert.equal(metaOf(promptRow(legacy.runtime.db, promptId)).v7BudgetHold?.code, 'budget_exceeded');
    const legacyAudits = legacy.runtime.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'v7.admission_blocked'").all();
    assert.ok(legacyAudits.some((row) => JSON.parse(row.payload_json).kind === 'budget'),
      'legacy denied admission is audited');
    for (const row of legacyAudits) {
      assert.equal(String(row.payload_json).includes(CANARY), false, 'legacy audit payload is content-free');
    }
    await stopSchedulerAbove(legacy);
    legacy.runtime.db.close();
    legacy.runtime = null;

    unified = newRuntime({
      clock, autoStartScheduler: true,
      worker: async () => ({ status: 'completed' }),
      extra: { v7PromptCostEstimator: fixedEstimate(60) },
    });
    projectId = await createProject(unified.runtime);
    created = await request(unified.runtime.app, 'POST', '/api/v1/v7/spending/budgets', accountBudget(unified.runtime, {
      dailyMinor: 50, monthlyMinor: 50,
    }));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    promptId = await submitPrompt(unified.runtime, projectId, CANARY);
    await waitFor(() => promptRow(unified.runtime.db, promptId).status === 'waiting', { label: 'unified prompt held' });
    assert.equal(metaOf(promptRow(unified.runtime.db, promptId)).v7SpendingHold?.code, 'budget_exceeded');
    const unifiedAudits = unified.runtime.db.prepare("SELECT payload_json FROM audit_events WHERE action = 'v7.admission_blocked'").all()
      .map((row) => JSON.parse(row.payload_json)).filter((payload) => payload.kind === 'spending');
    assert.ok(unifiedAudits.length >= 1, 'the unified spending admission denial is audited');
    for (const payload of unifiedAudits) {
      assert.equal(payload.code, 'budget_exceeded');
      assert.equal(payload.runId, promptId);
      assert.equal(payload.projectId, projectId);
      assert.equal(payload.amountMinor, 60);
      assert.ok('reservationId' in payload, 'the denial audit carries the reservationId field (null when none was held)');
    }
    const allAudit = JSON.stringify(unified.runtime.db.prepare('SELECT payload_json FROM audit_events').all());
    assert.equal(allAudit.includes(CANARY), false, 'existing audit surfaces remain content-free');
  } finally {
    await stopSchedulerAbove(legacy);
    await stopSchedulerAbove(unified);
    try { legacy?.runtime?.db?.close(); } catch { /* closed */ }
    try { unified?.runtime?.db?.close(); } catch { /* closed */ }
    try { if (legacy?.dir) rmSync(legacy.dir, { recursive: true, force: true }); } catch { /* ignore */ }
    try { if (unified?.dir) rmSync(unified.dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
});

// ---------------------------------------------------------------------------
// 17. Loopback IdP: owner vs non-owner on spending + legacy budget routes.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w370test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w370-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43170/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-3701', email: 'w370-owner@example.invalid', email_verified: true,
  name: 'W370 Owner', picture: 'https://example.invalid/w370-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-3702', email: 'w370-second@example.invalid', email_verified: true,
  name: 'W370 Second', picture: 'https://example.invalid/w370-second.png',
});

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
  assert.equal(startRes.status, 200, `auth start failed: ${await startRes.clone().text()}`);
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
  assert.equal(callbackRes.status, 302, `auth callback failed: ${await callbackRes.clone().text()}`);
  const session = setCookieInfo(callbackRes, 'shall_web_session');
  assert.ok(session, 'callback must set a session cookie');
  return { cookie: `shall_web_session=${session.value}` };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w370-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({ ownerUserId, issuer: ISSUER, subject, idempotencyKey: key ?? `w370-link-${subject}` });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token, confirmation: { type: 'w370-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w370_second';
  const userId = 'u_w370_second_owner';
  const workspaceId = 'w_w370_second';
  const projectId = 'p_w370_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W370 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status) VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w370-second@example.invalid', 'W370 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)').run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)').run(workspaceId, orgId, 'W370 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W370 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('W370 independent: loopback IdP — signed-out 401, signed-in non-owner 403 on every spending + legacy budget route (body spoof ignored, state unchanged), instance owner 200/201', async () => {
  const provider = await startIdp();
  try {
    await withEnv({
      SHALL_GOOGLE_CLIENT_ID: CLIENT_ID,
      SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
      SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const clock = { now: BASE };
      const ctx = newRuntime({ clock, autoStartScheduler: false, extra: { authTestIdp: provider } });
      try {
        const { runtime } = ctx;
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        const spendingGets = [
          '/api/v1/v7/spending/status', '/api/v1/v7/spending/budgets',
          '/api/v1/v7/spending/reservations', '/api/v1/v7/spending/receipts',
          '/api/v1/v7/spending/billing-permissions',
        ];
        const legacyGets = [
          '/api/v1/v7/budget', '/api/v1/v7/budget/limits',
          '/api/v1/v7/budget/outstanding', '/api/v1/v7/budget/reservations/outstanding',
        ];

        // Signed-out: central auth gate answers 401 on every route.
        for (const path of [...spendingGets, ...legacyGets]) {
          const res = await runtime.app.request(`http://localhost${path}`);
          assert.equal(res.status, 401, path);
          assert.equal((await res.json()).code, 'auth/not-signed-in', path);
        }
        for (const [path, body] of [
          ['/api/v1/v7/spending/budgets', { path: { accountId: runtime.bootstrap.owner.id }, dailyMinor: 5 }],
          ['/api/v1/v7/budget/limits', legacyLimitBody(runtime)],
        ]) {
          const res = await requestWithCookie(runtime.app, 'POST', path, { body });
          assert.equal(res.status, 401, path);
          assert.equal((await res.json()).code, 'auth/not-signed-in', path);
        }

        // Owner: all reads 200, both config writes 201.
        let res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/spending/status', { cookie: owner.cookie });
        assert.equal(res.status, 200, await res.clone().text());
        const ownerStatus = await res.json();
        assert.equal(ownerStatus.spending.enabled, true);
        for (const path of spendingGets.slice(1)) {
          res = await requestWithCookie(runtime.app, 'GET', path, { cookie: owner.cookie });
          assert.equal(res.status, 200, path);
        }
        for (const path of legacyGets) {
          res = await requestWithCookie(runtime.app, 'GET', path, { cookie: owner.cookie });
          assert.equal(res.status, 200, path);
        }
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/spending/budgets', {
          cookie: owner.cookie,
          body: {
            path: { accountId: runtime.bootstrap.owner.id, workspaceId: runtime.bootstrap.workspaceId },
            dailyMinor: 50, monthlyMinor: 50,
          },
        });
        assert.equal(res.status, 201, await res.clone().text());
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/budget/limits', {
          cookie: owner.cookie,
          body: legacyLimitBody(runtime, { dailyMinor: 40, monthlyMinor: 40 }),
        });
        assert.equal(res.status, 201, await res.clone().text());
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/spending/billing-permissions', {
          cookie: owner.cookie,
          body: {
            scope: { accountId: runtime.bootstrap.owner.id }, expiresAt: clock.now + 60_000,
            grantedBy: 'W370-OWNER-SPOOF',
          },
        });
        assert.equal(res.status, 201, await res.clone().text());
        const ownerGrant = (await res.json()).billingPermission;
        assert.notEqual(ownerGrant.grantedBy, 'W370-OWNER-SPOOF', 'grantedBy is server-derived');
        const ownerBudgets = (await (await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/spending/budgets', {
          cookie: owner.cookie,
        })).json()).budgets;
        assert.equal(ownerBudgets.length, 2, 'one unified + one legacy-translated budget');
        const stateBefore = runtime.v7Spending.status();

        // Valid non-owner: 403 authz/route-not-wired on every route; body spoof ignored.
        for (const path of spendingGets) {
          res = await requestWithCookie(runtime.app, 'GET', path, { cookie: other.cookie });
          assert.equal(res.status, 403, path);
          assert.equal((await res.json()).code, 'authz/route-not-wired', path);
        }
        for (const path of legacyGets) {
          res = await requestWithCookie(runtime.app, 'GET', path, { cookie: other.cookie });
          assert.equal(res.status, 403, path);
          assert.equal((await res.json()).code, 'authz/route-not-wired', path);
        }
        const deniedPosts = [
          ['/api/v1/v7/spending/budgets', {
            ownerId: runtime.bootstrap.owner.id, isOwner: true,
            path: { accountId: runtime.bootstrap.owner.id }, dailyMinor: 999999, monthlyMinor: 999999,
          }],
          ['/api/v1/v7/spending/quarantine', {}],
          ['/api/v1/v7/spending/billing-permissions', {
            scope: { accountId: runtime.bootstrap.owner.id }, expiresAt: clock.now + 60_000,
          }],
          ['/api/v1/v7/spending/unattended-profiles', { id: 'w370-nonowner', additionalPaidLimitMinor: 999999 }],
          [`/api/v1/v7/spending/billing-permissions/${ownerGrant.id}/revoke`, {}],
          ['/api/v1/v7/budget/limits', { ...legacyLimitBody(runtime), dailyMinor: 999999, monthlyMinor: 999999 }],
          ['/api/v1/v7/budget/limits/budget_w370/remove', {}],
          ['/api/v1/v7/budget/quarantine', {}],
        ];
        for (const [path, body] of deniedPosts) {
          res = await requestWithCookie(runtime.app, 'POST', path, { cookie: other.cookie, body });
          assert.equal(res.status, 403, `${path}: ${await res.clone().text()}`);
          assert.equal((await res.clone().json()).code, 'authz/route-not-wired', path);
        }
        res = await requestWithCookie(runtime.app, 'DELETE', `/api/v1/v7/budget/limits/${ownerBudgets[0].id}`, {
          cookie: other.cookie,
        });
        assert.equal(res.status, 403);

        // No denied non-owner request mutated anything.
        const after = runtime.v7Spending.status();
        assert.equal(after.revision, stateBefore.revision);
        assert.equal(after.budgets.length, 2);
        assert.equal(after.budgets.find((entry) => entry.requested.dailyMinor === 999999), undefined);
        const afterBudget = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/spending/budgets', {
          cookie: owner.cookie,
        });
        const afterBudgets = (await afterBudget.json()).budgets;
        assert.equal(afterBudgets.length, 2);
        assert.equal(afterBudgets.every((entry) => entry.requested.dailyMinor !== 999999), true);
        const afterPermissions = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/spending/billing-permissions', {
          cookie: owner.cookie,
        });
        const permissionList = (await afterPermissions.json()).billingPermissions;
        assert.equal(permissionList.length, 1);
        assert.equal(permissionList[0].revokedAt, null);
      } finally {
        closeCtx(ctx);
      }
    });
  } finally {
    await provider.close();
  }
});

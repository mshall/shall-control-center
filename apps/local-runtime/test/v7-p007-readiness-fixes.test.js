// SW-401 / P0-07 — outcome tests for the w373 readiness defect fixes.
//
// F1 HIGH: live host facts were a boot-time snapshot stamped with the readiness
//          read clock. Fixed: createLiveHostFactsCache TTL 5000 with v7NowFn,
//          true observedAt/age, refresh after TTL, fail-closed on probe failure.
// F2 MED:  budget readiness was flag-only (gate ON + zero limits => Enabled).
//          Fixed: a real configured limit is required; 0 limits => Disabled
//          blocker with explicit limitCount evidence; adding a limit turns it on.
// F3 MED:  egress was optional so unattendedAllowed could be true while egress
//          enforcement was Disabled. Fixed: this app's readiness policy requires
//          SHALL_V7_EGRESS_ENFORCEMENT for unattended readiness (fail closed).
//
// Everything runs on a temp SQLite FILE under os.tmpdir() (no main-workspace
// data). F1 controls only node:fs.statfsSync (one OS boundary) + the injected
// v7Now clock; all other host facts stay real. No network, provider or model.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { evaluateExecutionReadiness } from '../../../packages/shall-product/src/executionReadiness.js';
import {
  createV7ReadinessPolicy, v7HostReadinessObservation, v7AnnotateHardwareReport,
  v7BudgetReadinessFlag, readV7BudgetLimitState, countUnifiedBudgetLimits,
} from '../src/v7ReadinessWiring.js';

// ---- deterministic env (same approach as the w373 independent file) --------
const savedShallEnv = new Map(Object.keys(process.env).filter((k) => k.startsWith('SHALL_')).map((k) => [k, process.env[k]]));
for (const key of Object.keys(process.env)) if (key.startsWith('SHALL_')) delete process.env[key];
after(() => { for (const [key, value] of savedShallEnv) process.env[key] = value; });

const BASE = Date.parse('2026-12-23T10:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

const HEALTHY_HOST_FACTS = Object.freeze({
  cpuCount: 8, loadAverage1m: 1.2,
  totalMemoryBytes: 32 * 1024 ** 3, availableMemoryBytes: 20 * 1024 ** 3,
  memoryPressure: { level: 'normal' }, swapUsedBytes: 0, swapTotalBytes: 2 * 1024 ** 3,
  thermal: 'nominal', diskFreeBytes: 200 * 1024 ** 3, diskTotalBytes: 500 * 1024 ** 3,
  power: { onAc: true, lowPowerMode: false }, battery: { present: false },
});
const healthyFacts = () => JSON.parse(JSON.stringify(HEALTHY_HOST_FACTS));

function bootRuntime(extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w401-readiness-'));
  const dataDir = join(dir, 'data');
  mkdirSync(dataDir, { recursive: true });
  const clock = { now: BASE };
  const runtime = createApp({
    dbPath: join(dir, 'readiness.sqlite'), dataDir, autoStartScheduler: false, v7WatchdogTickMs: 0,
    v7Now: () => clock.now,
    v7HostResourceFacts: healthyFacts,
    v7HardwareJobs: [], v7HardwareLoadedModels: [], v7HardwareProfile: 'balanced',
    ...extra,
  });
  return { runtime, dir, clock };
}
function closeRuntime(ctx) {
  try { ctx?.runtime?.scheduler?.stop?.({ timeoutMs: 500 }); } catch { /* best effort */ }
  try { ctx?.runtime?.db?.close?.(); } catch { /* best effort */ }
  try { if (ctx?.dir) rmSync(ctx.dir, { recursive: true, force: true }); } catch { /* best effort */ }
}
async function request(app, method, path, body) {
  const init = { method, headers: {} };
  if (body !== undefined) { init.headers['content-type'] = 'application/json'; init.body = JSON.stringify(body); }
  const res = await app.request(`http://localhost${path}`, init);
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json, text: json ? JSON.stringify(json) : '' };
}
const checkOf = (readiness, id) => readiness.checks.find((check) => check.id === id);

// ===========================================================================
// 1. Pure wiring helpers — host freshness, budget blockers, egress policy
// ===========================================================================
test('SW-401 wiring helpers: a host observation requires a FRESH snapshot with its real observedAt; stale/unknown snapshots fail closed; hardware report carries hostObservedAt', () => {
  const at = iso(BASE);
  const report = {
    evaluatedAt: at, factsComplete: true, failSafe: { active: false },
    host: {
      thermal: 'nominal', memory: { freePercent: 60, pressure: 'normal' },
      disk: { freeBytes: 1000, totalBytes: 5000, reserveBytes: null },
    },
    limits: { maxConcurrency: 2 }, pressureLevel: 'nominal', missingRequiredMetrics: [],
  };
  const fresh = { fresh: true, stale: false, observedAt: iso(BASE - 1200), ageMs: 1200 };
  const good = v7HostReadinessObservation({ report, snapshot: fresh, fallbackObservedAt: at });
  assert.ok(good.host);
  assert.equal(good.host.observedAt, iso(BASE - 1200), 'host observation carries the real sample time');
  assert.equal(good.host.diskFreeBytes, 1000);
  assert.equal(good.source.observedAt, iso(BASE - 1200));
  assert.match(good.source.basis, /live host-facts cache/);

  // Freshness gate: a STALE snapshot (probe failure after TTL) never becomes
  // fresh host evidence, even though its age may still be under 5 minutes.
  const stale = { fresh: false, stale: true, observedAt: iso(BASE - 1200), ageMs: 1200, error: 'probe exploded' };
  const staleResult = v7HostReadinessObservation({ report, snapshot: stale, fallbackObservedAt: at });
  assert.equal(staleResult.host, null, 'stale snapshot yields no host observation');
  assert.ok(staleResult.error instanceof Error);
  assert.match(staleResult.error.message, /probe exploded/);
  const unknown = v7HostReadinessObservation({ report, snapshot: { fresh: false, stale: false, observedAt: null, error: null }, fallbackObservedAt: at });
  assert.equal(unknown.host, null, 'unknown snapshot fails closed');
  assert.equal(unknown.error, null);

  // Injected v7HostResourceFacts seam (snapshot undefined): previous behaviour.
  const injected = v7HostReadinessObservation({ report, snapshot: undefined, fallbackObservedAt: at });
  assert.equal(injected.host.observedAt, at);
  assert.equal(injected.source.basis, 'v7Runtime.evaluateHardware() hardware report');

  // Hardware report annotation: real sample time + freshness, never evaluatedAt.
  const annotated = v7AnnotateHardwareReport(report, { ...fresh, status: 'fresh', error: null });
  assert.equal(annotated.hostObservedAt, iso(BASE - 1200));
  assert.equal(annotated.hostObservedAt, annotated.hostFacts.observedAt);
  assert.notEqual(annotated.hostObservedAt, annotated.evaluatedAt);
  assert.equal(annotated.hostFacts.fresh, true);
  assert.equal(annotated.hostFacts.ageMs, 1200);
  assert.equal(annotated.hostFacts.status, 'fresh');
  assert.equal(report.hostObservedAt, undefined, 'the input report is not mutated');
  assert.equal(v7AnnotateHardwareReport(report, null), report, 'injected seam report is unchanged');

  // F3: the app policy requires egress for unattended readiness.
  const policy = createV7ReadinessPolicy();
  assert.equal(policy.requiredForUnattended.includes('SHALL_V7_EGRESS_ENFORCEMENT'), true);
  for (const id of ['SHALL_V7_HARDWARE_ENFORCEMENT', 'SHALL_V7_BUDGET_ENFORCEMENT', 'SHALL_V7_WATCHDOG_ADMISSION_BLOCK', 'hostPressure', 'backup', 'identity', 'leases', 'permissions', 'stopPath']) {
    assert.equal(policy.requiredForUnattended.includes(id), true, `${id} remains required`);
  }
  assert.notEqual(createV7ReadinessPolicy().requiredForUnattended, policy.requiredForUnattended, 'fresh array per runtime');
});

test('SW-401 F2 helpers: budget readiness requires a configured limit; blockers are explicit and never unbounded', () => {
  const src = { source: 'createApp', detail: 'createApp option v7BudgetEnforcement' };
  const off = v7BudgetReadinessFlag({ unifiedOn: false, legacyOn: false, src, legacyFlagValue: false, limits: { source: 'legacy', limitCount: 0, error: null } });
  assert.equal(off.value, false);
  assert.equal(off.blockers, undefined, 'gate OFF is the ordinary flag_disabled path');

  const noLimit = v7BudgetReadinessFlag({ unifiedOn: false, legacyOn: true, src, legacyFlagValue: true, limits: { source: 'legacy', limitCount: 0, error: null } });
  assert.equal(noLimit.value, false, 'gate ON with zero limits is not effective');
  assert.equal(noLimit.blockers.length, 1);
  assert.equal(noLimit.blockers[0].code, 'budget_limit_missing');
  assert.equal(noLimit.blockers[0].status, 'Disabled');
  assert.match(noLimit.blockers[0].reason, /limitCount=0/);
  assert.match(noLimit.blockers[0].remedy, /budget/);
  assert.equal(noLimit.evidence.gateEnabled, true);
  assert.equal(noLimit.evidence.limitCount, 0);
  assert.equal(noLimit.evidence.limitSource, 'legacy');
  assert.match(noLimit.detail, /limitCount=0/);

  const withLimit = v7BudgetReadinessFlag({ unifiedOn: false, legacyOn: true, src, legacyFlagValue: true, limits: { source: 'legacy', limitCount: 2, error: null } });
  assert.equal(withLimit.value, true, 'a real limit turns the effective value on');
  assert.equal(withLimit.blockers, undefined);
  assert.equal(withLimit.evidence.limitCount, 2);
  assert.match(withLimit.detail, /2 configured budget limit/);

  const unreadable = v7BudgetReadinessFlag({ unifiedOn: false, legacyOn: true, src, legacyFlagValue: true, limits: { source: 'legacy', limitCount: null, error: 'state unreadable' } });
  assert.equal(unreadable.value, false, 'unreadable limits fail closed');
  assert.equal(unreadable.blockers[0].code, 'budget_limit_unverified');
  assert.equal(unreadable.blockers[0].status, 'Unknown');
  assert.match(unreadable.blockers[0].reason, /state unreadable/);

  assert.equal(countUnifiedBudgetLimits([
    { requested: {} }, { requested: { dailyMinor: 100 } }, { requested: { maxChargeMinor: 500 } },
    { requested: { label: 'path node only' } }, { effective: { monthlyTokens: 1000 } },
  ]), 3, 'only unified budgets carrying a real cap count');

  const unified = v7BudgetReadinessFlag({ unifiedOn: true, legacyOn: false, src, legacyFlagValue: false, limits: { source: 'unified', limitCount: 0, error: null } });
  assert.equal(unified.value, false);
  assert.equal(unified.evidence.limitSource, 'unified');
  assert.equal(unified.blockers[0].code, 'budget_limit_missing');

  const failedRead = readV7BudgetLimitState({
    unifiedOn: false,
    runtime: { budget: { limits() { throw new Error('v7 state unreadable'); } } },
  });
  assert.equal(failedRead.limitCount, null);
  assert.match(failedRead.error, /v7 state unreadable/);
  const okRead = readV7BudgetLimitState({ unifiedOn: false, runtime: { budget: { limits: () => ({ limits: [{ id: 'a' }] }) } } });
  assert.deepEqual(okRead, { source: 'legacy', limitCount: 1, error: null });
  const unifiedRead = readV7BudgetLimitState({
    unifiedOn: true,
    spending: { listBudgets: () => [{ requested: {} }, { requested: { dailyMinor: 100 } }] },
  });
  assert.deepEqual(unifiedRead, { source: 'unified', limitCount: 1, error: null });
});

test('SW-401 F2 evaluator: a trusted gate flag with blockers is Disabled (not Enabled) and reports the blocker, evidence and remedy', () => {
  const now = iso(BASE);
  const blocker = {
    code: 'budget_limit_missing', status: 'Disabled',
    reason: 'Global budget enforcement: the gate is enabled but no configured budget limit applies (limitCount=0, legacy), so no spending ceiling is enforced; unattended work is not allowed.',
    remedy: 'Configure an applicable budget limit, then recheck readiness.',
  };
  const snapshot = evaluateExecutionReadiness({
    now,
    effectiveConfig: {
      observedAt: now, source: 'runtime',
      values: {
        SHALL_V7_BUDGET_ENFORCEMENT: {
          value: true, source: 'createApp', observedAt: now,
          blockers: [blocker], evidence: { gateEnabled: true, limitCount: 0, limitSource: 'legacy' },
        },
      },
    },
    observations: {},
  });
  const budget = checkOf(snapshot, 'SHALL_V7_BUDGET_ENFORCEMENT');
  assert.equal(budget.status, 'Disabled');
  assert.equal(budget.effectiveValue, false);
  assert.equal(budget.effective, false);
  assert.equal(budget.reasonCode, 'budget_limit_missing');
  assert.equal(budget.reason, blocker.reason);
  assert.equal(budget.remedy.code, 'budget_limit_missing');
  assert.match(budget.remedy.action, /budget limit/i);
  assert.equal(budget.evidence.limitCount, 0);
  assert.equal(budget.evidence.gateEnabled, true);
  assert.equal(budget.evidence.limitSource, 'legacy');
  assert.equal(budget.evidence.blockers.length, 1);
  assert.equal(budget.evidence.observedValue, true, 'the gate flag itself is still truthfully shown as ON');
  assert.equal(snapshot.statusByFlag.SHALL_V7_BUDGET_ENFORCEMENT, 'Disabled');

  // Blockers can never make an untrusted/code-default source effective.
  const untrusted = evaluateExecutionReadiness({
    now,
    effectiveConfig: {
      observedAt: now, source: 'runtime',
      values: { SHALL_V7_BUDGET_ENFORCEMENT: { value: true, source: 'code-default', observedAt: now, blockers: [blocker] } },
    },
    observations: {},
  });
  assert.equal(checkOf(untrusted, 'SHALL_V7_BUDGET_ENFORCEMENT').status, 'Unknown');
  assert.equal(checkOf(untrusted, 'SHALL_V7_BUDGET_ENFORCEMENT').reasonCode, 'flag_source_not_effective');

  // Without blockers the same trusted entry is Enabled (no regression for the
  // ordinary healthy/limit-configured case).
  const enabled = evaluateExecutionReadiness({
    now,
    effectiveConfig: {
      observedAt: now, source: 'runtime',
      values: {
        SHALL_V7_BUDGET_ENFORCEMENT: {
          value: true, source: 'createApp', observedAt: now,
          evidence: { gateEnabled: true, limitCount: 1, limitSource: 'legacy' },
        },
      },
    },
    observations: {},
  });
  const enabledBudget = checkOf(enabled, 'SHALL_V7_BUDGET_ENFORCEMENT');
  assert.equal(enabledBudget.status, 'Enabled');
  assert.equal(enabledBudget.effectiveValue, true);
  assert.equal(enabledBudget.evidence.limitCount, 1);
});

// ===========================================================================
// 2. F1 end-to-end — real host facts through createApp readiness/hardware
// ===========================================================================
test('SW-401 F1 live wiring: readiness and /v7/hardware refresh the real host facts after the 5 s TTL, report the true observedAt/age and fail closed when the probe fails', { timeout: 120_000, skip: process.platform !== 'darwin' && 'macOS-only real host-facts probe; Linux CI uses synthetic fixtures' }, async () => {
  const originalStatfs = fs.statfsSync;
  const bootBlocks = 800_000_000; const bootAvail = 400_000_000;
  const changedBlocks = 900_000_000; const changedAvail = 100_000_000;
  let blocks = bootBlocks; let avail = bootAvail;
  fs.statfsSync = () => ({ bsize: 4096, blocks, bavail: avail, bfree: avail, files: 0, ffree: 0, type: 1 });
  syncBuiltinESMExports();
  let ctx = null;
  try {
    ctx = bootRuntime({ v7HostResourceFacts: undefined }); // NO override: the real OS sampling composition
    const t0 = ctx.clock.now;
    const first = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(first.status, 200, first.text);
    const firstHost = checkOf(first.body.readiness, 'hostPressure');
    assert.equal(firstHost.evidence.diskFreeBytes, bootAvail * 4096);
    assert.equal(firstHost.evidence.observedAt, iso(t0), 'observedAt is the actual sample time at t0');

    blocks = changedBlocks; avail = changedAvail;
    ctx.clock.now = t0 + 5000; // exact TTL boundary
    const hw = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(hw.status, 200, hw.text);
    assert.equal(hw.body.hardware.host.disk.freeBytes, changedAvail * 4096, '/v7/hardware re-sampled after the TTL');
    assert.equal(hw.body.hardware.host.disk.totalBytes, changedBlocks * 4096);
    assert.equal(hw.body.hardware.hostObservedAt, iso(t0 + 5000), 'hostObservedAt is the real resample time');
    assert.equal(hw.body.hardware.hostFacts.fresh, true);
    assert.equal(hw.body.hardware.hostFacts.ageMs, 0);

    ctx.clock.now = t0 + 6000; // within the TTL: cached sample, true age 1000
    const rd = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(rd.status, 200, rd.text);
    const host = checkOf(rd.body.readiness, 'hostPressure');
    assert.equal(host.evidence.diskFreeBytes, changedAvail * 4096, 'readiness uses the refreshed facts');
    assert.equal(host.evidence.observedAt, iso(t0 + 5000), 'observedAt is the sample time, not the read clock');
    assert.notEqual(host.evidence.observedAt, rd.body.readiness.evaluatedAt);
    assert.equal(rd.body.readiness.evaluatedAt, iso(t0 + 6000));
    assert.equal(host.evidence.ageMs, 1000, 'ageMs is the true age of the cached sample');
    assert.equal(host.evidence.stale, false);
    assert.equal(host.evidence.future, false);

    // Probe failure (statfs throws) => missing disk telemetry => fail-safe,
    // hostPressure Unknown with a remedy (never Enabled / never fresh).
    fs.statfsSync = () => { throw Object.assign(new Error('simulated EIO statfs failure'), { code: 'EIO' }); };
    syncBuiltinESMExports();
    ctx.clock.now = t0 + 11000; // beyond the TTL from the last sample
    const failed = await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness');
    assert.equal(failed.status, 200, failed.text);
    const failedHost = checkOf(failed.body.readiness, 'hostPressure');
    assert.notEqual(failedHost.status, 'Enabled', 'probe failure never reports hostPressure Enabled');
    assert.equal(failedHost.status, 'Unknown');
    assert.equal(failedHost.reasonCode, 'host_telemetry_incomplete');
    assert.ok(failedHost.remedy && failedHost.remedy.action);
    const failedHw = await request(ctx.runtime.app, 'GET', '/api/v1/v7/hardware');
    assert.equal(failedHw.body.hardware.factsComplete, false);
    assert.equal(failedHw.body.hardware.failSafe.active, true);
    assert.equal(failedHw.body.hardware.hostFacts.fresh, true, 'the snapshot is fresh but telemetry is incomplete');
  } finally {
    try { closeRuntime(ctx); } catch { /* ignore */ }
    fs.statfsSync = originalStatfs;
    syncBuiltinESMExports();
  }
});

// ===========================================================================
// 3. F2 end-to-end — legacy budget gate requires a real configured limit
// ===========================================================================
test('SW-401 F2 legacy wiring: flag ON + zero limits is a Disabled blocker; adding a real owner limit turns the budget check Enabled', async () => {
  const ctx = bootRuntime({
    v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
  });
  try {
    const before = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness')).body.readiness;
    const budgetBefore = checkOf(before, 'SHALL_V7_BUDGET_ENFORCEMENT');
    assert.equal(budgetBefore.status, 'Disabled');
    assert.equal(budgetBefore.reasonCode, 'budget_limit_missing');
    assert.equal(budgetBefore.effectiveValue, false);
    assert.equal(budgetBefore.effectiveSource, 'createApp');
    assert.equal(budgetBefore.evidence.limitCount, 0);
    assert.equal(budgetBefore.evidence.gateEnabled, true);
    assert.equal(budgetBefore.evidence.limitSource, 'legacy');
    assert.equal(before.inputs.effectiveConfig.values.SHALL_V7_BUDGET_ENFORCEMENT.value, false);
    assert.ok(budgetBefore.remedy && /budget limit/i.test(budgetBefore.remedy.action));
    assert.ok(before.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_BUDGET_ENFORCEMENT'),
      'the unconfigured budget is an unattended blocker');
    assert.equal(before.unattendedAllowed, false);

    const created = await request(ctx.runtime.app, 'POST', '/api/v1/v7/budget/limits',
      { scope: 'workspace', scopeId: ctx.runtime.bootstrap.workspaceId, dailyMinor: 100 });
    assert.equal(created.status, 201, created.text);

    const after = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness')).body.readiness;
    const budgetAfter = checkOf(after, 'SHALL_V7_BUDGET_ENFORCEMENT');
    assert.equal(budgetAfter.status, 'Enabled');
    assert.equal(budgetAfter.reasonCode, null);
    assert.equal(budgetAfter.effectiveValue, true);
    assert.equal(budgetAfter.evidence.limitCount, 1);
    assert.equal(budgetAfter.evidence.limitSource, 'legacy');
    assert.equal(budgetAfter.evidence.gateEnabled, true);
    assert.equal(budgetAfter.remedy, null);
    assert.equal(after.inputs.effectiveConfig.values.SHALL_V7_BUDGET_ENFORCEMENT.value, true);
    assert.equal(after.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_BUDGET_ENFORCEMENT'), false,
      'the budget blocker clears once a real limit exists');
  } finally { closeRuntime(ctx); }
});

test('SW-401 F2 unified wiring: the unified SpendingAuthority budgets are counted; a translated legacy limit makes the budget readiness check Enabled', async () => {
  const ctx = bootRuntime({
    v7UnifiedSpending: true, v7HardwareEnforcement: true, v7WatchdogAdmissionBlock: true,
  });
  try {
    const before = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness')).body.readiness;
    const budgetBefore = checkOf(before, 'SHALL_V7_BUDGET_ENFORCEMENT');
    assert.equal(budgetBefore.status, 'Disabled');
    assert.equal(budgetBefore.reasonCode, 'budget_limit_missing');
    assert.equal(budgetBefore.evidence.limitSource, 'unified');
    assert.equal(budgetBefore.evidence.limitCount, 0);
    assert.match(before.provenance.find((p) => p.id === 'SHALL_V7_BUDGET_ENFORCEMENT').detail, /unified SpendingAuthority/);

    const created = await request(ctx.runtime.app, 'POST', '/api/v1/v7/budget/limits',
      { scope: 'workspace', scopeId: ctx.runtime.bootstrap.workspaceId, dailyMinor: 100 });
    assert.equal(created.status, 201, created.text);

    const after = (await request(ctx.runtime.app, 'GET', '/api/v1/v7/readiness')).body.readiness;
    const budgetAfter = checkOf(after, 'SHALL_V7_BUDGET_ENFORCEMENT');
    assert.equal(budgetAfter.status, 'Enabled');
    assert.equal(budgetAfter.evidence.limitSource, 'unified');
    assert.equal(budgetAfter.evidence.limitCount, 1);
    assert.equal(after.inputs.effectiveConfig.values.SHALL_V7_BUDGET_ENFORCEMENT.value, true);
    assert.equal(after.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_BUDGET_ENFORCEMENT'), false);
  } finally { closeRuntime(ctx); }
});

// ===========================================================================
// 4. F3 end-to-end — egress enforcement is required for unattended readiness
// ===========================================================================
test('SW-401 F3 wiring: egress enforcement Disabled is a required unattended blocker; with egress Enabled the required check is Enabled (no longer optional)', async () => {
  const base = {
    v7HardwareEnforcement: true, v7BudgetEnforcement: true, v7WatchdogAdmissionBlock: true,
  };
  const offCtx = bootRuntime(base);
  try {
    const readiness = (await request(offCtx.runtime.app, 'GET', '/api/v1/v7/readiness')).body.readiness;
    const egress = checkOf(readiness, 'SHALL_V7_EGRESS_ENFORCEMENT');
    assert.equal(egress.status, 'Disabled');
    assert.equal(egress.requiredForUnattended, true);
    assert.equal(readiness.policy.requiredForUnattended.includes('SHALL_V7_EGRESS_ENFORCEMENT'), true);
    assert.ok(readiness.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_EGRESS_ENFORCEMENT'));
    assert.equal(readiness.unattendedAllowed, false);
    assert.equal(readiness.overall.optional.some((c) => c.id === 'SHALL_V7_EGRESS_ENFORCEMENT'), false,
      'egress is no longer an optional check in this app');
  } finally { closeRuntime(offCtx); }

  const onCtx = bootRuntime({ ...base, v7EgressEnforcement: true });
  try {
    const readiness = (await request(onCtx.runtime.app, 'GET', '/api/v1/v7/readiness')).body.readiness;
    const egress = checkOf(readiness, 'SHALL_V7_EGRESS_ENFORCEMENT');
    assert.equal(egress.status, 'Enabled');
    assert.equal(egress.requiredForUnattended, true);
    assert.equal(readiness.inputs.effectiveConfig.values.SHALL_V7_EGRESS_ENFORCEMENT.value, true);
    assert.equal(readiness.overall.unattended.blockers.some((b) => b.id === 'SHALL_V7_EGRESS_ENFORCEMENT'), false,
      'Enabled egress is not a blocker');
  } finally { closeRuntime(onCtx); }
});

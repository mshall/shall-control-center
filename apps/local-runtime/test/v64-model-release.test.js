import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { createApp } from '../src/app.js';
// Relative import so this worktree's scheduler is the one under test.
import { DurablePromptScheduler } from '../../../packages/shall-execute/src/index.js';
import { createResourceSchedulerProfile } from '../src/resourceSchedulerAdapter.js';
import {
  createModelReleaseAdapter,
  parseModelReleaseAllowList,
} from '../src/modelReleaseAdapter.js';

// ---------------------------------------------------------------------------
// V6.4 §O02 — actual idle-model unload consumer.
//
// Every runtime in this file is a deterministic in-memory stub. No test calls
// a real Ollama server, loads/unloads a real model, kills a process or sleeps
// on wall-clock time beyond small polling ticks. The scheduler and SQLite store
// are real (temp files only).
// ---------------------------------------------------------------------------

const GIB = 1024 ** 3;
const BASE = 1_800_000_000_000;
const tempDirs = [];
after(() => { for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true }); });

const tick = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn, timeoutMs = 6000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await tick(5);
  }
  throw new Error(`${label} not reached within ${timeoutMs}ms`);
}

let createdAtCounter = 0;
function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), 'shall-v64-model-release-'));
  tempDirs.push(dir);
  const path = join(dir, 'scheduler.sqlite');
  const db = openStore(path);
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj A','greenfield')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p2','w1','Proj B','greenfield')").run();
  return { db, path, dir };
}

function queueRuns(db, count, prefix = 'r') {
  for (let i = 0; i < count; i += 1) {
    createdAtCounter += 1;
    const id = `${prefix}${i}`;
    const project = i % 2 === 0 ? 'p1' : 'p2';
    const created = new Date(Date.UTC(2026, 0, 1) + createdAtCounter * 1000).toISOString();
    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, priority, status, created_at, position) VALUES (?,?,?,?,?,?,?)')
      .run(id, project, `task ${id}`, 'medium', 'queued', created, i + 1);
  }
}

function controlledWorker() {
  const started = [];
  const entries = new Map();
  const aborted = [];
  const worker = (run, { signal }) => new Promise((resolve) => {
    started.push(run.id);
    entries.set(run.id, { resolve });
    signal.addEventListener('abort', () => {
      aborted.push(run.id);
      if (entries.delete(run.id)) resolve({ status: 'cancelled', error: 'aborted' });
    }, { once: true });
  });
  return {
    worker,
    started,
    aborted,
    resolveAll(outcome = { status: 'completed' }) {
      for (const [id, entry] of [...entries]) {
        entries.delete(id);
        entry.resolve(outcome);
      }
    },
  };
}

function flatSample(overrides = {}) {
  return {
    sampledAt: '2026-01-01T00:00:00.000Z',
    cpuCount: 8,
    loadAverage1m: 0.25,
    totalMemoryBytes: 64 * GIB,
    freeMemoryBytes: 20 * GIB,
    availableMemoryBytes: 40 * GIB,
    memoryPressure: { level: 'normal', freePercent: 60, source: 'fixture' },
    swapUsedBytes: 1 * GIB,
    swapTotalBytes: 8 * GIB,
    swapGrowthBytes: 0,
    diskFreeBytes: 200 * GIB,
    diskTotalBytes: 1000 * GIB,
    thermal: null,
    limitations: [],
    ...overrides,
  };
}

function hostFacts(overrides = {}) {
  return {
    power: { onAc: true, lowPowerMode: false },
    battery: { present: true, percent: 80, charging: true },
    thermal: 'nominal',
    compilation: { active: false, queued: 0, owner: 'other' },
    loadedModels: [],
    ...overrides,
  };
}

function syntheticSample(overrides = {}) {
  return {
    ...flatSample(),
    power: { onAc: true, lowPowerMode: false },
    battery: { present: true, percent: 80, charging: true },
    thermal: 'nominal',
    ...overrides,
  };
}

function makeStubModelRuntime(names, options = {}) {
  const running = new Map(names.map((name) => [name, {
    name,
    sizeBytes: 1024,
    sizeVram: 512,
    expiresAt: options.expiresAt ?? '2027-01-01T00:00:00.000Z',
  }]));
  const calls = [];
  const runtime = {
    runningModels: async () => [...running.values()].map((entry) => ({ ...entry })),
    unloadModel: async (name) => {
      calls.push(name);
      if (options.unload) return options.unload(name, running);
      running.delete(name);
      return { name, keepAlive: 0 };
    },
    removeModel: async () => { throw new Error('removeModel must never be called by the release adapter'); },
    loadModel: async (name) => {
      running.set(name, {
        name,
        sizeBytes: 1024,
        sizeVram: 512,
        expiresAt: options.expiresAt ?? '2027-01-01T00:00:00.000Z',
      });
      return { name, done: true };
    },
  };
  return { runtime, running, calls };
}

async function appJson(app, path, { method = 'GET', body } = {}) {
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

async function withEnv(overrides, fn) {
  const saved = {};
  for (const key of Object.keys(overrides)) {
    saved[key] = Object.prototype.hasOwnProperty.call(process.env, key) ? process.env[key] : undefined;
    if (overrides[key] === undefined) delete process.env[key];
    else process.env[key] = overrides[key];
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(overrides)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

// ---------------------------------------------------------------------------
// Adapter unit tests — deterministic stub runtime, injected clock.
// ---------------------------------------------------------------------------

test('adapter unloads only the returned allow-listed ids and never an unowned running model', async () => {
  const clock = { ms: BASE };
  const { runtime, running, calls } = makeStubModelRuntime(['owned-a', 'owned-b', 'foreign']);
  const adapter = createModelReleaseAdapter({
    enabled: true,
    runtime,
    allowList: ['owned-a', 'owned-b'],
    clock: () => clock.ms,
  });
  try {
    const refreshed = await adapter.refresh();
    assert.equal(refreshed.ok, true);
    const facts = adapter.loadedModelsFacts();
    assert.deepEqual(facts.map((item) => [item.id, item.owner]), [
      ['foreign', 'unknown'],
      ['owned-a', 'shall'],
      ['owned-b', 'shall'],
    ]);

    clock.ms += 2_000;
    const result = await adapter.release(['owned-a'], { modelRuntime: { modelIdleMs: 1_000 } }, { now: clock.ms });
    assert.deepEqual(calls, ['owned-a'], 'only the id returned by the report was unloaded');
    assert.deepEqual(result.requestedIds, ['owned-a']);
    assert.deepEqual(result.releasedIds, ['owned-a']);
    assert.deepEqual(result.errors, []);
    assert.equal(running.has('owned-b'), true);
    assert.equal(running.has('foreign'), true);
    assert.deepEqual(adapter.status().runningModelIds, ['foreign', 'owned-b']);

    // Even if a caller explicitly asks for an unowned id, it is skipped.
    const foreign = await adapter.release(['foreign'], { modelRuntime: { modelIdleMs: 1_000 } }, { now: clock.ms });
    assert.deepEqual(foreign.releasedIds, []);
    assert.deepEqual(foreign.skipped, [{ id: 'foreign', reason: 'unowned' }]);
    assert.deepEqual(calls, ['owned-a']);
  } finally {
    adapter.close();
  }
});

test('adapter skips busy, pinned, not-idle and unowned ids even when the report asks for them', async () => {
  const clock = { ms: BASE };
  const { runtime, calls } = makeStubModelRuntime([
    'other-idle',
    'owned-busy',
    'owned-recent',
    'owned-pinned',
    'owned-ok',
  ]);
  const adapter = createModelReleaseAdapter({
    enabled: true,
    runtime,
    allowList: ['other-idle', 'owned-busy', 'owned-recent', 'owned-pinned', 'owned-ok'].filter((id) => id !== 'other-idle'),
    pinnedModelIds: ['owned-pinned'],
    clock: () => clock.ms,
  });
  let finishUse;
  let usePromise;
  try {
    await adapter.refresh();
    adapter.markModelUsed('owned-ok', BASE - 10_000);
    adapter.markModelUsed('owned-pinned', BASE - 10_000);
    adapter.markModelUsed('owned-recent', BASE - 100);
    usePromise = adapter.withModelUse('owned-busy', () => new Promise((resolve) => { finishUse = resolve; }));
    assert.deepEqual(adapter.status().busyModelIds, ['owned-busy']);

    const requested = ['other-idle', 'owned-busy', 'owned-recent', 'owned-pinned', 'owned-ok'];
    const result = await adapter.release(requested, { modelRuntime: { modelIdleMs: 1_000 } }, { now: BASE });
    assert.deepEqual(result.releasedIds, ['owned-ok']);
    assert.deepEqual(calls, ['owned-ok']);
    const reasons = Object.fromEntries(result.skipped.map((item) => [item.id, item.reason]));
    assert.equal(reasons['other-idle'], 'unowned');
    assert.equal(reasons['owned-busy'], 'busy');
    assert.equal(reasons['owned-recent'], 'not-idle');
    assert.equal(reasons['owned-pinned'], 'pinned');
  } finally {
    if (finishUse) finishUse();
    if (usePromise) await usePromise;
    adapter.close();
  }
});

test('adapter bounds a hung unload (no kill), records the timeout error and schedules a retry', async () => {
  const clock = { ms: BASE };
  let unloadCalls = 0;
  const runtime = {
    runningModels: async () => [{ name: 'stuck-model' }],
    unloadModel: () => { unloadCalls += 1; return new Promise(() => {}); },
  };
  const adapter = createModelReleaseAdapter({
    enabled: true,
    runtime,
    allowList: ['stuck-model'],
    clock: () => clock.ms,
    unloadTimeoutMs: 25,
    retryBaseMs: 1_000,
  });
  try {
    await adapter.refresh();
    clock.ms += 2_000;
    const started = Date.now();
    const result = await adapter.release(['stuck-model'], { modelRuntime: { modelIdleMs: 1_000 } }, { now: clock.ms });
    assert.equal(unloadCalls, 1);
    assert.deepEqual(result.releasedIds, []);
    assert.equal(result.errors.length, 1);
    assert.equal(result.errors[0].id, 'stuck-model');
    assert.match(result.errors[0].error, /timed out/);
    assert.equal(result.nextAttemptAt, clock.ms + 1_000);
    assert.ok(Date.now() - started < 2_000, 'release returned promptly after the bounded timeout');
    assert.equal(adapter.status().lastRelease.errors.length, 1);
  } finally {
    adapter.close();
  }
});

test('a failed model call does not confirm the owner-shall marker; a successful use does', async () => {
  const clock = { ms: BASE };
  const { runtime, calls } = makeStubModelRuntime(['failed-chat']);
  const adapter = createModelReleaseAdapter({ enabled: true, runtime, clock: () => clock.ms });
  try {
    await adapter.refresh();
    await assert.rejects(
      adapter.withModelUse('failed-chat', async () => { throw new Error('local chat HTTP 500'); }),
      /local chat HTTP 500/,
    );
    assert.equal(adapter.isOwned('failed-chat'), false, 'a failed request is not an ownership marker');
    assert.equal(adapter.loadedModelsFacts().find((item) => item.id === 'failed-chat')?.owner, 'unknown');
    clock.ms += 2_000;
    const refused = await adapter.release(['failed-chat'], { modelRuntime: { modelIdleMs: 1_000 } }, { now: clock.ms });
    assert.deepEqual(refused.skipped, [{ id: 'failed-chat', reason: 'unowned' }]);
    assert.deepEqual(calls, []);

    const ok = await adapter.withModelUse('failed-chat', async () => 'answer');
    assert.equal(ok, 'answer');
    assert.equal(adapter.isOwned('failed-chat'), true);
    assert.equal(adapter.loadedModelsFacts().find((item) => item.id === 'failed-chat')?.owner, 'shall');

    clock.ms += 2_000;
    const released = await adapter.release(['failed-chat'], { modelRuntime: { modelIdleMs: 1_000 } }, { now: clock.ms });
    assert.deepEqual(released.releasedIds, ['failed-chat']);
    assert.deepEqual(calls, ['failed-chat']);
  } finally {
    adapter.close();
  }
});

test('adapter retries failed unloads with exponential cooldown and resets after a success', async () => {
  const clock = { ms: BASE };
  let unloadCalls = 0;
  const runtime = {
    runningModels: async () => [{ name: 'flaky-model' }],
    unloadModel: async (name) => {
      unloadCalls += 1;
      if (unloadCalls <= 2) throw new Error(`ollama/http-503 attempt-${unloadCalls}`);
      return { name, keepAlive: 0 };
    },
  };
  const adapter = createModelReleaseAdapter({
    enabled: true,
    runtime,
    allowList: ['flaky-model'],
    clock: () => clock.ms,
    retryBaseMs: 1_000,
    retryMaxMs: 3_000,
    recentUnloadMs: 500,
  });
  const report = { modelRuntime: { modelIdleMs: 1_000 } };
  try {
    await adapter.refresh();
    clock.ms += 2_000;

    const first = await adapter.release(['flaky-model'], report, { now: clock.ms });
    assert.equal(unloadCalls, 1);
    assert.equal(first.errors[0].error, 'ollama/http-503 attempt-1');
    assert.equal(first.nextAttemptAt, clock.ms + 1_000);

    const early = await adapter.release(['flaky-model'], report, { now: clock.ms + 999 });
    assert.equal(unloadCalls, 1, 'cooldown blocks an early retry');
    assert.deepEqual(early.skipped, [{ id: 'flaky-model', reason: 'cooldown' }]);

    clock.ms += 1_000;
    const second = await adapter.release(['flaky-model'], report, { now: clock.ms });
    assert.equal(unloadCalls, 2);
    assert.equal(second.errors[0].error, 'ollama/http-503 attempt-2');
    assert.equal(second.nextAttemptAt, clock.ms + 2_000, 'second consecutive failure doubles the cooldown');

    const stillEarly = await adapter.release(['flaky-model'], report, { now: clock.ms + 1_999 });
    assert.equal(unloadCalls, 2);
    assert.deepEqual(stillEarly.skipped, [{ id: 'flaky-model', reason: 'cooldown' }]);

    clock.ms += 2_000;
    const third = await adapter.release(['flaky-model'], report, { now: clock.ms });
    assert.equal(unloadCalls, 3);
    assert.deepEqual(third.errors, []);
    assert.deepEqual(third.releasedIds, ['flaky-model']);
    assert.equal(third.nextAttemptAt, clock.ms + 500, 'success starts the short no-repeat cooldown');

    const repeat = await adapter.release(['flaky-model'], report, { now: clock.ms });
    assert.equal(unloadCalls, 3, 'a successful unload is not repeated inside the cooldown');
    assert.deepEqual(repeat.skipped, [{ id: 'flaky-model', reason: 'cooldown' }]);
  } finally {
    adapter.close();
  }
});

test('adapter revalidates fresh running inventory before unloading a renamed/absent model', async () => {
  const clock = { ms: BASE };
  let running = [{ name: 'gone-model' }];
  let unloadCalls = 0;
  const runtime = {
    runningModels: async () => running,
    unloadModel: async () => { unloadCalls += 1; return {}; },
  };
  const adapter = createModelReleaseAdapter({ enabled: true, runtime, allowList: ['gone-model'], clock: () => clock.ms });
  try {
    await adapter.refresh();
    clock.ms += 2_000;
    running = []; // the model disappeared between the report and the release call
    const result = await adapter.release(['gone-model'], { modelRuntime: { modelIdleMs: 1_000 } }, { now: clock.ms });
    assert.equal(unloadCalls, 0);
    assert.deepEqual(result.skipped, [{ id: 'gone-model', reason: 'not-running' }]);
    assert.equal(adapter.status().lastRefreshError, null);
  } finally {
    adapter.close();
  }
});

test('adapter is inert unless enabled, parses allow-lists exactly and contains no kill/delete calls', async () => {
  assert.deepEqual(parseModelReleaseAllowList(' a , b, ,a '), ['a', 'b']);
  assert.deepEqual(parseModelReleaseAllowList(['a', 3, '', 'b']), ['a', 'b']);

  let unloadCalls = 0;
  const runtime = {
    runningModels: async () => [{ name: 'model-a' }],
    unloadModel: async () => { unloadCalls += 1; return {}; },
  };
  const adapter = createModelReleaseAdapter({ runtime, allowList: ['model-a'] });
  assert.equal(adapter.enabled, false);
  assert.deepEqual(adapter.loadedModelsFacts(), []);
  assert.equal(await adapter.refresh().then((r) => r.ok), false);
  const result = await adapter.release(['model-a'], { modelRuntime: { modelIdleMs: 0 } }, { now: BASE });
  assert.equal(unloadCalls, 0);
  assert.deepEqual(result.skipped, [{ id: 'model-a', reason: 'disabled' }]);
  adapter.close();

  const source = readFileSync(new URL('../src/modelReleaseAdapter.js', import.meta.url), 'utf8');
  assert.equal(/\bprocess\.kill\b/.test(source), false);
  assert.equal(/child_process|\bexecFile\b|\bspawnSync\b|\bexecSync\b/.test(source), false);
  assert.equal(/\.removeModel\s*\(/.test(source), false);
  assert.equal(/runtime\.unloadModel/.test(source), true);
});

// ---------------------------------------------------------------------------
// Scheduler + real resource-profile evaluator + stub runtime (live scheduler).
// ---------------------------------------------------------------------------

test('live scheduler with the real evaluator unloads only the report-selected owned idle id', async () => {
  const { db, dir } = makeDb();
  const clock = { ms: BASE };
  const { runtime, running, calls } = makeStubModelRuntime(['owned-a', 'owned-b', 'foreign']);
  const adapter = createModelReleaseAdapter({
    enabled: true,
    runtime,
    allowList: ['owned-a', 'owned-b'],
    clock: () => clock.ms,
  });
  let releasedIdsPassed = null;
  let scheduler;
  try {
    await adapter.refresh();
    clock.ms += 61 * 60 * 1000; // past balanced's 60-minute modelIdleMs
    const option = createResourceSchedulerProfile({
      dataDir: dir,
      profile: 'balanced',
      collect: () => flatSample(),
      facts: () => hostFacts({ loadedModels: adapter.loadedModelsFacts() }),
      factsIntervalMs: 0,
      sampleIntervalMs: 0,
    });
    option.releaseIdleModels = (ids, report, ctx) => {
      releasedIdsPassed = [...ids];
      return adapter.release(ids, report, ctx);
    };
    scheduler = new DurablePromptScheduler({
      db,
      worker: async () => ({ status: 'completed' }),
      concurrency: 4,
      perProjectConcurrency: 2,
      pollMs: 5,
      leaseMs: 3_600_000,
      heartbeatMs: 500,
      monitorMs: 25,
      now: () => clock.ms,
      resourceProfile: option,
    });
    scheduler.start();
    await until(() => calls.length === 1, 4000, 'adapter unloads the id the report selected');
    assert.deepEqual(releasedIdsPassed, ['owned-a']);
    assert.deepEqual(calls, ['owned-a'], 'owned-b and foreign stay untouched (budget allowed only one release)');
    assert.equal(running.has('owned-b'), true);
    assert.equal(running.has('foreign'), true);

    const status = scheduler.resourceStatus();
    assert.equal(status.resourceProfile.modelRelease.configured, true);
    assert.equal(status.resourceProfile.modelRelease.attempts, 1);
    assert.equal(status.resourceProfile.modelRelease.completed, 1);
    assert.equal(status.resourceProfile.modelRelease.failed, 0);
    assert.deepEqual(status.resourceProfile.modelRelease.lastRequestedIds, ['owned-a']);
    assert.deepEqual(status.resourceProfile.modelRelease.lastReleasedIds, ['owned-a']);
    assert.equal(status.resourceProfile.modelRelease.lastError, null);

    await until(
      () => scheduler.resourceStatus().resourceProfile.releaseIdleModelIds.length === 0,
      4000,
      'next report sees the unloaded model removed from the inventory',
    );
    await tick(60);
    assert.deepEqual(calls, ['owned-a'], 'no repeat unload after the successful release');
  } finally {
    if (scheduler) await scheduler.stop({ timeoutMs: 1000 });
    adapter.close();
    try { db.close(); } catch { /* already closed */ }
  }
});

test('scheduler calls the injected releaser with exact report ids, throttles retries and audits ids/errors only', async () => {
  const { db } = makeDb();
  const clock = { ms: BASE };
  const releaseCalls = [];
  const report = {
    requestedProfile: 'balanced',
    effectiveProfile: 'balanced',
    limits: { maxConcurrency: 2, cpuShare: 0.5, maxLoadedModels: 2, postponeIndexing: false },
    modelRuntime: { modelIdleMs: 60_000, releaseIdleModelIds: ['owned-idle-a'] },
    pressure: { level: 'nominal', reasonCodes: [], reasons: [] },
  };
  const option = {
    enabled: true,
    snapshot: {},
    evaluate: () => report,
    clock: () => clock.ms,
    releaseIdleModels: async (ids, givenReport, ctx) => {
      releaseCalls.push({ ids: [...ids], sameReport: givenReport === report, now: ctx?.now });
      await tick(15);
      return {
        requestedIds: ids,
        releasedIds: [ids[0]],
        skipped: [],
        errors: [],
        nextAttemptAt: clock.ms + 10_000,
        ok: true,
      };
    },
  };
  const scheduler = new DurablePromptScheduler({
    db,
    worker: async () => ({ status: 'completed' }),
    concurrency: 2,
    pollMs: 5,
    leaseMs: 3_600_000,
    heartbeatMs: 500,
    monitorMs: 25,
    now: () => clock.ms,
    resourceProfile: option,
  });
  try {
    scheduler.start();
    await until(() => releaseCalls.length >= 1, 3000, 'injected idle-model releaser called');
    await tick(70);
    assert.equal(releaseCalls.length, 1, 'repeated evaluations of the same id set do not re-call during the cooldown');
    assert.deepEqual(releaseCalls[0].ids, ['owned-idle-a']);
    assert.equal(releaseCalls[0].sameReport, true);
    assert.equal(releaseCalls[0].now, BASE);

    const status = scheduler.resourceStatus();
    assert.equal(status.resourceProfile.modelRelease.configured, true);
    assert.equal(status.resourceProfile.modelRelease.attempts, 1);
    assert.equal(status.resourceProfile.modelRelease.completed, 1);
    assert.deepEqual(status.resourceProfile.modelRelease.lastRequestedIds, ['owned-idle-a']);
    assert.deepEqual(status.resourceProfile.modelRelease.lastReleasedIds, ['owned-idle-a']);
    assert.equal(status.resourceProfile.modelRelease.lastError, null);
    assert.equal(status.resourceProfile.modelRelease.nextAttemptAt, BASE + 10_000);

    const rows = db.prepare("SELECT action, payload_json FROM audit_events WHERE action LIKE 'scheduler.idle_model_release_%' ORDER BY rowid").all();
    const requested = rows.filter((row) => row.action === 'scheduler.idle_model_release_requested');
    const completed = rows.filter((row) => row.action === 'scheduler.idle_model_release_completed');
    assert.equal(requested.length, 1);
    assert.equal(completed.length, 1);
    assert.deepEqual(JSON.parse(requested[0].payload_json), { ids: ['owned-idle-a'] });
    const completedPayload = JSON.parse(completed[0].payload_json);
    assert.deepEqual(Object.keys(completedPayload).sort(), ['errors', 'ids', 'releasedIds', 'skippedIds']);
    assert.deepEqual(completedPayload, {
      ids: ['owned-idle-a'],
      releasedIds: ['owned-idle-a'],
      skippedIds: [],
      errors: [],
    });

    clock.ms += 9_999;
    await tick(60);
    assert.equal(releaseCalls.length, 1, 'retry cooldown is respected');
    clock.ms += 1;
    await until(() => releaseCalls.length >= 2, 3000, 'releaser is called again after its cooldown');
    assert.deepEqual(releaseCalls[1].ids, ['owned-idle-a']);
  } finally {
    await scheduler.stop({ timeoutMs: 1000 });
    try { db.close(); } catch { /* already closed */ }
  }
});

test('a failing releaser never breaks scheduling; the failure is audited and retried after its cooldown', async () => {
  const { db } = makeDb();
  queueRuns(db, 2);
  const clock = { ms: BASE };
  const worker = controlledWorker();
  let releaseCalls = 0;
  const report = {
    requestedProfile: 'balanced',
    effectiveProfile: 'balanced',
    limits: { maxConcurrency: 4, cpuShare: 0.75, maxLoadedModels: 2, postponeIndexing: false },
    modelRuntime: { modelIdleMs: 60_000, releaseIdleModelIds: ['owned-idle-a'] },
    pressure: { level: 'nominal', reasonCodes: [], reasons: [] },
  };
  const option = {
    enabled: true,
    snapshot: {},
    evaluate: () => report,
    clock: () => clock.ms,
    releaseIdleModels: async () => {
      releaseCalls += 1;
      if (releaseCalls === 1) throw new Error('ollama/http-500 release boom');
      await tick(5);
      return { releasedIds: ['owned-idle-a'], skipped: [], errors: [], nextAttemptAt: clock.ms + 5_000, ok: true };
    },
  };
  const scheduler = new DurablePromptScheduler({
    db,
    worker: worker.worker,
    concurrency: 4,
    perProjectConcurrency: 2,
    pollMs: 5,
    leaseMs: 3_600_000,
    heartbeatMs: 500,
    monitorMs: 25,
    now: () => clock.ms,
    resourceProfile: option,
  });
  try {
    scheduler.start();
    await until(() => worker.started.length === 2, 3000, 'claims keep starting while the releaser fails');
    await until(() => scheduler.resourceStatus().resourceProfile.modelRelease.failed >= 1, 3000, 'release failure recorded');
    let status = scheduler.resourceStatus();
    assert.equal(status.effectiveConcurrency, 4);
    assert.equal(status.resourceProfile.lastError, null, 'scheduler resource evaluation stays healthy');
    let mr = status.resourceProfile.modelRelease;
    assert.equal(mr.attempts, 1);
    assert.equal(mr.completed, 0);
    assert.equal(mr.failed, 1);
    assert.deepEqual(mr.lastReleasedIds, []);
    assert.match(mr.lastError, /release boom/);
    assert.equal(mr.nextAttemptAt, BASE + 30_000, 'scheduler-side failure fallback cooldown');

    const failedRow = db.prepare("SELECT payload_json FROM audit_events WHERE action = 'scheduler.idle_model_release_failed' ORDER BY rowid DESC LIMIT 1").get();
    const failedPayload = JSON.parse(failedRow.payload_json);
    assert.deepEqual(Object.keys(failedPayload).sort(), ['error', 'ids']);
    assert.deepEqual(failedPayload.ids, ['owned-idle-a']);
    assert.match(failedPayload.error, /release boom/);

    clock.ms += 29_999;
    await tick(60);
    assert.equal(releaseCalls, 1, 'no retry before the failure cooldown');
    clock.ms += 1;
    await until(() => releaseCalls >= 2, 3000, 'retry after the failure cooldown');
    await until(() => scheduler.resourceStatus().resourceProfile.modelRelease.lastReleasedIds.includes('owned-idle-a'), 3000, 'retry recorded');
    status = scheduler.resourceStatus();
    mr = status.resourceProfile.modelRelease;
    assert.equal(mr.completed, 1);
    assert.equal(mr.failed, 1);
    assert.equal(mr.lastError, null);
    assert.equal(worker.started.length, 2, 'no duplicate claims were caused by the releaser');
    assert.equal(worker.aborted.length, 0);
  } finally {
    worker.resolveAll();
    await scheduler.stop({ timeoutMs: 1000 });
    try { db.close(); } catch { /* already closed */ }
  }
});

// ---------------------------------------------------------------------------
// App wiring: BOTH env flags are required; flags off never creates an adapter.
// ---------------------------------------------------------------------------

test('createApp keeps model release off unless BOTH SHALL_RESOURCE_PROFILE_AWARE=1 and SHALL_MODEL_RELEASE_ENABLED=1', async () => {
  // Case 1: profile gate on, release flag off. A report with releasable ids is
  // still produced (injected sample), but no releaser/unload call happens.
  await withEnv({
    SHALL_RESOURCE_PROFILE_AWARE: '1',
    SHALL_RESOURCE_PROFILE: 'battery_saver',
    SHALL_MODEL_RELEASE_ENABLED: undefined,
    SHALL_MODEL_RELEASE_ALLOWLIST: undefined,
    SHALL_RESOURCE_AWARE: undefined,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shall-v64-mr-off-'));
    tempDirs.push(dataDir);
    const stub = makeStubModelRuntime(['owned-idle']);
    const runtime = createApp({
      dbPath: ':memory:',
      dataDir,
      autoStartScheduler: false,
      ollamaRuntime: stub.runtime,
      scheduler: {
        worker: async () => ({ status: 'completed' }),
        concurrency: 2,
        pollMs: 5,
        leaseMs: 3_600_000,
        heartbeatMs: 500,
        monitorMs: 25,
        now: () => BASE,
        resourcePolicy: {
          enabled: true,
          profile: 'performance',
          clock: () => BASE,
          sampler: () => syntheticSample({
            loadedModels: [{ id: 'owned-idle', owner: 'shall', idle: true }],
          }),
          sampleIntervalMs: 1_000,
        },
      },
    });
    try {
      assert.equal(runtime.modelRelease, null);
      assert.equal(runtime.scheduler.resourceProfile.config.releaseIdleModels, undefined);
      runtime.scheduler.start();
      await until(
        () => (runtime.scheduler.resourceStatus().resourceProfile.report?.modelRuntime?.releaseIdleModelIds?.length ?? 0) > 0,
        4000,
        'report carries releasable ids while release is flag-off',
      );
      await tick(60);
      assert.deepEqual(stub.calls, [], 'no unload when SHALL_MODEL_RELEASE_ENABLED is off');
      const status = runtime.scheduler.resourceStatus();
      assert.equal(status.resourceProfile.modelRelease.configured, false);
      assert.equal(status.resourceProfile.modelRelease.attempts, 0);
    } finally {
      await runtime.scheduler.stop({ timeoutMs: 1000 });
      runtime.db.close();
    }
  });

  // Case 2: release flag on without the resource-profile gate → no adapter.
  await withEnv({
    SHALL_RESOURCE_PROFILE_AWARE: undefined,
    SHALL_RESOURCE_PROFILE: undefined,
    SHALL_MODEL_RELEASE_ENABLED: '1',
    SHALL_MODEL_RELEASE_ALLOWLIST: undefined,
    SHALL_RESOURCE_AWARE: undefined,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shall-v64-mr-solo-'));
    tempDirs.push(dataDir);
    const stub = makeStubModelRuntime(['owned-idle']);
    const runtime = createApp({
      dbPath: ':memory:',
      dataDir,
      autoStartScheduler: false,
      ollamaRuntime: stub.runtime,
    });
    try {
      assert.equal(runtime.modelRelease, null);
      assert.equal(runtime.scheduler.resourceProfile.config, null);
      await tick(30);
      assert.deepEqual(stub.calls, []);
    } finally {
      await runtime.scheduler.stop({ timeoutMs: 1000 });
      runtime.db.close();
    }
  });
});

test('createApp with both flags on consumes the real report through the injected Ollama runtime stub', async () => {
  await withEnv({
    SHALL_RESOURCE_PROFILE_AWARE: '1',
    SHALL_RESOURCE_PROFILE: 'balanced',
    SHALL_MODEL_RELEASE_ENABLED: '1',
    SHALL_MODEL_RELEASE_ALLOWLIST: 'owned-a,owned-b',
    SHALL_RESOURCE_AWARE: undefined,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shall-v64-mr-on-'));
    tempDirs.push(dataDir);
    const clock = { ms: BASE };
    const stub = makeStubModelRuntime(['owned-a', 'owned-b', 'foreign']);
    let runtime;
    try {
      runtime = createApp({
        dbPath: ':memory:',
        dataDir,
        autoStartScheduler: false,
        ollamaRuntime: stub.runtime,
        scheduler: {
          worker: async () => ({ status: 'completed' }),
          concurrency: 4,
          perProjectConcurrency: 2,
          pollMs: 5,
          leaseMs: 3_600_000,
          heartbeatMs: 500,
          monitorMs: 25,
          now: () => clock.ms,
          resourcePolicy: {
            enabled: true,
            profile: 'performance',
            clock: () => clock.ms,
            sampler: () => syntheticSample(),
            sampleIntervalMs: 1_000,
          },
        },
      });
      assert.ok(runtime.modelRelease, 'both flags on creates the model release adapter');
      assert.equal(typeof runtime.scheduler.resourceProfile.config.releaseIdleModels, 'function');
      const refreshed = await runtime.modelRelease.refresh();
      assert.equal(refreshed.ok, true);
      assert.deepEqual(runtime.modelRelease.status().ownedModelIds, ['owned-a', 'owned-b']);

      runtime.scheduler.start();
      await until(() => runtime.scheduler.resourceStatus().resourceProfile.report !== null, 4000, 'first profile report');
      await tick(60);
      assert.deepEqual(stub.calls, [], 'not idle yet at the initial clock');
      assert.deepEqual(runtime.scheduler.resourceStatus().resourceProfile.releaseIdleModelIds, []);

      clock.ms += 61 * 60 * 1000; // balanced modelIdleMs is 60 minutes
      await until(() => stub.calls.length === 1, 4000, 'one model unloaded after the idle threshold');
      assert.deepEqual(stub.calls, ['owned-a'], 'only the report-selected owned idle id is released');
      assert.equal(stub.running.has('owned-b'), true);
      assert.equal(stub.running.has('foreign'), true, 'unknown/unowned running model is untouched');

      const status = runtime.scheduler.resourceStatus();
      assert.deepEqual(status.resourceProfile.modelRelease.lastReleasedIds, ['owned-a']);
      assert.equal(status.resourceProfile.modelRelease.lastError, null);
      assert.equal(runtime.modelRelease.status().lastRelease.releasedIds[0], 'owned-a');

      // Advance past the adapter facts TTL so the cached snapshot is refreshed.
      clock.ms += 6_000;
      await until(
        () => runtime.scheduler.resourceStatus().resourceProfile.releaseIdleModelIds.length === 0,
        4000,
        'report clears after the successful release',
      );
      await tick(80);
      assert.deepEqual(stub.calls, ['owned-a'], 'no repeated unload after success');
    } finally {
      if (runtime) {
        await runtime.scheduler.stop({ timeoutMs: 1000 });
        runtime.modelRelease?.close();
        runtime.db.close();
      }
    }
  });
});

test('app explicit Ollama load route records the owner-shall marker for the model release allow-list', async () => {
  await withEnv({
    SHALL_RESOURCE_PROFILE_AWARE: '1',
    SHALL_RESOURCE_PROFILE: 'balanced',
    SHALL_MODEL_RELEASE_ENABLED: '1',
    SHALL_MODEL_RELEASE_ALLOWLIST: undefined,
    SHALL_RESOURCE_AWARE: undefined,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shall-v64-mr-route-'));
    tempDirs.push(dataDir);
    const stub = makeStubModelRuntime([]);
    let runtime;
    try {
      runtime = createApp({
        dbPath: ':memory:',
        dataDir,
        autoStartScheduler: false,
        ollamaRuntime: stub.runtime,
        scheduler: { now: () => BASE },
      });
      assert.ok(runtime.modelRelease);
      assert.deepEqual(runtime.modelRelease.status().ownedModelIds, []);

      const loaded = await appJson(runtime.app, '/api/v1/runtime/ollama/load', {
        method: 'POST',
        body: { name: 'route-loaded' },
      });
      assert.equal(loaded.status, 200, JSON.stringify(loaded.body));
      assert.equal(runtime.modelRelease.isOwned('route-loaded'), true);
      assert.deepEqual(runtime.modelRelease.status().ownedModelIds, ['route-loaded']);
      await runtime.modelRelease.refresh();
      assert.equal(runtime.modelRelease.loadedModelsFacts().find((item) => item.id === 'route-loaded')?.owner, 'shall');

      const unloaded = await appJson(runtime.app, '/api/v1/runtime/ollama/unload', {
        method: 'POST',
        body: { name: 'route-loaded' },
      });
      assert.equal(unloaded.status, 200, JSON.stringify(unloaded.body));
      await runtime.modelRelease.refresh();
      assert.deepEqual(runtime.modelRelease.status().runningModelIds, [], 'manual route unload removes the cached running model');
    } finally {
      if (runtime) {
        await runtime.scheduler.stop({ timeoutMs: 1000 });
        runtime.modelRelease?.close();
        runtime.db.close();
      }
    }
  });
});

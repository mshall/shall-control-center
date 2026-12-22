// V7 C2 hardware intelligence → actual managed Ollama idle-model unload.
//
// Every test injects a fake ollamaRuntime (`runningModels`/`unloadModel` only),
// synthetic host facts, a deterministic clock and a temp SQLite file / dataDir.
// No real Ollama, no real host probe, no network, no delete/pull/kill.
//
// Covers: default OFF (hint produced, zero unloads), fail-safe facts gate,
// managed/idle/busy/pinned/loading/unmanaged safety, exactly-once release,
// pre-call re-validation, cooldown/no-repeat, failed unload retry cooldown,
// bounded timeout, durable restart state, allow-list facts from the real
// modelRelease adapter over fake `/api/ps`, and loopback-IdP owner status.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';
import { V7_RUNTIME_STATE_KEY } from '../src/v7Runtime.js';
import { startLoopbackTestIdentityProvider } from '../../../packages/shall-product/src/authIdentity.js';
import { AccountMigrationService } from '../../../packages/shall-product/src/accountMigration.js';

const GIB = 1024 ** 3;
const BASE = Date.parse('2026-06-01T00:00:00Z');
const MIN = 60_000;

const ENV_KEYS = [
  'SHALL_V7_HARDWARE_UNLOAD', 'SHALL_V7_HARDWARE_UNLOAD_TIMEOUT_MS', 'SHALL_V7_HARDWARE_UNLOAD_COOLDOWN_MS',
  'SHALL_MODEL_RELEASE_ENABLED', 'SHALL_MODEL_RELEASE_ALLOWLIST',
  'SHALL_RESOURCE_PROFILE_AWARE', 'SHALL_RESOURCE_PROFILE',
  'SHALL_GOOGLE_CLIENT_ID', 'SHALL_GOOGLE_CLIENT_SECRET', 'SHALL_GOOGLE_REDIRECT_URI',
  'SHALL_AUTH_TEST_IDP', 'SHALL_AUTH_TEST_DATA', 'SHALL_AUTH_COOKIE_SECURE',
  'NODE_ENV', 'SHALL_RELEASE', 'SHALL_CHANNEL', 'SHALL_API_TOKEN', 'SHALL_TEST_ONLY_IDP',
];

async function withEnv(overrides, run) {
  const merged = Object.fromEntries(ENV_KEYS.map((key) => [key, undefined]));
  Object.assign(merged, overrides);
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

function completeFacts() {
  return {
    cpuCount: 8, loadAverage1m: 1.2,
    totalMemoryBytes: 32 * GIB, availableMemoryBytes: 20 * GIB,
    memoryPressure: { level: 'normal' },
    swapUsedBytes: 0, swapTotalBytes: 2 * GIB,
    thermal: 'nominal',
    diskFreeBytes: 200 * GIB, diskTotalBytes: 500 * GIB,
    power: { onAc: true }, battery: { present: false },
    host: { cpuModel: 'Synthetic CPU', os: 'synthetic-os', architecture: 'arm64' },
  };
}

function managedModel(id, extra = {}) {
  return {
    id, owner: 'shall', managed: true,
    idle: true, busy: false, pinned: false, state: 'loaded', bytes: GIB,
    ...extra,
  };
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

const tick = (ms = 0) => new Promise((resolve) => { const timer = setTimeout(resolve, ms); timer.unref?.(); });

async function until(predicate, label, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await tick(5);
  }
  throw new Error(`timed out waiting for ${label}`);
}

function makeFakeRuntime(handler = null) {
  const state = { calls: [], removeCalls: [], runningCalls: [] };
  const runtime = {
    async unloadModel(name) {
      state.calls.push(name);
      if (typeof handler === 'function') return await handler(name);
      return { done: true, doneReason: 'unload' };
    },
    async runningModels() {
      state.runningCalls.push(Date.now());
      return [];
    },
    async removeModel(name) {
      state.removeCalls.push(name);
      throw new Error('removeModel must never be called by the hardware unload executor');
    },
    async loadModel(name) {
      throw new Error(`loadModel must never be called by the hardware unload executor (${name})`);
    },
    async listInstalledModels() { return []; },
  };
  return { runtime, state };
}

function makeRuntime({ dir, dbPath = null, clock, facts = completeFacts, loadedModels = undefined, extra = {} }) {
  return createApp({
    dbPath: dbPath ?? join(dir, 'v7.db'),
    dataDir: dir,
    autoStartScheduler: false,
    v7Now: () => clock.now,
    v7HostResourceFacts: typeof facts === 'function' ? facts : () => facts,
    v7HardwareLoadedModels: loadedModels,
    v7HardwareJobs: () => [],
    ...extra,
  });
}

function auditActions(db) {
  try {
    return db.prepare("SELECT action, payload_json FROM audit_events WHERE action LIKE 'v7.model_unload%' ORDER BY rowid ASC").all();
  } catch { return []; }
}

function closeRuntime(runtime, dir) {
  try { runtime?.modelRelease?.close?.(); } catch { /* closed */ }
  try { runtime?.db?.close(); } catch { /* closed */ }
  try { if (dir) rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

// ---------------------------------------------------------------------------
// 1. Default OFF: pure hint only; no adapter, no unload, no audit.
// ---------------------------------------------------------------------------

test('hardware unload is OFF by default: idle-release hints are produced but zero unloads/audit happen', async () => {
  await withEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-off-'));
    const clock = { now: BASE };
    const models = [managedModel('idle-a'), managedModel('idle-b'), managedModel('idle-c')];
    const fake = makeFakeRuntime();
    const runtime = makeRuntime({
      dir, clock, loadedModels: () => models,
      extra: { ollamaRuntime: fake.runtime },
    });
    try {
      assert.equal(runtime.modelRelease, null, 'no model-release adapter is created by default');
      assert.equal(runtime.v7Runtime.hardwareUnloadStatus().enabled, false);
      assert.equal(runtime.v7Runtime.hardwareUnloadStatus().armed, false);
      assert.equal(runtime.v7Runtime.hardwareUnloadStatus().disabledReason, 'flag-off');

      let r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, ['idle-a'],
        'the pure evaluator still produces the idle-release hint');
      assert.equal(r.body.hardware.context.release.enabled, false);
      assert.equal(r.body.hardware.context.release.totals.attempted, 0);

      // Even an explicit releaseIdle evaluation option must be inert with the flag off.
      runtime.v7Runtime.evaluateHardware(undefined, { releaseIdle: true });
      await tick(40);
      assert.deepEqual(fake.state.calls, [], 'no unloadModel call without the explicit opt-in flag');
      assert.equal(runtime.db.prepare("SELECT COUNT(*) AS c FROM audit_events WHERE action LIKE 'v7.model_unload%'").get().c, 0);

      const stored = JSON.parse(runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
      assert.equal(stored.hardware.unloads.totals.attempted, 0);
      assert.equal(stored.hardware.unloads.records['idle-a'], undefined,
        'flag-off evaluation records no unload attempt');

      r = await request(runtime.app, 'GET', '/api/v1/v7/status');
      assert.equal(r.status, 200);
      assert.equal(r.body.hardware.release.enabled, false);
      assert.equal(r.body.hardware.release.last, null);
      assert.equal(r.body.hardware.release.totals.released, 0);
    } finally {
      closeRuntime(runtime, dir);
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Fail-safe facts / unavailable model residency never unload.
// ---------------------------------------------------------------------------

test('hardware unload never runs while facts are incomplete/fail-safe or model residency is unavailable', async () => {
  await withEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-failsafe-'));
    const clock = { now: BASE };
    const models = () => [managedModel('idle-a'), managedModel('idle-b'), managedModel('idle-c')];
    const fake = makeFakeRuntime();
    const runtime = makeRuntime({
      dir, clock, facts: () => ({}), loadedModels: models,
      extra: { ollamaRuntime: fake.runtime, v7HardwareUnload: true },
    });
    const opened = [runtime];
    let residencyRuntime = null;
    try {
      assert.equal(runtime.v7Runtime.hardwareUnloadStatus().armed, true, 'flag + injected runtime is armed');
      let r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.status, 200);
      assert.equal(r.body.hardware.failSafe.active, true);
      assert.equal(r.body.hardware.factsComplete, false);
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, []);
      await tick(40);
      assert.deepEqual(fake.state.calls, [], 'no unload while hardware facts are incomplete/fail-safe');
      assert.equal(runtime.v7Runtime.hardwareUnloadStatus().totals.attempted, 0);
      assert.equal(runtime.v7Runtime.hardwareUnloadStatus().last, null);
      assert.equal(auditActions(runtime.db).length, 0);
      // The watchdog/enforcement diagnostic surface exposes the same disabled result.
      r = await request(runtime.app, 'GET', '/api/v1/v7/enforcement');
      assert.equal(r.body.enforcement.hardware.release.enabled, true);
      assert.equal(r.body.enforcement.hardware.release.totals.attempted, 0);
      runtime.db.close();

      // Complete host facts, empty running inventory → no release, no unload.
      residencyRuntime = makeRuntime({
        dir, clock, loadedModels: () => [],
        extra: { ollamaRuntime: fake.runtime, v7HardwareUnload: true },
      });
      opened.push(residencyRuntime);
      r = await request(residencyRuntime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.status, 200);
      assert.equal(r.body.hardware.models.loadedCount, 0);
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, []);
      await tick(40);
      assert.deepEqual(fake.state.calls, [], 'no unload with an empty loadedModels inventory');

      // Flag on but no unloadModel runtime → not armed; hints are still only hints.
      const noRuntime = { runningModels: async () => [], removeModel: async () => { throw new Error('never'); } };
      residencyRuntime = makeRuntime({
        dir, clock, loadedModels: models,
        extra: { ollamaRuntime: noRuntime, v7HardwareUnload: true },
      });
      opened.push(residencyRuntime);
      r = await request(residencyRuntime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.status, 200);
      assert.ok(r.body.hardware.models.releaseIdleModelIds.length > 0, 'pure hint still appears');
      assert.equal(r.body.hardware.context.release.enabled, true);
      assert.equal(r.body.hardware.context.release.armed, false);
      assert.equal(r.body.hardware.context.release.disabledReason, 'unload-runtime-unavailable');
      await tick(40);
      assert.deepEqual(fake.state.calls, [], 'no unload without an injected unloadModel runtime');
    } finally {
      for (const instance of opened) closeRuntime(instance, null);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 2b. Existing V7 watchdog runtime tick drives the opt-in release.
// ---------------------------------------------------------------------------

test('the existing V7 runtime tick triggers the opt-in hardware unload and a repeated tick within cooldown does not unload again', async () => {
  await withEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-tick-'));
    const clock = { now: BASE };
    const models = [managedModel('idle-a'), managedModel('idle-b'), managedModel('idle-c')];
    const fake = makeFakeRuntime();
    const runtime = createApp({
      dbPath: join(dir, 'v7.db'), dataDir: dir,
      autoStartScheduler: true,
      v7WatchdogTickMs: 1000,
      v7Now: () => clock.now,
      v7HostResourceFacts: () => completeFacts(),
      v7HardwareJobs: () => [],
      v7HardwareLoadedModels: () => models,
      v7HardwareUnload: true,
      ollamaRuntime: fake.runtime,
      scheduler: { now: () => clock.now, pollMs: 1000, worker: async () => ({ status: 'completed' }) },
    });
    try {
      assert.ok(runtime.v7WatchdogTimer, 'the existing V7 watchdog timer is running');
      await until(() => fake.state.calls.length === 1, 'runtime-tick unload', 4500);
      assert.deepEqual(fake.state.calls, ['idle-a']);
      let status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.equal(status.last.outcome, 'released');
      assert.equal(status.totals.released, 1);

      // Wait for at least one more tick (1 s cadence) inside the 30 s cooldown.
      await tick(1250);
      assert.deepEqual(fake.state.calls, ['idle-a'], 'the next tick does not unload again within cooldown');
      status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.equal(status.totals.released, 1);
      assert.equal(status.totals.attempted, 1);
    } finally {
      try { await runtime.scheduler.stop({ timeoutMs: 500 }); } catch { /* best effort */ }
      closeRuntime(runtime, dir);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Managed/idle safety, exactly once, cooldown no-repeat, forbidden skipped.
// ---------------------------------------------------------------------------

test('hardware unload releases only the proven-idle managed model exactly once; busy/pinned/loading/unmanaged are skipped and a repeat within cooldown does not unload again', async () => {
  await withEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-main-'));
    const clock = { now: BASE };
    let models = [
      managedModel('eligible-idle'),
      managedModel('busy-model', { busy: true }),
      managedModel('pinned-model', { pinned: true }),
      managedModel('loading-model', { state: 'loading' }),
      managedModel('unloading-model', { state: 'unloading' }),
      { id: 'foreign-model', owner: 'other', managed: false, idle: true, state: 'loaded' },
      managedModel('recent-model', { idle: null, idleMs: 60_000 }),
    ];
    const fake = makeFakeRuntime();
    const runtime = makeRuntime({
      dir, clock, loadedModels: () => models,
      extra: { ollamaRuntime: fake.runtime, v7HardwareUnload: true },
    });
    try {
      let r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, ['eligible-idle'],
        'only the proven-idle managed model is selected');
      await until(() => runtime.v7Runtime.hardwareUnloadStatus().last?.outcome === 'released', 'first release');
      assert.deepEqual(fake.state.calls, ['eligible-idle'], 'exactly one unloadModel(name) call');
      assert.deepEqual(fake.state.removeCalls, [], 'never deletes a model');

      let status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.equal(status.last.ok, true);
      assert.equal(status.last.id, 'eligible-idle');
      assert.equal(status.totals.attempted, 1);
      assert.equal(status.totals.released, 1);
      assert.equal(status.totals.failed, 0);
      assert.equal(status.records.length, 1);
      assert.equal(status.records[0].id, 'eligible-idle');
      assert.equal(status.records[0].attempts, 0);
      assert.ok(Number.isFinite(status.records[0].lastSuccessAt));
      assert.equal(status.records[0].nextAttemptAt, BASE + 30_000);

      // Awaiting-unload + result state is durable in the existing KV row.
      let stored = JSON.parse(runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
      assert.equal(stored.hardware.state.modelLifecycle['eligible-idle'].awaitingUnload, true);
      assert.equal(stored.hardware.unloads.totals.released, 1);
      assert.equal(stored.hardware.unloads.records['eligible-idle'].lastOutcome, 'released');
      const forbidden = ['busy-model', 'pinned-model', 'loading-model', 'unloading-model', 'foreign-model', 'recent-model'];
      for (const id of forbidden) {
        assert.notEqual(stored.hardware.state.modelLifecycle[id]?.awaitingUnload, true,
          `${id} must not be marked awaiting unload`);
        assert.notEqual(stored.hardware.unloads.records[id]?.lastOutcome, 'released', `${id} was never released`);
      }
      const requested = auditActions(runtime.db);
      assert.ok(requested.some((e) => e.action === 'v7.model_unload_requested' && JSON.parse(e.payload_json).modelId === 'eligible-idle'));
      assert.ok(requested.some((e) => e.action === 'v7.model_unloaded' && JSON.parse(e.payload_json).modelId === 'eligible-idle'));
      assert.equal(requested.some((e) => /prompt/i.test(e.payload_json)), false, 'audit payloads carry ids only, no prompt text');

      // Repeated tick while the model is still reported loaded: awaitingUnload
      // suppresses a second release.
      r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, []);
      assert.equal(fake.state.calls.length, 1);

      // Model disappears from the loaded facts → awaitingUnload clears.
      models = models.filter((m) => m.id !== 'eligible-idle');
      r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.body.hardware.state.modelLifecycle['eligible-idle'].awaitingUnload, false);

      // Reappears inside the success cooldown → evaluator selects it again but
      // the runtime cooldown skips the unload.
      clock.now = BASE + 5_000;
      models = [managedModel('eligible-idle'), ...models];
      r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.ok(r.body.hardware.models.releaseIdleModelIds.includes('eligible-idle'));
      assert.equal(fake.state.calls.length, 1, 'no second unload inside the cooldown window');
      status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.equal(status.last.outcome, 'skipped');
      assert.equal(status.last.reason, 'cooldown');
      assert.equal(status.records[0].nextAttemptAt, BASE + 30_000);

      // After the cooldown the same selection may unload again (explicit retry path).
      clock.now = BASE + 30_001;
      r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.ok(r.body.hardware.models.releaseIdleModelIds.includes('eligible-idle'));
      await until(() => fake.state.calls.length === 2 && runtime.v7Runtime.hardwareUnloadStatus().last?.outcome === 'released', 'post-cooldown release');
      assert.deepEqual(fake.state.calls, ['eligible-idle', 'eligible-idle']);
    } finally {
      closeRuntime(runtime, dir);
    }
  });
});

// ---------------------------------------------------------------------------
// 4. Unload failure recorded; skipped within cooldown; retried after it.
// ---------------------------------------------------------------------------

test('a failed unload is recorded, skipped during its backoff cooldown and retried successfully after it', async () => {
  await withEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-fail-'));
    const clock = { now: BASE };
    const models = [
      managedModel('eligible-idle'),
      managedModel('busy-a', { busy: true }),
      managedModel('busy-b', { busy: true }),
    ];
    let fail = true;
    const fake = makeFakeRuntime(async () => {
      if (fail) { fail = false; throw new Error('synthetic unload failure'); }
      return { done: true };
    });
    const runtime = makeRuntime({
      dir, clock, loadedModels: () => models,
      extra: { ollamaRuntime: fake.runtime, v7HardwareUnload: true },
    });
    try {
      let r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, ['eligible-idle']);
      await until(() => runtime.v7Runtime.hardwareUnloadStatus().last?.outcome === 'failed', 'failure recorded');
      let status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.equal(fake.state.calls.length, 1);
      assert.match(status.last.error, /synthetic unload failure/);
      assert.equal(status.totals.failed, 1);
      assert.equal(status.totals.attempted, 1);
      assert.equal(status.records[0].attempts, 1);
      assert.match(status.records[0].lastError, /synthetic unload failure/);
      assert.equal(status.records[0].nextAttemptAt, BASE + 30_000);
      assert.ok(auditActions(runtime.db).some((e) => e.action === 'v7.model_unload_failed'));

      // awaitingUnload was cleared so the evaluator may select it again.
      let stored = JSON.parse(runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
      assert.equal(stored.hardware.state.modelLifecycle['eligible-idle'].awaitingUnload, false);

      // Inside the backoff: evaluator still selects, runtime skips (no unload call).
      clock.now = BASE + 5_000;
      r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.ok(r.body.hardware.models.releaseIdleModelIds.includes('eligible-idle'));
      assert.equal(fake.state.calls.length, 1, 'no retry inside the failure cooldown');
      status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.equal(status.last.outcome, 'skipped');
      assert.equal(status.last.reason, 'cooldown');
      assert.equal(status.records[0].attempts, 1, 'cooldown skip does not consume an attempt');
      assert.ok(auditActions(runtime.db).some((e) => e.action === 'v7.model_unload_skipped'));

      // After the cooldown: retried, success recorded, attempts reset.
      clock.now = BASE + 30_001;
      r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      await until(() => fake.state.calls.length === 2 && runtime.v7Runtime.hardwareUnloadStatus().last?.outcome === 'released', 'retry success');
      status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.deepEqual(fake.state.calls, ['eligible-idle', 'eligible-idle']);
      assert.equal(status.last.ok, true);
      assert.equal(status.totals.failed, 1);
      assert.equal(status.totals.released, 1);
      assert.equal(status.totals.attempted, 2);
      assert.equal(status.records[0].attempts, 0);
      assert.equal(status.records[0].lastError, null);
      assert.ok(Number.isFinite(status.records[0].lastSuccessAt));
      assert.ok(auditActions(runtime.db).some((e) => e.action === 'v7.model_unloaded'));
    } finally {
      closeRuntime(runtime, dir);
    }
  });
});

// ---------------------------------------------------------------------------
// 5. Bounded timeout: the sync HTTP call returns immediately; a hung unload
//    does not block it and is recorded as failed after the timeout.
// ---------------------------------------------------------------------------

test('a hung unloadModel is bounded by the configured timeout; the evaluate HTTP call returns immediately and the failure is recorded', async () => {
  await withEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-timeout-'));
    const clock = { now: BASE };
    const models = [
      managedModel('eligible-idle'),
      managedModel('busy-a', { busy: true }),
      managedModel('busy-b', { busy: true }),
    ];
    let hung = true;
    const fake = makeFakeRuntime(async () => {
      if (hung) return await new Promise(() => { /* never settles */ });
      return { done: true };
    });
    const runtime = makeRuntime({
      dir, clock, loadedModels: () => models,
      extra: {
        ollamaRuntime: fake.runtime, v7HardwareUnload: true,
        v7HardwareUnloadTimeoutMs: 30, v7HardwareUnloadCooldownMs: 1_000,
      },
    });
    try {
      const start = Date.now();
      let r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.status, 200);
      const httpElapsed = Date.now() - start;
      assert.ok(httpElapsed < 750, `evaluate must not wait for the unload (took ${httpElapsed}ms)`);
      assert.equal(r.body.hardware.context.release.timeoutMs, 30);

      await until(() => runtime.v7Runtime.hardwareUnloadStatus().last?.outcome === 'failed', 'timeout recorded');
      const status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.match(status.last.error, /timed out after 30 ms/);
      assert.ok(status.totals.failed >= 1);
      assert.deepEqual(status.inFlightIds, []);
      assert.equal(status.records[0].attempts, 1);
      const stored = JSON.parse(runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
      assert.equal(stored.hardware.state.modelLifecycle['eligible-idle'].awaitingUnload, false);

      // Retry after the short cooldown succeeds when the runtime recovers.
      hung = false;
      clock.now = BASE + 1_001;
      r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      await until(() => fake.state.calls.length === 2 && runtime.v7Runtime.hardwareUnloadStatus().last?.outcome === 'released', 'timeout retry success');
      assert.equal(runtime.v7Runtime.hardwareUnloadStatus().last.ok, true);
    } finally {
      closeRuntime(runtime, dir);
    }
  });
});

// ---------------------------------------------------------------------------
// 6. Restart persistence: failure/cooldown state and awaitingUnload survive a
//    new createApp on the same DB file; cooldown still suppresses; after it
//    the retry succeeds; a second restart does not unload again.
// ---------------------------------------------------------------------------

test('unload result/cooldown state and awaitingUnload survive restart; retry after cooldown works and a repeat is not unloaded again', async () => {
  await withEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-restart-'));
    const dbPath = join(dir, 'v7.db');
    const clock = { now: BASE };
    const models = [
      managedModel('eligible-idle'),
      managedModel('busy-a', { busy: true }),
      managedModel('busy-b', { busy: true }),
    ];
    const firstFake = makeFakeRuntime(async () => { throw new Error('persisted failure'); });
    const first = makeRuntime({
      dir, dbPath, clock, loadedModels: () => models,
      extra: { ollamaRuntime: firstFake.runtime, v7HardwareUnload: true },
    });
    let second = null;
    let third = null;
    try {
      await request(first.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      await until(() => first.v7Runtime.hardwareUnloadStatus().last?.outcome === 'failed', 'first failure');
      assert.equal(first.v7Runtime.hardwareUnloadStatus().records[0].attempts, 1);
      first.db.close();

      // Restart #1: persisted failure result + retry cooldown are visible.
      const secondFake = makeFakeRuntime();
      second = makeRuntime({
        dir, dbPath, clock, loadedModels: () => models,
        extra: { ollamaRuntime: secondFake.runtime, v7HardwareUnload: true },
      });
      let r = await request(second.app, 'GET', '/api/v1/v7/status');
      assert.equal(r.status, 200);
      assert.equal(r.body.hardware.release.enabled, true);
      assert.equal(r.body.hardware.release.totals.failed, 1);
      assert.equal(r.body.hardware.release.records[0].attempts, 1);
      assert.match(r.body.hardware.release.records[0].lastError, /persisted failure/);
      assert.equal(r.body.hardware.release.last.outcome, 'failed');

      // Within the persisted cooldown: evaluator selects, runtime skips.
      clock.now = BASE + 5_000;
      await request(second.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(secondFake.state.calls.length, 0, 'persisted cooldown survives restart');
      assert.equal(second.v7Runtime.hardwareUnloadStatus().last.outcome, 'skipped');
      assert.equal(second.v7Runtime.hardwareUnloadStatus().last.reason, 'cooldown');

      // After the persisted cooldown: the retry is actually executed.
      clock.now = BASE + 30_001;
      await request(second.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      await until(() => secondFake.state.calls.length === 1 && second.v7Runtime.hardwareUnloadStatus().last?.outcome === 'released', 'restart retry success');
      assert.deepEqual(secondFake.state.calls, ['eligible-idle']);
      const persistedAfter = JSON.parse(second.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
      assert.equal(persistedAfter.hardware.state.modelLifecycle['eligible-idle'].awaitingUnload, true);
      second.db.close();

      // Restart #2: awaitingUnload persisted → still-loaded model is not re-unloaded.
      const thirdFake = makeFakeRuntime(async () => { throw new Error('must not be called'); });
      third = makeRuntime({
        dir, dbPath, clock, loadedModels: () => models,
        extra: { ollamaRuntime: thirdFake.runtime, v7HardwareUnload: true },
      });
      r = await request(third.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.status, 200);
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, []);
      assert.equal(third.v7Runtime.hardwareUnloadStatus().totals.released, 1);
      assert.equal(third.v7Runtime.hardwareUnloadStatus().records[0].lastOutcome, 'released');
      await tick(30);
      assert.deepEqual(thirdFake.state.calls, [], 'no repeated unload after restart while awaitingUnload persists');
    } finally {
      if (second) closeRuntime(second, null);
      if (third) closeRuntime(third, null);
      closeRuntime(first, null);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 6b. Crash recovery: persisted awaitingUnload with no successful-unload
//     record is cleared on restart so the evaluator can select it again.
// ---------------------------------------------------------------------------

test('restart recovers a persisted awaitingUnload that never completed (crash between selection and unload)', async () => {
  await withEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-crash-'));
    const dbPath = join(dir, 'v7.db');
    const clock = { now: BASE };
    const models = [managedModel('idle-a'), managedModel('idle-b'), managedModel('idle-c')];
    // First boot: flag OFF → the pure evaluator marks awaitingUnload but no
    // unload record exists (equivalent to a crash before the call settled).
    const first = makeRuntime({ dir, dbPath, clock, loadedModels: () => models });
    let second = null;
    try {
      let r = await request(first.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, ['idle-a']);
      const stored = JSON.parse(first.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
      assert.equal(stored.hardware.state.modelLifecycle['idle-a'].awaitingUnload, true);
      assert.equal(stored.hardware.unloads.records['idle-a'], undefined);
      first.db.close();

      const fake = makeFakeRuntime();
      second = makeRuntime({
        dir, dbPath, clock, loadedModels: () => models,
        extra: { ollamaRuntime: fake.runtime, v7HardwareUnload: true },
      });
      r = await request(second.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, ['idle-a'],
        'the stale awaitingUnload is cleared on restart so the selection can retry');
      await until(() => fake.state.calls.length === 1 && second.v7Runtime.hardwareUnloadStatus().last?.outcome === 'released', 'recovered unload');
      assert.deepEqual(fake.state.calls, ['idle-a']);
    } finally {
      if (second) closeRuntime(second, null);
      closeRuntime(first, null);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// 7. Re-validation against fresh facts immediately before the unload call:
//    a model that became busy after selection is skipped, not unloaded.
// ---------------------------------------------------------------------------

test('pre-unload re-validation skips a model that became busy after selection (fresh loadedModels facts)', async () => {
  await withEnv({}, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-revalidate-'));
    const clock = { now: BASE };
    let calls = 0;
    const loadedModels = () => {
      calls += 1;
      const base = [managedModel('busy-a', { busy: true }), managedModel('busy-b', { busy: true })];
      if (calls === 1) return [managedModel('race-model'), ...base];
      return [managedModel('race-model', { busy: true }), ...base];
    };
    const fake = makeFakeRuntime();
    const runtime = makeRuntime({
      dir, clock, loadedModels,
      extra: { ollamaRuntime: fake.runtime, v7HardwareUnload: true },
    });
    try {
      const r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, ['race-model']);
      await until(() => runtime.v7Runtime.hardwareUnloadStatus().last?.outcome === 'skipped', 'revalidation skip');
      assert.deepEqual(fake.state.calls, [], 'the model became busy between evaluation and unload → zero unload calls');
      const status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.equal(status.last.reason, 'busy');
      assert.equal(status.records[0].lastOutcome, 'skipped');
      assert.equal(status.totals.attempted, 0);
      const stored = JSON.parse(runtime.db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(V7_RUNTIME_STATE_KEY).value_json);
      assert.equal(stored.hardware.state.modelLifecycle['race-model'].awaitingUnload, false,
        'skipped id is cleared so a later evaluation can re-select it');
    } finally {
      closeRuntime(runtime, dir);
    }
  });
});

// ---------------------------------------------------------------------------
// 8. Real modelRelease adapter facts over fake `/api/ps`: allow-list ownership
//    only (foreign stays untouched), env flag wiring, one unload, no repeat.
// ---------------------------------------------------------------------------

test('SHALL_V7_HARDWARE_UNLOAD=1 with the modelRelease adapter facts over a fake Ollama runtime unloads only the allow-listed idle model once', async () => {
  await withEnv({
    SHALL_V7_HARDWARE_UNLOAD: '1',
    SHALL_MODEL_RELEASE_ALLOWLIST: 'owned-a,owned-b',
  }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-adapter-'));
    const clock = { now: BASE };
    const running = new Map([
      ['owned-a', { name: 'owned-a', sizeBytes: GIB, expiresAt: '2026-06-01T01:00:00.000Z' }],
      ['owned-b', { name: 'owned-b', sizeBytes: GIB, expiresAt: '2026-06-01T01:00:00.000Z' }],
      ['foreign', { name: 'foreign', sizeBytes: GIB, expiresAt: '2026-06-01T01:00:00.000Z' }],
    ]);
    const calls = [];
    let refreshCalls = 0;
    const fakeRuntime = {
      async runningModels() { refreshCalls += 1; return [...running.values()].map((entry) => ({ ...entry })); },
      async unloadModel(name) { calls.push(name); running.delete(name); return { done: true, doneReason: 'unload' }; },
      async removeModel() { throw new Error('removeModel must never be called'); },
      async listInstalledModels() { return [...running.keys()].map((name) => ({ name })); },
    };
    const runtime = createApp({
      dbPath: join(dir, 'v7.db'),
      dataDir: dir,
      autoStartScheduler: false,
      v7Now: () => clock.now,
      v7HostResourceFacts: () => completeFacts(),
      v7HardwareJobs: () => [],
      ollamaRuntime: fakeRuntime,
      scheduler: { now: () => clock.now },
    });
    try {
      assert.ok(runtime.modelRelease, 'the v7 unload opt-in creates the ownership-facts adapter (allow-list only)');
      assert.equal(runtime.scheduler.resourceProfile?.config?.releaseIdleModels, undefined,
        'the resource-profile release callback stays disabled without its own opt-in');
      await runtime.modelRelease.refresh();
      assert.deepEqual(runtime.modelRelease.status().ownedModelIds, ['owned-a', 'owned-b']);

      // Before the hardware idle threshold (30 min balanced): no release id.
      let r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.hardware.availability.modelResidency, 'available');
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, []);
      assert.deepEqual(calls, []);

      // Past the idle threshold with 3 loaded (2 owned + 1 foreign) > budget 2:
      // exactly one owned idle model is selected; the foreign model is untouched.
      clock.now = BASE + 31 * MIN;
      r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, ['owned-a']);
      await until(() => calls.length === 1 && runtime.v7Runtime.hardwareUnloadStatus().last?.outcome === 'released', 'adapter-facts release');
      assert.deepEqual(calls, ['owned-a']);
      assert.equal(running.has('owned-a'), false);
      assert.equal(running.has('owned-b'), true, 'other owned model under budget stays loaded');
      assert.equal(running.has('foreign'), true, 'unowned running model is never unloaded');
      assert.ok(refreshCalls >= 2, 'fresh /api/ps inventory was read before the unload');
      const status = runtime.v7Runtime.hardwareUnloadStatus();
      assert.equal(status.last.id, 'owned-a');
      assert.equal(status.totals.released, 1);
      assert.deepEqual(runtime.modelRelease.status().runningModelIds, ['foreign', 'owned-b']);

      // Next evaluation: loaded count is now 2 (<= budget 2) — no further unload.
      r = await request(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', {});
      assert.deepEqual(r.body.hardware.models.releaseIdleModelIds, []);
      await tick(30);
      assert.deepEqual(calls, ['owned-a'], 'no repeated unload after success');
    } finally {
      closeRuntime(runtime, dir);
    }
  });
});

// ---------------------------------------------------------------------------
// 9. Loopback IdP: owner status exposes release info; signed-out 401 and
//    non-owner 403; a denied evaluate does not mutate the unload state.
// ---------------------------------------------------------------------------

const CLIENT_ID = '1234567890-w259test.apps.googleusercontent.com';
const CLIENT_SECRET = 'w259-test-only-client-secret';
const REDIRECT_URI = 'http://127.0.0.1:43169/api/v1/auth/google/callback';
const ISSUER = 'https://accounts.google.com';
const OWNER_USER = Object.freeze({
  sub: 'google-sub-owner-2591', email: 'w259-owner@example.invalid', email_verified: true,
  name: 'W259 Owner', picture: 'https://example.invalid/w259-owner.png',
});
const SECOND_USER = Object.freeze({
  sub: 'google-sub-second-2592', email: 'w259-second@example.invalid', email_verified: true,
  name: 'W259 Second', picture: 'https://example.invalid/w259-second.png',
});

function googleEnv(provider) {
  return {
    SHALL_GOOGLE_CLIENT_ID: provider.clientId,
    SHALL_GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
    SHALL_GOOGLE_REDIRECT_URI: REDIRECT_URI,
  };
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
    const [pair, ...rest] = line.split(';');
    const eq = pair.indexOf('=');
    if (pair.slice(0, eq).trim() !== name) continue;
    return { value: pair.slice(eq + 1).trim(), attributes: rest.map((part) => part.trim()).filter(Boolean), raw: line };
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
  return { cookie: `shall_web_session=${session.value}`, session };
}

async function linkIdentity(runtime, { subject, ownerUserId = runtime.bootstrap.owner.id, key }) {
  const service = new AccountMigrationService(runtime.db, {
    verifyIdentity: async (_confirmation, claim) => ({
      verified: true, issuer: claim.issuer, subject: claim.subject,
      verifiedAt: new Date().toISOString(), method: 'w259-test-verified-identity',
    }),
  });
  const proof = service.issueOwnerProof({ ownerUserId, ttlMs: 60_000 });
  const claim = service.prepareLink({
    ownerUserId, issuer: ISSUER, subject,
    idempotencyKey: key ?? `w259-link-${subject}`,
  });
  return service.completeLink({
    claimId: claim.id, proofToken: proof.token,
    confirmation: { type: 'w259-test-verified-identity' },
  });
}

function createSecondAccount(runtime) {
  const owner = runtime.db.prepare('SELECT * FROM users WHERE id = ?').get(runtime.bootstrap.owner.id);
  const orgId = 'o_w259_second';
  const userId = 'u_w259_second_owner';
  const workspaceId = 'w_w259_second';
  const projectId = 'p_w259_second';
  runtime.db.prepare('INSERT INTO organizations (id, tenant_id, name) VALUES (?,?,?)')
    .run(orgId, owner.tenant_id, 'W259 Second Org');
  runtime.db.prepare(`INSERT INTO users (id, tenant_id, email, display_name, role, status)
    VALUES (?,?,?,?,?,?)`)
    .run(userId, owner.tenant_id, 'w259-second@example.invalid', 'W259 Second Owner', 'org_owner', 'active');
  runtime.db.prepare('INSERT INTO org_members (org_id, user_id, org_role) VALUES (?,?,?)')
    .run(orgId, userId, 'org_owner');
  runtime.db.prepare('INSERT INTO workspaces (id, org_id, name) VALUES (?,?,?)')
    .run(workspaceId, orgId, 'W259 Second Workspace');
  runtime.db.prepare(`INSERT INTO projects (id, workspace_id, name, kind, status) VALUES (?,?,?,?,?)`)
    .run(projectId, workspaceId, 'W259 Second Project', 'greenfield', 'active');
  return { orgId, userId, workspaceId, projectId };
}

test('loopback IdP: owner status shows hardware release info; signed-out 401 and non-owner 403 cannot trigger an unload', async () => {
  const provider = await startIdp();
  try {
    await withEnv({
      ...googleEnv(provider), SHALL_AUTH_TEST_IDP: '1', SHALL_AUTH_TEST_DATA: '1',
    }, async () => {
      const dir = mkdtempSync(join(tmpdir(), 'shall-v7-unload-auth-'));
      const clock = { now: BASE };
      const models = [managedModel('idle-a'), managedModel('idle-b'), managedModel('idle-c')];
      const fake = makeFakeRuntime();
      const runtime = createApp({
        dbPath: join(dir, 'v7-auth.db'), dataDir: dir, autoStartScheduler: false,
        authTestIdp: provider, v7Now: () => clock.now,
        v7HostResourceFacts: () => completeFacts(),
        v7HardwareJobs: () => [],
        v7HardwareLoadedModels: () => models,
        v7HardwareUnload: true,
        ollamaRuntime: fake.runtime,
      });
      try {
        await linkIdentity(runtime, { subject: OWNER_USER.sub });
        const second = createSecondAccount(runtime);
        await linkIdentity(runtime, { subject: SECOND_USER.sub, ownerUserId: second.userId });
        const owner = await signIn(runtime.app);
        const other = await signIn(runtime.app, { params: { test_user: '1' } });

        // Signed-out / non-owner can neither read the status nor trigger evaluate.
        let res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/status', {});
        assert.equal(res.status, 401);
        assert.equal((await res.json()).code, 'auth/not-signed-in');
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', { body: {} });
        assert.equal(res.status, 401);
        assert.equal((await res.json()).code, 'auth/not-signed-in');
        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/status', { cookie: other.cookie });
        assert.equal(res.status, 403);
        assert.equal((await res.json()).code, 'authz/route-not-wired');
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', { cookie: other.cookie, body: {} });
        assert.equal(res.status, 403);
        await tick(30);
        assert.deepEqual(fake.state.calls, [], 'denied requests never trigger an unload');

        // Owner evaluates → one unload; owner status exposes the release info.
        res = await requestWithCookie(runtime.app, 'POST', '/api/v1/v7/hardware/evaluate', { cookie: owner.cookie, body: {} });
        assert.equal(res.status, 200, await res.clone().text());
        await until(() => runtime.v7Runtime.hardwareUnloadStatus().last?.outcome === 'released', 'owner-triggered release');
        assert.deepEqual(fake.state.calls, ['idle-a']);

        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/status', { cookie: owner.cookie });
        assert.equal(res.status, 200);
        const status = (await res.json()).hardware.release;
        assert.equal(status.enabled, true);
        assert.equal(status.armed, true);
        assert.equal(status.disabledReason, null);
        assert.equal(status.last.ok, true);
        assert.equal(status.last.id, 'idle-a');
        assert.equal(status.last.outcome, 'released');
        assert.equal(status.totals.released, 1);
        assert.equal(status.totals.attempted, 1);
        assert.equal(status.records[0].id, 'idle-a');
        assert.equal(status.policy.optIn, true);
        assert.equal(status.policy.defaultOff, true);
        assert.equal(status.policy.neverDeletes, true);
        assert.equal(status.policy.neverPulls, true);
        assert.equal(status.policy.boundedTimeout, true);

        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/enforcement', { cookie: owner.cookie });
        assert.equal(res.status, 200);
        const enforcement = await res.json();
        assert.equal(enforcement.enforcement.hardware.release.last.id, 'idle-a');
        assert.equal(enforcement.enforcement.hardware.release.totals.released, 1);

        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/hardware', { cookie: owner.cookie });
        assert.equal(res.status, 200);
        assert.equal((await res.json()).hardware.context.release.last.id, 'idle-a');

        // A denied non-owner read cannot see the release records either.
        res = await requestWithCookie(runtime.app, 'GET', '/api/v1/v7/status', { cookie: other.cookie });
        assert.equal(res.status, 403);
      } finally {
        closeRuntime(runtime, dir);
      }
    });
  } finally {
    await provider.close();
  }
});

// ---------------------------------------------------------------------------
// 10. Static safety: the executor has no delete/pull/kill path.
// ---------------------------------------------------------------------------

test('hardware unload executor source has no delete/pull/kill/spawn path; only the injected unloadModel is used', () => {
  const source = readFileSync(new URL('../src/v7Runtime.js', import.meta.url), 'utf8');
  assert.equal(/removeModel\s*\(|pullModel\s*\(|process\.kill\b|child_process|spawnSync\b|execFileSync\b|execSync\b/.test(source), false);
  assert.equal(/\/api\/delete|\/api\/pull/.test(source), false);
  assert.ok(/unloadModel\(id\)/.test(source), 'the only model side effect is the injected unloadModel(id) call');
});

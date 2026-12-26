import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { createApp } from '../src/app.js';
// Relative import so this worktree's scheduler (not the shared node_modules
// workspace symlink target) is the one under test.
import { DurablePromptScheduler } from '../../../packages/shall-execute/src/index.js';
import { parseResourceProfileState } from '../../../packages/shall-product/src/resourceProfiles.js';
import {
  createResourceSchedulerProfile,
  resourceProfileStatePath,
  RESOURCE_PROFILE_SCHEDULER_STATE_FILE,
} from '../src/resourceSchedulerAdapter.js';
import { probeHostResourceFacts } from '../src/hostResourceFacts.js';

// ---------------------------------------------------------------------------
// V6.5 §O02 — local-runtime adapter: sampleResources-style flat sample + host
// facts -> scheduler resourceProfile, plus JSON persistence of the evaluator's
// hysteresis state across restarts. Fixtures are injected: no OS probe, no
// process kill and no real sleep.
// ---------------------------------------------------------------------------

const GIB = 1024 ** 3;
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
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-adapter-'));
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
    entries,
    resolveAll(outcome = { status: 'completed' }) {
      for (const [id, entry] of [...entries]) {
        entries.delete(id);
        entry.resolve(outcome);
      }
    },
  };
}

function makeScheduler(db, worker, options = {}) {
  return new DurablePromptScheduler({
    db,
    worker,
    concurrency: 4,
    perProjectConcurrency: 2,
    pollMs: 5,
    leaseMs: 3_600_000,
    heartbeatMs: 500,
    monitorMs: 25,
    ...(options.clock ? { now: () => options.clock.ms } : {}),
    ...(options.resourceProfile ? { resourceProfile: options.resourceProfile } : {}),
  });
}

async function stop(scheduler, db) {
  await scheduler.stop({ timeoutMs: 4000 });
  try { db.close(); } catch { /* already closed */ }
}

/** Flat sample shaped like packages/shall-execute/src/resources.js sampleResources(). */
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

/** Host-owned facts that sampleResources() does not provide. */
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

// ---------------------------------------------------------------------------

test('adapter composes a sampleResources-style flat sample with host facts, caps claims and persists state', async () => {
  const { db, dir } = makeDb();
  queueRuns(db, 4);
  const worker = controlledWorker();
  const statePath = resourceProfileStatePath(dir);
  assert.equal(statePath, join(dir, RESOURCE_PROFILE_SCHEDULER_STATE_FILE));

  const option = createResourceSchedulerProfile({
    dataDir: dir,
    profile: 'balanced',
    collect: () => flatSample(),
    facts: () => hostFacts(),
    factsIntervalMs: 0,
    sampleIntervalMs: 0,
  });
  assert.equal(option.enabled, true);
  assert.equal(option.state, null);

  const scheduler = makeScheduler(db, worker.worker, { resourceProfile: option });
  scheduler.start();
  await until(() => worker.started.length === 2, 4000, 'balanced adapter caps to two claims');
  await tick(60);
  assert.equal(worker.started.length, 2);
  const status = scheduler.resourceStatus();
  assert.equal(status.effectiveConcurrency, 2);
  assert.equal(status.resourceProfile.effectiveProfile, 'balanced');
  assert.equal(status.resourceProfile.limits.maxConcurrency, 2);
  assert.deepEqual(status.resourceProfile.missingFacts, [], 'flat aliases + host facts complete the snapshot');
  assert.equal(scheduler.indexingPostponed(), false);
  assert.equal(worker.aborted.length, 0);
  await tick(50);

  // The evaluator state was written beside the runtime data as JSON.
  const saved = parseResourceProfileState(readFileSync(statePath, 'utf8'));
  assert.equal(saved.requestedProfile, 'balanced');
  assert.equal(saved.limits.maxConcurrency, 2);

  await stop(scheduler, db);
});

test('adapter forwards a missing thermal fact to the evaluator, which fails safe at one slot and postpones indexing', async () => {
  const { db, dir } = makeDb();
  queueRuns(db, 4);
  const worker = controlledWorker();
  const option = createResourceSchedulerProfile({
    dataDir: dir,
    profile: 'performance',
    collect: () => flatSample({ thermal: null }),
    facts: () => ({ ...hostFacts(), thermal: undefined }), // no real thermal probe wired
    factsIntervalMs: 0,
    sampleIntervalMs: 0,
  });
  const scheduler = makeScheduler(db, worker.worker, { resourceProfile: option });
  scheduler.start();
  await until(() => worker.started.length === 1, 4000, 'missing thermal fails safe');
  await tick(60);
  assert.equal(worker.started.length, 1);
  const status = scheduler.resourceStatus();
  assert.equal(status.effectiveConcurrency, 1);
  assert.ok(status.resourceProfile.missingFacts.includes('thermal'));
  assert.equal(status.resourceProfile.limits.postponeIndexing, true);
  assert.equal(status.resourceProfile.limits.maxConcurrency, 1);
  assert.equal(status.resourceProfile.pressure.level, 'constrained');
  assert.equal(scheduler.indexingPostponed(), true);
  await stop(scheduler, db);
});

test('adapter persists hysteresis state to disk so a restarted scheduler does not immediately step up', async () => {
  const { db: db1, path, dir } = makeDb();
  queueRuns(db1, 4);
  const clock = { ms: 1_800_000_000_000 };
  const statePath = resourceProfileStatePath(dir);
  const worker1 = controlledWorker();
  const option1 = createResourceSchedulerProfile({
    dataDir: dir,
    profile: 'performance',
    collect: () => flatSample(),
    facts: () => hostFacts({ thermal: 'serious' }),
    factsIntervalMs: 0,
    sampleIntervalMs: 0,
  });
  const scheduler1 = makeScheduler(db1, worker1.worker, { clock, resourceProfile: option1 });
  scheduler1.start();
  await until(() => worker1.started.length === 1, 4000, 'thermal serious caps to one');
  await until(() => {
    try { return parseResourceProfileState(readFileSync(statePath, 'utf8')).limits.maxConcurrency === 1; }
    catch { return false; }
  }, 4000, 'tight state written to disk');
  await stop(scheduler1, db1);

  // Restart with healthy thermal facts but the state loaded from disk.
  const db2 = openStore(path);
  migrate(db2);
  queueRuns(db2, 4, 'n');
  const worker2 = controlledWorker();
  const option2 = createResourceSchedulerProfile({
    dataDir: dir,
    profile: 'performance',
    collect: () => flatSample(),
    facts: () => hostFacts(),
    factsIntervalMs: 0,
    sampleIntervalMs: 0,
  });
  assert.ok(option2.state, 'state restored from the JSON file');
  assert.equal(option2.state.limits.maxConcurrency, 1);
  assert.equal(option2.state.effectiveProfile, 'performance');
  assert.equal(option2.state.requestedProfile, 'performance');

  const scheduler2 = makeScheduler(db2, worker2.worker, { clock, resourceProfile: option2 });
  scheduler2.start();
  await until(() => worker2.started.length === 1, 4000, 'restored state holds at one');
  await tick(60);
  assert.equal(worker2.started.length, 1, 'healthy facts alone do not bypass the restored cooldown/sustain window');
  assert.equal(scheduler2.resourceStatus().resourceProfile.transition.type, 'hold');

  clock.ms += 180_000;
  await until(() => scheduler2.resourceStatus().effectiveConcurrency === 4, 4000, 'restored state relaxes after cooldown+sustain');
  await until(() => worker2.started.length === 4, 4000, 'claims resume after relaxation');
  await until(() => {
    try { return parseResourceProfileState(readFileSync(statePath, 'utf8')).limits.maxConcurrency === 4; }
    catch { return false; }
  }, 4000, 'relaxed state written to disk');
  await stop(scheduler2, db2);
});

test('a corrupt state file is reported as a risk and the adapter starts fresh without throwing', async () => {
  const { db, dir } = makeDb();
  queueRuns(db, 3);
  const statePath = resourceProfileStatePath(dir);
  writeFileSync(statePath, '{not-json', 'utf8');
  const option = createResourceSchedulerProfile({
    dataDir: dir,
    profile: 'balanced',
    collect: () => flatSample(),
    facts: () => hostFacts(),
    factsIntervalMs: 0,
    sampleIntervalMs: 0,
  });
  assert.equal(option.state, null);
  assert.ok(option.risks.some((risk) => /could not be restored/.test(risk)));
  const worker = controlledWorker();
  const scheduler = makeScheduler(db, worker.worker, { resourceProfile: option });
  scheduler.start();
  await until(() => worker.started.length === 2, 4000, 'fresh start still schedules under the profile cap');
  await tick(40);
  assert.equal(worker.started.length, 2);
  assert.ok(scheduler.resourceStatus().resourceProfile.risks.some((risk) => /could not be restored/.test(risk)));
  const saved = parseResourceProfileState(readFileSync(statePath, 'utf8'));
  assert.equal(saved.limits.maxConcurrency, 2, 'the corrupt file was atomically replaced by valid state');
  await stop(scheduler, db);
});

test('adapter sample and host-facts collection are cached by cadence and by the scheduler sample identity', () => {
  let collectCalls = 0;
  let factsCalls = 0;
  const option = createResourceSchedulerProfile({
    profile: 'balanced',
    collect: () => { collectCalls += 1; return flatSample(); },
    facts: () => { factsCalls += 1; return hostFacts(); },
    sampleIntervalMs: 5000,
    factsIntervalMs: 5000,
  });
  const first = option.snapshot({ now: 1_000 });
  const second = option.snapshot({ now: 1_500 });
  assert.equal(collectCalls, 1, 'collect is reused inside sampleIntervalMs');
  assert.equal(factsCalls, 1, 'facts are reused for the same cached sample');
  assert.equal(first.cpuCount, 8);
  assert.equal(first.thermal, 'nominal');
  assert.equal(second.power.onAc, true);

  option.snapshot({ now: 7_000 });
  assert.equal(collectCalls, 2, 'collect refreshes after sampleIntervalMs');
  assert.equal(factsCalls, 2);

  // When the scheduler already has a sample (resourcePolicy enabled), the adapter
  // uses it directly and does not call the collector again.
  const shared = flatSample({ cpuCount: 12 });
  option.snapshot({ now: 7_100, sample: shared });
  option.snapshot({ now: 7_200, sample: shared });
  assert.equal(collectCalls, 2, 'scheduler-provided sample is reused, not re-collected');
  assert.equal(factsCalls, 2, 'host facts reused for the identical scheduler sample object');
});

// ---------------------------------------------------------------------------
// App-level wiring: createApp installs the adapter only with an explicit env
// flag. The synthetic sample is injected through the existing schedulerOptions
// `resourcePolicy.sampler` seam (schedulerRestOptions are spread last), so no
// OS probe runs and no new test-only hook is needed in app.js.
// ---------------------------------------------------------------------------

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

async function createProject(app, name) {
  const listed = await appJson(app, '/api/v1/workspaces');
  const workspaceId = listed.body.workspaces[0].id;
  const res = await appJson(app, '/api/v1/projects', { method: 'POST', body: { name, workspaceId } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.project;
}

function seedQueuedRun(db, { id, projectId, position, createdAt }) {
  const at = createdAt ?? new Date(Date.UTC(2026, 0, 1) + position * 1000).toISOString();
  db.prepare(`INSERT INTO prompt_runs
      (id, project_id, prompt_text, title, status, priority, position, created_at, updated_at, mode)
      VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(id, projectId, id, id, 'queued', 'medium', position, at, at, 'ask');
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

test('createApp default (flag off) installs no resourceProfile: endpoint unchanged and no state file written', async () => {
  await withEnv({ SHALL_RESOURCE_PROFILE_AWARE: undefined, SHALL_RESOURCE_AWARE: undefined }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shall-v65-app-off-'));
    tempDirs.push(dataDir);
    const runtime = createApp({ dbPath: ':memory:', dataDir, autoStartScheduler: false });
    try {
      const res = await appJson(runtime.app, '/api/v1/execution/resources');
      assert.equal(res.status, 200);
      assert.equal(res.body.resourceProfile.enabled, false);
      assert.equal(res.body.resourceProfile.report, null);
      assert.equal(res.body.enabled, false);
      assert.equal(res.body.effectiveConcurrency, runtime.scheduler.concurrency);
      assert.equal(runtime.scheduler.resourceProfile.config, null);
      assert.equal(existsSync(resourceProfileStatePath(dataDir)), false, 'no profile state file when the flag is off');
    } finally {
      await runtime.scheduler.stop({ timeoutMs: 1000 });
      runtime.db.close();
    }
  });
});

test('createApp flag on wires the adapter: synthetic snapshot caps claims, then missing thermal fails safe to one slot', async () => {
  await withEnv({
    SHALL_RESOURCE_PROFILE_AWARE: '1',
    SHALL_RESOURCE_PROFILE: 'balanced',
    SHALL_RESOURCE_AWARE: undefined,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shall-v65-app-on-'));
    tempDirs.push(dataDir);
    const clock = { ms: 1_700_000_000_000 };
    const facts = { thermal: 'nominal' };
    const syntheticSample = () => flatSample({
      power: { onAc: true, lowPowerMode: false },
      battery: { present: true, percent: 80, charging: true },
      thermal: facts.thermal,
    });
    const worker = controlledWorker();
    const runtime = createApp({
      localAIAdmissionMode: 'off', /* W887: this suite injects a deterministic stub prompt worker and makes no local-model call; local-AI admission is out of scope */
      dbPath: ':memory:',
      dataDir,
      autoStartScheduler: false,
      scheduler: {
        worker: worker.worker,
        concurrency: 4,
        perProjectConcurrency: 2,
        pollMs: 5,
        leaseMs: 3_600_000,
        heartbeatMs: 500,
        monitorMs: 25,
        now: () => clock.ms,
        // Existing schedulerOptions seam: this supplies the synthetic host
        // sample the adapter reuses (no OS probe). Profile performance = 4
        // recommendation; the app-installed balanced profile caps it at 2.
        resourcePolicy: {
          enabled: true,
          profile: 'performance',
          clock: () => clock.ms,
          sampler: () => syntheticSample(),
          sampleIntervalMs: 1000,
        },
      },
    });
    try {
      const before = await appJson(runtime.app, '/api/v1/execution/resources');
      assert.equal(before.body.resourceProfile.enabled, true, 'app.js installed the resourceProfile option');

      const first = await createProject(runtime.app, 'Resource A');
      const second = await createProject(runtime.app, 'Resource B');
      seedQueuedRun(runtime.db, { id: 'app_r1', projectId: first.id, position: 1 });
      seedQueuedRun(runtime.db, { id: 'app_r2', projectId: first.id, position: 2 });
      seedQueuedRun(runtime.db, { id: 'app_r3', projectId: second.id, position: 3 });
      seedQueuedRun(runtime.db, { id: 'app_r4', projectId: second.id, position: 4 });

      runtime.scheduler.start();
      await until(() => worker.started.length === 2, 4000, 'app-installed balanced profile caps four configured claims to two');
      await tick(60);
      assert.equal(worker.started.length, 2);
      assert.equal(worker.aborted.length, 0);

      let res = await appJson(runtime.app, '/api/v1/execution/resources');
      assert.equal(res.status, 200);
      assert.equal(res.body.recommendedConcurrency, 4, 'existing resourcePolicy recommendation still reported');
      assert.equal(res.body.profile, 'performance', 'existing policy profile field unchanged');
      assert.equal(res.body.effectiveConcurrency, 2);
      assert.equal(res.body.resourceProfile.enabled, true);
      assert.equal(res.body.resourceProfile.effectiveProfile, 'balanced');
      assert.equal(res.body.resourceProfile.limits.maxConcurrency, 2);
      assert.equal(res.body.resourceProfile.profileCap, 2);
      assert.deepEqual(res.body.resourceProfile.missingFacts, []);
      const injectedFacts = res.body.resourceProfile.report.facts;
      assert.equal(injectedFacts.battery.percent, 80, 'injected sample host facts are preserved (no live probe override)');
      assert.equal(injectedFacts.power.lowPowerMode, false);
      assert.equal(injectedFacts.thermal, 'nominal');

      // The adapter persisted the evaluator state beside the runtime data.
      const saved = parseResourceProfileState(readFileSync(resourceProfileStatePath(dataDir), 'utf8'));
      assert.equal(saved.requestedProfile, 'balanced');
      assert.equal(saved.limits.maxConcurrency, 2);

      // Thermal disappears from the host sample: missing facts must tighten to
      // one slot and postpone indexing, without aborting the two active claims.
      facts.thermal = undefined;
      clock.ms += 6_000; // past sampleIntervalMs and the 5s host-facts reuse window
      await until(() => runtime.scheduler.resourceStatus().effectiveConcurrency === 1, 4000, 'missing thermal tightens to one');
      res = await appJson(runtime.app, '/api/v1/execution/resources');
      assert.equal(res.body.effectiveConcurrency, 1);
      assert.ok(res.body.resourceProfile.missingFacts.includes('thermal'));
      assert.equal(res.body.resourceProfile.indexingPostpone, true);
      assert.equal(res.body.resourceProfile.limits.maxConcurrency, 1);
      assert.equal(worker.aborted.length, 0, 'tightening never aborts running claims');
      assert.equal(runtime.scheduler.active.size, 2);

      worker.resolveAll();
      await until(() => worker.started.length === 3, 4000, 'only one new claim under the fail-safe cap');
      await tick(60);
      assert.equal(worker.started.length, 3, 'no more than one concurrent claim after missing thermal');
      assert.equal(runtime.scheduler.active.size, 1);
    } finally {
      await runtime.scheduler.stop({ timeoutMs: 4000 });
      runtime.db.close();
    }
  });
});

// ---------------------------------------------------------------------------
// App-level real host probe: env flag on, NO injected sample. The app's
// resourceProfile gate therefore collects the real sampleResources() snapshot
// and createHostResourceFacts() supplies power/battery/thermal from the
// bounded read-only macOS probe. Only shapes/completeness are asserted — live
// load/memory/battery/disk magnitudes are deliberately not pinned, and the
// profile-only gate does not turn the live sample into `/resources` totals.
// ---------------------------------------------------------------------------

test('createApp flag on with no injected sample uses the real macOS host probe facts', { skip: process.platform !== 'darwin' }, async () => {
  await withEnv({
    SHALL_RESOURCE_PROFILE_AWARE: '1',
    SHALL_RESOURCE_PROFILE: 'balanced',
    SHALL_RESOURCE_AWARE: undefined,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'shall-v65-app-live-'));
    tempDirs.push(dataDir);
    const runtime = createApp({
      dbPath: ':memory:',
      dataDir,
      autoStartScheduler: false,
      scheduler: { pollMs: 10, heartbeatMs: 500, monitorMs: 25, leaseMs: 3_600_000 },
    });
    try {
      assert.ok(runtime.scheduler.resourceProfile.config, 'flag on installs the profile gate');
      assert.equal(runtime.scheduler.resourceStatus().resourceProfile.report, null, 'no evaluation before start');
      assert.equal(existsSync(resourceProfileStatePath(dataDir)), false, 'no state file before evaluation');

      runtime.scheduler.start();
      await until(
        () => {
          const report = runtime.scheduler.resourceStatus().resourceProfile.report;
          return report !== null && report.factsComplete === true
            && Array.isArray(report.missingFacts) && report.missingFacts.length === 0;
        },
        15_000,
        'real macOS host probe fills a complete resource-profile report',
      );
      const res = await appJson(runtime.app, '/api/v1/execution/resources');
      assert.equal(res.status, 200);
      assert.equal(res.body.resourceProfile.enabled, true);
      assert.equal(res.body.resourceProfile.requestedProfile, 'balanced');
      assert.equal(res.body.resourceProfile.lastError, null);
      assert.equal(res.body.resources, null, 'profile-only wiring leaves live sample totals out of /resources');
      assert.equal(res.body.effectiveConcurrency, runtime.scheduler.resourceStatus().effectiveConcurrency);

      const report = res.body.resourceProfile.report;
      assert.ok(report, 'evaluator report present');
      assert.deepEqual(report.missingFacts, [], 'power/battery/thermal were supplied by the real host probe');
      assert.deepEqual(report.invalidFacts, []);
      assert.equal(report.factsComplete, true);
      const facts = report.facts;
      assert.equal(typeof facts.power.onAc, 'boolean');
      assert.equal(typeof facts.power.lowPowerMode, 'boolean');
      assert.ok(['nominal', 'fair', 'serious', 'critical'].includes(facts.thermal));
      assert.equal(typeof facts.battery.present, 'boolean');
      if (facts.battery.present) {
        assert.ok(Number.isFinite(facts.battery.percent) && facts.battery.percent >= 0 && facts.battery.percent <= 100);
        assert.ok(facts.battery.charging === null || typeof facts.battery.charging === 'boolean');
      }
      assert.ok(Number.isInteger(facts.cpu.count) && facts.cpu.count > 0);
      assert.ok(Number.isFinite(facts.cpu.loadAverage1m) && facts.cpu.loadAverage1m >= 0);
      assert.ok(['normal', 'warning', 'critical'].includes(facts.memory.pressure));
      assert.ok(Number.isFinite(facts.swap.usedBytes) && facts.swap.usedBytes >= 0);
      assert.ok(Number.isFinite(facts.swap.totalBytes) && facts.swap.totalBytes >= 0);
      assert.ok(Number.isFinite(facts.disk.freeBytes) && facts.disk.freeBytes >= 0);
      assert.ok(Number.isFinite(facts.disk.totalBytes) && facts.disk.totalBytes > 0);

      // Cross-check stable facts against a direct live probe (same Mac).
      const live = probeHostResourceFacts();
      assert.equal(live.platform, 'darwin');
      assert.equal(facts.cpu.count, live.cpuCount, 'report cpu count matches the sysctl probe');
      assert.equal(facts.cpu.count, cpus().length, 'hw.ncpu matches the logical CPU count');
      assert.equal(facts.disk.totalBytes, live.diskTotalBytes, 'report disk total matches the statfs probe');
    } finally {
      await runtime.scheduler.stop({ timeoutMs: 2000 });
      runtime.db.close();
    }
  });
});

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
// Relative import so this worktree's scheduler (not the shared node_modules
// workspace symlink target) is the one under test.
import { DurablePromptScheduler } from '../../../packages/shall-execute/src/index.js';
import { parseResourceProfileState } from '../../../packages/shall-product/src/resourceProfiles.js';
import {
  createResourceSchedulerProfile,
  resourceProfileStatePath,
  RESOURCE_PROFILE_SCHEDULER_STATE_FILE,
} from '../src/resourceSchedulerAdapter.js';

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

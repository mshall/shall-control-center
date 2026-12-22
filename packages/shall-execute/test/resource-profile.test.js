import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openStore, migrate } from '@shall/shall-store';
import { DurablePromptScheduler } from '../src/index.js';

// ---------------------------------------------------------------------------
// V6.5 §O02 — DurablePromptScheduler + resourceProfiles wiring.
//
// Every scheduler here runs on a real temp SQLite file (not :memory:) so the
// claim/lease path is the production one. Host facts are injected fixtures:
// no OS probe, no pmset, no process kill and no timer sleeps beyond short
// test polling. The injected clock makes cooldown/hysteresis deterministic.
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
  const dir = mkdtempSync(join(tmpdir(), 'shall-v65-resource-'));
  tempDirs.push(dir);
  const path = join(dir, 'scheduler.sqlite');
  const db = reopen(path, true);
  return { db, path, dir };
}
function reopen(path, seed = false) {
  const db = openStore(path);
  migrate(db);
  if (seed) {
    db.prepare("INSERT OR IGNORE INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
    db.prepare("INSERT OR IGNORE INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
    db.prepare("INSERT OR IGNORE INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
    db.prepare("INSERT OR IGNORE INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();
    db.prepare("INSERT OR IGNORE INTO org_members (org_id, user_id, org_role) VALUES ('o1','u1','owner')").run();
    db.prepare("INSERT OR IGNORE INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj A','greenfield')").run();
    db.prepare("INSERT OR IGNORE INTO projects (id, workspace_id, name, kind) VALUES ('p2','w1','Proj B','greenfield')").run();
  }
  return db;
}

function queueRuns(db, count, prefix = 'r') {
  const ids = [];
  for (let i = 0; i < count; i += 1) {
    createdAtCounter += 1;
    const id = `${prefix}${i}`;
    const project = i % 2 === 0 ? 'p1' : 'p2';
    const created = new Date(Date.UTC(2026, 0, 1) + createdAtCounter * 1000).toISOString();
    db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, priority, status, created_at, position) VALUES (?,?,?,?,?,?,?)')
      .run(id, project, `task ${id}`, 'medium', 'queued', created, i + 1);
    ids.push(id);
  }
  return ids;
}

function controlledWorker() {
  const started = [];
  const entries = new Map();
  const aborted = [];
  const worker = (run, { signal }) => new Promise((resolve) => {
    started.push(run.id);
    const entry = { id: run.id, signal, resolve };
    entries.set(run.id, entry);
    signal.addEventListener('abort', () => {
      aborted.push(run.id);
      if (entries.delete(run.id)) resolve({ status: 'cancelled', error: 'aborted' });
    }, { once: true });
  });
  const resolve = (id, outcome = { status: 'completed' }) => {
    const entry = entries.get(id);
    if (!entry) return false;
    entries.delete(id);
    entry.resolve(outcome);
    return true;
  };
  return {
    worker,
    started,
    entries,
    aborted,
    resolve,
    resolveAll(outcome = { status: 'completed' }) {
      for (const id of [...entries.keys()]) resolve(id, outcome);
    },
  };
}

/** Healthy AC fixture for the evaluator's nested snapshot contract. */
function healthySnapshot(overrides = {}) {
  return {
    power: { onAc: true, lowPowerMode: false },
    battery: { present: true, percent: 80, charging: true },
    thermal: 'nominal',
    cpu: { count: 8, loadAverage1m: 0.25 },
    memory: { pressure: 'normal' },
    swap: { usedBytes: 1 * GIB, totalBytes: 8 * GIB, growthBytes: 0 },
    disk: { freeBytes: 200 * GIB, totalBytes: 1000 * GIB },
    compilation: { active: false, queued: 0, owner: 'other' },
    loadedModels: [],
    ...overrides,
  };
}

/** Healthy flat sample for the existing recommendConcurrency policy sampler. */
function healthyResources(overrides = {}) {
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
    thermal: { state: 'nominal' },
    limitations: [],
    ...overrides,
  };
}

function makeClock(start = 1_700_000_000_000) {
  return {
    ms: start,
    now() { return this.ms; },
    advance(ms) { this.ms += Math.max(0, ms); },
  };
}

function makeScheduler(db, worker, options = {}) {
  const { clock, resourcePolicy, resourceProfile, ...rest } = options;
  return new DurablePromptScheduler({
    db,
    worker,
    concurrency: 4,
    perProjectConcurrency: 2,
    pollMs: 5,
    leaseMs: 3_600_000,
    heartbeatMs: 500,
    monitorMs: 25,
    now: clock ? () => clock.ms : () => Date.now(),
    ...(resourcePolicy ? { resourcePolicy } : {}),
    ...(resourceProfile ? { resourceProfile } : {}),
    ...rest,
  });
}

async function finish(scheduler, worker, db) {
  await scheduler.stop({ timeoutMs: 4000 });
  try { db.close(); } catch { /* already closed */ }
}

async function drain(scheduler, worker) {
  const start = Date.now();
  while (Date.now() - start < 4000) {
    worker.resolveAll();
    if (scheduler.active.size === 0) {
      const c = scheduler.db.prepare("SELECT COUNT(*) c FROM prompt_runs WHERE status IN ('queued','running')").get().c;
      if (Number(c) === 0) return;
    }
    await tick(5);
  }
  throw new Error('drain timeout');
}

function capChanges(db) {
  return db.prepare("SELECT payload_json FROM audit_events WHERE action = 'scheduler.resource_cap_changed' ORDER BY rowid").all()
    .map((row) => JSON.parse(row.payload_json));
}

// ---------------------------------------------------------------------------

test('no resourceProfile keeps configured concurrency unchanged; disabled option is ignored', async () => {
  const { db } = makeDb();
  queueRuns(db, 4);
  const worker = controlledWorker();
  const scheduler = makeScheduler(db, worker.worker);
  scheduler.start();
  await until(() => worker.started.length === 4, 4000, 'four configured claims');
  let status = scheduler.resourceStatus();
  assert.equal(status.resourceProfile.enabled, false);
  assert.equal(status.effectiveConcurrency, 4);
  assert.equal(status.throttled, false);
  assert.equal(status.degraded, false);
  await finish(scheduler, worker, db);

  const second = makeDb();
  queueRuns(second.db, 4, 'q');
  const worker2 = controlledWorker();
  const scheduler2 = makeScheduler(second.db, worker2.worker, {
    resourceProfile: { enabled: false, profile: 'battery_saver', snapshot: healthySnapshot() },
  });
  scheduler2.start();
  await until(() => worker2.started.length === 4, 4000, 'disabled profile leaves four claims');
  assert.equal(scheduler2.resourceStatus().resourceProfile.enabled, false);
  assert.equal(scheduler2.resourceStatus().effectiveConcurrency, 4);
  await finish(scheduler2, worker2, second.db);
});

test('profile caps actually reduce concurrent claims for normal, battery, thermal, memory and compilation snapshots', async () => {
  const scenarios = [
    { name: 'normal balanced', profile: 'balanced', snapshot: healthySnapshot(), expect: 2, effective: 'balanced' },
    { name: 'performance AC', profile: 'performance', snapshot: healthySnapshot(), expect: 4, effective: 'performance' },
    { name: 'battery saver preset', profile: 'battery_saver', snapshot: healthySnapshot(), expect: 1, effective: 'battery_saver' },
    { name: 'performance on battery 35%', profile: 'performance', snapshot: healthySnapshot({ power: { onAc: false }, battery: { present: true, percent: 35, charging: false } }), expect: 2, effective: 'performance' },
    { name: 'performance low battery auto Battery Saver', profile: 'performance', snapshot: healthySnapshot({ power: { onAc: false }, battery: { present: true, percent: 15, charging: false } }), expect: 1, effective: 'battery_saver', autoDowngraded: true },
    { name: 'performance thermal serious', profile: 'performance', snapshot: healthySnapshot({ thermal: 'serious' }), expect: 1, effective: 'performance' },
    { name: 'performance thermal fair halves', profile: 'performance', snapshot: healthySnapshot({ thermal: 'fair' }), expect: 2, effective: 'performance' },
    { name: 'performance memory critical', profile: 'performance', snapshot: healthySnapshot({ memory: { pressure: 'critical' } }), expect: 1, effective: 'performance' },
    { name: 'performance memory warning halves', profile: 'performance', snapshot: healthySnapshot({ memory: { pressure: 'warning' } }), expect: 2, effective: 'performance' },
    { name: 'performance compilation active', profile: 'performance', snapshot: healthySnapshot({ compilation: { active: true, queued: 0, owner: 'shall' } }), expect: 1, effective: 'performance' },
    { name: 'performance compilation queued', profile: 'performance', snapshot: healthySnapshot({ compilation: { active: false, queued: 2, owner: 'other' } }), expect: 1, effective: 'performance' },
  ];

  for (const scenario of scenarios) {
    const { db } = makeDb();
    queueRuns(db, 6);
    const worker = controlledWorker();
    const scheduler = makeScheduler(db, worker.worker, {
      resourceProfile: { enabled: true, profile: scenario.profile, snapshot: scenario.snapshot },
    });
    scheduler.start();
    await until(() => worker.started.length >= scenario.expect, 4000, `${scenario.name}: expected claims`);
    await tick(60);
    assert.equal(worker.started.length, scenario.expect, `${scenario.name}: concurrent claims`);
    assert.equal(scheduler.active.size, scenario.expect, `${scenario.name}: active`);
    const status = scheduler.resourceStatus();
    assert.equal(status.effectiveConcurrency, scenario.expect, `${scenario.name}: effective concurrency`);
    assert.equal(status.resourceProfile.effectiveProfile, scenario.effective, `${scenario.name}: effective profile`);
    assert.equal(status.resourceProfile.limits.maxConcurrency, scenario.expect, `${scenario.name}: report maxConcurrency`);
    if (scenario.autoDowngraded) assert.equal(status.resourceProfile.autoDowngraded, true);
    assert.equal(worker.aborted.length, 0, `${scenario.name}: no active work aborted`);
    await finish(scheduler, worker, db);
  }
});

test('a tighter profile cpuShare reduces concurrency below the profile maxConcurrency, and relaxing it restores claims', async () => {
  const { db } = makeDb();
  queueRuns(db, 6);
  const worker = controlledWorker();
  const policy = { maxConcurrency: 4, cpuShare: 0.25, indexing: 'normal', maxLoadedModels: 2, modelIdleMs: 600000 };
  const scheduler = makeScheduler(db, worker.worker, {
    resourceProfile: {
      enabled: true,
      profile: 'custom',
      customPolicy: policy,
      snapshot: healthySnapshot(), // 8 CPUs x 0.25 - 0.25 load => floor(1.75) = 1
    },
  });
  scheduler.start();
  await until(() => worker.started.length === 1, 4000, 'cpu-share reduced claim');
  await tick(60);
  assert.equal(worker.started.length, 1);
  let status = scheduler.resourceStatus();
  assert.equal(status.resourceProfile.limits.maxConcurrency, 4);
  assert.equal(status.resourceProfile.limits.cpuShare, 0.25);
  assert.equal(status.resourceProfile.profileCap, 4);
  assert.equal(status.resourceProfile.cpuShareCap, 1);
  assert.equal(status.effectiveConcurrency, 1);

  // Re-install with a wider share but the same max: CPU headroom now permits 4.
  scheduler.setResourceProfile({
    enabled: true,
    profile: 'custom',
    customPolicy: { ...policy, cpuShare: 0.75 },
    snapshot: healthySnapshot(),
  });
  await until(() => worker.started.length === 4, 4000, 'wider cpuShare restores claims');
  status = scheduler.resourceStatus();
  assert.equal(status.resourceProfile.profileCap, 4);
  assert.equal(status.resourceProfile.cpuShareCap, 5);
  assert.equal(status.effectiveConcurrency, 4);
  await finish(scheduler, worker, db);
});

test('resourceProfile is an additional ceiling on top of the existing resourcePolicy recommendation (never raises it)', async () => {
  // Case 1: existing policy says 4, profile says 2 -> 2.
  const first = makeDb();
  queueRuns(first.db, 5);
  const worker1 = controlledWorker();
  const scheduler1 = makeScheduler(first.db, worker1.worker, {
    resourcePolicy: { enabled: true, profile: 'performance', sampler: () => healthyResources(), sampleIntervalMs: 1000 },
    resourceProfile: { enabled: true, profile: 'balanced', snapshot: healthySnapshot() },
  });
  scheduler1.start();
  await until(() => worker1.started.length === 2, 4000, 'profile tighter than recommendation');
  await tick(60);
  assert.equal(worker1.started.length, 2);
  let status = scheduler1.resourceStatus();
  assert.equal(status.recommendedConcurrency, 4, 'existing recommendation untouched');
  assert.equal(status.profile, 'performance', 'existing policy profile field untouched');
  assert.equal(status.effectiveConcurrency, 2);
  assert.equal(status.resourceProfile.effectiveProfile, 'balanced');
  await finish(scheduler1, worker1, first.db);

  // Case 2: existing policy says 1, profile says 4 -> 1 (scheduler recommendation stays the tighter cap).
  const second = makeDb();
  queueRuns(second.db, 5);
  const worker2 = controlledWorker();
  const scheduler2 = makeScheduler(second.db, worker2.worker, {
    resourcePolicy: { enabled: true, profile: 'quiet', sampler: () => healthyResources(), sampleIntervalMs: 1000 },
    resourceProfile: { enabled: true, profile: 'performance', snapshot: healthySnapshot() },
  });
  scheduler2.start();
  await until(() => worker2.started.length === 1, 4000, 'recommendation tighter than profile');
  await tick(60);
  assert.equal(worker2.started.length, 1);
  status = scheduler2.resourceStatus();
  assert.equal(status.recommendedConcurrency, 1);
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.resourceProfile.limits.maxConcurrency, 4);
  await finish(scheduler2, worker2, second.db);
});

test('tighten is immediate without aborting active work; relaxation needs the fake-clock cooldown and sustain window', async () => {
  const { db } = makeDb();
  queueRuns(db, 8);
  const clock = makeClock();
  const facts = { thermal: 'nominal' };
  const worker = controlledWorker();
  const scheduler = makeScheduler(db, worker.worker, {
    clock,
    resourcePolicy: {
      enabled: true,
      profile: 'performance',
      clock: () => clock.ms,
      sampler: () => healthyResources(),
      sampleIntervalMs: 1000,
    },
    resourceProfile: {
      enabled: true,
      profile: 'performance',
      snapshot: () => healthySnapshot({ thermal: facts.thermal }),
    },
  });
  scheduler.start();
  await until(() => worker.started.length === 4, 4000, 'initial four claims');
  assert.equal(scheduler.resourceStatus().effectiveConcurrency, 4);

  // Thermal pressure arrives. Resolve one worker so the scheduler tick can run.
  facts.thermal = 'serious';
  assert.equal(worker.resolve(worker.started[0]), true);
  await until(() => scheduler.resourceStatus().effectiveConcurrency === 1, 4000, 'immediate tighten');
  await tick(40);
  assert.equal(scheduler.resourceStatus().resourceProfile.effectiveProfile, 'performance');
  assert.ok(capChanges(db).some((change) => change.from === 4 && change.to === 1), 'cap change audit proves the tighten');
  assert.equal(worker.aborted.length, 0, 'tightening never aborts running work');
  assert.equal(scheduler.active.size, 3, 'the other three claims keep running');

  // Drain the remaining three; no new claim may start while above the new cap.
  for (const id of [...worker.entries.keys()]) worker.resolve(id);
  await until(() => worker.started.length === 5, 4000, 'exactly one new claim under the tightened cap');
  await tick(60);
  assert.equal(worker.started.length, 5, 'only one new claim while cap is one');
  assert.equal(scheduler.active.size, 1);
  assert.equal(worker.aborted.length, 0);

  // Thermal recovers to nominal. The target is more permissive, so it is held.
  facts.thermal = 'nominal';
  await until(() => scheduler.resourceStatus().resourceProfile.transition.type === 'hold', 4000, 'relaxation hold');
  let status = scheduler.resourceStatus();
  assert.ok(status.resourceProfile.transition.heldReasons.includes('cooldown'), 'cooldown blocks the first relaxation');
  assert.equal(status.effectiveConcurrency, 1);

  clock.advance(60_000);
  await until(() => scheduler.resourceStatus().resourceProfile.transition.heldReasons.includes('sustain-window'), 4000, 'sustain window blocks');
  assert.equal(scheduler.resourceStatus().effectiveConcurrency, 1, 'still held after the cooldown alone');

  clock.advance(61_000);
  await until(() => scheduler.resourceStatus().effectiveConcurrency === 4, 4000, 'relaxed after cooldown+sustain');
  assert.ok(capChanges(db).some((change) => change.from === 1 && change.to === 4), 'cap change audit proves the relaxation');
  await until(() => worker.started.length === 8, 4000, 'remaining queued work resumes after relaxation');
  assert.equal(worker.aborted.length, 0);
  await finish(scheduler, worker, db);
});

test('hysteresis state survives a scheduler restart through injected state and onState', async () => {
  const { db: firstDb, path } = makeDb();
  queueRuns(firstDb, 4);
  const clock = makeClock(2_000_000_000_000);
  let savedState = null;
  let stateWrites = 0;
  const worker1 = controlledWorker();
  const scheduler1 = makeScheduler(firstDb, worker1.worker, {
    clock,
    resourcePolicy: {
      enabled: true, profile: 'performance', clock: () => clock.ms,
      sampler: () => healthyResources(), sampleIntervalMs: 1000,
    },
    resourceProfile: {
      enabled: true,
      profile: 'performance',
      snapshot: healthySnapshot({ thermal: 'serious' }),
      onState: (state) => { savedState = JSON.parse(JSON.stringify(state)); stateWrites += 1; },
    },
  });
  scheduler1.start();
  await until(() => worker1.started.length === 1, 4000, 'tight cap after start');
  await until(() => savedState !== null, 4000, 'state saved');
  assert.equal(savedState.limits.maxConcurrency, 1);
  assert.equal(stateWrites, 1, 'state only persisted on real state transitions');
  await tick(40);
  assert.equal(stateWrites, 1, 'unchanged state is not re-persisted');
  await finish(scheduler1, worker1, firstDb);

  // Restart on the same SQLite file with the saved state and healthy facts.
  const db2 = reopen(path);
  queueRuns(db2, 4, 'n');
  const worker2 = controlledWorker();
  const scheduler2 = makeScheduler(db2, worker2.worker, {
    clock,
    resourcePolicy: {
      enabled: true, profile: 'performance', clock: () => clock.ms,
      sampler: () => healthyResources(), sampleIntervalMs: 1000,
    },
    resourceProfile: {
      enabled: true,
      profile: 'performance',
      snapshot: healthySnapshot(),
      state: savedState,
      onState: (state) => { savedState = JSON.parse(JSON.stringify(state)); },
    },
  });
  scheduler2.start();
  await until(() => worker2.started.length === 1, 4000, 'restored state holds the cap at one');
  await tick(50);
  assert.equal(worker2.started.length, 1, 'restored hysteresis prevents immediate step-up');
  let status = scheduler2.resourceStatus();
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.resourceProfile.transition.type, 'hold');

  clock.advance(60_000);
  await tick(50);
  assert.equal(scheduler2.resourceStatus().effectiveConcurrency, 1);
  clock.advance(61_000);
  await until(() => scheduler2.resourceStatus().effectiveConcurrency === 4, 4000, 'restored state relaxes after cooldown+sustain');
  await until(() => worker2.started.length === 4, 4000, 'restored scheduler resumes claims');
  await finish(scheduler2, worker2, db2);
});

test('missing facts and evaluation failures fail safe at one slot, surface risks, and recover when fixed', async () => {
  const { db } = makeDb();
  queueRuns(db, 5);
  const worker = controlledWorker();
  const scheduler = makeScheduler(db, worker.worker, {
    resourceProfile: { enabled: true, profile: 'performance' }, // no snapshot -> evaluator sees {}
  });
  scheduler.start();
  await until(() => worker.started.length === 1, 4000, 'missing facts claim');
  await tick(60);
  assert.equal(worker.started.length, 1);
  let status = scheduler.resourceStatus();
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.resourceProfile.pressure.level, 'constrained');
  for (const fact of ['power', 'battery', 'thermal', 'cpu', 'memory', 'swap', 'disk']) {
    assert.ok(status.resourceProfile.missingFacts.includes(fact), `missing fact ${fact}`);
  }
  assert.equal(status.resourceProfile.indexingPostpone, true);
  assert.equal(scheduler.indexingPostponed(), true);

  // Snapshot provider that throws -> fail safe + visible error, no crash.
  scheduler.setResourceProfile({
    enabled: true,
    profile: 'performance',
    snapshot: () => { throw new Error('pmset probe unavailable'); },
  });
  await until(() => scheduler.resourceStatus().resourceProfile.lastError !== null, 4000, 'snapshot failure recorded');
  status = scheduler.resourceStatus();
  assert.match(status.resourceProfile.lastError, /snapshot failed/);
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.degraded, true);

  // Evaluator that returns an invalid report -> fail safe.
  scheduler.setResourceProfile({
    enabled: true,
    evaluate: () => ({ limits: { maxConcurrency: 'many' } }),
    snapshot: healthySnapshot(),
  });
  await until(() => /invalid report/.test(scheduler.resourceStatus().resourceProfile.lastError ?? ''), 4000, 'invalid report recorded');
  assert.equal(scheduler.resourceStatus().effectiveConcurrency, 1);

  // Fixed healthy snapshot + profile -> recovers and remaining claims flow.
  scheduler.setResourceProfile({
    enabled: true,
    profile: 'performance',
    snapshot: healthySnapshot(),
  });
  await until(() => scheduler.resourceStatus().effectiveConcurrency === 4, 4000, 'recovered after fix');
  await until(() => worker.started.length === 4, 4000, 'queued claims resume after recovery');
  await tick(40);
  assert.equal(worker.started.length, 4);
  assert.equal(scheduler.resourceStatus().resourceProfile.lastError, null);
  assert.equal(scheduler.indexingPostponed(), false);

  // Disabling the profile restores the configured concurrency for later claims.
  await drain(scheduler, worker);
  assert.equal(worker.started.length, 5, 'all five initial runs drained');
  await tick(30);
  queueRuns(db, 2, 'z');
  scheduler.setResourceProfile({ enabled: false });
  await until(() => worker.started.length === 7, 4000, 'disabled profile restores configured claims');
  assert.equal(scheduler.resourceStatus().resourceProfile.enabled, false);
  assert.equal(scheduler.resourceStatus().effectiveConcurrency, 4);
  await finish(scheduler, worker, db);
});

test('model-runtime contract is surfaced, never releases unowned/busy models, and no process is killed', async () => {
  const { db } = makeDb();
  queueRuns(db, 3);
  const worker = controlledWorker();
  const nowIso = '2025-01-01T00:00:00.000Z';
  const snapshot = healthySnapshot({
    loadedModels: [
      { id: 'owned-idle-old', owner: 'shall', idle: true, lastUsedAt: nowIso, bytes: 1 },
      { id: 'owned-busy', owner: 'shall', busy: true, idle: true, lastUsedAt: nowIso },
      { id: 'owned-pinned', owner: 'shall', pinned: true, idle: true, lastUsedAt: nowIso },
      { id: 'other-idle', owner: 'other', idle: true, lastUsedAt: nowIso },
      { id: 'unknown-idle', idle: true, lastUsedAt: nowIso },
    ],
  });

  const originalKill = process.kill;
  let killCalls = 0;
  process.kill = (...args) => { killCalls += 1; return originalKill.apply(process, args); };
  try {
    const scheduler = makeScheduler(db, worker.worker, {
      resourceProfile: { enabled: true, profile: 'battery_saver', snapshot },
    });
    scheduler.start();
    await until(() => worker.started.length === 1, 4000, 'battery saver single claim');
    await tick(50);
    assert.equal(worker.started.length, 1);
    const status = scheduler.resourceStatus();
    assert.equal(status.effectiveConcurrency, 1);
    assert.equal(status.resourceProfile.maxLoadedModels, 0);
    assert.equal(status.resourceProfile.modelRuntime.maxLoadedModels, 0);
    assert.deepEqual(status.resourceProfile.releaseIdleModelIds, ['owned-idle-old']);
    assert.equal(status.resourceProfile.limits.postponeIndexing, true);
    assert.equal(killCalls, 0, 'scheduler never calls process.kill');
    await finish(scheduler, worker, db);
  } finally {
    process.kill = originalKill;
  }
  const source = readFileSync(new URL('../src/scheduler.js', import.meta.url), 'utf8');
  assert.equal(/process\.kill|child_process|execFile|spawnSync/.test(source), false, 'scheduler source never kills/spawns');
});

test('a failing onState persistence callback is recorded as a risk and does not stop scheduling', async () => {
  const { db } = makeDb();
  queueRuns(db, 4);
  const worker = controlledWorker();
  const scheduler = makeScheduler(db, worker.worker, {
    resourceProfile: {
      enabled: true,
      profile: 'balanced',
      snapshot: healthySnapshot(),
      onState: () => { throw new Error('disk full'); },
    },
  });
  scheduler.start();
  await until(() => worker.started.length === 2, 4000, 'balanced claims despite onState failure');
  await tick(50);
  assert.equal(worker.started.length, 2);
  const status = scheduler.resourceStatus();
  assert.equal(status.effectiveConcurrency, 2);
  assert.ok(status.resourceProfile.risks.some((risk) => /onState failed/.test(risk)));
  assert.ok(status.resourceProfile.risks.some((risk) => /disk full/.test(risk)));
  await finish(scheduler, worker, db);
});

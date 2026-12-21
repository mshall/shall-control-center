import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { DurablePromptScheduler } from '../src/index.js';

const GIB = 1024 ** 3;
const tick = (ms = 15) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(fn, timeoutMs = 4000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await tick(10);
  }
  throw new Error('condition not reached');
}

function baseDb() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner')").run();
  db.prepare("INSERT INTO org_members (org_id, user_id, org_role) VALUES ('o1','u1','owner')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj A','greenfield')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p2','w1','Proj B','greenfield')").run();
  return db;
}

let createdAtCounter = 0;
function insertQueued(db, id, projectId, { priority = 'medium', position = 1, createdAt } = {}) {
  createdAtCounter += 1;
  const stamp = createdAt ?? `2026-01-01T00:00:${String(createdAtCounter).padStart(2, '0')}.000Z`;
  db.prepare('INSERT INTO prompt_runs (id, project_id, prompt_text, priority, status, created_at, position) VALUES (?,?,?,?,?,?,?)')
    .run(id, projectId, `task ${id}`, priority, 'queued', stamp, position);
}

/** Healthy machine: 8 CPUs x 50% share - 0.25 load => CPU cap 3; memory
 *  (40-16)/4 = 6; balanced profile cap 2; performance cap 4; quiet cap 1. */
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

/** Worker whose runs stay active until the test resolves them. */
function controlledWorker() {
  const started = [];
  const entries = [];
  const aborted = [];
  const worker = (run, { signal }) => new Promise((resolve) => {
    started.push(run.id);
    signal.addEventListener('abort', () => { aborted.push(run.id); }, { once: true });
    entries.push({ id: run.id, run, signal, resolve });
  });
  return {
    worker,
    started,
    entries,
    aborted,
    entryFor: (id) => entries.find((entry) => entry.id === id),
    resolveAll: (outcome = { status: 'completed' }) => {
      for (const entry of entries) entry.resolve(outcome);
    },
  };
}

/** Fake clock/sampler harness shared by the resource-aware tests. */
function resourceHarness(initialHealth, { startAt = 1_000_000 } = {}) {
  const harness = {
    health: initialHealth,
    clockMs: startAt,
    samplerCalls: 0,
    throws: null,
    now: () => harness.clockMs,
    advance: (ms) => { harness.clockMs += ms; },
    sampler: () => {
      harness.samplerCalls += 1;
      if (harness.throws) throw new Error(harness.throws);
      return harness.health;
    },
  };
  return harness;
}

function schedulerWith(db, worker, resourcePolicy, overrides = {}) {
  return new DurablePromptScheduler({
    db,
    worker,
    concurrency: 2,
    perProjectConcurrency: 2,
    pollMs: 5,
    leaseMs: 3000,
    heartbeatMs: 100,
    monitorMs: 10,
    ...(resourcePolicy === undefined ? {} : { resourcePolicy }),
    ...overrides,
  });
}

function enabledPolicy(harness, extra = {}) {
  return {
    enabled: true,
    profile: 'balanced',
    sampleIntervalMs: 1000,
    clock: harness.now,
    // Dynamic indirection so a test can swap harness.sampler between phases.
    sampler: (context) => harness.sampler(context),
    ...extra,
  };
}

function queuedRow(db, id) {
  return db.prepare('SELECT id, status, position, lease_owner FROM prompt_runs WHERE id = ?').get(id);
}

test('resource policy: absent or disabled policy keeps configured behavior and never samples', async () => {
  // Absent: no option at all behaves exactly like the pre-existing scheduler.
  {
    const db = baseDb();
    insertQueued(db, 'a1', 'p1');
    insertQueued(db, 'a2', 'p2');
    const control = controlledWorker();
    const s = schedulerWith(db, control.worker, undefined, { concurrency: 2, perProjectConcurrency: 1 });
    s.start();
    await until(() => control.started.length === 2);
    assert.equal(s.active.size, 2);
    const status = s.resourceStatus();
    assert.equal(status.enabled, false);
    assert.equal(status.effectiveConcurrency, 2);
    assert.equal(status.configuredConcurrency, 2);
    assert.equal(status.recommendedConcurrency, null);
    assert.equal(status.sampleCount, 0);
    assert.deepEqual(status.reasons, []);
    assert.deepEqual(status.risks, []);
    assert.equal(status.resources, null);
    assert.equal(s.snapshot().resource.enabled, false);
    control.resolveAll();
    assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
    await s.stop();
  }

  // Disabled: a full config object without enabled:true is inert.
  {
    const db = baseDb();
    insertQueued(db, 'b1', 'p1');
    insertQueued(db, 'b2', 'p2');
    const control = controlledWorker();
    let samplerCalls = 0;
    const s = schedulerWith(db, control.worker, {
      enabled: false,
      profile: 'quiet',
      limits: { max: 0 },
      sampler: () => { samplerCalls += 1; return healthyResources(); },
    }, { concurrency: 2, perProjectConcurrency: 1 });
    s.start();
    await until(() => control.started.length === 2);
    await tick(30);
    assert.equal(samplerCalls, 0, 'disabled policy must not sample');
    assert.equal(control.started.length, 2, 'disabled policy must not cap concurrency');
    assert.equal(s.resourceStatus().enabled, false);
    control.resolveAll();
    assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
    await s.stop();
  }
});

test('resource policy: memory/disk/swap pressure holds concurrency at one, preserves queued positions, then resumes when healthy', async () => {
  const db = baseDb();
  insertQueued(db, 'r1', 'p1', { position: 1, createdAt: '2026-01-01T00:00:01.000Z' });
  insertQueued(db, 'r2', 'p1', { position: 2, createdAt: '2026-01-01T00:00:02.000Z' });
  insertQueued(db, 'r3', 'p1', { position: 3, createdAt: '2026-01-01T00:00:03.000Z' });
  const harness = resourceHarness(healthyResources({
    memoryPressure: { level: 'critical', freePercent: 5, source: 'fixture' },
  }));
  const control = controlledWorker();
  const s = schedulerWith(db, control.worker, enabledPolicy(harness, { profile: 'performance' }), {
    concurrency: 3, perProjectConcurrency: 3,
  });
  s.start();
  await until(() => control.started.length === 1);
  await tick(60);

  assert.equal(control.started.length, 1, 'critical memory pressure caps at one active claim');
  let status = s.resourceStatus();
  assert.equal(status.enabled, true);
  assert.equal(status.profile, 'performance');
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.recommendedConcurrency, 1);
  assert.equal(status.active, 1);
  assert.equal(status.queued, 2);
  assert.equal(status.paused, false);
  assert.equal(status.throttled, true);
  assert.equal(status.degraded, false);
  assert.ok(status.risks.some((risk) => /Memory pressure is critical/i.test(risk)));
  assert.equal(status.resources, harness.health);
  assert.ok(status.reasons.length > 0);
  assert.ok(harness.samplerCalls >= 1);

  // Durable queue: rows stay queued with their positions untouched.
  let queuedRows = db.prepare("SELECT id, status, position FROM prompt_runs WHERE status='queued' ORDER BY position").all();
  assert.deepEqual(queuedRows.map((row) => [row.id, row.position]), [['r2', 2], ['r3', 3]]);

  // Low disk.
  const beforeDisk = harness.samplerCalls;
  harness.health = healthyResources({ diskFreeBytes: 1 * GIB, diskTotalBytes: 1000 * GIB });
  harness.advance(1000);
  await until(() => harness.samplerCalls > beforeDisk);
  await tick(40);
  assert.equal(control.started.length, 1, 'low disk must not dispatch a second task');
  status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.sampledAt, '2026-01-01T00:00:00.000Z');
  assert.ok(status.risks.some((risk) => /Disk free/i.test(risk)));
  queuedRows = db.prepare("SELECT id, status, position FROM prompt_runs WHERE status='queued' ORDER BY position").all();
  assert.deepEqual(queuedRows.map((row) => [row.id, row.position]), [['r2', 2], ['r3', 3]]);

  // High swap use.
  const beforeSwap = harness.samplerCalls;
  harness.health = healthyResources({ swapUsedBytes: 7.5 * GIB, swapTotalBytes: 8 * GIB });
  harness.advance(1000);
  await until(() => harness.samplerCalls > beforeSwap);
  await tick(40);
  assert.equal(control.started.length, 1, 'high swap must not dispatch a second task');
  status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 1);
  assert.ok(status.risks.some((risk) => /Swap usage/i.test(risk)));

  // Healthy again: the next sample raises the cap to the profile/ceiling (3).
  const beforeHealthy = harness.samplerCalls;
  harness.health = healthyResources();
  harness.advance(1000);
  await until(() => control.started.length === 3);
  status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 3);
  assert.equal(status.recommendedConcurrency, 4, 'performance profile on the healthy fixture recommends 4');
  assert.equal(status.active, 3);
  assert.equal(status.queued, 0);
  assert.equal(status.degraded, false);
  assert.equal(status.paused, false);
  assert.ok(harness.samplerCalls > beforeHealthy);

  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();

  // stop clears scheduling and sampling: no sampler call happens afterwards.
  const afterStop = harness.samplerCalls;
  harness.advance(10_000);
  await tick(40);
  s.tick();
  assert.equal(harness.samplerCalls, afterStop, 'no sampling after stop, even on manual tick');
  assert.equal(s.timer, null);
});

test('resource policy: limit aliases and configuration normalization are applied and risks are surfaced', async () => {
  const db = baseDb();
  insertQueued(db, 'n1', 'p1');
  insertQueued(db, 'n2', 'p1');
  const harness = resourceHarness(healthyResources());
  const control = controlledWorker();
  const s = schedulerWith(db, control.worker, {
    ...enabledPolicy(harness),
    // Aliases map to memoryReserveBytes / memoryPerRunBytes / memoryPerActiveModelBytes:
    // 40 GiB available - 38 GiB reserve = 2 GiB < 4 GiB per run => cap 1.
    // Aliases are accepted both at the top level and inside limits.
    reserveBytes: 38 * GIB,
    limits: { perRunBytes: 4 * GIB, perModelBytes: 8 * GIB },
    sampleIntervalMs: 10,
  }, { concurrency: 2, perProjectConcurrency: 2 });
  s.start();
  await until(() => control.started.length === 1 && harness.samplerCalls === 1);
  await tick(50);
  assert.equal(control.started.length, 1);
  let status = s.resourceStatus();
  assert.equal(status.sampleIntervalMs, 1000, 'below-minimum sample intervals are clamped');
  assert.equal(status.recommendedConcurrency, 1);
  assert.equal(status.effectiveConcurrency, 1);
  assert.ok(status.reasons.some((line) => /Memory reserve cap: 1/.test(line)));
  assert.ok(status.risks.some((risk) => /sampleIntervalMs 10ms is below/.test(risk)));
  assert.ok(!status.risks.some((risk) => /limits\.(reserveBytes|perRunBytes|perModelBytes)/.test(risk)));

  // Bad config (non-object) disables the policy and surfaces the configuration risk.
  const disabled = s.setResourcePolicy('aggressive');
  assert.equal(disabled.enabled, false);
  assert.ok(disabled.risks.some((risk) => /resourcePolicy must be an object/.test(risk)));
  assert.equal(disabled.effectiveConcurrency, 2);
  await until(() => control.started.length === 2);
  assert.equal(control.started.length, 2);
  assert.equal(harness.samplerCalls, 1, 'a disabled policy does not sample');
  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: unknown thermal is conservative; a sampler-supplied verified thermal state releases the cap', async () => {
  const db = baseDb();
  insertQueued(db, 't1', 'p1');
  insertQueued(db, 't2', 'p1');
  const harness = resourceHarness(healthyResources({ thermal: null, thermalReason: 'fixture has no thermal probe' }));
  const control = controlledWorker();
  const s = schedulerWith(db, control.worker, enabledPolicy(harness), { concurrency: 2, perProjectConcurrency: 2 });
  s.start();
  await until(() => control.started.length === 1);
  await tick(50);

  assert.equal(control.started.length, 1, 'thermal unknown holds concurrency at one');
  let status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.recommendedConcurrency, 1);
  assert.ok(status.risks.some((risk) => /Thermal state is unavailable or unknown/i.test(risk)));
  assert.equal(queuedRow(db, 't2').status, 'queued');

  // The caller supplies a verified thermal verdict via the sampler.
  harness.health = healthyResources({ thermal: { state: 'nominal', source: 'verified-test-probe' } });
  harness.advance(1000);
  await until(() => control.started.length === 2);
  assert.equal(s.active.size, 2);
  status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 2);
  assert.equal(status.recommendedConcurrency, 2);
  assert.ok(!status.risks.some((risk) => /Thermal state is unavailable or unknown/i.test(risk)));

  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: configured concurrency stays a hard ceiling even when resources and a custom policy allow more', async () => {
  const db = baseDb();
  insertQueued(db, 'c1', 'p1');
  insertQueued(db, 'c2', 'p1');
  insertQueued(db, 'c3', 'p1');
  insertQueued(db, 'c4', 'p1');
  const harness = resourceHarness(healthyResources());
  const control = controlledWorker();
  const s = schedulerWith(db, control.worker, enabledPolicy(harness, { profile: 'maximum_throughput' }), {
    concurrency: 2, perProjectConcurrency: 4,
  });
  s.start();
  await until(() => control.started.length === 2);
  await tick(50);
  assert.equal(control.started.length, 2);
  assert.equal(s.active.size, 2);
  let status = s.resourceStatus();
  assert.equal(status.configuredConcurrency, 2);
  assert.equal(status.ceiling, 2);
  assert.equal(status.effectiveConcurrency, 2);
  assert.equal(status.recommendedConcurrency, 6, 'resources alone would allow six runs');
  assert.equal(status.active, 2);

  // Even an operator policy that asks for 99 is clamped to the hard ceiling.
  s.setResourcePolicy(enabledPolicy(harness, { profile: 'maximum_throughput', policy: () => 99 }));
  await until(() => s.resourceStatus().risks.some((risk) => /hard ceiling 2/.test(risk)));
  await tick(50);
  status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 2);
  assert.equal(status.ceiling, 2);
  assert.equal(control.started.length, 2, 'a policy cannot exceed the configured concurrency');
  assert.equal(queuedRow(db, 'c3').status, 'queued');
  assert.equal(queuedRow(db, 'c4').status, 'queued');

  // Releasing one slot starts exactly one more run, never four.
  control.entryFor('c1').resolve({ status: 'completed' });
  await until(() => control.started.length === 3);
  await tick(40);
  assert.equal(s.active.size, 2);
  assert.equal(control.started.length, 3);

  control.resolveAll();
  await until(() => control.started.length === 4);
  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: recommendation of zero pauses dispatch with durable queued rows and no cancellation', async () => {
  const db = baseDb();
  insertQueued(db, 'z1', 'p1', { position: 1 });
  insertQueued(db, 'z2', 'p1', { position: 2 });
  const harness = resourceHarness(healthyResources());
  const control = controlledWorker();
  const s = schedulerWith(db, control.worker, enabledPolicy(harness, { limits: { max: 0 } }), {
    concurrency: 2, perProjectConcurrency: 2,
  });
  s.start();
  await tick(80);
  assert.equal(control.started.length, 0, 'recommendation 0 must not start any claim');
  assert.equal(s.active.size, 0);
  let status = s.resourceStatus();
  assert.equal(status.recommendedConcurrency, 0);
  assert.equal(status.effectiveConcurrency, 0);
  assert.equal(status.paused, true);
  assert.equal(status.queued, 2);
  assert.ok(status.reasons.some((line) => /Hard limit: 0|Hard maximum caps the recommendation at 0/.test(line)));
  assert.ok(status.risks.length >= 0);
  assert.ok(harness.samplerCalls >= 1, 'a paused queue still samples at the bounded cadence');
  const rows = db.prepare("SELECT id, status, position, cancel_requested FROM prompt_runs ORDER BY position").all();
  assert.deepEqual(rows.map((row) => [row.id, row.status, row.position, row.cancel_requested]), [
    ['z1', 'queued', 1, 0],
    ['z2', 'queued', 2, 0],
  ]);

  // Lift the hard limit through setResourcePolicy; the durable queue drains.
  s.setResourcePolicy(enabledPolicy(harness, { limits: { max: 2 } }));
  await until(() => control.started.length === 2);
  assert.equal(s.active.size, 2);
  status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 2);
  assert.equal(status.paused, false);
  assert.equal(status.recommendedConcurrency, 2);

  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: setResourcePolicy raises and lowers the cap from profiles without aborting active work', async () => {
  const db = baseDb();
  for (const id of ['d1', 'd2', 'd3', 'd4', 'd5', 'd6']) insertQueued(db, id, 'p1');
  const harness = resourceHarness(healthyResources());
  const control = controlledWorker();
  const base = enabledPolicy(harness, { profile: 'quiet' });
  const s = schedulerWith(db, control.worker, base, { concurrency: 5, perProjectConcurrency: 6 });
  s.start();
  await until(() => control.started.length === 1);
  await tick(50);
  assert.equal(control.started.length, 1, 'quiet profile caps at one on a healthy machine');
  assert.equal(s.resourceStatus().effectiveConcurrency, 1);

  // Raise to performance: next tick re-samples and claims up to 4.
  s.setResourcePolicy({ ...base, profile: 'performance' });
  await until(() => control.started.length === 4);
  await tick(50);
  let status = s.resourceStatus();
  assert.equal(status.profile, 'performance');
  assert.equal(status.recommendedConcurrency, 4);
  assert.equal(status.effectiveConcurrency, 4);
  assert.equal(s.active.size, 4);
  assert.equal(harness.samplerCalls >= 2, true, 'setResourcePolicy resets the cached sample');
  assert.deepEqual(control.aborted, [], 'raising the cap never aborts');

  // Lower to quiet while four tasks are running.
  s.setResourcePolicy({ ...base, profile: 'quiet' });
  await tick(60);
  status = s.resourceStatus();
  assert.equal(status.profile, 'quiet');
  assert.equal(status.recommendedConcurrency, 1);
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(s.active.size, 4, 'lowering the cap does not abort in-flight runs');
  assert.deepEqual(control.aborted, []);

  // Finishing one of four does not start a fifth run while active >= 1.
  control.entryFor('d1').resolve({ status: 'completed' });
  await until(() => s.active.size === 3);
  await tick(60);
  assert.equal(control.started.length, 4, 'no new claim while active runs exceed the lowered cap');
  assert.equal(queuedRow(db, 'd5').status, 'queued');
  assert.equal(queuedRow(db, 'd6').status, 'queued');

  // Drain the remaining three; only when active drops below 1 does one start.
  for (const id of ['d2', 'd3', 'd4']) control.entryFor(id).resolve({ status: 'completed' });
  await until(() => control.started.length === 5);
  await tick(40);
  assert.equal(s.active.size, 1);
  assert.equal(queuedRow(db, 'd6').status, 'queued', 'quiet cap keeps the sixth task waiting');

  control.resolveAll();
  await until(() => control.started.length === 6);
  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: sampler is called at the bounded interval, not on every tick or status read', async () => {
  const db = baseDb();
  insertQueued(db, 's1', 'p1');
  insertQueued(db, 's2', 'p1');
  const harness = resourceHarness(healthyResources({ thermal: null }));
  const control = controlledWorker();
  const s = schedulerWith(db, control.worker, enabledPolicy(harness), { concurrency: 2, perProjectConcurrency: 2 });
  s.start();
  await until(() => harness.samplerCalls === 1 && control.started.length === 1);

  await tick(100); // many poll ticks (pollMs=5) inside one sample interval
  assert.equal(harness.samplerCalls, 1, 'poll ticks inside the interval must not resample');
  s.tick();
  s.tick();
  for (let i = 0; i < 5; i += 1) s.resourceStatus();
  assert.equal(harness.samplerCalls, 1, 'manual ticks and status reads must not resample');

  harness.advance(999);
  await tick(60);
  assert.equal(harness.samplerCalls, 1, '999ms is still inside the 1000ms interval');

  harness.advance(1);
  await until(() => harness.samplerCalls === 2);
  await tick(80);
  assert.equal(harness.samplerCalls, 2, 'exactly one sample for the elapsed interval');
  const status = s.resourceStatus();
  assert.equal(status.sampleCount, 2);
  assert.equal(status.sampleIntervalMs, 1000);
  assert.equal(status.lastSampleClockMs, harness.clockMs);
  assert.equal(status.nextSampleAtMs, harness.clockMs + 1000);
  assert.equal(status.stale, false);

  harness.advance(500);
  assert.equal(s.resourceStatus().stale, false, 'halfway through the interval the sample is still fresh');
  harness.advance(500);
  assert.equal(s.resourceStatus().stale, true, 'at the interval boundary the cached sample is reported stale until the next tick resamples');
  await until(() => harness.samplerCalls === 3);

  control.resolveAll();
  await until(() => control.started.length === 2);
  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: sampler failures degrade to one with visible risks, keep queued work, and recover', async () => {
  const db = baseDb();
  insertQueued(db, 'f1', 'p1', { position: 1 });
  insertQueued(db, 'f2', 'p1', { position: 2 });
  insertQueued(db, 'f3', 'p1', { position: 3 });
  const harness = resourceHarness(healthyResources());
  harness.throws = 'probe exploded';
  const control = controlledWorker();
  const s = schedulerWith(db, control.worker, enabledPolicy(harness, { profile: 'performance' }), {
    concurrency: 3, perProjectConcurrency: 3,
  });
  s.start();
  await until(() => harness.samplerCalls === 1 && control.started.length === 1);
  await tick(60);

  assert.equal(control.started.length, 1, 'a failed sampler holds concurrency at one, it does not stall or crash');
  let status = s.resourceStatus();
  assert.equal(status.degraded, true);
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.recommendedConcurrency, null);
  assert.equal(status.resources, null);
  assert.match(status.lastError, /probe exploded/);
  assert.ok(status.risks.some((risk) => /Resource sampler failed/.test(risk) && /probe exploded/.test(risk)));
  let queuedRows = db.prepare("SELECT id, status, position FROM prompt_runs WHERE status='queued' ORDER BY position").all();
  assert.deepEqual(queuedRows.map((row) => [row.id, row.position]), [['f2', 2], ['f3', 3]]);
  const failedAudit = db.prepare("SELECT payload_json FROM audit_events WHERE action = 'scheduler.resource_sample_failed' ORDER BY rowid DESC LIMIT 1").get();
  assert.ok(failedAudit, 'sampler failure is audited');
  assert.match(JSON.parse(failedAudit.payload_json).error, /probe exploded/);

  // An async sampler is unsupported: it must not hang the tick or leak an
  // unhandled rejection; it degrades like any other sampler failure.
  harness.throws = null;
  harness.sampler = () => {
    harness.samplerCalls += 1;
    return Promise.resolve(healthyResources());
  };
  harness.advance(1000);
  await until(() => harness.samplerCalls >= 2);
  await tick(40);
  status = s.resourceStatus();
  assert.equal(status.degraded, true);
  assert.match(status.lastError, /must be synchronous/i);
  assert.equal(control.started.length, 1);

  // A sampler that returns no object is also handled.
  harness.sampler = () => { harness.samplerCalls += 1; return undefined; };
  harness.advance(1000);
  await until(() => harness.samplerCalls >= 3);
  await tick(40);
  status = s.resourceStatus();
  assert.equal(status.degraded, true);
  assert.match(status.lastError, /did not return a resource sample object/i);
  assert.equal(control.started.length, 1);

  // Healthy sampler again: the cap recovers to the profile/ceiling (3).
  harness.sampler = () => { harness.samplerCalls += 1; return healthyResources(); };
  harness.advance(1000);
  await until(() => control.started.length === 3);
  status = s.resourceStatus();
  assert.equal(status.degraded, false);
  assert.equal(status.lastError, null);
  assert.equal(status.effectiveConcurrency, 3);
  assert.equal(status.recommendedConcurrency, 4);
  assert.equal(status.risks.some((risk) => /Resource sampler failed/.test(risk)), false);

  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: a failing clock holds at one without sampling, and recovers when the clock returns', async () => {
  const db = baseDb();
  insertQueued(db, 'k1', 'p1');
  insertQueued(db, 'k2', 'p1');
  const harness = resourceHarness(healthyResources());
  let clockBroken = true;
  const clock = () => {
    if (clockBroken) throw new Error('clock gone');
    return harness.now();
  };
  const control = controlledWorker();
  const s = schedulerWith(db, control.worker, { ...enabledPolicy(harness), clock }, {
    concurrency: 2, perProjectConcurrency: 2,
  });
  s.start();
  await until(() => control.started.length === 1);
  await tick(50);
  assert.equal(control.started.length, 1, 'no clock means no sample and a conservative cap of one');
  assert.equal(harness.samplerCalls, 0, 'sampling must not run without a valid clock');
  let status = s.resourceStatus();
  assert.equal(status.degraded, true);
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.recommendedConcurrency, null);
  assert.equal(status.stale, true);
  assert.match(status.lastError, /clock/);
  assert.ok(status.risks.some((risk) => /clock/i.test(risk)));

  clockBroken = false;
  await until(() => harness.samplerCalls === 1);
  await until(() => control.started.length === 2);
  status = s.resourceStatus();
  assert.equal(status.degraded, false);
  assert.equal(status.effectiveConcurrency, 2);
  assert.equal(status.recommendedConcurrency, 2);

  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: custom policy can transform the cap but cannot bypass hard limits; failures fall back to the recommendation', async () => {
  const db = baseDb();
  for (const id of ['x1', 'x2', 'x3', 'x4']) insertQueued(db, id, 'p1');
  const harness = resourceHarness(healthyResources());
  const control = controlledWorker();
  const base = enabledPolicy(harness);
  let observed = null;
  const s = schedulerWith(db, control.worker, {
    ...base,
    policy: (context) => {
      observed = context;
      return { concurrency: 1, reason: 'operator wants one at a time', risks: 'operator-noted risk' };
    },
  }, { concurrency: 3, perProjectConcurrency: 4 });
  s.start();
  await until(() => control.started.length === 1);
  await tick(50);
  assert.equal(control.started.length, 1);
  assert.ok(observed, 'policy was called');
  assert.equal(observed.recommendation.concurrency, 2);
  assert.equal(observed.recommendation.profile, 'balanced');
  assert.equal(observed.configuredConcurrency, 3);
  assert.equal(observed.ceiling, 3);
  assert.equal(observed.resources, harness.health);
  assert.equal(typeof observed.active, 'number');
  let status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 1);
  assert.equal(status.recommendedConcurrency, 2);
  assert.ok(status.reasons.includes('operator wants one at a time'));
  assert.ok(status.risks.includes('operator-noted risk'));

  // Policy asks for 99: clamped to the hard ceiling (configured 3), never more.
  s.setResourcePolicy({ ...base, policy: () => 99 });
  await until(() => control.started.length === 3);
  await tick(40);
  status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 3);
  assert.equal(status.ceiling, 3);
  assert.equal(s.active.size, 3);
  assert.ok(status.risks.some((risk) => /above the hard ceiling 3/.test(risk)));

  // A throwing policy falls back to the raw recommendation (2) without crashing.
  s.setResourcePolicy({ ...base, policy: () => { throw new Error('policy boom'); } });
  await until(() => s.resourceStatus().risks.some((risk) => /policy failed/.test(risk) && /policy boom/.test(risk)));
  await tick(40);
  status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 2);
  assert.equal(s.active.size, 3, 'in-flight runs are not aborted by a policy change');
  assert.equal(control.started.length, 3);

  // A non-numeric policy result is rejected the same way.
  s.setResourcePolicy({ ...base, policy: () => 'fast' });
  await until(() => s.resourceStatus().risks.some((risk) => /policy failed/.test(risk)));
  await tick(40);
  assert.equal(s.resourceStatus().effectiveConcurrency, 2);

  // limits.max is also a hard ceiling for a custom policy.
  s.setResourcePolicy({ ...base, limits: { max: 1 }, policy: () => 99 });
  await until(() => s.resourceStatus().risks.some((risk) => /above the hard ceiling 1/.test(risk)));
  await tick(40);
  assert.equal(s.resourceStatus().effectiveConcurrency, 1);
  assert.equal(s.active.size, 3);

  // Drain: with the fallback recommendation 2 and 3 active, one finishes, then
  // a new claim is allowed only while active stays below the cap.
  control.resolveAll();
  await until(() => control.started.length === 4);
  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: activeLocalModels is re-evaluated from the cached sample as state changes', async () => {
  const db = baseDb();
  for (const id of ['m1', 'm2', 'm3', 'm4']) insertQueued(db, id, 'p1');
  const harness = resourceHarness(healthyResources());
  let activeModels = 0;
  let modelsBroken = false;
  const control = controlledWorker();
  const policy = enabledPolicy(harness, {
    sampleIntervalMs: 10_000,
    activeLocalModels: () => {
      if (modelsBroken) throw new Error('model inventory unavailable');
      return activeModels;
    },
  });
  const s = schedulerWith(db, control.worker, policy, { concurrency: 3, perProjectConcurrency: 4 });
  s.start();
  await until(() => control.started.length === 2);
  await tick(40);
  assert.equal(harness.samplerCalls, 1);
  assert.equal(s.resourceStatus().effectiveConcurrency, 2, 'balanced profile caps at two');

  // Three active local models exhaust CPU headroom: 8*0.5 - 0.25 - 3 = 0.75 < 1.
  activeModels = 3;
  await until(() => s.resourceStatus().effectiveConcurrency === 1);
  await tick(40);
  assert.equal(harness.samplerCalls, 1, 'recomputed from the cached sample, without a new sample');
  assert.equal(s.active.size, 2, 'existing active work is not aborted');
  let status = s.resourceStatus();
  assert.equal(status.recommendedConcurrency, 1);
  assert.ok(status.risks.some((risk) => /CPU headroom/i.test(risk)));
  assert.equal(control.started.length, 2);

  // Back to zero active local models: the cached sample permits two again.
  activeModels = 0;
  await until(() => s.resourceStatus().effectiveConcurrency === 2);
  assert.equal(harness.samplerCalls, 1, 'still no resampling needed');

  // A throwing inventory getter degrades to one with a risk, without crashing.
  modelsBroken = true;
  await until(() => s.resourceStatus().effectiveConcurrency === 1);
  status = s.resourceStatus();
  assert.ok(status.risks.some((risk) => /activeLocalModels threw/i.test(risk) && /model inventory unavailable/.test(risk)));
  assert.ok(status.risks.some((risk) => /activeLocalModels is unknown or invalid/i.test(risk)));
  assert.equal(harness.samplerCalls, 1);
  modelsBroken = false;
  await until(() => s.resourceStatus().effectiveConcurrency === 2);

  // Resume dispatch: completing the two active runs lets the next two start.
  control.resolveAll();
  await until(() => control.started.length === 4);
  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: per-project limits still apply under a high resource recommendation', async () => {
  const db = baseDb();
  insertQueued(db, 'q1', 'p1');
  insertQueued(db, 'q2', 'p1');
  insertQueued(db, 'q3', 'p2');
  insertQueued(db, 'q4', 'p2');
  const harness = resourceHarness(healthyResources());
  const control = controlledWorker();
  const s = schedulerWith(db, control.worker, enabledPolicy(harness, { profile: 'maximum_throughput' }), {
    concurrency: 4, perProjectConcurrency: 1,
  });
  s.start();
  await until(() => control.started.length === 2);
  await tick(60);
  assert.equal(control.started.length, 2, 'one active run per project despite a higher resource cap');
  assert.equal(s.active.size, 2);
  let status = s.resourceStatus();
  assert.equal(status.effectiveConcurrency, 4);
  assert.equal(status.recommendedConcurrency, 6);
  assert.equal(status.active, 2);
  assert.equal(status.queued, 2);
  assert.deepEqual(control.started.slice().sort(), ['q1', 'q3']);

  control.resolveAll();
  await until(() => control.started.length === 4);
  await tick(40);
  assert.equal(s.active.size, 2);
  assert.deepEqual(control.started.slice().sort(), ['q1', 'q2', 'q3', 'q4']);
  control.resolveAll();
  assert.equal(await s.whenIdle({ timeoutMs: 3000 }), true);
  await s.stop();
});

test('resource policy: stop clears timers, never samples afterwards, and restart samples afresh', async () => {
  const db = baseDb();
  insertQueued(db, 'v1', 'p1');
  insertQueued(db, 'v2', 'p1');
  const harness = resourceHarness(healthyResources());
  const started = [];
  const worker = (run, { signal }) => new Promise((resolve) => {
    started.push(run.id);
    signal.addEventListener('abort', () => resolve({ status: 'cancelled' }), { once: true });
  });
  const s = schedulerWith(db, worker, enabledPolicy(harness, { profile: 'quiet' }), { concurrency: 2, perProjectConcurrency: 2 });
  s.start();
  await until(() => harness.samplerCalls === 1 && started.length === 1);
  assert.equal(s.active.size, 1);

  const stopped = await s.stop({ timeoutMs: 2000 });
  assert.equal(stopped.settled, true, 'aborted worker settles promptly on shutdown');
  assert.equal(s.timer, null, 'stop clears the poll timer');
  assert.equal(s.started, false);
  assert.equal(s.active.size, 0);
  assert.equal(s.resourceStatus().sampling, false);
  // v2 was never claimed because the quiet profile caps the scheduler at one;
  // stop must leave that unrelated queued work durable and untouched.
  assert.equal(queuedRow(db, 'v2').status, 'queued');
  // The interrupted in-flight task is returned to the durable queue too (not
  // recorded as a failed "invalid worker outcome"), so restart resumes it.
  assert.equal(queuedRow(db, 'v1').status, 'queued');

  const afterStop = harness.samplerCalls;
  harness.advance(10_000);
  await tick(50);
  s.tick();
  assert.equal(harness.samplerCalls, afterStop, 'no sampling after stop');
  assert.equal(s.resourceStatus().sampleCount, afterStop);
  assert.equal(started.length, 1);
  assert.equal(s.timer, null);

  // Restart invalidates the old cadence and samples on its first tick.
  s.start();
  await until(() => harness.samplerCalls === afterStop + 1);
  await until(() => started.length === 2);
  assert.equal(started[1], 'v1', 'the interrupted task is resumed after restart');
  assert.equal(s.resourceStatus().effectiveConcurrency, 1);
  await s.stop({ timeoutMs: 2000 });
  assert.equal(s.timer, null);
  harness.advance(10_000);
  await tick(40);
  assert.equal(harness.samplerCalls, afterStop + 1, 'second stop also stops sampling');
});

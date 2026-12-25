// P0-GLOBAL-SWARM-ADMISSION — pure/integration tests over a real temp SQLite
// database. Synthetic agents/devices only. No network, no credentials, no
// provider calls, no app.js/v3-client edits.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import { openStore, migrate } from '../../shall-store/src/index.js';
import {
  createGlobalSwarmAdmission,
  withAdmittedSwarmLease,
  GlobalSwarmAdmissionError,
  GLOBAL_SWARM_ADMISSION_SCHEMA,
  GLOBAL_SWARM_ADMISSION_POLICY_KEY,
  GLOBAL_SWARM_ADMISSION_REASONS,
  readGlobalSwarmAdmissionPolicy,
} from '../src/globalSwarmAdmission.js';

const MODULE_PATH = fileURLToPath(new URL('../src/globalSwarmAdmission.js', import.meta.url));

const tempDirs = [];
after(() => {
  for (const dir of tempDirs) {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort temp cleanup */ }
  }
});

function fixture(admissionOptions = {}, { migrateDb = true, file = null } = {}) {
  let dir = null;
  let dbPath = file;
  if (!dbPath) {
    dir = mkdtempSync(join(tmpdir(), 'gsa-'));
    tempDirs.push(dir);
    dbPath = join(dir, 'admission.db');
  }
  const db = openStore(dbPath);
  if (migrateDb) migrate(db);
  const clock = { now: 1_000_000 };
  const svc = createGlobalSwarmAdmission({ db, now: () => clock.now, ...admissionOptions });
  return { db, svc, clock, dir, file: dbPath };
}

/** Acquire one lease or fail the test. */
function mustAcquire(svc, request) {
  const decision = svc.acquire(request);
  assert.equal(decision.admitted, true, `expected admitted for ${request.agentId}: ${JSON.stringify(decision)}`);
  assert.ok(decision.lease && decision.lease.leaseId, 'admitted decision carries a lease handle');
  return decision;
}

function releaseOf(decision) {
  return {
    leaseId: decision.lease.leaseId,
    fencingToken: decision.lease.fencingToken,
    agentId: decision.lease.agentId,
  };
}

test('service exposes the documented API, safe defaults and an empty read-only status', () => {
  const { db, svc } = fixture();
  try {
    for (const name of ['acquire', 'renew', 'release', 'revoke', 'verifyLease', 'sweepExpired', 'status', 'inventory', 'getLease', 'listAuditEvents', 'auditCounts', 'getPolicy']) {
      assert.equal(typeof svc[name], 'function', `${name} is a function`);
    }
    assert.equal(svc.schema, GLOBAL_SWARM_ADMISSION_SCHEMA);
    const policy = svc.getPolicy();
    assert.equal(policy.maxGlobal, 8);
    assert.equal(policy.hardMaxGlobal, 8);
    assert.equal(policy.leadReserve, 0);
    assert.equal(policy.maxDepth, 4);
    assert.deepEqual(policy.ungovernedProducts, ['kiorly']);
    assert.deepEqual(policy.reserveEligiblePriorities, ['lead', 'critical']);

    const status = svc.status();
    assert.equal(status.readOnly, true);
    assert.equal(status.active.total, 0);
    assert.equal(status.capacity.maxGlobal, 8);
    assert.equal(status.capacity.remaining, 8);
    assert.deepEqual(status.leases, []);
    assert.equal(status.audit.total, 0);
    assert.equal(status.audit.acquire, 0);
    assert.deepEqual(svc.inventory().leases, []);
    assert.equal(svc.auditCounts().total, 0);
    assert.equal(svc.getLease('missing'), null);
  } finally { db.close(); }
});

test('global cap of 8 counts the Lead Orchestrator and denies a 9th Vanthor agent', () => {
  const { db, svc } = fixture();
  try {
    const lead = mustAcquire(svc, { agentId: 'lead-orchestrator-1', deviceId: 'device-a', role: 'lead-orchestrator', taskId: 'root-task' });
    assert.equal(lead.lease.priority, 'lead', 'a lead role defaults to the lead priority class');
    assert.equal(lead.lease.depth, 0);
    assert.equal(lead.lease.parentLeaseId, null);
    assert.equal(lead.lease.state, 'active');
    assert.equal(lead.lease.taskId, 'root-task');
    assert.equal(lead.lease.fencingToken, 1);

    const tokens = [lead.lease.fencingToken];
    for (let i = 0; i < 7; i += 1) {
      const d = mustAcquire(svc, { agentId: `worker-${i}`, deviceId: i % 2 === 0 ? 'device-a' : 'device-b', role: i === 3 ? 'reviewer' : 'worker', taskId: `task-${i}` });
      tokens.push(d.lease.fencingToken);
    }
    assert.deepEqual([...tokens].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8], 'fencing tokens are monotonic and unique');
    assert.equal(svc.status().active.total, 8);
    assert.equal(svc.status().active.byDevice['device-a'] + svc.status().active.byDevice['device-b'], 8);
    assert.equal(svc.status().capacity.remaining, 0);

    const ninth = svc.acquire({ agentId: 'worker-9', deviceId: 'device-c', role: 'specialist' });
    assert.equal(ninth.admitted, false);
    assert.equal(ninth.decision, 'denied');
    assert.equal(ninth.reasonCode, 'capacity');
    assert.equal(ninth.governed, true);
    assert.equal(ninth.lease, null);
    assert.deepEqual(ninth.details, { activeCount: 8, maxGlobal: 8 });
    assert.equal(svc.status().active.total, 8, 'a rejected acquire never exceeds the cap');

    // One active lease per agent id; a second key for the same agent is a duplicate.
    const dupe = svc.acquire({ agentId: 'worker-0', deviceId: 'device-z', idempotencyKey: 'another-key' });
    assert.equal(dupe.admitted, false);
    assert.equal(dupe.reasonCode, 'duplicate');
    assert.ok(dupe.details.activeLeaseId);
    assert.equal(svc.auditCounts().reject, 2);
  } finally { db.close(); }
});

test('releasing a lease admits the next agent and a released lease cannot be reused', () => {
  const { db, svc } = fixture();
  try {
    const leases = [];
    for (let i = 0; i < 8; i += 1) leases.push(mustAcquire(svc, { agentId: `a-${i}`, deviceId: 'device-a' }));
    assert.equal(svc.acquire({ agentId: 'overflow', deviceId: 'device-a' }).reasonCode, 'capacity');

    const first = leases[0];
    const released = svc.release(releaseOf(first));
    assert.equal(released.ok, true);
    assert.equal(released.decision, 'released');
    assert.equal(released.reasonCode, 'released');
    assert.equal(released.lease.state, 'released');
    assert.ok(released.lease.endedAt >= first.lease.createdAt);
    assert.equal(released.lease.endReason, 'released');
    assert.equal(svc.status().active.total, 7);

    const again = svc.release(releaseOf(first));
    assert.equal(again.ok, false);
    assert.equal(again.reasonCode, 'released');
    const renewed = svc.renew(releaseOf(first));
    assert.equal(renewed.ok, false);
    assert.equal(renewed.reasonCode, 'released');

    const next = mustAcquire(svc, { agentId: 'newcomer', deviceId: 'device-a' });
    assert.ok(next.lease.fencingToken > first.lease.fencingToken, 'a new lease gets a fresh higher fencing token');
    assert.equal(svc.status().active.total, 8);
    assert.equal(svc.getLease(first.lease.leaseId).state, 'released');

    // The same agent id may acquire again after its old lease was released.
    assert.equal(svc.release(releaseOf(leases[1])).decision, 'released');
    const reAcquire = mustAcquire(svc, { agentId: 'a-1', deviceId: 'device-a' });
    assert.notEqual(reAcquire.lease.leaseId, leases[1].lease.leaseId);
  } finally { db.close(); }
});

test('Promise.all admission attempts never exceed the cap (single connection)', async () => {
  const { db, svc } = fixture();
  try {
    const results = await Promise.all(Array.from({ length: 24 }, (_, i) => Promise.resolve().then(() => svc.acquire({
      agentId: `concurrent-${i}`, deviceId: `device-${i % 3}`, role: 'worker',
    }))));
    const admitted = results.filter((r) => r.admitted);
    const rejected = results.filter((r) => !r.admitted);
    assert.equal(admitted.length, 8);
    assert.equal(rejected.length, 16);
    assert.ok(rejected.every((r) => r.reasonCode === 'capacity'));
    assert.equal(new Set(admitted.map((r) => r.lease.leaseId)).size, 8);
    assert.equal(new Set(admitted.map((r) => r.lease.fencingToken)).size, 8);
    assert.equal(new Set(admitted.map((r) => r.lease.agentId)).size, 8);
    assert.equal(svc.status().active.total, 8);

    // Concurrent release + acquire keeps the active count at the cap, not above it.
    const releases = await Promise.all(admitted.slice(0, 4).map((d) => Promise.resolve().then(() => svc.release(releaseOf(d)))));
    assert.ok(releases.every((r) => r.decision === 'released'));
    const more = await Promise.all(Array.from({ length: 8 }, (_, i) => Promise.resolve().then(() => svc.acquire({
      agentId: `late-${i}`, deviceId: 'device-b',
    }))));
    assert.equal(more.filter((r) => r.admitted).length, 4);
    assert.equal(svc.status().active.total, 8);
    assert.equal(svc.inventory({ states: ['active'], limit: 1000 }).total, 8);
  } finally { db.close(); }
});

test('two SQLite connections to the same file share one budget', async () => {
  const { db, svc, file } = fixture();
  let db2 = null;
  try {
    db2 = openStore(file);
    const svc2 = createGlobalSwarmAdmission({ db: db2, now: () => 1_000_000 });
    const results = await Promise.all(Array.from({ length: 16 }, (_, i) => Promise.resolve().then(() => (i % 2 === 0 ? svc : svc2).acquire({
      agentId: `multi-conn-${i}`, deviceId: 'device-a',
    }))));
    assert.equal(results.filter((r) => r.admitted).length, 8);
    assert.equal(results.filter((r) => !r.admitted).every((r) => r.reasonCode === 'capacity'), true);
    assert.equal(svc.status().active.total, 8);
    assert.equal(svc2.status().active.total, 8);
  } finally {
    if (db2) db2.close();
    db.close();
  }
});

test('true concurrent worker-thread connections never exceed the global cap', async () => {
  const { db, svc, dir, file } = fixture();
  const workers = [];
  try {
    const workerFile = join(dir, 'admission-worker.mjs');
    const lines = [
      "import { parentPort, workerData } from 'node:worker_threads';",
      "import { DatabaseSync } from 'node:sqlite';",
      `import { createGlobalSwarmAdmission } from ${JSON.stringify(pathToFileURL(MODULE_PATH).href)};`,
      'const db = new DatabaseSync(workerData.file);',
      'const svc = createGlobalSwarmAdmission({ db, maxGlobal: 8, now: () => 1000000 });',
      "parentPort.on('message', () => {",
      '  const out = [];',
      '  for (let i = 0; i < workerData.count; i += 1) {',
      '    try {',
      '      out.push(svc.acquire({ agentId: workerData.prefix + "-" + i, deviceId: workerData.device, role: "worker" }));',
      '    } catch (error) {',
      '      out.push({ error: String((error && error.message) || error), code: error && error.code });',
      '    }',
      '  }',
      "  parentPort.postMessage(out);",
      '  db.close();',
      '});',
      "parentPort.postMessage('ready');",
    ];
    writeFileSync(workerFile, lines.join('\n'));
    for (let w = 0; w < 3; w += 1) {
      workers.push(new Worker(pathToFileURL(workerFile), { workerData: { file, prefix: `wt-${w}`, device: `device-${w}`, count: 5 } }));
    }
    await Promise.all(workers.map((worker) => new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
    })));
    const collections = await Promise.all(workers.map((worker) => new Promise((resolve, reject) => {
      worker.once('message', resolve);
      worker.once('error', reject);
      worker.postMessage('go');
    })));
    const flat = collections.flat();
    assert.equal(flat.filter((r) => r && r.error).length, 0, `no SQLITE_BUSY/lock errors: ${JSON.stringify(flat.filter((r) => r && r.error))}`);
    assert.equal(flat.filter((r) => r && r.decision === 'admitted').length, 8);
    assert.equal(flat.filter((r) => r && r.reasonCode === 'capacity').length, 7);
    assert.equal(svc.status().active.total, 8);
    assert.equal(svc.inventory({ states: ['active'], limit: 1000 }).total, 8);
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate().catch(() => {})));
    db.close();
  }
});

test('nested children need an active parent lease, count toward the cap, and depth is server-derived', () => {
  const { db, svc } = fixture({ maxGlobal: 3, maxDepth: 2 });
  try {
    const root = mustAcquire(svc, { agentId: 'root-lead', deviceId: 'device-a', role: 'lead-orchestrator' });
    const child = mustAcquire(svc, { agentId: 'child-1', deviceId: 'device-b', role: 'specialist', parentLeaseId: root.lease.leaseId });
    assert.equal(child.lease.depth, 1);
    assert.equal(child.lease.parentLeaseId, root.lease.leaseId);
    assert.equal(child.lease.parentId, 'root-lead');
    assert.equal(child.lease.priority, 'normal');
    const grandchild = mustAcquire(svc, { agentId: 'grandchild-1', deviceId: 'device-b', role: 'reviewer', parentLeaseId: child.lease.leaseId });
    assert.equal(grandchild.lease.depth, 2);
    assert.equal(grandchild.lease.parentId, 'child-1');
    assert.equal(svc.status().active.total, 3, 'root + child + grandchild all count against the same cap');

    const tooDeep = svc.acquire({ agentId: 'great-grandchild', deviceId: 'device-a', parentLeaseId: grandchild.lease.leaseId });
    assert.equal(tooDeep.admitted, false);
    assert.equal(tooDeep.reasonCode, 'max-depth');
    assert.deepEqual(tooDeep.details, { depth: 3, maxDepth: 2 });

    assert.throws(() => svc.acquire({ agentId: 'spoof', deviceId: 'device-a', depth: 0 }), /invalid-input/);
    assert.throws(() => svc.acquire({ agentId: 'spoof2', deviceId: 'device-a', parentId: 'root-lead' }), /invalid-input/);

    const missing = svc.acquire({ agentId: 'orphan', deviceId: 'device-a', parentLeaseId: 'lease-does-not-exist' });
    assert.equal(missing.admitted, false);
    assert.equal(missing.reasonCode, 'parent-invalid');
    assert.equal(missing.details.parentState, 'missing');

    // Parent release cascades to the whole subtree and frees the capacity.
    const released = svc.release(releaseOf(root));
    assert.equal(released.decision, 'released');
    assert.equal(released.cascaded.length, 2);
    assert.ok(released.cascaded.every((lease) => lease.state === 'released'));
    assert.equal(svc.status().active.total, 0);
    const childRenew = svc.renew({ leaseId: child.lease.leaseId, fencingToken: child.lease.fencingToken });
    assert.equal(childRenew.reasonCode, 'released');
    const late = svc.acquire({ agentId: 'late-child', deviceId: 'device-a', parentLeaseId: root.lease.leaseId });
    assert.equal(late.reasonCode, 'parent-invalid');
    assert.equal(late.details.parentState, 'released');
    assert.equal(svc.getLease(grandchild.lease.leaseId).state, 'released');
    const freshRoot = mustAcquire(svc, { agentId: 'root-2', deviceId: 'device-a' });
    assert.equal(freshRoot.lease.depth, 0);
    assert.equal(svc.status().active.total, 1);
  } finally { db.close(); }
});

test('a child cannot bypass the cap: parent active + capacity is required', () => {
  const { db, svc } = fixture({ maxGlobal: 2 });
  try {
    const root = mustAcquire(svc, { agentId: 'parent', deviceId: 'device-a' });
    const child = mustAcquire(svc, { agentId: 'child', deviceId: 'device-b', parentLeaseId: root.lease.leaseId });
    assert.equal(child.lease.depth, 1);
    assert.equal(svc.status().active.total, 2);
    const extraChild = svc.acquire({ agentId: 'child-2', deviceId: 'device-b', parentLeaseId: root.lease.leaseId });
    assert.equal(extraChild.reasonCode, 'capacity');
    const otherRoot = svc.acquire({ agentId: 'other-root', deviceId: 'device-a' });
    assert.equal(otherRoot.reasonCode, 'capacity');
    assert.equal(svc.status().active.total, 2);
  } finally { db.close(); }
});

test('idempotent acquire returns the same lease; conflicting reuse is rejected', () => {
  const { db, svc } = fixture();
  try {
    const request = { agentId: 'idem-agent', deviceId: 'device-a', role: 'worker', taskId: 't1', idempotencyKey: 'idem-key-1' };
    const first = mustAcquire(svc, request);
    const replay = mustAcquire(svc, request);
    assert.equal(replay.replayed, true);
    assert.equal(replay.lease.leaseId, first.lease.leaseId);
    assert.equal(replay.lease.fencingToken, first.lease.fencingToken);
    assert.equal(svc.status().active.total, 1);
    assert.equal(svc.inventory({ includeEnded: true, limit: 1000 }).total, 1, 'replay never inserts another lease');

    const conflict = svc.acquire({ ...request, agentId: 'someone-else' });
    assert.equal(conflict.admitted, false);
    assert.equal(conflict.reasonCode, 'idempotency-conflict');
    assert.equal(conflict.details.existingLeaseId, first.lease.leaseId);

    const released = svc.release(releaseOf(first));
    assert.equal(released.decision, 'released');
    const afterRelease = svc.acquire(request);
    assert.equal(afterRelease.admitted, false);
    assert.equal(afterRelease.reasonCode, 'released');
    assert.equal(afterRelease.replayed, true);
    assert.equal(afterRelease.lease.leaseId, first.lease.leaseId, 'the replay never substitutes a fresh lease');
    assert.equal(svc.status().active.total, 0);
  } finally { db.close(); }
});

test('per-device limits cap devices independently while the global cap still applies', () => {
  const { db, svc } = fixture({ maxGlobal: 5, perDeviceLimits: { 'device-a': 2, 'device-b': 1 } });
  try {
    mustAcquire(svc, { agentId: 'a1', deviceId: 'device-a' });
    mustAcquire(svc, { agentId: 'a2', deviceId: 'device-a' });
    const a3 = svc.acquire({ agentId: 'a3', deviceId: 'device-a' });
    assert.equal(a3.reasonCode, 'device-limit');
    assert.deepEqual(a3.details, { deviceId: 'device-a', deviceActive: 2, deviceLimit: 2 });

    mustAcquire(svc, { agentId: 'b1', deviceId: 'device-b' });
    const b2 = svc.acquire({ agentId: 'b2', deviceId: 'device-b' });
    assert.equal(b2.reasonCode, 'device-limit');

    mustAcquire(svc, { agentId: 'c1', deviceId: 'device-c' });
    mustAcquire(svc, { agentId: 'c2', deviceId: 'device-c' });
    const c3 = svc.acquire({ agentId: 'c3', deviceId: 'device-c' });
    assert.equal(c3.reasonCode, 'capacity');
    assert.equal(svc.status().active.total, 5);
    assert.deepEqual(svc.status().perDevice['device-a'], { limit: 2, active: 2, remaining: 0 });
    assert.deepEqual(svc.status().perDevice['device-b'], { limit: 1, active: 1, remaining: 0 });
    assert.deepEqual(svc.status().active.byDevice, { 'device-a': 2, 'device-b': 1, 'device-c': 2 });
  } finally { db.close(); }
});

test('TTL expiry blocks the stale holder, renew extends before expiry, and reclaimed capacity gets a fresh fence', () => {
  const { db, svc, clock } = fixture({ defaultTtlMs: 1000, maxTtlMs: 5000 });
  try {
    const first = mustAcquire(svc, { agentId: 'ttl-agent', deviceId: 'device-a' });
    assert.equal(first.lease.expiresAt, clock.now + 1000);

    clock.now += 900;
    const renewed = svc.renew({ leaseId: first.lease.leaseId, fencingToken: first.lease.fencingToken, agentId: 'ttl-agent' });
    assert.equal(renewed.ok, true);
    assert.equal(renewed.decision, 'renewed');
    assert.equal(renewed.lease.expiresAt, clock.now + 1000);
    assert.equal(renewed.lease.heartbeatAt, clock.now);
    assert.equal(renewed.lease.fencingToken, first.lease.fencingToken, 'renew does not change the fencing token');

    clock.now += 500; // past the original expiry, still inside the renewed window
    assert.equal(svc.status().active.total, 1);
    assert.equal(svc.verifyLease({ leaseId: first.lease.leaseId, fencingToken: first.lease.fencingToken, agentId: 'ttl-agent' }).valid, true);

    clock.now += 600; // now beyond the renewed expiry
    assert.equal(svc.status().active.total, 0, 'read-only status treats a timed-out lease as not active');
    assert.equal(svc.status().leases.length, 0);
    assert.equal(svc.verifyLease({ leaseId: first.lease.leaseId, fencingToken: first.lease.fencingToken }).valid, false);

    // The expiry sweep records the expiry exactly once.
    const sweep = svc.sweepExpired();
    assert.equal(sweep.count, 1);
    assert.equal(sweep.expired[0].leaseId, first.lease.leaseId);
    assert.equal(sweep.expired[0].state, 'expired');
    assert.equal(svc.sweepExpired().count, 0, 'sweep is idempotent');
    assert.equal(svc.auditCounts().expire, 1);

    const expiredRenew = svc.renew({ leaseId: first.lease.leaseId, fencingToken: first.lease.fencingToken, agentId: 'ttl-agent' });
    assert.equal(expiredRenew.admitted, false);
    assert.equal(expiredRenew.reasonCode, 'expired');
    const expiredRelease = svc.release(releaseOf(first));
    assert.equal(expiredRelease.reasonCode, 'expired');

    // Reclaim: same agent id may acquire anew; only one lease row is active.
    const reclaimed = mustAcquire(svc, { agentId: 'ttl-agent', deviceId: 'device-a' });
    assert.ok(reclaimed.lease.fencingToken > first.lease.fencingToken);
    assert.equal(svc.status().active.total, 1);
    const oldHolderRenew = svc.renew({ leaseId: first.lease.leaseId, fencingToken: first.lease.fencingToken });
    assert.equal(oldHolderRenew.admitted, false);
    assert.equal(oldHolderRenew.reasonCode, 'expired');
    const oldTokenOnNewLease = svc.renew({ leaseId: reclaimed.lease.leaseId, fencingToken: first.lease.fencingToken });
    assert.equal(oldTokenOnNewLease.reasonCode, 'stale-fencing-token');
    assert.equal(svc.getLease(reclaimed.lease.leaseId).state, 'active');
  } finally { db.close(); }
});

test('expired lease is swept atomically inside the next acquire (reclaim cannot double-activate)', () => {
  const { db, svc, clock } = fixture({ defaultTtlMs: 1000, maxGlobal: 1 });
  try {
    const old = mustAcquire(svc, { agentId: 'reuse-me', deviceId: 'device-a' });
    clock.now += 1001;
    // Do NOT call sweepExpired first: acquire must sweep and free the slot itself.
    const fresh = mustAcquire(svc, { agentId: 'reuse-me', deviceId: 'device-a' });
    assert.notEqual(fresh.lease.leaseId, old.lease.leaseId);
    assert.ok(fresh.lease.fencingToken > old.lease.fencingToken);
    assert.equal(svc.status().active.total, 1);
    assert.equal(svc.getLease(old.lease.leaseId).state, 'expired');
    assert.equal(svc.getLease(fresh.lease.leaseId).state, 'active');
    assert.equal(svc.auditCounts().expire, 1);
    assert.equal(svc.auditCounts().acquire, 2);
    // Expired holder can no longer renew or complete.
    assert.equal(svc.renew(releaseOf(old)).reasonCode, 'expired');
    assert.equal(svc.release(releaseOf(old)).reasonCode, 'expired');
    // A parent whose TTL elapsed also invalidates its active child on the next sweep.
  } finally { db.close(); }
});

test('expired parent cascade invalidates active children on sweep', () => {
  const { db, svc, clock } = fixture({ defaultTtlMs: 1000, maxGlobal: 3 });
  try {
    const parent = mustAcquire(svc, { agentId: 'expiring-parent', deviceId: 'device-a' });
    const child = mustAcquire(svc, { agentId: 'child', deviceId: 'device-a', parentLeaseId: parent.lease.leaseId, ttlMs: 5000 });
    assert.equal(svc.status().active.total, 2);
    clock.now += 1001;
    assert.equal(svc.status().active.total, 0, 'status already reports orphaned child as inactive');
    const sweep = svc.sweepExpired();
    assert.equal(sweep.count, 2);
    const byId = Object.fromEntries(sweep.expired.map((lease) => [lease.leaseId, lease]));
    assert.equal(byId[parent.lease.leaseId].state, 'expired');
    assert.equal(byId[child.lease.leaseId].state, 'expired');
    assert.equal(byId[child.lease.leaseId].endReason, 'parent-expired');
    const renewChild = svc.renew(releaseOf(child));
    assert.equal(renewChild.reasonCode, 'expired');
  } finally { db.close(); }
});

test('stale fencing tokens are rejected and wrong-agent credentials are forbidden', () => {
  const { db, svc } = fixture();
  try {
    const a = mustAcquire(svc, { agentId: 'agent-a', deviceId: 'device-a' });
    const b = mustAcquire(svc, { agentId: 'agent-b', deviceId: 'device-a' });
    const stale = a.lease.fencingToken;
    assert.equal(svc.release(releaseOf(a)).decision, 'released');
    const c = mustAcquire(svc, { agentId: 'agent-c', deviceId: 'device-a' });

    const staleRenew = svc.renew({ leaseId: b.lease.leaseId, fencingToken: stale });
    assert.equal(staleRenew.admitted, false);
    assert.equal(staleRenew.reasonCode, 'stale-fencing-token');
    const staleRelease = svc.release({ leaseId: b.lease.leaseId, fencingToken: stale, agentId: 'agent-b' });
    assert.equal(staleRelease.reasonCode, 'stale-fencing-token');
    assert.equal(svc.getLease(b.lease.leaseId).state, 'active', 'a stale token leaves the lease untouched');
    assert.equal(svc.getLease(b.lease.leaseId).expiresAt, b.lease.expiresAt);

    const wrongAgent = svc.renew({ leaseId: b.lease.leaseId, fencingToken: b.lease.fencingToken, agentId: 'agent-a' });
    assert.equal(wrongAgent.reasonCode, 'forbidden');
    const wrongAgentRelease = svc.release({ leaseId: b.lease.leaseId, fencingToken: b.lease.fencingToken, agentId: 'agent-a' });
    assert.equal(wrongAgentRelease.reasonCode, 'forbidden');
    assert.equal(svc.getLease(b.lease.leaseId).state, 'active');

    const staleOnNewLease = svc.renew({ leaseId: c.lease.leaseId, fencingToken: stale });
    assert.equal(staleOnNewLease.reasonCode, 'stale-fencing-token');
    assert.equal(svc.verifyLease({ leaseId: b.lease.leaseId, fencingToken: stale }).valid, false);
    assert.equal(svc.verifyLease({ leaseId: b.lease.leaseId, fencingToken: stale }).reasonCode, 'stale-fencing-token');
    assert.equal(svc.verifyLease({ leaseId: b.lease.leaseId, fencingToken: b.lease.fencingToken, agentId: 'agent-a' }).reasonCode, 'forbidden');
    assert.equal(svc.verifyLease({ leaseId: b.lease.leaseId, fencingToken: b.lease.fencingToken, agentId: 'agent-b' }).valid, true);
    assert.equal(svc.renew(releaseOf(b)).decision, 'renewed');
  } finally { db.close(); }
});

test('revoke invalidates a lease and its subtree; the revoked holder cannot renew, release or verify', () => {
  const { db, svc } = fixture({ maxGlobal: 4 });
  try {
    const root = mustAcquire(svc, { agentId: 'rev-root', deviceId: 'device-a', role: 'lead-orchestrator' });
    const child = mustAcquire(svc, { agentId: 'rev-child', deviceId: 'device-b', parentLeaseId: root.lease.leaseId });
    const grandchild = mustAcquire(svc, { agentId: 'rev-grandchild', deviceId: 'device-b', parentLeaseId: child.lease.leaseId });
    assert.equal(svc.status().active.total, 3);

    const revoked = svc.revoke(root.lease.leaseId, { reason: 'operator revocation test' });
    assert.equal(revoked.ok, true);
    assert.equal(revoked.decision, 'revoked');
    assert.equal(revoked.idempotent, false);
    assert.equal(revoked.lease.state, 'revoked');
    assert.equal(revoked.lease.endReason, 'operator revocation test');
    assert.equal(revoked.cascaded.length, 2);
    assert.ok(revoked.cascaded.every((lease) => lease.state === 'revoked' && lease.endReason === 'parent-revoked'));
    assert.equal(svc.status().active.total, 0);

    assert.equal(svc.renew(releaseOf(root)).reasonCode, 'revoked');
    assert.equal(svc.renew(releaseOf(child)).reasonCode, 'revoked');
    assert.equal(svc.release(releaseOf(grandchild)).reasonCode, 'revoked');
    assert.equal(svc.verifyLease({ leaseId: root.lease.leaseId, fencingToken: root.lease.fencingToken }).reasonCode, 'revoked');
    assert.equal(svc.getLease(root.lease.leaseId).state, 'revoked');
    assert.equal(svc.getLease(grandchild.lease.leaseId).state, 'revoked');

    const repeat = svc.revoke(root.lease.leaseId);
    assert.equal(repeat.ok, true);
    assert.equal(repeat.idempotent, true);
    assert.equal(repeat.cascaded.length, 0);
    assert.ok(svc.auditCounts().revoke >= 3);

    // Capacity is free again after revocation.
    const fresh = mustAcquire(svc, { agentId: 'after-rev', deviceId: 'device-a' });
    assert.ok(fresh.lease.fencingToken > grandchild.lease.fencingToken);
    assert.equal(svc.status().active.total, 1);

    const all = svc.inventory({ includeEnded: true, limit: 1000 });
    assert.equal(all.total, 4);
    assert.equal(all.leases.filter((lease) => lease.state === 'revoked').length, 3);
    const missing = svc.revoke('does-not-exist');
    assert.equal(missing.ok, false);
    assert.equal(missing.reasonCode, 'not-found');
  } finally { db.close(); }
});

test('priority reserve: normal agents stop at the reserve threshold, lead/critical may use the reserved seat', () => {
  const { db, svc } = fixture({ maxGlobal: 3, leadReserve: 1, reserveEligiblePriorities: ['lead', 'critical'] });
  try {
    mustAcquire(svc, { agentId: 'normal-1', deviceId: 'device-a' });
    mustAcquire(svc, { agentId: 'normal-2', deviceId: 'device-a' });
    const blocked = svc.acquire({ agentId: 'normal-3', deviceId: 'device-a' });
    assert.equal(blocked.admitted, false);
    assert.equal(blocked.reasonCode, 'priority-reserve');
    assert.equal(blocked.details.activeCount, 2);
    assert.equal(blocked.details.leadReserve, 1);
    assert.equal(svc.status().capacity.normalCapacity, 2);
    assert.equal(svc.status().capacity.remaining, 1);

    const critical = mustAcquire(svc, { agentId: 'critical-1', deviceId: 'device-b', role: 'reviewer', priority: 'critical' });
    assert.equal(critical.lease.priority, 'critical');
    assert.equal(svc.status().active.total, 3);
    const leadLate = svc.acquire({ agentId: 'lead-late', deviceId: 'device-b', role: 'lead-orchestrator' });
    assert.equal(leadLate.reasonCode, 'capacity');

    // Free the reserved seat and let the lead take it.
    svc.release(releaseOf(critical));
    const lead = mustAcquire(svc, { agentId: 'lead-late', deviceId: 'device-b', role: 'lead-orchestrator' });
    assert.equal(lead.lease.priority, 'lead');
    assert.equal(svc.status().active.total, 3);
    assert.equal(svc.status().capacity.reservedSeatsInUse, 1);

    // A non-lead role cannot claim the lead priority class.
    svc.release(releaseOf(lead));
    const escalation = svc.acquire({ agentId: 'not-a-lead', deviceId: 'device-a', role: 'worker', priority: 'lead' });
    assert.equal(escalation.admitted, false);
    assert.equal(escalation.reasonCode, 'forbidden');
    assert.equal(escalation.lease, null);
  } finally { db.close(); }
});

test('lead-only reserve policy is configurable', () => {
  const { db, svc } = fixture({ maxGlobal: 2, leadReserve: 1, reserveEligiblePriorities: ['lead'] });
  try {
    mustAcquire(svc, { agentId: 'plain-1', deviceId: 'device-a' });
    const critical = svc.acquire({ agentId: 'critical-1', deviceId: 'device-a', priority: 'critical' });
    assert.equal(critical.reasonCode, 'priority-reserve');
    mustAcquire(svc, { agentId: 'lead-1', deviceId: 'device-a', role: 'lead-orchestrator' });
    assert.equal(svc.status().active.total, 2);
    assert.equal(svc.acquire({ agentId: 'x', deviceId: 'device-a', role: 'lead-orchestrator' }).reasonCode, 'capacity');
  } finally { db.close(); }
});

test('Kiorly is never throttled, counted or terminated by the Vanthor admission budget', () => {
  const { db, svc } = fixture({ maxGlobal: 1, perDeviceLimits: { 'device-a': 0 } });
  try {
    const vanthor = mustAcquire(svc, { agentId: 'v-1', deviceId: 'device-b', role: 'worker' });
    const kiorly = svc.acquire({ agentId: 'k-1', deviceId: 'device-a', role: 'worker', product: 'kiorly' });
    assert.equal(kiorly.admitted, true);
    assert.equal(kiorly.governed, false);
    assert.equal(kiorly.decision, 'not-governed');
    assert.equal(kiorly.reasonCode, 'out-of-scope');
    assert.equal(kiorly.lease, null);
    assert.equal(svc.status().active.total, 1, 'Kiorly does not consume Vanthor capacity');
    assert.equal(svc.status().leases.length, 1);
    assert.equal(svc.status().leases[0].product, 'vanthor');

    const count = db.prepare("SELECT COUNT(*) AS c FROM global_swarm_admission_leases WHERE product = 'kiorly'").get().c;
    assert.equal(count, 0, 'no Kiorly lease rows are created');
    assert.equal(svc.auditCounts()['out-of-scope'], 1);
    assert.equal(svc.auditCounts().reject, 0, 'Kiorly acquire is not a rejection');

    // Kiorly is still admitted while full, and an unknown product stays governed (fail-closed).
    const kiorly2 = svc.acquire({ agentId: 'k-2', deviceId: 'device-a', role: 'reviewer', product: 'Kiorly' });
    assert.equal(kiorly2.admitted, true);
    assert.equal(kiorly2.governed, false);
    const unknown = svc.acquire({ agentId: 'u-1', deviceId: 'device-b', product: 'unknown-product' });
    assert.equal(unknown.admitted, false);
    assert.equal(unknown.reasonCode, 'capacity');

    // Releasing / revoking the Vanthor lease does not touch Kiorly.
    assert.equal(svc.release(releaseOf(vanthor)).decision, 'released');
    assert.equal(svc.revoke('missing-kiorly-lease').reasonCode, 'not-found');
    assert.equal(svc.acquire({ agentId: 'k-3', deviceId: 'device-a', product: 'kiorly' }).admitted, true);
    assert.equal(svc.status().active.total, 0);
  } finally { db.close(); }
});

test('persistence and reopen: active leases, fencing sequence and idempotency survive a restart', () => {
  const { db, svc, clock, file } = fixture({ maxGlobal: 3, defaultTtlMs: 1000 });
  let db2 = null;
  try {
    const leaseA = mustAcquire(svc, { agentId: 'p-1', deviceId: 'device-a', idempotencyKey: 'p-key-1' });
    mustAcquire(svc, { agentId: 'p-2', deviceId: 'device-a' });
    mustAcquire(svc, { agentId: 'p-3', deviceId: 'device-b' });
    assert.equal(svc.status().active.total, 3);
    db.close();

    db2 = openStore(file);
    const reopened = createGlobalSwarmAdmission({ db: db2, maxGlobal: 3, defaultTtlMs: 1000, now: () => clock.now });
    assert.equal(reopened.status().active.total, 3, 'persisted active leases are counted after reopen');
    assert.equal(reopened.acquire({ agentId: 'p-4', deviceId: 'device-a' }).reasonCode, 'capacity');
    const replay = reopened.acquire({ agentId: 'p-1', deviceId: 'device-a', idempotencyKey: 'p-key-1' });
    assert.equal(replay.replayed, true);
    assert.equal(replay.lease.leaseId, leaseA.lease.leaseId);
    assert.equal(replay.lease.fencingToken, leaseA.lease.fencingToken);

    const released = reopened.release({ leaseId: leaseA.lease.leaseId, fencingToken: leaseA.lease.fencingToken, agentId: 'p-1' });
    assert.equal(released.decision, 'released');
    const next = mustAcquire(reopened, { agentId: 'p-4', deviceId: 'device-a' });
    assert.equal(next.lease.fencingToken, 4, 'the fencing counter does not reset across reopen');

    clock.now += 1001;
    const sweep = reopened.sweepExpired();
    assert.equal(sweep.count, 3);
    assert.equal(reopened.status().active.total, 0);
    assert.equal(reopened.auditCounts().expire, 3);
  } finally {
    if (db2) db2.close();
    try { db.close(); } catch { /* already closed */ }
  }
});

test('audit log is bounded, metadata-only (no fencing tokens or idempotency keys) and mirrored to audit_events', () => {
  const { db, svc } = fixture({ maxGlobal: 1, auditLimit: 5 });
  try {
    const a = mustAcquire(svc, { agentId: 'audit-a', deviceId: 'device-a', idempotencyKey: 'secret-ish-key' });
    svc.acquire({ agentId: 'audit-b', deviceId: 'device-a' }); // reject capacity
    svc.renew(releaseOf(a));
    svc.release(releaseOf(a));
    const b = mustAcquire(svc, { agentId: 'audit-b', deviceId: 'device-a' });
    svc.acquire({ agentId: 'audit-c', deviceId: 'device-a' }); // reject capacity
    svc.revoke(b.lease.leaseId); // revoke
    svc.acquire({ agentId: 'audit-d', deviceId: 'device-a' });

    const counts = svc.auditCounts();
    assert.equal(counts.total, 5, 'retained audit ring is bounded by auditLimit');
    const sum = Object.entries(counts).filter(([key]) => key !== 'total').reduce((n, [, v]) => n + v, 0);
    assert.equal(sum, counts.total);
    assert.ok(counts.total <= 5);
    assert.ok(counts.revoke >= 1);
    assert.ok(counts.reject >= 1);

    const events = svc.listAuditEvents({ limit: 100 });
    assert.equal(events.length, 5);
    const seqs = events.map((event) => event.seq);
    assert.deepEqual(seqs, [...seqs].sort((x, y) => y - x), 'newest first');
    for (const event of events) {
      assert.equal('fencingToken' in event, false);
      assert.equal('idempotencyKey' in event, false);
      assert.equal('requestFingerprint' in event, false);
    }
    const text = JSON.stringify(events);
    assert.ok(!text.includes('fencingToken'));
    assert.ok(!text.includes('idempotencyKey'));
    assert.ok(!text.includes('secret-ish-key'));
    assert.ok(events.every((event) => ['acquire', 'reject', 'renew', 'release', 'expire', 'revoke', 'out-of-scope'].includes(event.type)));
    assert.ok(events.some((event) => event.type === 'revoke'));
    assert.equal(svc.listAuditEvents({ type: 'revoke', limit: 10 }).length, counts.revoke);

    // Existing audit_events table receives a bounded mirror row per event.
    const mirror = db.prepare("SELECT id, action, payload_json FROM audit_events WHERE action LIKE 'swarm.admission.%' ORDER BY rowid ASC").all();
    assert.ok(mirror.length >= 5);
    assert.ok(mirror.every((row) => row.action.startsWith('swarm.admission.')));
    for (const row of mirror) {
      const payload = JSON.parse(row.payload_json);
      assert.equal('fencingToken' in payload, false);
      assert.equal('idempotencyKey' in payload, false);
      assert.ok(row.payload_json.length < 2000);
    }
    assert.ok(mirror.some((row) => row.action === 'swarm.admission.acquire'));
    assert.ok(mirror.some((row) => row.action === 'swarm.admission.reject'));
    assert.ok(mirror.some((row) => row.action === 'swarm.admission.revoke'));
  } finally { db.close(); }
});

test('read-only views never expose fencing tokens; audit does not leak them', () => {
  const { db, svc } = fixture();
  try {
    const lease = mustAcquire(svc, { agentId: 'visible', deviceId: 'device-a' });
    const token = lease.lease.fencingToken;
    assert.equal(typeof token, 'number');
    const statusLease = svc.status().leases[0];
    const inventoryLease = svc.inventory().leases[0];
    const got = svc.getLease(lease.lease.leaseId);
    for (const view of [statusLease, inventoryLease, got]) {
      assert.equal('fencingToken' in view, false, 'read-only lease view omits the fencing capability');
      assert.equal(view.leaseId, lease.lease.leaseId);
      assert.equal(view.state, 'active');
    }
    const auditText = JSON.stringify({ events: svc.listAuditEvents(), status: svc.status() });
    assert.ok(!auditText.includes('fencingToken'));
  } finally { db.close(); }
});

test('malformed inputs and invalid configuration throw explicit GlobalSwarmAdmissionError codes', () => {
  const { db, svc } = fixture();
  try {
    assert.throws(() => svc.acquire(), (error) => error instanceof GlobalSwarmAdmissionError && /invalid-input/.test(error.code));
    assert.throws(() => svc.acquire(null), /invalid-input/);
    assert.throws(() => svc.acquire([]), /invalid-input/);
    assert.throws(() => svc.acquire({ deviceId: 'device-a' }), /agentId is required/);
    assert.throws(() => svc.acquire({ agentId: 'a' }), /deviceId is required/);
    assert.throws(() => svc.acquire({ agentId: '', deviceId: 'device-a' }), /invalid-input/);
    assert.throws(() => svc.acquire({ agentId: 42, deviceId: 'device-a' }), /invalid-input/);
    assert.throws(() => svc.acquire({ agentId: 'a', deviceId: 'device-a', priority: 'root' }), /priority must be one of/);
    assert.throws(() => svc.acquire({ agentId: 'a', deviceId: 'device-a', ttlMs: 0 }), /ttlMs must be a positive integer/);
    assert.throws(() => svc.acquire({ agentId: 'a', deviceId: 'device-a', ttlMs: 10_000_000 }), /maxTtlMs/);
    assert.throws(() => svc.acquire({ agentId: 'a', deviceId: 'device-a', ttlMs: 1.5 }), /ttlMs/);
    assert.throws(() => svc.acquire({ agentId: 'bad\u0001agent', deviceId: 'device-a' }), /invalid-input/);
    assert.throws(() => svc.acquire({ agentId: 'x'.repeat(201), deviceId: 'device-a' }), /at most 200/);
    assert.throws(() => svc.acquire({ agentId: 'a', deviceId: 'device-a', product: 'bad product!' }), /simple slug/);
    assert.throws(() => svc.acquire({ agentId: 'a', deviceId: 'device-a', depth: 0 }), /server-derived/);
    assert.throws(() => svc.renew({}), /invalid-input/);
    assert.throws(() => svc.renew({ leaseId: 'x' }), /fencingToken/);
    assert.throws(() => svc.renew({ leaseId: 'x', fencingToken: 0 }), /fencingToken/);
    assert.throws(() => svc.renew({ leaseId: 'x', fencingToken: '1' }), /fencingToken/);
    assert.throws(() => svc.release({ leaseId: 'x' }), /fencingToken/);
    assert.throws(() => svc.revoke({}), /leaseId is required/);
    assert.throws(() => svc.verifyLease(null), /invalid-input/);
    assert.throws(() => svc.inventory({ limit: 0 }), /inventory limit/);
    assert.throws(() => svc.inventory({ states: ['bogus'] }), /states entries/);
    assert.throws(() => svc.listAuditEvents({ limit: 0 }), /audit limit/);
    assert.equal(svc.status().active.total, 0, 'rejected malformed input never creates a lease');

    assert.throws(() => createGlobalSwarmAdmission(), /invalid-db/);
    assert.throws(() => createGlobalSwarmAdmission({ db: {} }), /invalid-db/);
    assert.throws(() => createGlobalSwarmAdmission({ db, maxGlobal: 0 }), /invalid-option/);
    assert.throws(() => createGlobalSwarmAdmission({ db, maxGlobal: 9 }), /hardMaxGlobal/);
    assert.throws(() => createGlobalSwarmAdmission({ db, maxGlobal: 2, defaultTtlMs: 0 }), /invalid-option/);
    assert.throws(() => createGlobalSwarmAdmission({ db, maxGlobal: 2, defaultTtlMs: 500, maxTtlMs: 100 }), /maxTtlMs/);
    assert.throws(() => createGlobalSwarmAdmission({ db, maxDepth: -1 }), /maxDepth/);
    assert.throws(() => createGlobalSwarmAdmission({ db, leadReserve: 9 }), /leadReserve/);
    assert.throws(() => createGlobalSwarmAdmission({ db, perDeviceLimits: { 'device-a': -1 } }), /perDeviceLimits/);
    assert.throws(() => createGlobalSwarmAdmission({ db, reserveEligiblePriorities: ['root'] }), /reserveEligiblePriorities/);
    assert.throws(() => createGlobalSwarmAdmission({ db, auditLimit: 0 }), /auditLimit/);
    assert.throws(() => createGlobalSwarmAdmission({ db, now: 'now' }), /now must be a function/);
    assert.throws(() => createGlobalSwarmAdmission({ db, leaseIdGenerator: 5 }), /leaseIdGenerator/);
    // The founder ceiling can be deliberately raised only by setting hardMaxGlobal explicitly.
    const raised = createGlobalSwarmAdmission({ db, maxGlobal: 10, hardMaxGlobal: 12 });
    assert.equal(raised.getPolicy().maxGlobal, 10);
  } finally { db.close(); }
});

test('optional stored policy is read (never written) from workforce_settings', () => {
  const { db } = fixture();
  try {
    const stored = { maxGlobal: 2, leadReserve: 1, perDeviceLimits: { 'device-a': 1 } };
    db.prepare('INSERT INTO workforce_settings (key, value_json) VALUES (?, ?)')
      .run(GLOBAL_SWARM_ADMISSION_POLICY_KEY, JSON.stringify(stored));
    const rowBefore = db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(GLOBAL_SWARM_ADMISSION_POLICY_KEY).value_json;

    assert.deepEqual(readGlobalSwarmAdmissionPolicy(db), stored);
    const svc = createGlobalSwarmAdmission({ db, now: () => 1000 });
    assert.equal(svc.getPolicy().maxGlobal, 2);
    assert.equal(svc.getPolicy().leadReserve, 1);
    assert.deepEqual(svc.getPolicy().perDeviceLimits, { 'device-a': 1 });

    const overridden = createGlobalSwarmAdmission({ db, maxGlobal: 3, now: () => 1000 });
    assert.equal(overridden.getPolicy().maxGlobal, 3, 'explicit options override the stored policy');
    const ignored = createGlobalSwarmAdmission({ db, useStoredPolicy: false });
    assert.equal(ignored.getPolicy().maxGlobal, 8);

    assert.equal(db.prepare('SELECT value_json FROM workforce_settings WHERE key = ?').get(GLOBAL_SWARM_ADMISSION_POLICY_KEY).value_json, rowBefore, 'policy read is read-only');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM workforce_settings').get().c, 1);

    db.prepare('UPDATE workforce_settings SET value_json = ? WHERE key = ?').run('{not-json', GLOBAL_SWARM_ADMISSION_POLICY_KEY);
    assert.throws(() => readGlobalSwarmAdmissionPolicy(db), /invalid-policy/);
    assert.throws(() => createGlobalSwarmAdmission({ db }), /invalid-policy/);
  } finally { db.close(); }
});

test('withAdmittedSwarmLease acquires before the callback and releases on success and on error', async () => {
  const { db, svc } = fixture({ maxGlobal: 1 });
  try {
    let seen = null;
    const ok = await withAdmittedSwarmLease(svc, { agentId: 'hook-a', deviceId: 'device-a' }, async (lease) => {
      seen = lease;
      assert.equal(svc.status().active.total, 1);
      assert.equal(typeof lease.fencingToken, 'number');
      return 'work-done';
    });
    assert.equal(ok.admitted, true);
    assert.equal(ok.ran, true);
    assert.equal(ok.result, 'work-done');
    assert.equal(ok.release.decision, 'released');
    assert.equal(svc.status().active.total, 0);
    assert.equal(seen.agentId, 'hook-a');

    await assert.rejects(
      withAdmittedSwarmLease(svc, { agentId: 'hook-b', deviceId: 'device-a' }, async () => {
        assert.equal(svc.status().active.total, 1);
        throw new Error('agent crashed');
      }),
      /agent crashed/,
    );
    assert.equal(svc.status().active.total, 0, 'the lease is released even when the agent callback throws');

    const occupied = mustAcquire(svc, { agentId: 'hook-c', deviceId: 'device-a' });
    let called = false;
    const denied = await withAdmittedSwarmLease(svc, { agentId: 'hook-d', deviceId: 'device-a' }, async () => {
      called = true;
    });
    assert.equal(denied.admitted, false);
    assert.equal(denied.ran, false);
    assert.equal(denied.release, null);
    assert.equal(called, false, 'the spawn callback is not called when admission is denied');
    assert.equal(denied.decision.reasonCode, 'capacity');
    svc.release(releaseOf(occupied));
  } finally { db.close(); }
});

test('module imports only node:crypto (no network/child-process imports or fetch calls)', () => {
  const source = readFileSync(MODULE_PATH, 'utf8');
  const imports = [...source.matchAll(/^import\s+.*?from\s+['"]([^'"]+)['"];$/gm)].map((match) => match[1]);
  assert.deepEqual(imports, ['node:crypto']);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/XMLHttpRequest|WebSocket|node:http|node:https|node:net|node:tls|node:dgram|child_process/.test(source), false);
});

test('the module stays within an existing migrated schema (no new migration file, no schema_migrations row)', () => {
  const { db, svc } = fixture();
  try {
    const before = db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c;
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'global_swarm_admission_%' ORDER BY name").all().map((r) => r.name);
    assert.deepEqual(tables, ['global_swarm_admission_events', 'global_swarm_admission_leases', 'global_swarm_admission_state']);
    mustAcquire(svc, { agentId: 'schema-1', deviceId: 'device-a' });
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM schema_migrations').get().c, before);
    assert.equal(db.prepare('SELECT name FROM sqlite_master WHERE type = \'table\' AND name = ?').get('global_swarm_admissions'), undefined);
  } finally { db.close(); }
});

test('fresh database without migrated app tables still works (audit mirror is skipped safely)', () => {
  const { db, svc } = fixture({ maxGlobal: 1 }, { migrateDb: false });
  try {
    const a = mustAcquire(svc, { agentId: 'bare-1', deviceId: 'device-a' });
    assert.equal(svc.acquire({ agentId: 'bare-2', deviceId: 'device-a' }).reasonCode, 'capacity');
    assert.equal(svc.release(releaseOf(a)).decision, 'released');
    assert.equal(svc.auditCounts().acquire, 1);
    assert.equal(svc.auditCounts().reject, 1);
    const hasAuditEvents = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'").get();
    assert.equal(hasAuditEvents, undefined);
  } finally { db.close(); }
});

test('deep nesting beyond the default maxDepth is refused; maxDepth is configurable', () => {
  const { db, svc } = fixture({ maxGlobal: 8 });
  try {
    let parent = mustAcquire(svc, { agentId: 'depth-0', deviceId: 'device-a' });
    for (let depth = 1; depth <= 4; depth += 1) {
      parent = mustAcquire(svc, { agentId: `depth-${depth}`, deviceId: 'device-a', parentLeaseId: parent.lease.leaseId });
      assert.equal(parent.lease.depth, depth);
    }
    const over = svc.acquire({ agentId: 'depth-5', deviceId: 'device-a', parentLeaseId: parent.lease.leaseId });
    assert.equal(over.reasonCode, 'max-depth');
    assert.deepEqual(over.details, { depth: 5, maxDepth: 4 });
    assert.equal(svc.status().active.total, 5);
    // Shallow roots are unaffected: deleting nothing, a new root still has depth 0.
    const another = mustAcquire(svc, { agentId: 'root-other', deviceId: 'device-b' });
    assert.equal(another.lease.depth, 0);
  } finally { db.close(); }
});

test('a lease handle has all documented fields and a released parent reports its cascade', () => {
  const { db, svc } = fixture();
  try {
    const a = mustAcquire(svc, { agentId: 'fields-a', deviceId: 'device-a', role: 'specialist', taskId: 'task-77' });
    const lease = a.lease;
    for (const key of ['leaseId', 'agentId', 'deviceId', 'role', 'priority', 'parentId', 'parentLeaseId', 'taskId', 'depth', 'state', 'fencingToken', 'createdAt', 'heartbeatAt', 'expiresAt']) {
      assert.ok(key in lease, `lease has ${key}`);
    }
    assert.equal(lease.agentId, 'fields-a');
    assert.equal(lease.deviceId, 'device-a');
    assert.equal(lease.role, 'specialist');
    assert.equal(lease.taskId, 'task-77');
    assert.equal(lease.product, 'vanthor');
    assert.equal(lease.createdAt, 1_000_000);
    assert.equal(lease.heartbeatAt, 1_000_000);
    assert.equal(lease.expiresAt, 1_000_000 + 120_000);
    assert.equal(lease.endedAt, null);
    assert.equal(lease.endReason, null);
    assert.equal(svc.status().leases[0].role, 'specialist');
    assert.equal(svc.status().leases[0].taskId, 'task-77');
  } finally { db.close(); }
});

test('field aliases (ownerId/device/project) resolve to canonical fields; disagreement is rejected', () => {
  const { db, svc } = fixture({ maxGlobal: 1 });
  try {
    const a = mustAcquire(svc, { ownerId: 'alias-agent', device: 'device-a', project: 'vanthor', taskId: 'alias-task' });
    assert.equal(a.lease.agentId, 'alias-agent');
    assert.equal(a.lease.ownerId, 'alias-agent');
    assert.equal(a.lease.deviceId, 'device-a');
    assert.equal(a.lease.product, 'vanthor');
    assert.equal(a.lease.project, 'vanthor');
    assert.equal(a.lease.taskId, 'alias-task');

    const k = svc.acquire({ agentId: 'alias-kiorly', deviceId: 'device-b', project: 'kiorly' });
    assert.equal(k.admitted, true);
    assert.equal(k.governed, false);
    assert.equal(k.reasonCode, 'out-of-scope');
    assert.equal(svc.status().active.total, 1);

    assert.throws(() => svc.acquire({ agentId: 'x', deviceId: 'device-a', device: 'device-b' }), /disagree/);
    assert.throws(() => svc.acquire({ agentId: 'x', deviceId: 'device-a', product: 'vanthor', project: 'kiorly' }), /disagree/);
    assert.throws(() => svc.acquire({ agentId: 'x', ownerId: 'y', deviceId: 'device-a' }), /disagree/);
  } finally { db.close(); }
});

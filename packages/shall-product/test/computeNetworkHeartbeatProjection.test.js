// W787 P0 stale-heartbeat projection — deterministic, injectable clock/TTL,
// read-only projection (never mutates the stored node row).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ComputeNetworkService, COMPUTE_HEARTBEAT_STALE_MS } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Compute project','greenfield');`);
  return db;
}

const NODE_INPUT = {
  ownerUserId: 'u1', name: 'W787 heartbeat node', os: 'macOS', arch: 'arm64',
  cpuCores: 8, memoryGb: 16, localRuntimes: ['ollama'], installedModels: [], supportedTools: ['tests'],
  availableStorageGb: 50, supportedClassifications: ['project_internal'], maxConcurrentLeases: 3,
};
const T0 = Date.parse('2026-12-25T19:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();

test('W787 heartbeat projection: fresh at the TTL boundary, stale after it, never mutates the DB row, explicit offline/degraded preserved, refresh flips back online, status untouched', () => {
  const db = setup();
  let clock = T0;
  const svc = new ComputeNetworkService(db, { heartbeatStaleMs: 60_000, now: () => clock });
  const n = svc.registerNode(NODE_INPUT);
  assert.equal(n.networkHealth, 'unknown', 'registration starts unknown, never falsely online');
  assert.equal(n.heartbeatStale, false);
  assert.equal(n.heartbeatAgeMs, 0);

  clock = T0 + 5_000;
  let online = svc.heartbeatNode(n.id, { networkHealth: 'online' });
  assert.equal(online.networkHealth, 'online');
  assert.equal(online.reportedNetworkHealth, 'online');
  assert.equal(online.heartbeatStale, false);
  assert.equal(online.heartbeatStatus, 'fresh');
  assert.equal(online.heartbeatAgeMs, 0);
  const storedAfterHeartbeat = db.prepare('SELECT network_health, last_heartbeat_at FROM compute_nodes WHERE id = ?').get(n.id);
  assert.deepEqual({ ...storedAfterHeartbeat }, { network_health: 'online', last_heartbeat_at: iso(T0 + 5_000) });

  // Age exactly TTL => still fresh (stale is age > TTL).
  clock = T0 + 5_000 + 60_000;
  let view = svc.getNode(n.id);
  assert.equal(view.heartbeatAgeMs, 60_000);
  assert.equal(view.heartbeatStale, false);
  assert.equal(view.networkHealth, 'online');

  // One ms past TTL => projected offline, explicit heartbeatStale/age fields, stored row unchanged.
  clock += 1;
  view = svc.getNode(n.id);
  assert.equal(view.heartbeatAgeMs, 60_001);
  assert.equal(view.heartbeatStale, true);
  assert.equal(view.heartbeatStatus, 'stale');
  assert.equal(view.networkHealth, 'offline', 'a stale online heartbeat must never project as online');
  assert.equal(view.reportedNetworkHealth, 'online');
  assert.equal(view.status, 'enrolled', 'status is unchanged by the projection');
  assert.deepEqual({ ...db.prepare('SELECT network_health, last_heartbeat_at FROM compute_nodes WHERE id = ?').get(n.id) }, { ...storedAfterHeartbeat },
    'projection is read-only: a view read must not rewrite the stored row');
  const listed = svc.listNodes({ ownerUserId: 'u1' });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].networkHealth, 'offline');
  assert.equal(listed[0].heartbeatStale, true);

  // Heartbeat refresh flips the projection back to online.
  clock += 10_000;
  online = svc.heartbeatNode(n.id, { networkHealth: 'online' });
  assert.equal(online.networkHealth, 'online');
  assert.equal(online.heartbeatStale, false);
  assert.equal(online.heartbeatAgeMs, 0);

  // Explicit worker/owner-set offline is preserved (fresh heartbeat, still offline).
  const offline = svc.heartbeatNode(n.id, { networkHealth: 'offline' });
  assert.equal(offline.networkHealth, 'offline');
  assert.equal(offline.reportedNetworkHealth, 'offline');
  assert.equal(offline.heartbeatStale, false);
  clock += 61_000;
  assert.equal(svc.getNode(n.id).networkHealth, 'offline', 'explicit offline stays offline when stale');

  // degraded is not online and is preserved unchanged in both fresh and stale states.
  const degradedFresh = svc.heartbeatNode(n.id, { networkHealth: 'degraded' });
  assert.equal(degradedFresh.networkHealth, 'degraded');
  assert.equal(degradedFresh.heartbeatStale, false);
  clock += 61_000;
  const degradedStale = svc.getNode(n.id);
  assert.equal(degradedStale.networkHealth, 'degraded');
  assert.equal(degradedStale.heartbeatStale, true);

  // Node status endpoints are unaffected: pause/revoke still change only status.
  clock = T0 + 300_000;
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  const paused = svc.setNodeStatus(n.id, { status: 'paused' });
  assert.equal(paused.status, 'paused');
  assert.equal(paused.networkHealth, 'online', 'a fresh heartbeat is still online while paused');
  clock += 61_000;
  const pausedStale = svc.getNode(n.id);
  assert.equal(pausedStale.status, 'paused');
  assert.equal(pausedStale.networkHealth, 'offline');
  assert.equal(pausedStale.heartbeatStale, true);
});

test('W787 heartbeat projection: missing/malformed/future-dated timestamps fail closed (offline, heartbeatStale true, heartbeatAgeMs null) and never report online', () => {
  const db = setup();
  let clock = T0;
  const svc = new ComputeNetworkService(db, { heartbeatStaleMs: 60_000, now: () => clock });
  const n = svc.registerNode({ ...NODE_INPUT, name: 'W787 malformed heartbeat node' });
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  const update = db.prepare('UPDATE compute_nodes SET last_heartbeat_at = ? WHERE id = ?');
  for (const [value, label] of [['', 'empty'], ['   ', 'blank'], ['not-a-date', 'malformed'], ['2026-13-45', 'bad date']]) {
    update.run(value, n.id);
    const view = svc.getNode(n.id);
    assert.equal(view.heartbeatStale, true, label);
    assert.equal(view.networkHealth, 'offline', `${label} must not project online`);
    assert.equal(view.reportedNetworkHealth, 'online', `${label} keeps the raw reported value visible`);
    assert.equal(view.heartbeatAgeMs, null, label);
    assert.ok(['missing', 'invalid'].includes(view.heartbeatStatus), label);
    assert.equal(view.status, 'enrolled', label);
  }
  // Future-dated heartbeat beyond the allowed skew fails closed.
  update.run(iso(clock + 120_000), n.id);
  const future = svc.getNode(n.id);
  assert.equal(future.heartbeatStale, true);
  assert.equal(future.networkHealth, 'offline');
  assert.equal(future.heartbeatAgeMs, null);
  assert.equal(future.heartbeatStatus, 'invalid');
  // A small clock-skew heartbeat within the 60s allowance remains fresh.
  update.run(iso(clock + 5_000), n.id);
  assert.equal(svc.getNode(n.id).heartbeatStale, false);
  assert.equal(svc.getNode(n.id).networkHealth, 'online');
  // A revoked node's heartbeat is rejected by the existing path (status untouched by projection).
  update.run(iso(clock), n.id);
  svc.setNodeStatus(n.id, { status: 'revoked' });
  assert.throws(() => svc.heartbeatNode(n.id, { networkHealth: 'online' }), /revoked compute node/);
  assert.equal(svc.getNode(n.id).status, 'revoked');
});

test('W787 heartbeat projection: injectable TTL/clock are validated; stale nodes still cannot acquire leases and a heartbeat refresh restores eligibility', () => {
  const db = setup();
  let clock = T0;
  const svc = new ComputeNetworkService(db, { heartbeatStaleMs: 1_000, now: () => clock });
  const n = svc.registerNode(NODE_INPUT);
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  assert.ok(svc.acquireLease(n.id, { projectId: 'p1', workerId: 'w1', taskRef: 't1', ttlSeconds: 60 }).id);
  clock += 1_001;
  assert.equal(svc.getNode(n.id).heartbeatStale, true);
  assert.throws(() => svc.acquireLease(n.id, { projectId: 'p1', workerId: 'w2', taskRef: 't2' }), /heartbeat is stale/);
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  assert.equal(svc.getNode(n.id).heartbeatStale, false);
  assert.ok(svc.acquireLease(n.id, { projectId: 'p1', workerId: 'w2', taskRef: 't2', ttlSeconds: 60 }).id);
  assert.equal(COMPUTE_HEARTBEAT_STALE_MS, 5 * 60 * 1000);
  assert.equal(new ComputeNetworkService(db).heartbeatStaleMs, COMPUTE_HEARTBEAT_STALE_MS);
  for (const bad of [0, -1, NaN, Infinity, '5']) {
    assert.throws(() => new ComputeNetworkService(db, { heartbeatStaleMs: bad }), /heartbeatStaleMs must be a positive finite number/);
  }
  assert.throws(() => new ComputeNetworkService(db, { now: 'not-a-function' }), /now must be a function/);
  assert.throws(() => new ComputeNetworkService(db, { now: () => NaN }).getNode(n.id), /clock returned an invalid time/);
});

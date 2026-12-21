import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ComputeNetworkService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:'); migrate(db);
  db.exec(`INSERT INTO tenants (id,slug,name) VALUES ('t1','personal','Personal');
    INSERT INTO users (id,tenant_id,email,display_name,role) VALUES ('u1','t1','owner@synthetic.invalid','Owner','org_owner');
    INSERT INTO organizations (id,tenant_id,name) VALUES ('o1','t1','Org');
    INSERT INTO org_members (org_id,user_id,org_role) VALUES ('o1','u1','org_owner');
    INSERT INTO workspaces (id,org_id,name) VALUES ('w1','o1','Workspace');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p1','w1','Compute project','greenfield');
    INSERT INTO projects (id,workspace_id,name,kind) VALUES ('p2','w1','Other project','greenfield');`);
  return db;
}
const nodeInput = { ownerUserId: 'u1', name: 'MacBook Pro synthetic node', os: 'macOS', arch: 'arm64', cpuCores: 12, memoryGb: 32, gpu: 'Apple Silicon', localRuntimes: ['ollama'], installedModels: ['qwen3-coder:30b'], supportedTools: ['tests','git'], availableStorageGb: 120, supportedClassifications: ['project_internal','local_only'], executionPermissions: { git: 'read' }, maxConcurrentLeases: 1 };

test('compute nodes advertise capabilities, enforce heartbeat/classification/capacity, and keep workers separate from remote devices', () => {
  const svc = new ComputeNetworkService(setup());
  const n = svc.registerNode(nodeInput);
  assert.equal(n.ownerUserId, 'u1'); assert.equal(n.os, 'macOS'); assert.deepEqual(n.localRuntimes, ['ollama']); assert.equal(n.maxConcurrentLeases, 1);
  assert.throws(() => svc.registerNode(nodeInput), /name already exists/);
  assert.throws(() => svc.registerNode({ ...nodeInput, name: 'Bad cap', maxConcurrentLeases: 100 }), /maxConcurrentLeases/);
  assert.throws(() => svc.registerNode({ ...nodeInput, name: 'Bad user', ownerUserId: 'missing' }), /owner user not found/);
  const online = svc.heartbeatNode(n.id, { networkHealth: 'online', availableStorageGb: 100 });
  assert.equal(online.networkHealth, 'online');
  const lease = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-1', taskRef: 'task-1', classification: 'project_internal', ttlSeconds: 60 });
  assert.equal(lease.status, 'active'); assert.equal(lease.workerId, 'worker-1'); assert.equal(lease.projectId, 'p1');
  assert.throws(() => svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-2', taskRef: 'task-2' }), /active lease capacity/);
  assert.throws(() => svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-1', taskRef: 'task-3', classification: 'secret' }), /classification/);
  assert.throws(() => svc.renewLease(lease.id, { workerId: 'other-worker' }), /does not hold/);
  const renewed = svc.renewLease(lease.id, { workerId: 'worker-1', ttlSeconds: 120 });
  assert.equal(renewed.status, 'active'); assert.ok(Date.parse(renewed.leaseExpiresAt) > Date.parse(lease.leaseExpiresAt));
  assert.throws(() => svc.releaseLease(lease.id, { workerId: 'other-worker' }), /does not hold/);
  assert.equal(svc.releaseLease(lease.id, { workerId: 'worker-1', status: 'completed' }).status, 'completed');
  assert.equal(svc.listLeases({ projectId: 'p2' }).length, 0);
  assert.match(svc.summary().note, /no task execution is started by a lease record/);
  assert.equal(svc.getNode(n.id).ownerUserId, 'u1');
  assert.equal(svc.listNodes({ ownerUserId: 'u1' }).length, 1);
});

test('compute lease expiry, stale heartbeats, pause/revoke and recovery never duplicate ownership', () => {
  const db = setup(); const svc = new ComputeNetworkService(db);
  const n = svc.registerNode({ ...nodeInput, name: 'Recovery node' });
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  const a = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-a', taskRef: 'task-a', ttlSeconds: 60 });
  db.prepare("UPDATE compute_leases SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(a.id);
  assert.equal(svc.recoverExpiredLeases().recovered, 1);
  assert.equal(svc.listLeases({ nodeId: n.id, status: 'expired' }).length, 1);
  assert.throws(() => svc.renewLease(a.id, { ttlSeconds: 60 }), /lease is expired/);
  const b = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-b', taskRef: 'task-b', ttlSeconds: 60 });
  db.prepare("UPDATE compute_nodes SET last_heartbeat_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(n.id);
  assert.throws(() => svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-c', taskRef: 'task-c' }), /heartbeat is stale/);
  svc.heartbeatNode(n.id, { networkHealth: 'offline' });
  assert.throws(() => svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-c', taskRef: 'task-c' }), /offline/);
  svc.heartbeatNode(n.id, { networkHealth: 'degraded' });
  const paused = svc.setNodeStatus(n.id, { status: 'paused' });
  assert.equal(paused.status, 'paused'); assert.equal(svc.listLeases({ nodeId: n.id, status: 'expired' }).length, 2);
  assert.throws(() => svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-c', taskRef: 'task-c' }), /cannot acquire work/);
  assert.equal(svc.setNodeStatus(n.id, { status: 'revoked' }).status, 'revoked');
  assert.throws(() => svc.heartbeatNode(n.id, { networkHealth: 'online' }), /revoked compute node/);
  assert.throws(() => svc.setNodeStatus('missing', { status: 'paused' }), /not found/);
  assert.equal(svc.listNodes({ ownerUserId: 'u1' }).length, 1);
});

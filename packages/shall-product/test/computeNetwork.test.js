import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { ComputeNetworkService, DEFAULT_WORKER_TOKEN_MAX_AGE_MS } from '../src/index.js';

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

test('lease claim requires configured worker auth, bound worker, active unexpired lease and fresh heartbeat; repeat claims are idempotent', () => {
  const db = setup(); const svc = new ComputeNetworkService(db);
  const n = svc.registerNode({ ...nodeInput, name: 'Claim node' }); const token = n.workerToken;
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  const a = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-1', taskRef: 'task-a', classification: 'project_internal', ttlSeconds: 300 });
  assert.throws(() => svc.claimLease('missing', { workerId: 'worker-1', workerToken: token }), /compute lease not found/);
  assert.throws(() => svc.claimLease(a.id, { workerId: 'worker-1' }), /token is missing or invalid/);
  assert.throws(() => svc.claimLease(a.id, { workerId: 'worker-1', workerToken: 'wt_wrong' }), /token is missing or invalid/);
  assert.throws(() => svc.claimLease(a.id, { workerId: 'worker-other', workerToken: token }), /does not hold this lease/);
  const other = svc.registerNode({ ...nodeInput, name: 'Other token node' });
  assert.throws(() => svc.claimLease(a.id, { workerId: 'worker-1', workerToken: other.workerToken }), /token is missing or invalid/);
  const claim = svc.claimLease(a.id, { workerId: 'worker-1', workerToken: token });
  assert.equal(claim.id, `cnclaim_${a.id}`); assert.equal(claim.leaseId, a.id); assert.equal(claim.nodeId, n.id);
  assert.equal(claim.projectId, 'p1'); assert.equal(claim.taskRef, 'task-a'); assert.equal(claim.workerId, 'worker-1'); assert.ok(claim.claimedAt);
  assert.equal(claim.execution.mode, 'worker_reported_only'); assert.equal(claim.execution.coordinatorExecutes, false); assert.equal(claim.execution.workerExecutesLocally, true);
  assert.deepEqual(claim.execution.outcomes, ['succeeded','failed','cancelled']); assert.equal(claim.execution.limits.summaryMaxChars, 4000);
  const claimCount = () => db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action = 'compute.lease_claim'").get().c;
  assert.equal(claimCount(), 1);
  assert.deepEqual(svc.claimLease(a.id, { workerId: 'worker-1', workerToken: token }), claim);
  assert.deepEqual(svc.getLeaseClaim(a.id), claim); assert.equal(claimCount(), 1); assert.equal(svc.getLeaseClaim('missing'), null);
  // Legacy no-hash nodes get no new-style claim/receipt bypass; rotation configures auth.
  db.prepare('UPDATE compute_nodes SET worker_token_hash = NULL WHERE id = ?').run(other.id);
  svc.heartbeatNode(other.id, { networkHealth: 'online' });
  const legacyLease = svc.acquireLease(other.id, { projectId: 'p1', workerId: 'legacy-worker', taskRef: 'legacy-task', ttlSeconds: 300 });
  assert.throws(() => svc.claimLease(legacyLease.id, { workerId: 'legacy-worker', workerToken: 'anything' }), /auth is required/);
  assert.equal(svc.getLeaseClaim(legacyLease.id), null);
  const rotated = svc.rotateNodeToken(other.id);
  assert.equal(svc.claimLease(legacyLease.id, { workerId: 'legacy-worker', workerToken: rotated.workerToken }).workerId, 'legacy-worker');
  // Release, stale heartbeat and expiry paths still gate the first claim.
  svc.releaseLease(a.id, { workerId: 'worker-1', status: 'completed' });
  const b = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-2', taskRef: 'task-b', ttlSeconds: 300 });
  db.prepare("UPDATE compute_nodes SET last_heartbeat_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(n.id);
  assert.throws(() => svc.claimLease(b.id, { workerId: 'worker-2', workerToken: token }), /heartbeat is stale/);
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  svc.releaseLease(b.id, { workerId: 'worker-2', status: 'released' });
  assert.throws(() => svc.claimLease(b.id, { workerId: 'worker-2', workerToken: token }), /only active leases can be claimed/);
  assert.equal(svc.getLeaseClaim(b.id), null);
  const c = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-3', taskRef: 'task-c', ttlSeconds: 300 });
  db.prepare("UPDATE compute_nodes SET last_heartbeat_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(n.id);
  assert.throws(() => svc.claimLease(c.id, { workerId: 'worker-3', workerToken: token }), /heartbeat is stale/);
  assert.equal(svc.getLeaseClaim(c.id), null);
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  db.prepare("UPDATE compute_leases SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(c.id);
  assert.throws(() => svc.claimLease(c.id, { workerId: 'worker-3', workerToken: token }), /lease expired/);
  assert.equal(svc.getLease(c.id).status, 'expired'); assert.equal(svc.getLeaseClaim(c.id), null);
});

test('worker execution receipts validate input, transition the lease, persist evidence and remain immutable/idempotent', () => {
  const db = setup(); const svc = new ComputeNetworkService(db);
  const n = svc.registerNode({ ...nodeInput, name: 'Receipt node' }); const token = n.workerToken;
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  const lease = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-1', taskRef: 'task-1', classification: 'project_internal', ttlSeconds: 300 });
  const base = { workerId: 'worker-1', workerToken: token, outcome: 'succeeded', summary: 'Unit tests passed on the worker.', evidence: ['test: node --test passed', 'test: node --test passed', 'report: local evidence file'], artifactRefs: ['reports/local-test.log'], startedAt: '2026-12-21T10:00:00.000Z', finishedAt: '2026-12-21T10:05:00.000Z' };
  assert.throws(() => svc.submitLeaseReceipt('missing', base), /compute lease not found/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, base), /must be claimed/);
  const claim = svc.claimLease(lease.id, { workerId: 'worker-1', workerToken: token });
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, workerToken: 'wt_wrong' }), /token is missing or invalid/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, workerId: 'worker-other' }), /does not hold this lease/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, outcome: 'done' }), /outcome must be one of/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, summary: '   ' }), /summary must be text/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, summary: 'x'.repeat(4001) }), /summary must be text/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, evidence: 'not-an-array' }), /evidence/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, evidence: [''] }), /evidence/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, evidence: ['x'.repeat(1001)] }), /evidence/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, evidence: Array.from({ length: 51 }, (_, i) => `e${i}`) }), /evidence/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, artifactRefs: [42] }), /artifactRefs/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, artifactRefs: Array.from({ length: 101 }, (_, i) => `a${i}`) }), /artifactRefs/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, startedAt: 'not-a-date' }), /startedAt must be an ISO-8601 timestamp/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, finishedAt: '2026-12-21T09:59:00.000Z' }), /finishedAt must not be before startedAt/);
  assert.equal(svc.getLease(lease.id).status, 'active'); assert.equal(svc.getLeaseReceipt(lease.id), null);
  const receipt = svc.submitLeaseReceipt(lease.id, base);
  assert.equal(receipt.id, `cnreceipt_${lease.id}`); assert.equal(receipt.leaseId, lease.id); assert.equal(receipt.workerId, 'worker-1');
  assert.equal(receipt.taskRef, 'task-1'); assert.equal(receipt.projectId, 'p1'); assert.equal(receipt.claimId, claim.id);
  assert.equal(receipt.outcome, 'succeeded'); assert.equal(receipt.leaseStatusAfter, 'completed'); assert.match(receipt.fingerprint, /^[0-9a-f]{64}$/);
  assert.deepEqual(receipt.evidence, ['test: node --test passed', 'report: local evidence file']);
  assert.deepEqual(receipt.artifactRefs, ['reports/local-test.log']); assert.equal(receipt.startedAt, '2026-12-21T10:00:00.000Z'); assert.equal(receipt.finishedAt, '2026-12-21T10:05:00.000Z');
  assert.ok(receipt.recordedAt);
  const completed = svc.getLease(lease.id); assert.equal(completed.status, 'completed'); assert.equal(completed.updatedAt, receipt.recordedAt);
  assert.deepEqual(svc.getLeaseReceipt(lease.id), receipt);
  const receiptCount = () => db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action = 'compute.lease_receipt'").get().c;
  assert.equal(receiptCount(), 1);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action = 'compute.lease_receipt' AND project_id = 'p1'").get().c, 1);
  assert.deepEqual(svc.submitLeaseReceipt(lease.id, { ...base }), receipt);
  assert.equal(receiptCount(), 1); assert.equal(svc.getLease(lease.id).updatedAt, receipt.recordedAt);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, outcome: 'failed' }), /different execution receipt is already recorded/);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, { ...base, summary: 'A different summary.' }), /different execution receipt is already recorded/);
  assert.equal(svc.listLeaseReceipts({ projectId: 'p1' }).length, 1); assert.equal(svc.listLeaseReceipts({ projectId: 'p2' }).length, 0);
  assert.equal(svc.listLeaseReceipts({ nodeId: n.id, outcome: 'succeeded' }).length, 1); assert.equal(svc.listLeaseReceipts({ outcome: 'failed' }).length, 0);
  assert.throws(() => svc.listLeaseReceipts({ outcome: 'other' }), /outcome must be one of/); assert.throws(() => svc.listLeaseReceipts({ limit: 0 }), /limit/);
  // Replay still requires the current worker token; rotation invalidates the old token and allows the new one.
  const rotated = svc.rotateNodeToken(n.id);
  assert.throws(() => svc.submitLeaseReceipt(lease.id, base), /token is missing or invalid/);
  assert.deepEqual(svc.submitLeaseReceipt(lease.id, { ...base, workerToken: rotated.workerToken }), receipt);
  assert.deepEqual(svc.claimLease(lease.id, { workerId: 'worker-1', workerToken: rotated.workerToken }), claim);
  assert.throws(() => svc.releaseLease(lease.id, { workerId: 'worker-1', status: 'released' }), /only active leases can be released/);
  const summary = svc.summary(); assert.equal(summary.receipts, 1); assert.deepEqual(summary.byReceiptOutcome, { succeeded: 1 });
  assert.match(summary.note, /no task execution is started by a lease record/);
});

test('failed/cancelled receipts release capacity, late receipts cannot complete expired leases, and legacy or cross-node tokens cannot bypass auth', () => {
  const db = setup(); const svc = new ComputeNetworkService(db);
  const n = svc.registerNode({ ...nodeInput, name: 'Outcome node' }); const token = n.workerToken;
  svc.heartbeatNode(n.id, { networkHealth: 'online' });
  const failed = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-1', taskRef: 'task-fail', ttlSeconds: 300 });
  svc.claimLease(failed.id, { workerId: 'worker-1', workerToken: token });
  const failedReceipt = svc.submitLeaseReceipt(failed.id, { workerId: 'worker-1', workerToken: token, outcome: 'failed', summary: 'Tests failed; no retry attempted on the coordinator.', evidence: ['exit: failed'] });
  assert.equal(failedReceipt.leaseStatusAfter, 'released'); assert.equal(svc.getLease(failed.id).status, 'released');
  assert.equal(svc.listLeases({ nodeId: n.id, status: 'active' }).length, 0); assert.equal(svc.summary().activeLeases, 0);
  const cancelled = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-2', taskRef: 'task-cancel', ttlSeconds: 300 });
  svc.claimLease(cancelled.id, { workerId: 'worker-2', workerToken: token });
  const cancelledReceipt = svc.submitLeaseReceipt(cancelled.id, { workerId: 'worker-2', workerToken: token, outcome: 'cancelled', summary: 'Cancelled by the worker before completion.' });
  assert.equal(cancelledReceipt.leaseStatusAfter, 'released'); assert.equal(svc.getLease(cancelled.id).status, 'released');
  const late = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-3', taskRef: 'task-late', ttlSeconds: 300 });
  assert.throws(() => svc.submitLeaseReceipt(late.id, { workerId: 'worker-3', workerToken: token, outcome: 'succeeded', summary: 'No claim.' }), /must be claimed/);
  svc.claimLease(late.id, { workerId: 'worker-3', workerToken: token });
  db.prepare("UPDATE compute_leases SET lease_expires_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(late.id);
  assert.throws(() => svc.submitLeaseReceipt(late.id, { workerId: 'worker-3', workerToken: token, outcome: 'succeeded', summary: 'Too late.' }), /lease expired/);
  assert.equal(svc.getLease(late.id).status, 'expired'); assert.equal(svc.getLeaseReceipt(late.id), null);
  assert.equal(db.prepare("SELECT COUNT(*) c FROM audit_events WHERE action = 'compute.lease_receipt'").get().c, 2);
  const released = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-4', taskRef: 'task-released', ttlSeconds: 300 });
  svc.releaseLease(released.id, { workerId: 'worker-4', status: 'released' });
  assert.throws(() => svc.submitLeaseReceipt(released.id, { workerId: 'worker-4', workerToken: token, outcome: 'succeeded', summary: 'Released before claim.' }), /must be claimed/);
  // Legacy nodes without a worker token hash are refused at the new boundary.
  const legacy = svc.registerNode({ ...nodeInput, name: 'Legacy no hash node' }); const legacyToken = legacy.workerToken;
  db.prepare('UPDATE compute_nodes SET worker_token_hash = NULL WHERE id = ?').run(legacy.id);
  svc.heartbeatNode(legacy.id, { networkHealth: 'online' });
  const legacyLease = svc.acquireLease(legacy.id, { projectId: 'p1', workerId: 'legacy-worker', taskRef: 'legacy-task', ttlSeconds: 300 });
  assert.throws(() => svc.claimLease(legacyLease.id, { workerId: 'legacy-worker', workerToken: legacyToken }), /auth is required/);
  assert.throws(() => svc.submitLeaseReceipt(legacyLease.id, { workerId: 'legacy-worker', workerToken: legacyToken, outcome: 'succeeded', summary: 'No.' }), /auth is required/);
  assert.equal(svc.getLeaseClaim(legacyLease.id), null); assert.equal(svc.getLeaseReceipt(legacyLease.id), null);
  svc.setNodeStatus(legacy.id, { status: 'paused' });
  // A second node's token cannot authorize this node's claim or receipt.
  const n2 = svc.registerNode({ ...nodeInput, name: 'Second token node' });
  const owned = svc.acquireLease(n.id, { projectId: 'p1', workerId: 'worker-5', taskRef: 'task-owned', ttlSeconds: 300 });
  assert.throws(() => svc.claimLease(owned.id, { workerId: 'worker-5', workerToken: n2.workerToken }), /token is missing or invalid/);
  svc.claimLease(owned.id, { workerId: 'worker-5', workerToken: token });
  assert.throws(() => svc.submitLeaseReceipt(owned.id, { workerId: 'worker-5', workerToken: n2.workerToken, outcome: 'succeeded', summary: 'Cross node token.' }), /token is missing or invalid/);
  assert.equal(svc.submitLeaseReceipt(owned.id, { workerId: 'worker-5', workerToken: token, outcome: 'succeeded', summary: 'Owned work finished.' }).outcome, 'succeeded');
  const summary = svc.summary(); assert.equal(summary.receipts, 3); assert.deepEqual(summary.byReceiptOutcome, { failed: 1, cancelled: 1, succeeded: 1 }); assert.equal(summary.activeLeases, 0);
  assert.equal(svc.listLeaseReceipts({ nodeId: n.id }).length, 3); assert.equal(svc.listLeaseReceipts({ limit: 1 }).length, 1);
});

test('worker token verification fails closed for null, empty and malformed hashes; rotation restores access with bounded issued/expires metadata', () => {
  const db = setup(); const svc = new ComputeNetworkService(db);
  assert.equal(svc.workerTokenMaxAgeMs, DEFAULT_WORKER_TOKEN_MAX_AGE_MS);
  assert.equal(DEFAULT_WORKER_TOKEN_MAX_AGE_MS, 30 * 24 * 60 * 60 * 1000);
  const n = svc.registerNode(nodeInput);
  assert.equal(svc.verifyNodeToken(n.id, n.workerToken), true);
  assert.equal(svc.verifyNodeToken(n.id, 'wt_wrong'), false);
  assert.equal(svc.verifyNodeToken(n.id, ''), false);
  assert.equal(svc.verifyNodeToken('missing', n.workerToken), false);
  assert.ok(Number.isFinite(Date.parse(n.workerTokenIssuedAt)));
  assert.ok(Number.isFinite(Date.parse(n.workerTokenExpiresAt)));
  assert.equal(Date.parse(n.workerTokenExpiresAt) - Date.parse(n.workerTokenIssuedAt), svc.workerTokenMaxAgeMs);
  for (const bad of [null, '', 'not-a-hash', 'a'.repeat(63), 'g'.repeat(64), 'A'.repeat(64)]) {
    db.prepare('UPDATE compute_nodes SET worker_token_hash = ? WHERE id = ?').run(bad, n.id);
    assert.equal(svc.verifyNodeToken(n.id, n.workerToken), false, `stored hash ${String(bad).slice(0, 12)} must fail closed`);
    assert.equal(svc.verifyNodeToken(n.id, String(bad)), false);
    assert.equal(svc.getNode(n.id).workerAuthConfigured, false);
  }
  const rotated = svc.rotateNodeToken(n.id);
  assert.equal(svc.getNode(n.id).workerAuthConfigured, true);
  assert.equal(svc.verifyNodeToken(n.id, rotated.workerToken), true);
  assert.equal(svc.verifyNodeToken(n.id, n.workerToken), false);
  assert.ok(Number.isFinite(Date.parse(rotated.workerTokenExpiresAt)));
  db.prepare('UPDATE compute_nodes SET worker_token_issued_at = NULL WHERE id = ?').run(n.id);
  assert.equal(svc.verifyNodeToken(n.id, rotated.workerToken), false, 'missing legacy issued-at metadata must refuse');
  assert.equal(svc.getNode(n.id).workerTokenExpiresAt, null);
});

test('worker token max age is finite and bounded: expired and future-issued tokens refuse; invalid options throw', () => {
  const db = setup(); const svc = new ComputeNetworkService(db, { workerTokenMaxAgeMs: 60_000 });
  const n = svc.registerNode(nodeInput);
  assert.equal(svc.verifyNodeToken(n.id, n.workerToken), true);
  db.prepare('UPDATE compute_nodes SET worker_token_issued_at = ? WHERE id = ?').run(new Date(Date.now() - 60_001).toISOString(), n.id);
  assert.equal(svc.verifyNodeToken(n.id, n.workerToken), false, 'expired token refused');
  const rotated = svc.rotateNodeToken(n.id);
  assert.equal(svc.verifyNodeToken(n.id, rotated.workerToken), true);
  db.prepare('UPDATE compute_nodes SET worker_token_issued_at = ? WHERE id = ?').run(new Date(Date.now() + 60_000).toISOString(), n.id);
  assert.equal(svc.verifyNodeToken(n.id, rotated.workerToken), false, 'future-issued token refused');
  for (const bad of [null, Number.NaN, 0, -1, 1.5, 365 * 24 * 60 * 60 * 1000 + 1, Infinity]) {
    assert.throws(() => new ComputeNetworkService(db, { workerTokenMaxAgeMs: bad }), /workerTokenMaxAgeMs must be a positive integer/);
  }
  assert.doesNotThrow(() => new ComputeNetworkService(db));
});

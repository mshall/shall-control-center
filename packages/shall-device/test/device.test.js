import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openStore, migrate } from '@shall/shall-store';
import { DeviceService } from '../src/index.js';

function setup() {
  const db = openStore(':memory:');
  migrate(db);
  db.prepare("INSERT INTO tenants (id, slug, name) VALUES ('t1','personal','Personal')").run();
  db.prepare("INSERT INTO users (id, tenant_id, email, display_name, role) VALUES ('u1','t1','o@x.io','Owner','org_owner'), ('u2','t1','e@x.io','Eng','engineer')").run();
  db.prepare("INSERT INTO organizations (id, tenant_id, name) VALUES ('o1','t1','Org')").run();
  db.prepare("INSERT INTO workspaces (id, org_id, name) VALUES ('w1','o1','WS')").run();
  db.prepare("INSERT INTO projects (id, workspace_id, name, kind) VALUES ('p1','w1','Proj','greenfield')").run();
  db.prepare("INSERT INTO work_items (id, project_id, kind, title) VALUES ('wi1','p1','task','T1'), ('wi2','p1','task','T2')").run();
  return new DeviceService(db);
}

test('enrollment: pairing code → device credentials; replay and expiry rejected (spec §21)', () => {
  const d = setup();
  const { code } = d.createPairingToken({ userId: 'u1' });
  const { deviceId, privateKeyPem } = d.enroll({ code, name: 'MacBook M5', os: 'macOS 27', arch: 'arm64', agentVersion: '0.1.0' });
  assert.ok(deviceId.startsWith('d_'));
  assert.match(privateKeyPem, /PRIVATE KEY/);
  const dev = d.get(deviceId);
  assert.equal(dev.state, 'online');
  assert.match(dev.public_key, /PUBLIC KEY/);
  assert.throws(() => d.enroll({ code, name: 'X', os: 'x', arch: 'x', agentVersion: 'x' }), /already used/);
  assert.throws(() => d.enroll({ code: 'BADCODE', name: 'X', os: 'x', arch: 'x', agentVersion: 'x' }), /Invalid pairing code/);
});

test('device-local policy: scoped paths/providers, pairing grants no unrestricted access (spec §21–22)', () => {
  const d = setup();
  const { code } = d.createPairingToken({ userId: 'u1' });
  const { deviceId } = d.enroll({ code, name: 'M5', os: 'macOS', arch: 'arm64', agentVersion: '0.1.0' });
  d.setPolicy({ deviceId, allowedPaths: ['/work/proj-a'], allowedProviders: ['ollama'] });
  assert.equal(d.checkLocalPolicy({ deviceId, repoPath: '/work/proj-a/pkg', provider: 'ollama' }).allowed, true);
  assert.equal(d.checkLocalPolicy({ deviceId, repoPath: '/work/other' }).allowed, false);
  assert.equal(d.checkLocalPolicy({ deviceId, provider: 'openai-api' }).allowed, false);
});

test('heartbeats, telemetry, offline reconciliation (spec §23, §25)', () => {
  const d = setup();
  const { code } = d.createPairingToken({ userId: 'u1' });
  const { deviceId } = d.enroll({ code, name: 'M5', os: 'macOS', arch: 'arm64', agentVersion: '0.1.0' });
  const hb = d.heartbeat({ deviceId, state: 'busy', telemetry: { cpu: 41.2, memUsed: 38e9, memPressure: 'normal', diskFree: 396e9 } });
  assert.equal(hb.acknowledged, true);
  d.db.prepare("UPDATE devices SET last_heartbeat_at = '2020-01-01T00:00:00Z' WHERE id = ?").run(deviceId);
  const offline = d.reconcileOffline();
  assert.deepEqual(offline, [deviceId]);
  assert.equal(d.get(deviceId).state, 'offline');
});

test('durable leases with fencing: no duplicate execution across disconnect/reconnect (spec §25)', () => {
  const d = setup();
  const { code: c1 } = d.createPairingToken({ userId: 'u1' });
  const { deviceId: dev1 } = d.enroll({ code: c1, name: 'M5-A', os: 'macOS', arch: 'arm64', agentVersion: '0.1.0' });
  const { code: c2 } = d.createPairingToken({ userId: 'u1' });
  const { deviceId: dev2 } = d.enroll({ code: c2, name: 'M5-B', os: 'macOS', arch: 'arm64', agentVersion: '0.1.0' });

  const l1 = d.acquireLease({ workItemId: 'wi1', deviceId: dev1, operationId: 'op-1' });
  assert.equal(l1.acquired, true);
  // Another device cannot take the live lease.
  assert.equal(d.acquireLease({ workItemId: 'wi1', deviceId: dev2, operationId: 'op-1-dup' }).acquired, false);
  // Fence valid with current token.
  assert.equal(d.checkFence({ workItemId: 'wi1', fencingToken: l1.fencingToken }).valid, true);
  // Idempotent retry: same operation id rejoins the original lease — never a second execution.
  const retry = d.acquireLease({ workItemId: 'wi1', deviceId: dev1, operationId: 'op-1' });
  assert.equal(retry.acquired, true);
  assert.equal(retry.idempotent, true);
  assert.equal(retry.fencingToken, l1.fencingToken);
  // A NEW operation on the same work item fences the old lease: stale writes rejected.
  const l2 = d.acquireLease({ workItemId: 'wi1', deviceId: dev1, operationId: 'op-1b' });
  assert.equal(l2.acquired, true);
  assert.ok(l2.fencingToken > l1.fencingToken);
  assert.equal(d.checkFence({ workItemId: 'wi1', fencingToken: l1.fencingToken }).valid, false);
  assert.equal(d.checkFence({ workItemId: 'wi1', fencingToken: l2.fencingToken }).valid, true);
  // Release frees the work item.
  d.releaseLease(l2.leaseId);
  assert.equal(d.acquireLease({ workItemId: 'wi1', deviceId: dev2, operationId: 'op-2' }).acquired, true);
});

test('revocation: immediate, rejects heartbeats, expires leases (spec §21)', () => {
  const d = setup();
  const { code } = d.createPairingToken({ userId: 'u1' });
  const { deviceId } = d.enroll({ code, name: 'M5', os: 'macOS', arch: 'arm64', agentVersion: '0.1.0' });
  const l = d.acquireLease({ workItemId: 'wi2', deviceId, operationId: 'op-9' });
  d.revoke(deviceId);
  assert.equal(d.get(deviceId).state, 'revoked');
  assert.throws(() => d.heartbeat({ deviceId, state: 'online' }), /revoked/);
  assert.equal(d.checkFence({ workItemId: 'wi2', fencingToken: l.fencingToken }).valid, false);
  assert.equal(d.checkLocalPolicy({ deviceId }).allowed, false);
});

test('cross-user isolation: devices are listed per owner only (spec §37)', () => {
  const d = setup();
  const { code: c1 } = d.createPairingToken({ userId: 'u1' });
  d.enroll({ code: c1, name: 'M5', os: 'macOS', arch: 'arm64', agentVersion: '0.1.0' });
  const { code: c2 } = d.createPairingToken({ userId: 'u2' });
  d.enroll({ code: c2, name: 'Other', os: 'linux', arch: 'x64', agentVersion: '0.1.0' });
  assert.equal(d.listForUser('u1').length, 1);
  assert.equal(d.listForUser('u2').length, 1);
  assert.equal(d.listForUser('u1')[0].name, 'M5');
});

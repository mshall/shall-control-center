// W787 P0 stale-heartbeat projection over the real HTTP surface:
// GET /api/v1/compute/nodes (list) and GET /api/v1/compute/nodes/:id (view).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/app.js';

async function req(app, method, path, { body, headers: extra } = {}) {
  const headers = { ...(extra ?? {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await app.request(`http://localhost${path}`, {
    method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json };
}

test('W787 HTTP: GET /api/v1/compute/nodes and GET /api/v1/compute/nodes/:id project a stale online heartbeat as offline/heartbeatStale and flip back online after a heartbeat (status unchanged)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shall-w787-heartbeat-http-'));
  const runtime = createApp({ dbPath: join(dir, 'w787-heartbeat.db'), dataDir: dir, autoStartScheduler: false });
  try {
    const ownerId = runtime.bootstrap.owner.id;
    const created = runtime.computeNetwork.registerNode({
      ownerUserId: ownerId, name: 'W787 HTTP heartbeat node', os: 'macOS', arch: 'arm64',
      cpuCores: 8, memoryGb: 16, supportedClassifications: ['project_internal'], maxConcurrentLeases: 2,
    });
    const nodeId = created.id;
    const token = created.workerToken;
    const workerHeaders = { 'x-compute-worker-token': token };

    // Fresh online via the real worker heartbeat endpoint.
    const beat = await req(runtime.app, 'POST', `/api/v1/compute/nodes/${nodeId}/heartbeat`, { body: { networkHealth: 'online' }, headers: workerHeaders });
    assert.equal(beat.status, 200);
    assert.equal(beat.body.networkHealth, 'online');
    assert.equal(beat.body.heartbeatStale, false);
    assert.ok(Number.isFinite(beat.body.heartbeatAgeMs) && beat.body.heartbeatAgeMs >= 0 && beat.body.heartbeatAgeMs < 5000,
      `fresh heartbeat age must be a small non-negative number, got ${beat.body.heartbeatAgeMs}`);

    // Simulate the real observed stale row: network_health stays online, heartbeat is >25min old.
    const staleAt = new Date(Date.now() - 30 * 60 * 1000).toISOString();
    runtime.db.prepare('UPDATE compute_nodes SET last_heartbeat_at = ? WHERE id = ?').run(staleAt, nodeId);

    const list = await req(runtime.app, 'GET', '/api/v1/compute/nodes');
    assert.equal(list.status, 200);
    assert.equal(list.body.nodes.length, 1);
    const listed = list.body.nodes[0];
    assert.equal(listed.id, nodeId);
    assert.equal(listed.networkHealth, 'offline', 'stale online must never be projected online');
    assert.equal(listed.reportedNetworkHealth, 'online');
    assert.equal(listed.heartbeatStale, true);
    assert.equal(listed.heartbeatStatus, 'stale');
    assert.ok(listed.heartbeatAgeMs >= 30 * 60 * 1000);
    assert.equal(listed.lastHeartbeatAt, staleAt);
    assert.equal(listed.status, 'enrolled', 'status is unchanged by the projection');

    const view = await req(runtime.app, 'GET', `/api/v1/compute/nodes/${nodeId}`);
    assert.equal(view.status, 200);
    assert.equal(view.body.networkHealth, 'offline');
    assert.equal(view.body.heartbeatStale, true);
    assert.equal(view.body.reportedNetworkHealth, 'online');

    assert.equal(runtime.db.prepare('SELECT network_health FROM compute_nodes WHERE id = ?').get(nodeId).network_health, 'online',
      'the projection did not mutate the stored network_health');
    assert.equal(runtime.db.prepare('SELECT last_heartbeat_at FROM compute_nodes WHERE id = ?').get(nodeId).last_heartbeat_at, staleAt);

    // Heartbeat refresh flips the projected health back online.
    const refreshed = await req(runtime.app, 'POST', `/api/v1/compute/nodes/${nodeId}/heartbeat`, { body: { networkHealth: 'online' }, headers: workerHeaders });
    assert.equal(refreshed.status, 200);
    assert.equal(refreshed.body.networkHealth, 'online');
    assert.equal(refreshed.body.heartbeatStale, false);
    const listAfter = await req(runtime.app, 'GET', '/api/v1/compute/nodes');
    assert.equal(listAfter.body.nodes[0].networkHealth, 'online');
    assert.equal(listAfter.body.nodes[0].heartbeatStale, false);

    // Explicit offline heartbeat stays offline even when fresh.
    const explicitOffline = await req(runtime.app, 'POST', `/api/v1/compute/nodes/${nodeId}/heartbeat`, { body: { networkHealth: 'offline' }, headers: workerHeaders });
    assert.equal(explicitOffline.body.networkHealth, 'offline');
    assert.equal(explicitOffline.body.heartbeatStale, false);
    const listOffline = await req(runtime.app, 'GET', '/api/v1/compute/nodes');
    assert.equal(listOffline.body.nodes[0].networkHealth, 'offline');
    assert.equal(listOffline.body.nodes[0].reportedNetworkHealth, 'offline');
    assert.equal(listOffline.body.nodes[0].heartbeatStale, false);

    // Node status endpoint is unaffected.
    const paused = await req(runtime.app, 'POST', `/api/v1/compute/nodes/${nodeId}/status`, { body: { status: 'paused' } });
    assert.equal(paused.status, 200);
    assert.equal(paused.body.status, 'paused');
    assert.equal(paused.body.networkHealth, 'offline');
    const afterPause = await req(runtime.app, 'GET', '/api/v1/compute/nodes');
    assert.equal(afterPause.body.nodes[0].status, 'paused');
  } finally {
    try { runtime.db.close(); } catch { /* closed */ }
    rmSync(dir, { recursive: true, force: true });
  }
});
